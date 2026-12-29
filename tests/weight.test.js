/**
 * What keeps the game light: how much each page downloads, that the tables load nothing of the
 * race, that the race pages fetch their renderer only when they need it, that a reload costs a
 * handful of bodiless answers and never shows an old build, that a cloud host bundles no browser
 * code and nothing of Node's file system, and that the simulation and the heaviest request stay
 * cheap. The figures these were set from are in the README ("Performance").
 */
import { test } from "node:test"
import assert from "node:assert/strict"
import { createServer, get as httpGet } from "node:http"
import { mkdtemp, mkdir, writeFile, rm, utimes } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { createApp, DEFAULT_PINS } from "../server.mjs"
import { staticFiles } from "../server/static.mjs"
import { createCloudGame } from "../cloud/game.mjs"
import { carSetup, createCar, step, autopilot, DT } from "../public/js/race/physics.js"
import { pageGraph, importGraph } from "./helpers/sources.js"

const KB = 1024
/**
 * The most each page may download before it runs: requests, and kilobytes of script and of styles
 * as written (the server sends them gzipped, at about a third of that). Set a little above what
 * the pages weigh today: a page that outgrows its budget should be a decision, not an accident.
 */
const BUDGETS = {
  "index.html": { requests: 8, js: 72, css: 88 },
  "station.html": { requests: 18, js: 262, css: 88 },
  "host.html": { requests: 20, js: 268, css: 88 },
  "race.html": { requests: 32, js: 330, css: 88 },
  "drive.html": { requests: 28, js: 282, css: 88 },
}
const PAGES = Object.keys(BUDGETS)
/** The pages a team uses at a table, and the host's: none of them shows a race. */
const TABLE_PAGES = ["index.html", "station.html", "host.html"]

test("every page stays inside its download budget", () => {
  for (const page of PAGES) {
    const g = pageGraph(page)
    const budget = BUDGETS[page]
    assert.ok(g.requests <= budget.requests, `${page} makes ${g.requests} requests (budget ${budget.requests})`)
    assert.ok(g.jsBytes <= budget.js * KB, `${page} downloads ${(g.jsBytes / KB).toFixed(1)} KB of script (budget ${budget.js})`)
    assert.ok(g.cssBytes <= budget.css * KB, `${page} downloads ${(g.cssBytes / KB).toFixed(1)} KB of styles (budget ${budget.css})`)
    assert.ok(g.htmlBytes <= 8 * KB, `${page} itself is ${(g.htmlBytes / KB).toFixed(1)} KB`)
  }
})

test("the tables load nothing of the race, and a race page fetches its renderer only when it needs it", () => {
  for (const page of TABLE_PAGES) {
    const g = pageGraph(page)
    assert.deepEqual(g.scripts.filter((url) => url.startsWith("/js/race/")), [], `${page} loads no race code`)
    assert.deepEqual(g.lazy, [], `${page} fetches nothing later`)
    for (const heavy of ["/js/drive.js", "/js/raceview.js", "/js/podium.js"]) assert.ok(!g.scripts.includes(heavy), `${page} does not load ${heavy}`)
  }
  for (const page of ["race.html", "drive.html"]) {
    const g = pageGraph(page)
    assert.ok(g.scripts.includes("/js/race/renderer.js"), `${page} knows the renderers by name`)
    const renderers = g.lazy.filter((url) => /\/js\/race\/render\w+\.js$/.test(url))
    assert.ok(renderers.length >= 2, `${page} can fetch its renderers: ${g.lazy}`)
    for (const url of renderers) assert.ok(!g.scripts.includes(url), `${page} does not download ${url} until it is wanted`)
  }
  /* The renderers draw: they import nothing of the network, the input or the page around them. */
  for (const name of ["render2d", "rendermap"]) {
    const reached = importGraph(`public/js/race/${name}.js`, { web: true }).files
    for (const not of ["net.js", "input.js", "hud.js", "drive.js", "raceview.js", "ui.js"]) assert.ok(!reached.some((file) => file.endsWith(`/${not}`)), `${name}.js does not import ${not}`)
  }
})

test("each page names the modules it will need, so they are fetched together and not one level of imports at a time", () => {
  for (const page of PAGES) {
    const g = pageGraph(page)
    const wanted = g.scripts.filter((url) => !g.entries.includes(url))
    assert.deepEqual([...g.preloads].sort(), wanted, `${page}: the modulepreload links are exactly what the page's script imports`)
  }
})

/** Serve `handle` on a free port for the length of `fn(base)`. */
async function served(handle, fn) {
  const server = createServer(handle)
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve))
  try {
    await fn(`http://127.0.0.1:${server.address().port}`)
  } finally {
    await new Promise((resolve) => server.close(resolve))
  }
}

