/**
 * Race day with one iPad per team: the address the room is given, joining from the lobby, the
 * seat rules through a reload and a replacement, ten drivers at once over both server paths, and
 * a driver who reverses.
 */
import { test } from "node:test"
import assert from "node:assert/strict"
import { createServer } from "node:http"
import { readFileSync } from "node:fs"
import { mkdtemp, rm } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { createApp, DEFAULT_PINS } from "../server.mjs"
import { roomAddresses } from "../server/node.mjs"
import { cleanRoomAddress } from "../server/reach.mjs"
import { createCloudGame } from "../cloud/game.mjs"
import { roomAddress, roomProblem, typedAddress, isLoopback } from "../public/js/reach.js"
import { startLeadMs, gridWalkAt, START_LEAD_MS, GRID_WALK_MS, FLYOVER_MS, DROP_S } from "../public/js/race/raceday.js"
import { BASE, carSetup, createCar, step, keepUp, autopilot, perfect, RACE_M } from "../public/js/race/physics.js"
import { findChrome, launchChrome } from "./helpers/chrome.js"

const PIN = DEFAULT_PINS.host
const read = (path) => readFileSync(new URL(`../${path}`, import.meta.url), "utf8")

/** Serve `handle` on a free port of this computer for as long as `run` takes. */
async function served(handle, run) {
  const server = createServer(handle)
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve))
  try {
    return await run(`http://127.0.0.1:${server.address().port}`)
  } finally {
    server.closeAllConnections?.()
    await new Promise((resolve) => server.close(resolve))
  }
}
async function withApp(options, run) {
  const dataDir = await mkdtemp(join(tmpdir(), "podium-raceday-"))
  const app = createApp({ dataDir, env: {}, ...options })
  try {
    return await served(app.handle, (base) => run(base, app, dataDir))
  } finally {
    app.close()
    await rm(dataDir, { recursive: true, force: true })
  }
}
const call = async (base, path, body, pin) => {
  const res = await fetch(base + path, { method: body === undefined ? "GET" : "POST", headers: { ...(body === undefined ? {} : { "content-type": "application/json" }), ...(pin ? { "x-pin": pin } : {}) }, body: body === undefined ? undefined : JSON.stringify(body) })
  return { status: res.status, json: await res.json() }
}

/* ------------------------------------------------------------ the address the room is given */

