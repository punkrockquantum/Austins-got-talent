/**
 * Every /api/ route, and `handle`, the one function a request goes through (from Node's http server
 * or from a cloud host's adapter). The polls every screen sends are answered first, before anything
 * is read or worked out; anything that is not /api/ is a static file, where there are files to serve.
 */
import { SESSION, BUDGET_LEVELS, budgetFor, upgrade } from "../public/js/catalog.js"
import { lockedDials, isFinished } from "../public/js/model.js"
import { phaseOf } from "../public/js/session.js"
import { send, sendText, readJson } from "./http.mjs"
import { PIN_FAILURE_WINDOW_MS } from "./guard.mjs"
import { STATION_IDS, SYNC_REFS_MAX, numberOf, openClock, blankState, blankSync, plainObject } from "./state.mjs"

export function router(game) {
  /**
   * The state as every screen polls it, serialised once per version: a poll that finds a change
   * costs one string splice, and one that finds none is answered before this is touched.
   */
  let sent = { id: "", version: 0, json: "" }
  const stateText = () => {
    if (sent.id !== game.state.id || sent.version !== game.state.version) sent = { id: game.state.id, version: game.state.version, json: JSON.stringify({ ...game.state, sync: undefined, room: undefined, link: game.linkInfo(), reach: game.reachInfo() }) }
    return `${sent.json.slice(0, -1)},"now":${Date.now()}}`
  }
  const sendState = (res) => sendText(res, 200, stateText())
  Object.assign(game, { stateText, sendState })

  const routes = {
    "GET /api/state": (req, res, { query }) => {
      if (query.get("since") && Number(query.get("since")) === game.state.version && query.get("game") === game.state.id) return send(res, 200, { unchanged: true, id: game.state.id, version: game.state.version, now: Date.now() })
      return sendState(res)
    },
    "POST /api/login": (req, res, { body }) => {
      return game.login(req, res, body)
    },
    /**
     * A team adds itself from a table iPad: a name, one tap, no PIN. It gets the next free colour
     * and shows up in the team list on every other iPad.
     */
    "POST /api/teams": (req, res, { body }) => {
      const checked = game.newTeamProblem(body?.name)
      if (checked.error) return send(res, checked.status, { error: checked.error })
      if (game.teamCreateLimited(req)) return send(res, 429, { error: "Too many new teams from this device. Pick your team from the list, or try again in a few minutes." })
      if (game.queueFull(res)) return
      game.countTeamCreate(req)
      const t = game.createTeam(checked.name)
      game.record({ op: "team", ref: t.id, name: t.name })
      game.bump()
      return send(res, 201, { ok: true, team: t, version: game.state.version })
    },
    /** Rename or remove a team (typos, a team added twice). Not once the race has run: its result names the teams. */
    "POST /api/host/team": (req, res, { body }) => {
      if (game.requireHost(req, res)) return
      const t = game.team(body?.team)
      if (!t) return send(res, 404, { error: "No such team" })
      if (game.state.race) return send(res, 409, { error: "Clear the race before changing the teams" })
      if (body?.action === "rename") {
        const checked = game.checkTeamName(body?.name, t.id)
        if (checked.error) return send(res, checked.status, { error: checked.error })
        /* Ticker lines start with the team's name: they follow the rename. */
        for (const e of game.state.recent) if (e.team === t.id && e.text.startsWith(t.name)) e.text = `${checked.name}${e.text.slice(t.name.length)}`
        t.name = checked.name
      } else if (body?.action === "remove") {
        game.state.teams = game.state.teams.filter((x) => x.id !== t.id)
        game.state.recent = game.state.recent.filter((e) => e.team !== t.id)
        delete game.state.seats[t.id]
        /* Remembered, with every id it was known under: a linked computer that was away cannot bring it back. */
        const refs = Object.keys(game.state.sync.refs).filter((ref) => game.state.sync.refs[ref] === t.id)
        for (const ref of refs) delete game.state.sync.refs[ref]
        game.state.sync.gone = [...game.state.sync.gone, t.id, ...refs].slice(-SYNC_REFS_MAX)
      } else {
        return send(res, 400, { error: "Rename or remove a team" })
      }
      game.bump()
      return sendState(res)
    },
    /** One budget level for everyone. It can change until the first dial is locked, so every board is scored on the same caps. */
    "POST /api/host/budget": (req, res, { body }) => {
      if (game.requireHost(req, res)) return
      const level = body?.budget
      if (!BUDGET_LEVELS.some((b) => b.id === level)) return send(res, 400, { error: `The budget level is ${BUDGET_LEVELS.map((b) => b.name).join(", ")}` })
      if (level !== game.state.settings.budget) {
        if (game.state.race || game.anyLock()) return send(res, 409, { error: `Teams have already locked choices on the ${budgetFor(game.state.settings.budget).name} budget. Restart the experience to change it.` })
        game.state.settings.budget = level
        game.bump()
      }
      return sendState(res)
    },
    /**
     * The optional timer. start (minutes, default 40) runs it from any point before the race, which
     * also reopens play after time is up; pause and resume; add moves the end by whole minutes; reset
     * goes back to open, untimed play.
     */
    "POST /api/host/timer": (req, res, { body }) => {
      if (game.requireHost(req, res)) return
      const action = body?.action
      const now = Date.now()
      const phase = phaseOf(game.state)
      const clock = game.state.clock
      const maxMs = SESSION.maxMinutes * 60_000
      if (game.state.race) return send(res, 409, { error: "The race has run: clear the race to use the timer again" })
      if (action === "start") {
        const minutes = body?.minutes === undefined || body?.minutes === null || body?.minutes === "" ? SESSION.timerMinutes : numberOf(body.minutes)
        if (!Number.isInteger(minutes) || minutes < 1 || minutes > SESSION.maxMinutes) return send(res, 400, { error: `Set the timer to a whole number of minutes from 1 to ${SESSION.maxMinutes}` })
        game.state.clock = { ...openClock(), status: "running", totalMs: minutes * 60_000, endsAt: now + minutes * 60_000 }
      } else if (action === "reset") {
        game.state.clock = openClock()
      } else if (action === "pause") {
        if (phase !== "play") return send(res, 409, { error: "No timer is running" })
        Object.assign(clock, { status: "paused", remainingMs: Math.max(0, clock.endsAt - now), endsAt: null, pausedAt: now })
      } else if (action === "resume") {
        if (phase !== "paused") return send(res, 409, { error: "The timer is not paused" })
        Object.assign(clock, { status: "running", endsAt: now + (clock.remainingMs || 0), remainingMs: null, pausedAt: null })
      } else if (action === "add") {
        const minutes = numberOf(body?.minutes)
        if (!Number.isInteger(minutes) || minutes === 0 || Math.abs(minutes) > SESSION.maxMinutes) return send(res, 400, { error: "Add or remove whole minutes" })
        const ms = minutes * 60_000
        if (phase === "play") {
          clock.endsAt = Math.min(now + maxMs, clock.endsAt + ms)
          clock.totalMs += ms
          if (clock.endsAt <= now) game.endPlay("host")
        } else if (phase === "paused") {
          clock.remainingMs = Math.min(maxMs, clock.remainingMs + ms)
          clock.totalMs += ms
          if (clock.remainingMs <= 0) game.endPlay("host")
        } else if (phase === "ended" && minutes > 0) {
          game.state.clock = { ...openClock(), status: "running", totalMs: clock.totalMs + ms, endsAt: now + ms }
        } else {
          return send(res, 409, { error: phase === "ended" ? "Time is up: add minutes or start the timer to reopen play" : "Start the timer before adding or removing minutes" })
        }
      } else {
        return send(res, 400, { error: "Start, pause, resume, add to or reset the timer" })
      }
      game.bump()
      return sendState(res)
    },
    /** The host console starts the race on the host PIN alone; the projector asks for the race password. */
    "POST /api/host/race": (req, res) => {
      if (game.requireHost(req, res)) return
      return game.startRace(res, "host")
    },
    "POST /api/race/run": (req, res, { body }) => {
      if (!game.racePasswordOk(body?.password)) {
        game.failedPin(req)
        return send(res, 403, { error: "Wrong race password" })
      }
      game.clearPinFailures(req)
      return game.startRace(res, "race screen")
    },
    /** The host frees a car's driving seat (an iPad that died, a driver who left), before the race or during it: the autopilot has the car until another device takes the seat. */
    "POST /api/host/seat": (req, res, { body }) => {
      if (game.requireHost(req, res)) return
      const t = game.team(body?.team)
      if (!t) return send(res, 404, { error: "No such team" })
      if (game.state.race?.result) return send(res, 409, { error: "The race is over" })
      if (game.state.seats[t.id]) {
        delete game.state.seats[t.id]
        game.bump()
      }
      return sendState(res)
    },
    /** The live race, a few times a second: every car's distance and speed, never the saved state. */
    "GET /api/race/live": (req, res) => send(res, 200, game.snapshot()),
    "POST /api/race/report": (req, res, { body }) => game.takeReport(req, res, body),
    "POST /api/host/readout": (req, res) => {
      if (game.requireHost(req, res)) return
      if (!game.state.race) return send(res, 409, { error: "Run the race before the readouts" })
      if (!game.state.race.result) return send(res, 409, { error: "The race is still running" })
      if (!game.state.readout) {
        game.state.readout = { startedAt: Date.now() }
        game.bump()
      }
      return sendState(res)
    },
    /** Clearing the race discards its result, releases the grid (entries and seats) and reopens play, untimed. */
    "POST /api/host/unrace": (req, res) => {
      if (game.requireHost(req, res)) return
      game.state.race = null
      game.state.readout = null
      game.state.seats = {}
      for (const t of game.state.teams) t.entered = null
      game.state.clock = openClock()
      game.bump()
      return sendState(res)
    },
    /**
     * The Solutions Architect rewards a strong design: one upgrade per team per table, and only on
     * a finished table that is in the zone. It adds 1–2% to that table for good. The SA of the
     * table (PIN plus x-station) or the host may add it, until the race starts: a team that has
     * entered can still earn one while it waits on the grid.
     */
    "POST /api/architect/upgrade": (req, res, { body }) => {
      const station = body?.station
      const blocked = game.architectBlocked(req, station)
      if (blocked) return send(res, blocked[0], { error: blocked[1] })
      const t = game.team(body?.team)
      if (!t) return send(res, 404, { error: "No such team" })
      const u = upgrade(station, body?.upgrade)
      const problem = game.upgradeProblem(t, station, u)
      if (problem) return send(res, problem.status, { error: problem.error })
      /* On a linked computer the upgrade also has to reach the main host, which checks the PIN this computer was started with. */
      if (game.hostNow() && game.wire.pinRefused) return send(res, 409, { error: "The main host did not accept this computer's Solutions Architect PIN, so upgrades cannot be added from here. Add it on the main host, or start this computer with the main host's PINs." })
      if (game.queueFull(res)) return
      game.giveUpgrade(t, station, u, body?.by)
      game.record({ op: "upgrade", team: t.id, station, upgrade: u.id, by: t.upgrades[station].by, at: t.upgrades[station].at })
      game.bump()
      return sendState(res)
    },
    "POST /api/sync": (req, res, { body }) => game.syncFrom(req, res, body),
    "POST /api/host/link": (req, res, { body }) => game.setMainHost(req, res, body),
    "POST /api/host/room": (req, res, { body }) => game.setRoomAddress(req, res, body),
    "POST /api/host/reset": (req, res) => {
      if (game.requireHost(req, res)) return
      game.state = { ...blankState(), room: game.state.room, sync: { ...blankSync(), host: game.state.sync.host } }
      game.heard.clear()
      game.forgetLimits()
      game.bump()
      return sendState(res)
    },
  }

  /** On a linked computer the event is run from the main host: these answer with where, and change nothing here. */
  const RUN_ON_MAIN_HOST = new Set(["POST /api/host/team", "POST /api/host/budget", "POST /api/host/timer", "POST /api/host/race", "POST /api/race/run", "POST /api/host/seat", "POST /api/race/report", "POST /api/host/readout", "POST /api/host/unrace", "POST /api/host/reset"])

  const teamRoutes = {
    /**
     * One-shot choices: the first tap on a dial locks it. The server accepts each dial once and
     * refuses anything else with a clear 409: a dial already locked, or a table whose three dials
     * are locked. The third lock finishes the table at once: it scores from that moment and can
     * never change. A mixed batch (some accepted, some refused) answers 207 with the reason per key.
     */
    choices: (req, res, t, body) => {
      const station = body?.station
      if (!STATION_IDS.includes(station)) return send(res, 400, { error: "Unknown table" })
      const reason = game.lockReason(t, station)
      if (reason) return send(res, 409, { error: reason })
      const changes = plainObject(body?.choices)
      const rejected = []
      const reasons = {}
      const refuse = (key, why) => {
        rejected.push(key)
        reasons[key] = why
      }
      let changed = false
      if (game.queueFull(res)) return
      for (const [key, value] of Object.entries(changes).slice(0, 12)) {
        const why = game.dialProblem(t, station, key, value)
        if (why) refuse(key, why)
        else {
          game.setDial(t, station, key, value)
          game.record({ op: "lock", team: t.id, station, key, value, at: t.touched[station] })
          changed = true
        }
      }
      if (changed && isFinished(t, station)) game.finishTable(t, station)
      if (changed) game.bump()
      const payload = { ok: changed, rejected, reasons, locked: lockedDials(t, station), finished: t.finished[station] || null, team: t, version: game.state.version }
      if (rejected.length && !changed) return send(res, 409, { ...payload, error: reasons[rejected[0]] })
      return send(res, rejected.length ? 207 : 200, payload)
    },
    /**
     * Enter the race: the team decides it has done as many tables as it can. This locks its car:
     * from now on the server refuses its choices, and tables it has not finished stay on the
     * standard setup. It needs at least one finished table, and cannot be undone by the team.
     */
    enter: (req, res, t) => {
      if (game.state.race) return send(res, 409, { error: game.lockReason() })
      if (!t.entered) {
        const problem = game.enterProblem(t)
        if (problem) return send(res, problem.status, { error: problem.error })
        if (game.gridActionLimited(req)) return send(res, 429, { error: "Too many race entries from this device. Try again in a minute." })
        if (game.queueFull(res)) return
        t.entered = { at: Date.now(), by: "team" }
        game.record({ op: "enter", team: t.id, at: t.entered.at })
        game.bump()
      }
      return send(res, 200, { ok: true, team: t, version: game.state.version })
    },
    seat: (req, res, t, body) => game.seat(req, res, t, body),
  }

  async function handle(req, res) {
    const url = new URL(req.url, "http://local")
    const query = url.searchParams
    try {
      if (url.pathname.startsWith("/api/")) {
        game.tick()
        game.reachTick()
        const key = `${req.method} ${url.pathname}`
        /* The polls every screen sends: answered first, before anything is read or worked out. */
        if (key === "GET /api/state" || key === "GET /api/race/live") return routes[key](req, res, { query })
        let body = null
        if (req.method === "POST") body = await readJson(req)
        if (game.protectedRoute(key) && game.pinRateLimited(req)) {
          res.setHeader("retry-after", String(Math.ceil(PIN_FAILURE_WINDOW_MS / 1000)))
          return send(res, 429, { error: "Too many failed PIN attempts. Try again in five minutes." })
        }
        if (game.hostNow() && RUN_ON_MAIN_HOST.has(key)) return game.runElsewhere(res)
        if (routes[key]) return routes[key](req, res, { body, query })
        const match = url.pathname.match(/^\/api\/teams\/([a-z0-9]{1,8})\/(choices|enter|seat)$/)
        if (match && req.method === "POST") {
          const t = game.team(match[1])
          if (!t) return send(res, 404, { error: "No such team" })
          return teamRoutes[match[2]](req, res, t, body)
        }
        if (key === "GET /api/health") return send(res, 200, { ok: true, app: "podium", version: game.state.version, teams: game.state.teams.length, phase: phaseOf(game.state), pid: process.pid, ...(game.hostNow() ? { link: game.wire.status, waiting: game.state.sync.queue.length } : {}) })
        return send(res, 404, { error: "Not found" })
      }
      return game.files ? game.files(req, res, url.pathname) : send(res, 404, { error: "Not found" })
    } catch (err) {
      if (err.status) return send(res, err.status, { error: err.message })
      console.error("[podium]", err)
      return send(res, 500, { error: "Server error" })
    }
  }

  return handle
}
