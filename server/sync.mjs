/**
 * Linked games (README, "Linked games"): several computers each run the game and one of them, or
 * the cloud host, is the main host. Both sides are here. The main host's: `syncFrom` takes a linked
 * computer's changes through the same checks as the public routes. The linked computer's: the
 * `link` object (`outbox`, `absorb`, `failed`), driven by the loop in link.mjs, which only
 * `node server.mjs` starts. Nothing here uses the network or a timer.
 */
import { randomUUID } from "node:crypto"
import { TEAM_NAME_MAX, decision, upgrade } from "../public/js/catalog.js"
import { lockedDials, secondsText } from "../public/js/model.js"
import { send, sendText } from "./http.mjs"
import { STATION_IDS, SYNC_BATCH, SYNC_QUEUE_MAX, SYNC_NOTES_MAX, SYNC_REFS_MAX, TEAM_ID, LINKED_TEAM_ID, newTeamRef, cleanTeamName, nameKey, oneLine, cleanOp, cleanMainHost, mainHostFrom, migrateState } from "./state.mjs"

/**
 * `mainHost` makes this a computer that can be linked to a main host: the address from MAIN_HOST or
 * main-host.txt (see mainHostFrom), or "" when neither sets one and Host controls may. Left out (a
 * cloud host), the game can be a main host but never links to one.
 */