/** One GET as it crosses the network: the status, the headers and the bytes of the body as sent (still compressed). */
const onTheWire = (url, headers) => new Promise((resolve, reject) => {
  httpGet(url, { headers }, (res) => {
    const parts = []
    res.on("data", (part) => parts.push(part))
    res.on("end", () => resolve({ status: res.statusCode, headers: res.headers, bytes: Buffer.concat(parts).length }))
  }).on("error", reject)
})

test("a reload is a handful of bodiless answers, text is sent compressed, and a changed file is never served stale", async () => {
  const dir = await mkdtemp(join(tmpdir(), "podium-static-"))
  await mkdir(join(dir, "js"))
  const first = `export const build = 1\n${"/* the same line, many times over */\n".repeat(80)}`
  await writeFile(join(dir, "js/app.js"), first)
  await writeFile(join(dir, "tiny.txt"), "small")
  /* The file's time stamp is held still, so that only its bytes can tell an update from the original. */
  const old = new Date(Date.now() - 60_000)
  await utimes(join(dir, "js/app.js"), old, old)
  const files = staticFiles(dir)
  const get = (base, path, headers = {}) => fetch(base + path, { headers })
  try {
    await served((req, res) => files(req, res, new URL(req.url, "http://x").pathname), async (base) => {
      const cold = await get(base, "/js/app.js", { "accept-encoding": "gzip" })
      const tag = cold.headers.get("etag")
      assert.equal(cold.status, 200)
      assert.equal(cold.headers.get("cache-control"), "no-cache", "kept by the browser, checked on every load")
      assert.equal(cold.headers.get("content-encoding"), "gzip")
      assert.equal(cold.headers.get("vary"), "accept-encoding")
      assert.match(tag, /^"[\w-]{22}-gz"$/)
      assert.equal(await cold.text(), first)
      /* The compressed bytes really are smaller, and really are the file. */
      const raw = await fetch(`${base}/js/app.js`, { headers: { "accept-encoding": "identity" } })
      assert.equal(raw.headers.get("content-encoding"), null)
      assert.notEqual(raw.headers.get("etag"), tag, "the two encodings are told apart")
      assert.equal(await raw.text(), first)
      const again = await get(base, "/js/app.js", { "accept-encoding": "gzip", "if-none-match": tag })
      assert.equal(again.status, 304)
      assert.equal(again.headers.get("etag"), tag)
      assert.equal((await again.arrayBuffer()).byteLength, 0, "nothing is sent again")
      assert.equal((await get(base, "/js/app.js", { "if-none-match": `W/${tag}` })).status, 304, "a proxy's weak validator is honoured")
      assert.equal((await get(base, "/js/app.js", { "if-none-match": '"something-else"' })).status, 200)
      /* A small file is not worth compressing. */
      const tiny = await get(base, "/tiny.txt", { "accept-encoding": "gzip" })
      assert.equal(tiny.headers.get("content-encoding"), null)
      assert.equal(await tiny.text(), "small")
      /* An update: the same size and the same time stamp even, and still the browser's copy no longer stands. */
      const second = first.replace("build = 1", "build = 2")
      assert.equal(second.length, first.length)
      await writeFile(join(dir, "js/app.js"), second)
      await utimes(join(dir, "js/app.js"), old, old)
      const updated = await get(base, "/js/app.js", { "accept-encoding": "gzip", "if-none-match": tag })
      assert.equal(updated.status, 200, "the old copy is refused")
      assert.notEqual(updated.headers.get("etag"), tag)
      assert.equal(await updated.text(), second)
      assert.equal((await get(base, "/js/missing.js")).status, 404)
    })
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
  /* The real pages: every script and stylesheet of the game is sent compressed and answers 304 when it still stands. */
  const data = await mkdtemp(join(tmpdir(), "podium-weight-"))
  const app = createApp({ dataDir: data, env: {} })
  try {
    await served(app.handle, async (base) => {
      for (const page of PAGES) {
        const g = pageGraph(page)
        let wire = 0
        for (const url of [`/${page}`, ...g.scripts, ...g.styles]) {
          const res = await onTheWire(base + url, { "accept-encoding": "gzip" })
          assert.equal(res.status, 200, url)
          wire += res.bytes
          const check = await onTheWire(base + url, { "accept-encoding": "gzip", "if-none-match": res.headers.etag })
          assert.equal(check.status, 304, `${url} is not sent twice`)
          assert.equal(check.bytes, 0, url)
        }
        const written = g.htmlBytes + g.jsBytes + g.cssBytes
        assert.ok(wire < written * 0.45, `${page} crosses the network at ${(wire / KB).toFixed(0)} KB of the ${(written / KB).toFixed(0)} KB it is written in`)
      }
    })
  } finally {
    app.close()
    await rm(data, { recursive: true, force: true })
  }
})

test("a cloud host bundles the rules of the game and nothing else: no browser code, no file system, no timers", () => {
  const { files, builtins } = importGraph("cloud/worker.mjs")
  assert.deepEqual(builtins, ["cloudflare:workers", "node:buffer", "node:crypto"], "the only built-ins the bundle names")
  /* The browser modules the server shares are the rules (what a choice is worth, how a car runs a race): nothing that touches a page. */
  const shared = files.filter((file) => file.startsWith("public/"))
  assert.deepEqual(shared, ["car", "catalog", "model", "race/cota", "race/line", "race/physics", "race/raceday", "race/track", "results", "session"].map((name) => `public/js/${name}.js`))
  for (const file of files) {
    assert.ok(!/^server\/(node|static|launch)\.mjs$/.test(file), `${file} is for Node only and must not be bundled`)
  }
  for (const file of ["server/node.mjs", "server/static.mjs", "server/launch.mjs", "link.mjs"]) assert.ok(!files.includes(file), `${file} stays out of the bundle`)
})

test("the simulation is cheap: a step of one car costs a few microseconds", () => {
  const setup = carSetup()
  const lap = () => {
    const car = createCar({ slot: 1, hold: 0 })
    let steps = 0
    while (!car.finished && steps < 60_000) {
      step(car, setup, autopilot(car, setup))
      steps += 1
    }
    return steps
  }
  lap()
  let best = Infinity
  let steps = 0
  for (let run = 0; run < 5; run++) {
    const t0 = process.cpuUsage()
    steps = lap()
    const used = process.cpuUsage(t0)
    best = Math.min(best, (used.user + used.system) / steps)
  }
  assert.ok(steps > 5000, `a race is thousands of steps (${steps})`)
  /* Measured at about 0.2 microseconds on a laptop. A frame makes one or two steps for one car; the bound leaves room for a machine fifty times slower. */
  assert.ok(best < 10, `one step with its autopilot took ${best.toFixed(2)} microseconds`)
  assert.ok(steps * best < (steps * DT * 1e6) / 200, "a whole race is simulated in under a two-hundredth of the time it takes to drive")
})

test("the heaviest request stays well inside a cloud host's CPU allowance, on the laptop's server and through the cloud adapter", async () => {
  const pin = DEFAULT_PINS.host
  const realNow = Date.now
  /** The most CPU one request took among the first reads of a race just started (each works out autopilot runs), in milliseconds. */
  async function heaviest(ask) {
    for (let i = 0; i < 10; i++) assert.equal((await ask("/api/teams", { name: `Team ${i + 1}` })).status, 201)
    const started = await ask("/api/host/race", {}, { "x-pin": pin })
    assert.equal(started.status, 200)
    const { race } = await started.json()
    Date.now = () => realNow() + (race.startsAt - realNow()) + 500
    let most = 0
    try {
      for (let i = 0; i < 8; i++) {
        const t0 = process.cpuUsage()
        const res = await ask("/api/race/live")
        const used = process.cpuUsage(t0)
        assert.equal(res.status, 200)
        await res.arrayBuffer()
        most = Math.max(most, (used.user + used.system) / 1000)
      }
    } finally {
      Date.now = realNow
    }
    return most
  }
  const kv = () => {
    const map = new Map()
    return { get: (key) => map.get(key), put: (key, value) => map.set(key, structuredClone(value)), delete: (key) => map.delete(key) }
  }
  const request = (path, body, headers = {}) => new Request(`https://podium.example${path}`, { method: body === undefined ? "GET" : "POST", headers: { ...(body === undefined ? {} : { "content-type": "application/json" }), "cf-connecting-ip": "198.51.100.1", ...headers }, body: body === undefined ? undefined : JSON.stringify(body) })
  /* The best of three fresh games: the first pays for the engine warming up, which a test cannot hold against the game. */
  let cloud = Infinity
  for (let run = 0; run < 3; run++) {
    const game = createCloudGame(kv(), {})
    cloud = Math.min(cloud, await heaviest((path, body, headers) => game.fetch(request(path, body, headers))))
  }
  let laptop = Infinity
  for (let run = 0; run < 3; run++) {
    const data = await mkdtemp(join(tmpdir(), "podium-cpu-"))
    const app = createApp({ dataDir: data, env: {} })
    try {
      await served(app.handle, async (base) => {
        laptop = Math.min(laptop, await heaviest((path, body, headers = {}) => fetch(base + path, { method: body === undefined ? "GET" : "POST", headers: { ...(body === undefined ? {} : { "content-type": "application/json" }), ...headers }, body: body === undefined ? undefined : JSON.stringify(body) })))
      })
    } finally {
      app.close()
      await rm(data, { recursive: true, force: true })
    }
  }
  /* Measured at 3 to 4 ms. The free plan of the cloud host allows 10 ms of CPU a request. */
  assert.ok(cloud < 10, `through the cloud adapter the heaviest request took ${cloud.toFixed(2)} ms of CPU`)
  assert.ok(laptop < 12, `on the laptop's server the heaviest request took ${laptop.toFixed(2)} ms of CPU`)
})
