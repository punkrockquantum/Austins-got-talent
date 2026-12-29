/**
 * The race as the officials run it: the start, the grid, every car's position from its driver's
 * reports or its autopilot run, the driving seats, and the classification. The live race is in
 * memory only and rebuilt from the saved grid and the clock whenever it is missing; nothing runs
 * between requests.
 */
import { randomBytes, createHash } from "node:crypto"
import { buildGrid, timelineFor, carAt, reportProblem, raceOver, classify, startLeadMs, DROP_S } from "../public/js/race/raceday.js"
import { RACE_M as RACE_DISTANCE } from "../public/js/race/physics.js"
import { playOpen } from "../public/js/session.js"
import { send } from "./http.mjs"
import { sameSecret } from "./guard.mjs"
import { RACE_FORMAT, numberOf } from "./state.mjs"

/** A driver's browser reports a few times a second; anything closer together than this is not looked at. */
const REPORT_MIN_GAP_MS = 60
/** How many cars' autopilot runs may be worked out while answering one request (each takes about a millisecond). */
const LINES_PER_REQUEST = 2

export function racing(game) {
  /**
   * The race as it runs: each driver's last accepted report and each car's autopilot run. In memory
   * only, never saved and never part of the polled state: it is rebuilt from the saved grid and the
   * clock whenever it is missing, so a restart (or a cloud host putting the game to sleep)
   * mid-race changes nothing about how the race is classified.
   */
  let live = { race: null, reports: new Map(), lines: new Map() }
  const liveRace = () => {
    if (live.race !== game.state.race) live = { race: game.state.race, reports: new Map(), lines: new Map() }
    return live
  }
  /** Work out up to `budget` of the autopilot runs still missing; true once every car has one. */
  const prepareLines = (budget = LINES_PER_REQUEST) => {
    const { lines } = liveRace()
    for (const g of game.state.race.grid) {
      if (lines.size === game.state.race.grid.length || budget <= 0) break
      if (lines.has(g.id)) continue
      lines.set(g.id, timelineFor(g))
      budget -= 1
    }
    return lines.size === game.state.race.grid.length
  }
  const raceSeconds = (now = Date.now()) => (now - game.state.race.startsAt) / 1000
  /** Every car `t` seconds after lights out, as the officials see it. */
  const carsAt = (t) => {
    const { reports, lines } = liveRace()
    return game.state.race.grid.map((g) => carAt(g, lines.get(g.id) || null, t > 0 ? reports.get(g.id) : undefined, Math.max(0, t)))
  }
  /** What the projector and the drivers read a few times a second: small, and never the saved state. */
  const snapshot = () => {
    const now = Date.now()
    const race = game.state.race
    /* A linked computer does not run the race: it says where it runs. */
    if (game.hostNow()) return { now, on: Boolean(race), done: Boolean(race?.result), elsewhere: game.hostNow() }
    if (!race) return { now, on: false }
    if (race.result) return { now, on: true, done: true, startsAt: race.startsAt }
    const t = raceSeconds(now)
    /* Until a seated driver's first report is due, the car is the driver's: on the grid and off the line. */
    const seated = (c) => c.m === "a" && t <= DROP_S && Boolean(game.state.seats[c.id]) && !liveRace().reports.has(c.id)
    return { now, on: true, done: false, startsAt: race.startsAt, cars: carsAt(t).map((c) => ({ id: c.id, d: Math.round(c.d * 10) / 10, v: Math.round(c.v * 10) / 10, f: c.f, m: seated(c) ? "d" : c.m, ...(c.at === undefined ? {} : { at: c.at }), ...(c.l === undefined ? {} : { l: c.l }), ...(c.x ? { x: 1 } : {}) })) }
  }
  const seatHash = (token) => createHash("sha256").update(String(token ?? "")).digest("hex")
  const holdsSeat = (teamId, token) => Boolean(game.state.seats[teamId]) && typeof token === "string" && token.length <= 64 && sameSecret(seatHash(token), game.state.seats[teamId].hash)

  /**
   * Start the race. Any team that has not entered is entered now with the car it has, so nobody is
   * left out; the grid is the ladder (most seconds found on pole); the lights go out startLeadMs()
   * from now: a grid walk past each team's car, then five red lights. Only this (the grid and the start) is saved until the race is classified.
   */
  function startRace(res, by) {
    if (game.state.race) return send(res, 409, { error: game.state.race.result ? "The race has run. The host can clear it to run it again." : "The race has already started" })
    if (!game.state.teams.length) return send(res, 400, { error: "No teams yet: the race needs at least one team" })
    /* The race can start at any time, with or without a timer: starting it ends play for every table. */
    if (playOpen(game.state)) game.endPlay(by)
    const now = Date.now()
    for (const t of game.state.teams) if (!t.entered) t.entered = { at: now, by: "host" }
    /* Computer cars fill the grid; which ones, and how quick each is, follows from the start time and is saved with the grid. */
    const startsAt = now + startLeadMs(game.state.teams.length)
    game.state.race = { format: RACE_FORMAT, startedBy: by, startsAt, grid: buildGrid(game.state, startsAt), result: null }
    /* Practice is over for everyone: the lobby's "practising" has nothing more to say. */
    for (const seat of Object.values(game.state.seats)) delete seat.practising
    game.state.readout = null
    game.bump()
    return game.sendState(res)
  }

  /**
   * Move the race on from the clock: nothing runs between requests. Once every car has finished,
   * or the first finisher's grace has passed, the race is classified and saved. A car with no
   * driver, or whose driver has gone quiet, is where its autopilot run says it is.
   */
  function raceTick() {
    /* A linked computer does not run the race: the main host classifies it, and the result arrives with its game. */
    if (!game.state.race || game.state.race.result || game.hostNow()) return
    const ready = prepareLines()
    const t = raceSeconds()
    if (!ready || t <= 0) return
    const over = raceOver(carsAt(t), t)
    if (over === null) return
    game.state.race.result = { finishedAt: Math.round(game.state.race.startsAt + over * 1000), classification: classify(game.state.race.grid, carsAt(over)) }
    game.bump()
  }

  /**
   * A driver's browser reports where its car is: { team, token, d, v, ft? }. No PIN: the seat's
   * token is the key. The report is checked against the official clock and what that car could
   * possibly have done; the answer is the live race, so a driver needs no second request.
   */
  function takeReport(req, res, body) {
    const race = game.state.race
    if (!race || race.result) return send(res, 409, { error: "No race is running", ...snapshot() })
    /* Only a team's car has a seat: nobody reports for a computer car. */
    const g = race.grid.find((x) => x.id === body?.team && !x.npc)
    if (!g) return send(res, 404, { error: "That team is not on the grid" })
    if (!holdsSeat(g.id, body?.token)) return send(res, 403, { error: "Another device holds this car's seat" })
    const { reports, lines } = liveRace()
    const now = Date.now()
    const last = reports.get(g.id)
    if (last && (last.ft !== null || now - last.seen < REPORT_MIN_GAP_MS)) return send(res, 200, snapshot())
    if (!lines.has(g.id)) lines.set(g.id, timelineFor(g))
    const t = raceSeconds(now)
    /* Where the car is across the road and whether it has crashed are optional: a page from before they existed still races. */
    const optional = (value) => (value === undefined || value === null ? undefined : typeof value === "boolean" ? Number(value) : numberOf(value))
    const report = { d: numberOf(body?.d), v: numberOf(body?.v), ft: body?.ft === undefined || body?.ft === null ? null : numberOf(body.ft), l: optional(body?.l), x: optional(body?.x) }
    const problem = reportProblem(g, lines.get(g.id), last, report, t)
    if (problem) return send(res, 422, { error: problem, ...snapshot() })
    if (t >= 0) reports.set(g.id, { d: report.d, v: report.v, at: t, ft: report.d >= RACE_DISTANCE ? Math.min(report.ft, t) : null, seen: now, l: report.l === undefined ? undefined : Math.round(report.l * 10) / 10, x: report.x })
    raceTick()
    return send(res, 200, snapshot())
  }

  /**
   * The driving seat: one driver per car. The first device to claim it holds it, with a random
   * token only that browser keeps; the game saves the token's hash. The holder can release it;
   * others watch. A free seat can be taken at any time until the race is classified, so an iPad
   * that arrives late, or replaces one the host has freed, takes over from the autopilot. The
   * holder also says when it is practising, for the lobby on the projector.
   */
  function seat(req, res, t, body) {
    if (game.hostNow()) return game.runElsewhere(res)
    if (game.state.race?.result) return send(res, 409, { error: "The race is over" })
    const seat = game.state.seats[t.id]
    const mine = holdsSeat(t.id, body?.token)
    if (body?.action === "release") {
      if (seat && !mine) return send(res, 403, { error: "Another device holds this car's seat" })
      if (seat) {
        delete game.state.seats[t.id]
        game.bump()
      }
      return send(res, 200, { ok: true, seat: false })
    }
    if (body?.action === "practice") {
      if (!mine) return send(res, 403, { error: "Another device holds this car's seat" })
      const on = body?.on === true && !game.state.race
      if (Boolean(seat.practising) !== on) {
        if (on) seat.practising = true
        else delete seat.practising
        game.bump()
      }
      return send(res, 200, { ok: true, seat: true, token: body.token })
    }
    if (body?.action !== "claim") return send(res, 400, { error: "Claim or release the seat" })
    if (mine) return send(res, 200, { ok: true, seat: true, token: body.token })
    if (seat) return send(res, 409, { error: "Another device is already driving for this team. You can watch from here." })
    if (game.gridActionLimited(req)) return send(res, 429, { error: "Too many seat changes from this device. Try again in a minute." })
    const token = randomBytes(16).toString("hex")
    game.state.seats[t.id] = { hash: seatHash(token), at: Date.now() }
    game.bump()
    return send(res, 200, { ok: true, seat: true, token })
  }

  return { snapshot, holdsSeat, startRace, raceTick, takeReport, seat }
}