test("the room's address: localhost is never handed to an iPad; one network address, several, the organiser's own, the hosted game and a linked laptop", () => {
  const LOCAL = "http://localhost:8080"
  const wifi = "http://192.168.1.20:8080"
  const vpn = "http://10.8.0.3:8080"
  for (const origin of [LOCAL, "http://127.0.0.1:8080", "http://[::1]:8080", "http://podium.localhost:8080"]) assert.equal(isLoopback(origin), true, origin)
  for (const origin of [wifi, "https://podium.example.workers.dev", "http://simons-laptop.local:8080"]) assert.equal(isLoopback(origin), false, origin)

  /* Started for this computer only: there is no address another device could open, and the page says what to do. */
  const closed = roomAddress({ origin: LOCAL, reach: { mode: "local", urls: [], set: "" } })
  assert.deepEqual(closed, { url: "", source: "none", others: [], open: false, why: "local" })
  assert.match(roomProblem(closed).line, /this computer only/)
  assert.match(roomProblem(closed).help, /start it again and answer 2/)

  /* Open to the room with one network address: that address, whatever this page was opened at. */
  const one = roomAddress({ origin: LOCAL, reach: { mode: "room", urls: [wifi], set: "" } })
  assert.deepEqual(one, { url: wifi, source: "network", others: [], open: true, why: "" })
  assert.equal(typedAddress(one, "drive"), "192.168.1.20:8080/drive", "what is read out has no http:// and no .html")
  assert.equal(roomProblem(one), null)

  /* Several (Wi-Fi and a VPN): the likeliest first, the others offered. */
  const several = roomAddress({ origin: LOCAL, reach: { mode: "room", urls: [wifi, vpn], set: "" } })
  assert.deepEqual([several.url, several.others, several.source], [wifi, [vpn], "network"])

  /* Open to the room, but no network yet. */
  const offline = roomAddress({ origin: LOCAL, reach: { mode: "room", urls: [], set: "" } })
  assert.deepEqual([offline.open, offline.why], [false, "network"])
  assert.match(roomProblem(offline).help, /Join the room's Wi-Fi/)

  /* The organiser's own address wins over everything this computer found, in either mode. */
  for (const mode of ["room", "local"]) {
    const set = roomAddress({ origin: LOCAL, reach: { mode, urls: [wifi, vpn], set: "https://podium.example.com" } })
    assert.deepEqual([set.url, set.source, set.open], ["https://podium.example.com", "set", true], mode)
  }

  /* A page that was itself opened at a room address (an iPad's hub) hands on the address it knows works. */
  const onIpad = roomAddress({ origin: vpn, reach: { mode: "room", urls: [wifi, vpn], set: "" } })
  assert.deepEqual([onIpad.url, onIpad.source, onIpad.others], [vpn, "page", [wifi]])

  /* The hosted game: reached where its page is. */
  assert.deepEqual(roomAddress({ origin: "https://podium.example.workers.dev", reach: { mode: "hosted", urls: [], set: "" } }), { url: "https://podium.example.workers.dev", source: "page", others: [], open: true, why: "" })
  assert.equal(roomAddress({ origin: "https://podium.example.workers.dev" }).url, "https://podium.example.workers.dev", "and a game that says nothing about reach is treated the same")

  /* A linked laptop: the race is on the main host, so that is the address, even from localhost. */
  const linked = roomAddress({ origin: LOCAL, link: "https://podium.example.workers.dev", reach: { mode: "local", urls: [], set: "" } })
  assert.deepEqual([linked.url, linked.source, linked.open], ["https://podium.example.workers.dev", "main", true])
})

test("this computer's network addresses are ranked: the room's Wi-Fi first, VPNs and virtual adapters last, unusable ones left out", () => {
  const v4 = (address, internal = false) => ({ address, family: "IPv4", internal })
  const ifaces = () => ({
    lo0: [v4("127.0.0.1", true)],
    utun4: [v4("10.8.0.3")],
    "vEthernet (WSL)": [v4("172.28.16.1")],
    tailscale0: [v4("100.101.102.103")],
    bridge100: [v4("192.168.64.1")],
    en0: [{ address: "fe80::1", family: "IPv6", internal: false }, v4("192.168.1.20")],
    en5: [v4("169.254.10.10")],
    eth1: [v4("10.0.0.7")],
  })
  const found = roomAddresses(ifaces)
  assert.deepEqual(found.map((a) => a.address), ["192.168.1.20", "10.0.0.7", "192.168.64.1", "10.8.0.3", "172.28.16.1", "100.101.102.103"])
  assert.deepEqual(found.map((a) => a.virtual), [false, false, true, true, true, true])
  assert.equal(found.some((a) => a.address.startsWith("169.254.") || a.address === "127.0.0.1"), false, "an address nothing can reach is never offered")
  assert.deepEqual(roomAddresses(() => ({ "Wi-Fi": [{ address: "192.168.0.9", family: 4, internal: false }] })).map((a) => a.address), ["192.168.0.9"], "Windows names and numeric families too")
  assert.deepEqual(roomAddresses(() => { throw new Error("blocked") }), [], "a computer that will not list its adapters has none, and says so")
  assert.deepEqual(roomAddresses(() => ({})), [])
})

test("an address the organiser types is an http or https origin and nothing more", () => {
  assert.deepEqual(cleanRoomAddress("192.168.1.20:8080"), { address: "http://192.168.1.20:8080" }, "typed the way it is read out")
  assert.deepEqual(cleanRoomAddress(" https://podium.example.com/drive?team=t1 "), { address: "https://podium.example.com" })
  assert.deepEqual(cleanRoomAddress(""), { address: "" })
  for (const bad of ["ftp://example.com", "http://user:secret@example.com", "javascript:alert(1)", "http://", "x".repeat(300)]) assert.ok(cleanRoomAddress(bad).error, bad)
})

test("the game tells every screen how it can be reached, follows the network without a restart, and keeps the organiser's address through a restart of the experience", async () => {
  let ips = ["192.168.1.20", "10.8.0.3"]
  const reach = { room: true, port: 8080, addresses: () => ips, fixed: "" }
  await withApp({ reach }, async (base, app) => {
    const first = (await call(base, "/api/state")).json
    assert.deepEqual(first.reach, { mode: "room", urls: ["http://192.168.1.20:8080", "http://10.8.0.3:8080"], set: "", fixed: false })
    assert.equal("room" in first, false, "the saved setting is not sent twice")

    /* The address is the host's to set: PIN, validation, and it is saved with the game. */
    assert.equal((await call(base, "/api/host/room", { address: "192.168.1.99:8080" })).status, 403)
    assert.equal((await call(base, "/api/host/room", { address: "ftp://nope" }, PIN)).status, 400)
    const set = await call(base, "/api/host/room", { address: "192.168.1.99:8080" }, PIN)
    assert.equal(set.json.reach.set, "http://192.168.1.99:8080")
    assert.equal(app.getState().room.address, "http://192.168.1.99:8080")
    assert.equal((await call(base, "/api/host/reset", {}, PIN)).json.reach.set, "http://192.168.1.99:8080", "a restart for the next group keeps it")
    assert.equal((await call(base, "/api/host/room", { address: "" }, PIN)).json.reach.set, "", "and it can be cleared")

    /* Wi-Fi joined, or a VPN switched off, after the game was started: the next poll a few seconds later has the new addresses. */
    const before = (await call(base, "/api/state")).json
    ips = ["192.168.1.20"]
    const realNow = Date.now
    Date.now = () => realNow() + 6000
    try {
      const after = (await call(base, `/api/state?since=${before.version}&game=${before.id}`)).json
      assert.deepEqual(after.reach?.urls, ["http://192.168.1.20:8080"], "screens hear of it with their next poll")
    } finally {
      Date.now = realNow
    }
  })
  /* Started for this computer only. */
  await withApp({ reach: { room: false, port: 8080, addresses: () => ["192.168.1.20"], fixed: "" } }, async (base) => {
    assert.deepEqual((await call(base, "/api/state")).json.reach, { mode: "local", urls: [], set: "", fixed: false }, "a game for this computer only offers no address")
  })
  /* ROOM_ADDRESS from the environment: fixed, and Host controls cannot change it. */
  await withApp({ reach: { room: true, port: 80, addresses: () => ["192.168.1.20"], fixed: "https://race.example.com/anything" } }, async (base) => {
    assert.deepEqual((await call(base, "/api/state")).json.reach, { mode: "room", urls: ["http://192.168.1.20"], set: "https://race.example.com", fixed: true })
    assert.equal((await call(base, "/api/host/room", { address: "http://192.168.1.99" }, PIN)).status, 409)
  })
  /* A hosted game (and every game that is not told): reached at its own address. A saved address that is not an address is dropped on load. */
  await withApp({}, async (base) => assert.equal((await call(base, "/api/state")).json.reach.mode, "hosted"))
  const store = { load: () => ({ teams: [], room: { address: "javascript:alert(1)" } }), save() {} }
  assert.deepEqual(createApp({ env: {}, store }).getState().room, { address: "" })
  assert.deepEqual(createApp({ env: {}, store: { load: () => ({ teams: [] }), save() {} } }).getState().room, { address: "" }, "a save from before this version loads with no address set")
})

test("the lobby's short address opens the driver's page, and the launchers ask the one question", async () => {
  await withApp({}, async (base) => {
    const short = await fetch(`${base}/drive`)
    const long = await fetch(`${base}/drive.html`)
    assert.equal(short.status, 200)
    assert.equal(await short.text(), await long.text(), "/drive is /drive.html")
    assert.match(short.headers.get("content-type"), /text\/html/)
    assert.equal((await fetch(`${base}/nothing-here`)).status, 404)
    assert.equal((await fetch(`${base}/js/../../server`)).status, 404, "the short form never reaches outside public/")
  })
  assert.match(read("start.command"), /PODIUM_ASK=1 "\$NODE" server\.mjs/)
  assert.match(read("start.bat"), /set "PODIUM_ASK=1"\r\n/)
  const launch = read("server/launch.mjs")
  assert.match(launch, /This computer only\./)
  assert.match(launch, /The room: iPads, phones and other laptops on the same Wi-Fi open this game\./)
  assert.match(launch, /Boolean\(process\.stdin\.isTTY\)/, "nobody is asked when there is nobody to answer (a service, a test)")
})

/* ------------------------------------------------------------ the start: a grid walk, then the lights */

test("lights out is a grid walk past each team's car and then eight seconds: longer with more teams, never endless", () => {
  assert.equal(startLeadMs(0), FLYOVER_MS + START_LEAD_MS)
  assert.equal(startLeadMs(1), FLYOVER_MS + START_LEAD_MS + GRID_WALK_MS)
  assert.equal(startLeadMs(10), FLYOVER_MS + START_LEAD_MS + 10 * GRID_WALK_MS)
  assert.equal(startLeadMs(25), startLeadMs(10), "ten teams is the most the walk takes")
  assert.equal(gridWalkAt(-startLeadMs(3) / 1000 - 0.1, 3), -1, "before the host's start")
  assert.equal(gridWalkAt(-startLeadMs(3) / 1000 + 2, 3), -1, "the flyover comes first")
  const lead = (startLeadMs(3) - FLYOVER_MS) / 1000
  assert.deepEqual([0.05, 1.25, 2.45, 3.55].map((s) => gridWalkAt(-lead + s, 3)), [0, 1, 2, 2], "each team in grid order, for as long as the others")
  assert.equal(gridWalkAt(-START_LEAD_MS / 1000, 3), -1, "then the lights have the room")
  assert.equal(gridWalkAt(5, 3), -1)
  assert.equal(gridWalkAt(-9, 0), -1, "no teams, no walk")
})

/* ------------------------------------------------------------ ten iPads in one race */

/** A small seeded generator: the same race every time. */
function seeded(seed) {
  let a = seed >>> 0
  return () => {
    a = (a + 0x6d2b79f5) >>> 0
    let t = a
    t = Math.imul(t ^ (t >>> 15), t | 1)
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61)
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296
  }
}