export function linking(game, mainHost) {
  const linkable = mainHost !== undefined
  const fixed = !linkable ? null : typeof mainHost === "string" ? mainHostFrom({ env: { MAIN_HOST: mainHost } }) : { host: "", source: "", error: "", ...mainHost }
  /** The main host this computer is linked to, or "": MAIN_HOST, then main-host.txt, then the address saved from Host controls. */
  const hostNow = () => (linkable ? fixed.host || game.state.sync.host : "")
  /** How the link is doing. In memory only: it is found out again after a restart. `session` changes when the address does, so a late answer from the old one is ignored. */
  game.wire = { status: "new", detail: "", version: 0, session: 0, later: "", pinRefused: false }
  /** Set by the link loop (link.mjs): called when there is something new to send. */
  game.onChange = null
  /** On a main host that is someone's laptop: the addresses changes have arrived from, so its own screens can say that it is one. In memory only. */
  const heard = new Set()
  /* The address this computer's link was made through has changed (the file, the variable): the next answer starts the link afresh. */
  if (linkable && hostNow() !== (game.state.sync.via || "")) game.state.sync.full = true
  /** True while changes made here are kept for the main host: linked, and past the first answer (until then everything here is sent). */
  const recording = () => Boolean(hostNow()) && !game.state.sync.full
  const record = (op) => {
    if (!recording()) return
    game.state.sync.queue.push(op)
    game.onChange?.()
  }
  const queueFull = (res) => {
    if (!recording() || game.state.sync.queue.length < SYNC_QUEUE_MAX) return false
    send(res, 503, { error: "Too many changes on this computer are waiting for the main host. Wait for the link to come back, then try again." })
    return true
  }
  /** A team's tables in the order it played them (finished ones first, as they finished): the order the main host must hear them in, since it decides whose caps an overspend comes out of. */
  const playedOrder = (t) => {
    const when = (station) => t.finished[station]?.at ?? Number.MAX_SAFE_INTEGER
    return [...STATION_IDS].sort((a, b) => when(a) - when(b) || (t.touched[a] || 0) - (t.touched[b] || 0) || STATION_IDS.indexOf(a) - STATION_IDS.indexOf(b))
  }
  /** Everything this computer holds, as the changes that would make it: sent at the first answer of a link. */
  const opsFromState = () => game.state.teams.flatMap((t) => [
    { op: "team", ref: t.id, name: t.name },
    ...playedOrder(t).flatMap((station) => lockedDials(t, station).map((key) => ({ op: "lock", team: t.id, station, key, value: t.choices[key], at: t.touched[station] || 0 }))),
    ...STATION_IDS.filter((station) => t.upgrades[station]).map((station) => ({ op: "upgrade", team: t.id, station, upgrade: t.upgrades[station].id, by: t.upgrades[station].by, at: t.upgrades[station].at })),
    ...(t.entered?.by === "team" ? [{ op: "enter", team: t.id, at: t.entered.at }] : []),
  ])
  /** What every screen is told about the link (the indicator, Drive, Host controls): never the queue itself. */
  const linkInfo = () => {
    if (!linkable) return undefined
    const host = hostNow()
    const sync = game.state.sync
    const common = { host, source: fixed.host ? fixed.source : host ? "Host controls" : "", editable: !fixed.host, problem: fixed.error ? `${fixed.source}: ${fixed.error}` : "", game: sync.game }
    if (!host) return { ...common, status: "off", heard: heard.size }
    return { ...common, status: game.wire.status, detail: game.wire.detail, pending: sync.full ? opsFromState().length : sync.queue.length, later: game.wire.later, pinRefused: game.wire.pinRefused, moved: sync.moved, notes: sync.notes }
  }

  const runElsewhere = (res) => send(res, 409, { error: "This computer is linked to a main host: the timer, the teams, the budget, the race and restart are run from there", mainHost: hostNow() })

  /* ---------------------------------------------------------------- the main host's side */

  const rememberRef = (map, from, to) => {
    map[from] = to
    for (const key of Object.keys(map).slice(0, -SYNC_REFS_MAX)) delete map[key]
  }
  /**
   * One change from a linked computer, through the same checks as the public routes; the scores
   * are worked out here, from the choices. Applying a change twice changes nothing, so a batch that
   * is sent again (its answer was lost) is harmless. Returns { ok: true, team? }, { ok: false,
   * error, kind? } for a change that is refused for good, or { later } for one to send again:
   * a limit, not a refusal.
   */
  function applySynced(req, op, done) {
    const refuse = (error, kind) => ({ ok: false, error, ...(kind ? { kind } : {}) })
    if (op.op === "team") {
      const known = game.team(op.ref)
      if (known) return { ok: true, team: known.id }
      if (game.state.sync.gone.includes(op.ref)) return refuse("The host removed this team")
      /* The same name, whatever the capitals, is the same team: the second computer is told the first one's id. */
      const name = cleanTeamName(op.name)
      const same = name && game.state.teams.find((t) => nameKey(t.name) === nameKey(name))
      if (same) {
        if (LINKED_TEAM_ID.test(op.ref)) rememberRef(game.state.sync.refs, op.ref, same.id)
        done.changed = true
        return { ok: true, team: same.id }
      }
      if (!LINKED_TEAM_ID.test(op.ref)) return refuse("That team is not part of this game")
      const checked = game.newTeamProblem(op.name)
      if (checked.error) return refuse(checked.error)
      if (game.teamCreateLimited(req)) return { later: "Too many new teams from one address: the main host takes more in a few minutes" }
      game.countTeamCreate(req)
      game.createTeam(checked.name, op.ref)
      done.changed = true
      return { ok: true, team: op.ref }
    }
    const t = game.team(op.team)
    if (!t) return refuse(game.state.sync.gone.includes(op.team) ? "The host removed this team" : "No such team")
    if (op.op === "lock") {
      if (t.choices[op.key] === op.value) return { ok: true }
      const problem = game.lockDial(t, op.station, op.key, op.value)
      if (problem) return refuse(problem.error)
      done.changed = true
      return { ok: true }
    }
    if (op.op === "enter") {
      if (t.entered) return { ok: true }
      const problem = game.enterProblem(t)
      if (problem) return refuse(problem.error)
      if (game.gridActionLimited(req)) return { later: "Too many race entries from one address: the main host takes more in a minute" }
      t.entered = { at: Date.now(), by: "team" }
      done.changed = true
      return { ok: true }
    }
    /* An upgrade needs the Solutions Architect PIN: the linked computer sends its own with the request. A wrong one counts as one failed attempt per request. */
    if (game.pinRateLimited(req)) return { later: "Too many failed PIN attempts from one address: the main host takes upgrades again in five minutes" }
    if (!game.isArchitect(req)) {
      if (!done.failed) game.failedPin(req)
      done.failed = true
      return refuse("The main host did not accept this computer's Solutions Architect PIN", "pin")
    }
    game.clearPinFailures(req)
    if (t.upgrades[op.station]?.id === op.upgrade) return { ok: true }
    const u = upgrade(op.station, op.upgrade)
    const problem = game.upgradeProblem(t, op.station, u)
    if (problem) return refuse(problem.error)
    game.giveUpgrade(t, op.station, u, op.by)
    done.changed = true
    return { ok: true }
  }

  /**
   * A linked computer sends the changes made on it, { game, ops }, at most SYNC_BATCH at a time.
   * Each goes through the same checks as the public routes and nothing in it is believed: results,
   * seconds and standings are worked out here, from the choices. The answer is this game, whole, so
   * the linked computer can fall in step. `game` must be this game's id: a computer still holding a
   * game from before a restart is told so (`known: false`) and none of its changes is applied.
   */
  function syncFrom(req, res, body) {
    if (hostNow()) return send(res, 409, { error: "This computer is linked to a main host itself, so it cannot be one", linked: true })
    if (!body || typeof body !== "object" || !Array.isArray(body.ops) || body.ops.length > SYNC_BATCH || typeof body.game !== "string" || body.game.length > 64) return send(res, 400, { error: `A sync request is { game, ops }, with ${SYNC_BATCH} changes or fewer` })
    const ops = body.ops.map(cleanOp)
    if (ops.includes(null)) return send(res, 400, { error: "That is not a change this game knows" })
    const known = body.game === game.state.id
    const results = []
    const done = { changed: false, failed: false }
    let later = ""
    if (known) {
      for (const op of ops) {
        const result = applySynced(req, op, done)
        if (result.later) {
          later = result.later
          break
        }
        results.push(result)
      }
    }
    /* The first changes from a new address: this computer's own screens then say it is a main host. */
    if (linkable && done.changed && !heard.has(game.clientIp(req)) && heard.size < 64) heard.add(game.clientIp(req))
    if (done.changed) game.bump()
    return sendText(res, 200, `{"ok":true,"known":${known},"results":${JSON.stringify(results)},"later":${JSON.stringify(later)},"state":${game.stateText()}}`)
  }

  /* ---------------------------------------------------------------- the linked computer's side: taking the main host's answer */

  const addNote = (teamId, name, text) => {
    if (game.state.sync.notes.some((n) => n.team === teamId && n.text === text)) return
    game.state.sync.notes = [{ at: Date.now(), team: teamId, name, text }, ...game.state.sync.notes].slice(0, SYNC_NOTES_MAX)
  }
  /** Say on this computer's screens that the main host did not take a change made here, and why. */
  const noteDropped = (op, error, kind) => {
    const t = op.op === "team" ? null : game.state.teams.find((x) => x.id === op.team)
    const name = op.op === "team" ? cleanTeamName(op.name).slice(0, TEAM_NAME_MAX) : t?.name || ""
    if (op.op === "team") return addNote(op.ref, name, `${name} was not added on the main host. ${error}`)
    /* The team is gone: said once, unless the screen has already been told why (its creation was refused). */
    if (!t) return game.state.sync.notes.some((n) => n.team === op.team) ? undefined : addNote(op.team, name, "The host removed this team on the main host.")
    if (op.op === "lock") {
      const d = decision(op.key)
      const kept = d?.options.find((o) => o.id === t.choices[op.key])
      if (kept && kept.id !== op.value) return addNote(t.id, name, `${d.name}: another computer locked \u201c${kept.name}\u201d first, so that choice stands.`)
      return addNote(t.id, name, `${d?.name || "A choice"} made on this computer was not taken by the main host. ${error}`)
    }
    if (op.op === "enter") return addNote(t.id, name, `Entering the race was not taken by the main host. ${error}`)
    if (kind === "pin") return addNote(t.id, name, "The upgrade was not added: the main host did not accept this computer's Solutions Architect PIN. Add the upgrade on the main host, or start this computer with the main host's PINs.")
    return addNote(t.id, name, `The upgrade was not added on the main host. ${error}`)
  }
  /** A team made here is another computer's team (the same name): browsers and waiting changes follow it to that team's id. */
  const movedTo = (from, to) => {
    rememberRef(game.state.sync.moved, from, to)
    for (const [key, id] of Object.entries(game.state.sync.moved)) if (id === from) game.state.sync.moved[key] = to
  }
  /**
   * Put one waiting change back on top of the main host's game, through the same checks. True when
   * it still stands and is still to be sent; false when the main host already has it, or it no
   * longer applies (then the screen is told why).
   */
  function replay(op) {
    if (op.op === "team") {
      if (game.state.teams.some((t) => t.id === op.ref)) return false
      const name = cleanTeamName(op.name)
      const same = name && game.state.teams.find((t) => nameKey(t.name) === nameKey(name))
      if (same) {
        movedTo(op.ref, same.id)
        return false
      }
      const checked = game.newTeamProblem(op.name)
      if (checked.error) {
        noteDropped(op, checked.error)
        return false
      }
      game.createTeam(checked.name, op.ref)
      return true
    }
    if (game.state.sync.moved[op.team]) op.team = game.state.sync.moved[op.team]
    const t = game.state.teams.find((x) => x.id === op.team)
    if (!t) return false
    if (op.op === "lock") {
      if (t.choices[op.key] === op.value) return false
      const problem = game.lockDial(t, op.station, op.key, op.value, op.at || undefined)
      if (problem) noteDropped(op, problem.error)
      return !problem
    }
    if (op.op === "enter") {
      if (t.entered) return false
      const problem = game.enterProblem(t)
      if (problem) noteDropped(op, problem.error)
      else t.entered = { at: op.at || Date.now(), by: "team" }
      return !problem
    }
    if (t.upgrades[op.station]?.id === op.upgrade) return false
    const u = upgrade(op.station, op.upgrade)
    const problem = game.upgradeProblem(t, op.station, u)
    if (problem) noteDropped(op, problem.error)
    else game.giveUpgrade(t, op.station, u, op.by, op.at || undefined)
    return !problem
  }
  /** Teams made here before this computer was ever linked have numbered ids, which another computer may be using: give each a random one. Browsers then choose their team again. */
  const ownTeamIds = () => {
    const renamed = game.state.teams.filter((t) => !LINKED_TEAM_ID.test(t.id))
    for (const t of renamed) {
      const id = newTeamRef()
      for (const e of game.state.recent) if (e.team === t.id) e.team = id
      t.id = id
    }
    if (renamed.length) game.state.id = randomUUID()
  }
  const linkChanged = (status, detail = "") => {
    if (game.wire.status === status && game.wire.detail === detail) return false
    game.wire = { ...game.wire, status, detail }
    game.bump()
    return true
  }
  const current = (out) => Boolean(out) && out.host === hostNow() && out.session === game.wire.session

  /**
   * The linked computer's side, driven by the loop in link.mjs (or by a test): `outbox()` says what
   * to ask the main host next, `absorb()` takes its answer, `failed()` records that there was none.
   * Nothing here uses the network or a timer.
   */
  const link = !linkable ? null : {
    host: hostNow,
    info: linkInfo,
    set onChange(fn) {
      game.onChange = fn
    },
    /** What to send next: the first question of a link, a batch of waiting changes, or the cheap "anything new?". Null when not linked. */
    outbox() {
      const host = hostNow()
      if (!host) return null
      const base = { host, session: game.wire.session }
      if (game.state.sync.full) return { ...base, first: true }
      if (game.state.sync.queue.length && !game.wire.later) return { ...base, game: game.state.sync.game, ops: game.state.sync.queue.slice(0, SYNC_BATCH) }
      return { ...base, game: game.state.sync.game, since: game.wire.version }
    },
    /** A limit on the main host asked this computer to wait: the loop calls this when the wait is over. */
    retry() {
      if (game.wire.later) game.wire = { ...game.wire, later: "" }
    },
    /**
     * Take the main host's answer to `out`: its whole game (or "nothing new"). This computer's
     * game becomes the main host's, with the changes still waiting here replayed on top. `at` is
     * this computer's clock at the middle of the exchange, so the main host's times can be told in
     * this computer's time. Returns true when the game here changed.
     */
    absorb(out, answer, at = Date.now()) {
      if (!current(out)) return false
      if (!out.ops && !out.first && answer?.unchanged === true) return linkChanged("ok")
      const main = out.ops ? answer?.state : answer
      if (!main || typeof main !== "object" || typeof main.id !== "string" || !Number.isInteger(main.version) || (out.ops && answer.ok !== true)) return this.failed(out, "wrong", "notpodium")
      if (main.id === game.state.id) return this.failed(out, "wrong", "self")
      if (main.link?.host) return this.failed(out, "wrong", "linked")
      let theirs
      try {
        theirs = migrateState(main)
      } catch {
        return this.failed(out, "wrong", "notpodium")
      }
      const sync = game.state.sync
      /* What this computer had scored each finished table at, to say so if the main host's figures change it. */
      const scored = new Map(game.state.teams.flatMap((t) => Object.entries(t.finished).map(([station, f]) => [`${t.id}|${station}`, f.seconds])))
      /* The same game: the one this computer was in step with, or a computer that held that game and is now the main host. */
      const same = sync.game === null || main.id === sync.game || (typeof main.link?.game === "string" && main.link.game === sync.game)
      let queue = sync.queue
      if (!same) queue = []
      else if (out.first) {
        if (sync.game === null) ownTeamIds()
        queue = opsFromState()
      }
      /* The main host's game, with its times told in this computer's time. */
      const delta = Number.isFinite(main.now) ? at - main.now : 0
      const shift = (value) => (Number.isFinite(value) ? Math.round(value + delta) : value)
      const race = theirs.race && { ...theirs.race, startsAt: shift(theirs.race.startsAt), result: theirs.race.result && { ...theirs.race.result, finishedAt: shift(theirs.race.result.finishedAt) } }
      game.state = {
        ...game.state,
        id: same ? game.state.id : randomUUID(),
        settings: theirs.settings,
        clock: { ...theirs.clock, endsAt: shift(theirs.clock.endsAt), endedAt: shift(theirs.clock.endedAt), pausedAt: shift(theirs.clock.pausedAt) },
        readout: theirs.readout && { startedAt: shift(theirs.readout.startedAt) },
        teams: theirs.teams,
        race,
        recent: theirs.recent,
        seats: theirs.seats,
        sync: { ...sync, game: main.id, full: false, via: out.host, ...(same ? {} : { moved: {}, notes: [] }) },
      }
      /* The answers to the changes just sent: a refusal is told to the screen; a team that was merged into another is followed. */
      if (same && out.ops) {
        const results = (Array.isArray(answer.results) ? answer.results : []).slice(0, out.ops.length)
        results.forEach((result, i) => {
          const op = queue[i]
          if (op !== out.ops[i]) return
          if (result?.ok && op.op === "team" && TEAM_ID.test(String(result.team)) && result.team !== op.ref) movedTo(op.ref, result.team)
          if (result?.ok === false) noteDropped(op, oneLine(result.error, 200), result.kind)
          if (result?.ok === false && result.kind === "pin") game.wire = { ...game.wire, pinRefused: true }
        })
        if (queue.slice(0, results.length).every((op, i) => op === out.ops[i])) queue = queue.slice(results.length)
      }
      game.state.sync.queue = queue.filter(replay)
      /* A table finished here against caps that an overspend on another computer had already reduced: the main host's figures stand, and the screen says why the result changed. */
      for (const t of game.state.teams) {
        for (const [station, f] of Object.entries(t.finished)) {
          const before = scored.get(`${t.id}|${station}`)
          if (before === undefined || before === f.seconds) continue
          const from = game.resultOf(t, station).cut.from
          if (from.length) addNote(t.id, t.name, `${game.stationOf(station).name} was scored again with the main host's figures: ${t.name}'s caps there had been reduced after the overspend at ${from.map((x) => game.stationOf(x.station).name).join(" and ")}. It now counts ${secondsText(f.seconds)} per lap.`)
        }
      }
      game.wire = { ...game.wire, status: "ok", detail: "", version: main.version, later: out.ops ? oneLine(answer.later, 200) : game.wire.later }
      game.bump()
      return true
    },
    /** The main host did not answer, or not as a main host: "down" (not reachable), "cert" (its certificate is not trusted here) or "wrong" (the address is not a Podium main host). */
    failed(out, status, detail = "") {
      if (!current(out)) return false
      return linkChanged(status, oneLine(detail, 80))
    },
  }

  /**
   * Link this computer to a main host, or unlink it ({ host: "" }): the address typed into Host
   * controls, saved with the game. Only where MAIN_HOST and main-host.txt set none, and never on
   * a cloud host. From the next answer on, the game here is the main host's.
   */
  function setMainHost(req, res, body) {
    if (game.requireHost(req, res)) return
    if (!linkable) return send(res, 409, { error: "A hosted game is a main host: it cannot be linked to another" })
    if (fixed.host) return send(res, 409, { error: `The main host is set by ${fixed.source} on this computer: change it there` })
    const cleaned = cleanMainHost(typeof body?.host === "string" ? body.host : "")
    if (cleaned.error) return send(res, 400, { error: cleaned.error })
    if (cleaned.host !== game.state.sync.host) {
      game.state.sync = { ...game.state.sync, host: cleaned.host, full: true, queue: [] }
      game.wire = { status: "new", detail: "", version: 0, session: game.wire.session + 1, later: "", pinRefused: false }
      game.bump()
      game.onChange?.()
    }
    return game.sendState(res)
  }

  return { linkable, heard, link, hostNow, record, queueFull, linkInfo, runElsewhere, syncFrom, setMainHost }
}