/**
 * A whole race with ten teams, each driven from its own device, plus the projector and ten hubs
 * polling, against `ask(path, body, pin)` (a Response). The race's clock is the test's: it is
 * moved on ten milliseconds at a time and every device does what it would at that moment, so a
 * hundred seconds of racing take a few. The devices are not all good ones:
 *   0 to 5  report every 250 ms, as the page does;
 *   6       a slow device: every 700 ms;
 *   7       an irregular one: anything from 100 ms to 1.5 s between reports;
 *   8       loses one report in five, and sleeps for six seconds mid-race (its page, like the
 *           officials, lets the autopilot cover the gap);
 *   9       stops on lap one and reverses for four seconds before carrying on.
 */
async function tenDriverRace(ask) {
  const realNow = Date.now
  const json = async (res) => ({ status: res.status, body: await res.json() })
  const random = seeded(2027)
  const count = { report: 0, live: 0, state: 0, refused: [], cpuUs: 0, each: [] }
  const timed = async (kind, path, body) => {
    const t0 = process.cpuUsage()
    const res = await json(await ask(path, body))
    const used = process.cpuUsage(t0)
    count[kind] += 1
    count.cpuUs += used.user + used.system
    count.each.push(used.user + used.system)
    return res
  }
  try {
    const teams = []
    for (let i = 0; i < 10; i++) teams.push((await json(await ask("/api/teams", { name: `Team ${i + 1}` }))).body.team)
    const tokens = []
    for (const t of teams) tokens.push((await json(await ask(`/api/teams/${t.id}/seat`, { action: "claim" }))).body.token)
    const started = await json(await ask("/api/host/race", {}, PIN))
    assert.equal(started.status, 200)
    const race = started.body.race
    const game = { id: started.body.id, version: started.body.version }
    const drivers = race.grid.filter((g) => !g.npc).map((g, i) => {
      const n = teams.findIndex((t) => t.id === g.id)
      const setup = carSetup(g.car)
      const hands = n % 3 === 0 ? (car) => perfect(car, setup) : (car) => autopilot(car, setup, { margin: 0.02 + 0.01 * (n % 4), care: 0.8 })
      return { n, id: g.id, token: tokens[n], setup, hands, car: createCar({ slot: g.slot, hold: g.hold }), nextAt: i * 23, sent: 0, lost: 0 }
    })
    const byN = (n) => drivers.find((d) => d.n === n)
    const gap = (d) => (d.n === 6 ? 700 : d.n === 7 ? 100 + Math.floor(random() * 1400) : 250)
    const SLEEP = [40_000, 46_000]
    const REVERSE = [20_000, 24_000]
    const seen = { asleepMode: "", awakeMode: "", reversing: [] }
    let result = null
    let liveAt = 0
    const hubAt = Array.from({ length: 10 }, (_, i) => i * 97)
    let vt = -2000
    for (; vt < 200_000 && !result; vt += 10) {
      Date.now = () => race.startsAt + vt
      const t = vt / 1000
      for (const d of drivers) {
        const asleep = d.n === 8 && vt >= SLEEP[0] && vt < SLEEP[1]
        if (!asleep && t > 0) {
          keepUp(d.car, t, (slept) => {
            const reversing = d.n === 9 && d.car.t * 1000 >= REVERSE[0] && d.car.t * 1000 < REVERSE[1]
            step(d.car, d.setup, slept ? autopilot(d.car, d.setup) : reversing ? { throttle: 0, brake: 1, steer: 0 } : d.hands(d.car))
          })
        }
        if (asleep || vt < d.nextAt || vt < 0 || d.done) continue
        d.nextAt = vt + gap(d)
        if (d.n === 8 && random() < 0.2) {
          d.lost += 1
          continue
        }
        const res = await timed("report", "/api/race/report", { team: d.id, token: d.token, d: Math.round(d.car.dist * 10) / 10, v: Math.round(d.car.v * 10) / 10, ft: d.car.finishT, l: Math.round(d.car.lat * 10) / 10, x: d.car.crash > 0 ? 1 : 0 })
        d.sent += 1
        if (res.status !== 200) count.refused.push({ team: d.n, t, status: res.status, error: res.body.error })
        if (d.car.finished) d.done = true
      }
      if (vt >= liveAt) {
        liveAt = vt + 300
        const live = (await timed("live", "/api/race/live")).body
        if (live.cars) {
          const mode = (n) => live.cars.find((c) => c.id === byN(n).id)
          if (vt > SLEEP[0] + (DROP_S + 1) * 1000 && vt < SLEEP[1]) seen.asleepMode = mode(8).m
          if (vt > SLEEP[1] + 1500 && vt < SLEEP[1] + 3000) seen.awakeMode = mode(8).m
          if (vt > REVERSE[0] + 1500 && vt < REVERSE[1]) seen.reversing.push({ m: mode(9).m, d: mode(9).d, v: mode(9).v })
        }
      }
      for (let h = 0; h < hubAt.length; h++) {
        if (vt < hubAt[h]) continue
        hubAt[h] = vt + 1000
        const poll = (await timed("state", `/api/state?since=${game.version}&game=${game.id}`)).body
        if (!poll.unchanged) {
          game.version = poll.version
          if (poll.race?.result) result = poll.race.result
        }
      }
    }
    const seconds = (vt + 2000) / 1000
    const requests = count.report + count.live + count.state
    /*
     * The mean counts everything the process did while the requests ran, the engine compiling and
     * collecting garbage included, and the race is played here a hundred times faster than it is
     * driven, so single slow requests say more about the engine than the game: the typical request
     * is the median. (The heaviest single request is measured on its own in weight.test.js.)
     */
    count.each.sort((a, b) => a - b)
    return { result, drivers, seen, count, seconds, requests, perSecond: requests / seconds, cpuMsPerRequest: count.cpuUs / 1000 / requests, medianMs: count.each[Math.floor(count.each.length / 2)] / 1000, cpuMsPerSecond: count.cpuUs / 1000 / seconds }
  } finally {
    Date.now = realNow
  }
}

function checkTenDriverRace(t, run, where, limitMs) {
  const { result, drivers, seen, count } = run
  assert.ok(result, "the race classified itself")
  assert.deepEqual(count.refused, [], "no report from an honest driver was refused: not the slow device's, the irregular one's, the one that slept, nor the one that reversed")
  const teams = result.classification.filter((c) => !c.npc)
  assert.equal(teams.length, 10)
  assert.equal(result.classification.length, 12, "ten teams and two computer cars")
  assert.ok(teams.every((c) => c.driver && c.time !== null), "every team finished with its own driver at the wheel")
  for (const d of drivers) {
    const row = teams.find((c) => c.id === d.id)
    assert.ok(Math.abs(row.time - d.car.finishT) < 0.002, `team ${d.n + 1}'s time is the one its own device measured`)
  }
  assert.equal(seen.asleepMode, "a", "while a device sleeps the autopilot has its car")
  assert.equal(seen.awakeMode, "d", "and its driver has it back when the device returns")
  assert.ok(seen.reversing.length >= 3 && seen.reversing.every((c) => c.m === "d"), "a driver who reverses stays the driver to everyone else")
  assert.ok(seen.reversing.at(-1).d < seen.reversing[0].d - 5 && seen.reversing.at(-1).v < 0, `and is seen going backwards (${JSON.stringify(seen.reversing.map((c) => c.d))})`)
  assert.ok(drivers.find((d) => d.n === 6).sent < drivers.find((d) => d.n === 0).sent / 2, "the slow device really did report less than half as often")
  assert.ok(drivers.find((d) => d.n === 8).lost > 10, "and reports really were lost")
  /* Measured through the adapter: about 44 requests a second of racing, about 0.17 ms of CPU each on average and 0.06 ms typically: under 1% of one core. */
  assert.ok(run.perSecond > 35 && run.perSecond < 60, `requests a second: ${run.perSecond.toFixed(1)}`)
  assert.ok(run.cpuMsPerRequest < limitMs, `CPU a request, on average: ${run.cpuMsPerRequest.toFixed(3)} ms`)
  assert.ok(run.medianMs < limitMs / 2, `CPU for a typical request: ${run.medianMs.toFixed(3)} ms`)
  t.diagnostic(`${where}: ${run.requests} requests in a ${run.seconds.toFixed(0)} s race (${count.report} reports, ${count.live} live reads, ${count.state} state polls), ${run.perSecond.toFixed(1)} a second; CPU ${run.cpuMsPerRequest.toFixed(3)} ms a request on average, ${run.medianMs.toFixed(3)} ms typically, ${run.cpuMsPerSecond.toFixed(1)} ms of CPU per second of racing; refused ${count.refused.length}`)
}

test("ten iPads in one race over plain HTTP against the laptop's server: slow, irregular, sleeping and reversing devices included, and no honest report refused", { timeout: 240_000 }, async (t) => {
  await withApp({}, async (base) => {
    const ask = (path, body, pin) => fetch(base + path, { method: body === undefined ? "GET" : "POST", headers: { ...(body === undefined ? {} : { "content-type": "application/json" }), ...(pin ? { "x-pin": pin } : {}) }, body: body === undefined ? undefined : JSON.stringify(body) })
    checkTenDriverRace(t, await tenDriverRace(ask), "laptop server over HTTP (the figures include this test's own side of each request)", 5)
  })
})

test("the same ten-iPad race through the cloud host's adapter", { timeout: 240_000 }, async (t) => {
  const map = new Map()
  const kv = { get: (key) => map.get(key), put: (key, value) => map.set(key, structuredClone(value)), delete: (key) => map.delete(key) }
  const game = createCloudGame(kv, {})
  /* Ten iPads are ten addresses to a cloud host. */
  let n = 0
  const ask = (path, body, pin) => game.fetch(new Request(`https://podium.example${path}`, { method: body === undefined ? "GET" : "POST", headers: { ...(body === undefined ? {} : { "content-type": "application/json" }), "cf-connecting-ip": `198.51.100.${(n++ % 10) + 1}`, ...(pin ? { "x-pin": pin } : {}) }, body: body === undefined ? undefined : JSON.stringify(body) }))
  const run = await tenDriverRace(ask)
  /* The free plan allows 10 ms of CPU a request: the average must be a small part of that. */
  checkTenDriverRace(t, run, "cloud adapter", 2)
})

test("a driver who backs out of a barrier is shown where the car is, as its driver, for as long as it takes", async () => {
  await withApp({}, async (base, app) => {
    const team = (await call(base, "/api/teams", { name: "Reverser" })).json.team
    const token = (await call(base, `/api/teams/${team.id}/seat`, { action: "claim" })).json.token
    await call(base, "/api/host/race", {}, PIN)
    const realNow = Date.now
    const startsAt = app.getState().race.startsAt
    const at = (seconds) => { Date.now = () => startsAt + Math.round(seconds * 1000) }
    const report = (d, v) => call(base, "/api/race/report", { team: team.id, token, d, v })
    const shown = async () => (await call(base, "/api/race/live")).json.cars.find((c) => c.id === team.id)
    try {
      at(10)
      assert.equal((await report(300, 40)).status, 200)
      /* Into the barrier, then eight seconds of reversing at the car's reverse speed: every report is taken. */
      let d = 300
      for (let i = 1; i <= 32; i++) {
        at(10 + i * 0.25)
        d -= BASE.reverseV * 0.25
        const res = await report(Math.round(d * 10) / 10, -BASE.reverseV)
        assert.equal(res.status, 200, `report ${i} while reversing: ${res.json.error || ""}`)
      }
      const car = await shown()
      assert.deepEqual([car.m, car.d, car.v], ["d", 260, -BASE.reverseV], "eight seconds on, everyone sees the driver's car forty metres back, still reversing")
      /* Nobody teleports backwards. */
      at(18.5)
      const jump = await report(100, 0)
      assert.equal(jump.status, 422)
      assert.match(jump.json.error, /No car reverses that fast/)
      assert.equal((await shown()).d, 260, "a refused report changes nothing")
      assert.ok(RACE_M > 260)
    } finally {
      Date.now = realNow
    }
  })
})

/* ------------------------------------------------------------ three iPads and the projector, in Chrome */

const skip = findChrome() ? false : "Chrome is not installed (set PODIUM_CHROME)"
const IPAD_WIDE = { width: 1180, height: 820, touch: true, device: true }
const IPAD_TALL = { width: 820, height: 1180, touch: true, device: true }
const text = (page, selector) => page.evaluate(`document.querySelector(${JSON.stringify(selector)})?.textContent || ""`)
const has = (page, selector) => page.evaluate(`Boolean(document.querySelector(${JSON.stringify(selector)}))`)
const carOn = (page) => page.evaluate(`(() => { const d = document.getElementById("driveView").dataset; return { dist: Number(d.dist), speed: Number(d.speed), clock: Number(d.clock) } })()`)
const centre = (page, id) => page.evaluate(`(() => { const r = document.getElementById(${JSON.stringify(id)}).getBoundingClientRect(); return { x: r.left + r.width / 2, y: r.top + r.height / 2, w: r.width, h: r.height } })()`)

test("three iPads join from the lobby's address and race with the projector: one tap to the seat, a second device watches, a reload keeps the seat, the host frees one mid-race for a replacement, and the race is classified with no errors", { skip, timeout: 420_000 }, async () => {
  const chrome = await launchChrome({ width: 1920, height: 1080 })
  const pages = []
  try {
    await withApp({}, async (base, app) => {
      const stateNow = async () => (await call(base, "/api/state")).json
      const live = async (id) => (await call(base, "/api/race/live")).json.cars?.find((c) => c.id === id)
      for (const name of ["Apex", "Blue", "Comet"]) await call(base, "/api/teams", { name })
      const open = async (size) => {
        const page = await chrome.page(size)
        pages.push(page)
        return page
      }

      /* The projector's lobby: one large code, one short address, and who has an iPad. */
      const projector = await open({ width: 1920, height: 1080, window: true })
      await projector.goto(`${base}/race.html`)
      await projector.waitFor(`document.getElementById("raceLobby")`, 8000, "the race lobby")
      const typed = await text(projector, "#driveAddress b")
      assert.match(typed, /^127\.0\.0\.1:\d+\/drive$/)
      assert.ok((await projector.evaluate(`document.querySelector("#raceLobby svg.qr").getBoundingClientRect().width`)) >= 200, "the code is large enough to scan from the back of a room")
      assert.equal(await text(projector, "#lobbyCount"), "0 of 3 teams with an iPad in the seat")
      assert.deepEqual(await projector.evaluate(`[...document.querySelectorAll("#gridChips [data-seat]")].map((n) => n.dataset.seat)`), ["none", "none", "none"])

      /* iPad one, landscape: opens the typed address, taps its team, and is in the seat. */
      const one = await open(IPAD_WIDE)
      await one.goto(`http://${typed}`)
      await one.waitFor(`document.querySelector('.team-button[data-team="t1"]')`, 8000, "the teams")
      assert.deepEqual(await one.evaluate(`[...document.querySelectorAll(".team-button")].map((n) => n.dataset.seat)`), ["free", "free", "free"])
      await one.click('.team-button[data-team="t1"]')
      await one.waitFor(`document.getElementById("seatMine")`, 8000, "the seat, from one tap")
      assert.equal(await has(one, "#claimSeat"), false)

      /* iPad two, portrait: its team's list shows Apex as taken; tapping it anyway only watches. Then its own team. */
      const two = await open(IPAD_TALL)
      await two.goto(`http://${typed}`)
      await two.waitFor(`document.querySelector('.team-button[data-team="t1"][data-seat="taken"]')`, 8000, "a taken team shown as taken")
      assert.match(await text(two, '.team-button[data-team="t1"]'), /Taken: another device has this car/)
      await two.click('.team-button[data-team="t1"]')
      await two.waitFor(`document.getElementById("seatTaken")`, 8000, "told that another device is driving")
      assert.match(await text(two, "#seatTaken"), /One iPad per team: you will watch/)
      assert.equal(Object.keys((await stateNow()).seats).join(), "t1", "the seat is still the first iPad's")
      await two.goto(`http://${typed}`)
      await two.waitFor(`document.querySelector('.team-button[data-team="t2"]')`, 8000, "the teams again")
      await two.click('.team-button[data-team="t2"]')
      await two.waitFor(`document.getElementById("seatMine")`, 8000, "its own team's seat")
      assert.equal(await has(two, '#driveHints [data-hint="turn"]'), true, "held upright, it is told that landscape shows more road")

      /* iPad three already has its team on the hub: Drive there is one tap to the seat. */
      const three = await open(IPAD_WIDE)
      await three.goto(`${base}/drive.html?team=t3&take=1`)
      await three.waitFor(`document.getElementById("seatMine")`, 8000, "the seat, straight from the hub's Drive")
      assert.equal(await three.evaluate(`location.search`), "?team=t3", "a reload does not ask again")
      assert.equal(await has(three, '#driveHints [data-hint="turn"]'), false)

      /* The room is ready, and the projector shows it; one driver practises while they wait. */
      await one.click("#practise")
      await one.waitFor(`!document.getElementById("driveView").classList.contains("hidden")`, 8000, "the driving view")
      await projector.waitFor(`document.getElementById("lobbyCount")?.textContent.startsWith("3 of 3") && document.querySelector('#gridChips [data-team="t1"]').dataset.seat === "practising"`, 8000, "the lobby: three iPads, one practising")
      assert.deepEqual(await projector.evaluate(`[...document.querySelectorAll("#gridChips [data-seat]")].map((n) => n.dataset.seat)`), ["practising", "ready", "ready"])
      /* Thumb pads where two thumbs are on an iPad: big, and clear of the edge a back-swipe starts from. */
      const steer = await centre(one, "padSteer")
      const pedals = await centre(one, "padPedals")
      assert.ok(steer.w >= 300 && steer.h >= 140 && pedals.w >= 220 && pedals.h >= 280, `pads sized for an iPad (${JSON.stringify([steer, pedals])})`)
      assert.ok(steer.x - steer.w / 2 >= 24 && pedals.x + pedals.w / 2 <= 1180 - 24, "and inset from the screen's edges")

      /* The host starts the race: the projector walks the grid, team by team, before the lights. */
      assert.equal((await call(base, "/api/host/race", {}, PIN)).status, 200)
      await projector.waitFor(`document.getElementById("gridWalk") && !document.getElementById("gridWalk").classList.contains("hidden")`, 8000, "the grid walk")
      const walked = new Set()
      for (let i = 0; i < 400 && walked.size < 3; i++) {
        const at = await projector.evaluate(`(() => { const w = document.getElementById("gridWalk"); return !w || w.classList.contains("hidden") ? "" : w.dataset.team + "|" + w.querySelector(".walk-name").textContent + "|" + Boolean(document.querySelector(".walk-spot:not(.hidden)")) + "|" + (document.querySelector("#timingTower .spot")?.dataset.team || "") })()`)
        if (at) walked.add(at)
        await new Promise((resolve) => setTimeout(resolve, 25))
      }
      assert.deepEqual([...walked].sort(), ["t1|Apex|true|t1", "t2|Blue|true|t2", "t3|Comet|true|t3"], "each team's car in turn: its name, a ring round it on the circuit, its row lit in the tower")
      assert.equal(await projector.evaluate(`document.querySelectorAll("#timingTower [data-team]").length`), 12, "the tower has every car, in team colours")
      assert.equal(await projector.evaluate(`document.querySelectorAll(".car-label:not(.npc)").length`), 3, "and every team's car carries its name on the circuit")

      /* Lights out: three thumbs on GO. Every iPad keeps drawing and driving at once. */
      await projector.waitFor(`/^Lap/.test(document.getElementById("raceLap")?.textContent || "")`, 30_000, "lights out")
      assert.equal(await has(projector, "#gridWalk:not(.hidden)"), false, "the walk is over before the lights")
      for (const page of [one, two, three]) {
        const go = await centre(page, "padGo")
        await page.touch("touchStart", [{ x: go.x, y: go.y, id: 1 }])
      }
      for (const [page, id] of [[one, "t1"], [two, "t2"], [three, "t3"]]) {
        const until = Date.now() + 60_000
        while ((await carOn(page)).dist < 40 || (await live(id))?.m !== "d") {
          if (Date.now() > until) throw new Error(`${id} never got going: ${JSON.stringify([await carOn(page), await live(id)])}`)
          await new Promise((resolve) => setTimeout(resolve, 100))
        }
      }

      /* iPad two is reloaded mid-race: it has its seat back by itself, and carries on from where the officials have the car, not from the grid. */
      const beforeReload = (await live("t2")).d
      await two.goto(`${base}/drive.html?team=t2`)
      await two.waitFor(`!document.getElementById("driveView").classList.contains("hidden") && Number(document.getElementById("driveView").dataset.dist) >= ${beforeReload - 5}`, 30_000, "the car where the race has it after a reload")
      const go2 = await centre(two, "padGo")
      await two.touch("touchStart", [{ x: go2.x, y: go2.y, id: 1 }])
      await two.waitFor(`document.getElementById("driveNote").textContent === ""`, 20_000, "driving again")
      {
        const until = Date.now() + 30_000
        while ((await live("t2"))?.m !== "d") {
          if (Date.now() > until) throw new Error(`the reloaded iPad never drove again: ${JSON.stringify(await live("t2"))}`)
          await new Promise((resolve) => setTimeout(resolve, 100))
        }
      }
      assert.equal(Object.keys((await stateNow()).seats).sort().join(), "t1,t2,t3", "the seats never changed hands")

      /* iPad one dies; the host frees its seat mid-race, and a replacement iPad takes the wheel. */
      assert.equal((await call(base, "/api/host/seat", { team: "t1" }, PIN)).status, 200)
      await one.waitFor(`/^Watching: the autopilot has this car/.test(document.getElementById("driveNote").textContent) && !document.getElementById("takeWheel").classList.contains("hidden")`, 20_000, "the freed iPad watching, with the way back")
      await one.touch("touchEnd")
      const spare = await open(IPAD_WIDE)
      await spare.goto(`http://${typed}`)
      await spare.waitFor(`document.querySelector('.team-button[data-team="t1"][data-seat="free"]')`, 8000, "Apex free again")
      const officials = (await live("t1")).d
      await spare.click('.team-button[data-team="t1"]')
      await spare.waitFor(`!document.getElementById("driveView").classList.contains("hidden") && Number(document.getElementById("driveView").dataset.dist) >= ${officials - 5}`, 30_000, "the replacement in the car, where the autopilot had taken it")
      const go4 = await centre(spare, "padGo")
      await spare.touch("touchStart", [{ x: go4.x, y: go4.y, id: 1 }])
      {
        const until = Date.now() + 30_000
        while ((await live("t1"))?.m !== "d") {
          if (Date.now() > until) throw new Error(`the replacement never drove: ${JSON.stringify(await live("t1"))}`)
          await new Promise((resolve) => setTimeout(resolve, 100))
        }
      }
      await one.waitFor(`document.getElementById("takeWheel").classList.contains("hidden") && /another device is driving/.test(document.getElementById("driveNote").textContent)`, 20_000, "the first iPad told that another device now drives")

      /* On to the flag. */
      app.getState().race.startsAt -= 150_000
      app.getState().version += 1
      await projector.waitFor(`document.getElementById("podium")`, 90_000, "the podium on the projector")
      const rows = (await stateNow()).race.result.classification
      assert.equal(rows.filter((r) => !r.npc).length, 3)
      assert.equal(await projector.evaluate(`document.querySelectorAll("#classification tbody tr").length`), rows.length)
      for (const page of [two, three, spare]) await page.waitFor(`document.getElementById("driveResult")`, 30_000, "each driver's result")
      for (const page of pages) assert.deepEqual(page.errors, [], "no JavaScript errors on any screen")
    })
  } finally {
    await chrome.close()
  }
})
