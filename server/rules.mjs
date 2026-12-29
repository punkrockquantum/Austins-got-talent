/**
 * The rules of the game at the tables, whoever asks (a browser here, or a linked computer through
 * /api/sync): adding a team, locking a dial, finishing a table and what it scores, upgrades,
 * entering the race, and when play is closed. Nothing here answers a request: each check returns
 * null, or why not.
 */
import { STATIONS, MAX_TEAMS, TEAM_NAME_MAX, RECENT_MAX, validChoice, decision } from "../public/js/catalog.js"
import { tableResult, isFinished, finishedStations, secondsText } from "../public/js/model.js"
import { phaseOf } from "../public/js/session.js"
import { blankTeam, freeColor, cleanTeamName, nameKey, newTeamRef, oneLine, finishRecord, finishTime } from "./state.mjs"

export function rules(game) {
  const stationOf = (id) => STATIONS.find((s) => s.id === id)
  /** A team by its id, or by an id it was known under before it turned out to be another computer's team. */
  const team = (id) => game.state.teams.find((t) => t.id === id) || game.state.teams.find((t) => t.id === (game.state.sync.moved[id] || game.state.sync.refs[id]))

  /** A usable team name from a request (`{ name }`), or why not (`{ status, error }`). `exceptId` is the team being renamed. */
  const checkTeamName = (value, exceptId) => {
    const name = cleanTeamName(value)
    if (!name) return { status: 400, error: "Type a team name first" }
    if (name.length > TEAM_NAME_MAX) return { status: 400, error: `Team names are ${TEAM_NAME_MAX} characters or fewer` }
    const taken = game.state.teams.find((t) => t.id !== exceptId && nameKey(t.name) === nameKey(name))
    if (taken) return { status: 409, error: `There is already a team called \u201c${taken.name}\u201d. Pick it from the list, or choose another name.` }
    return { name }
  }

  /** True once any team has locked a dial: from then on the budget level is fixed, so every board is scored on the same caps. */
  const anyLock = () => game.state.teams.some((t) => Object.keys(t.choices).length)

  /** One line for the projector's ticker, newest first, capped. */
  const note = (t, station, kind, text) => {
    game.state.recent = [{ at: Date.now(), team: t.id, station, kind, text }, ...game.state.recent].slice(0, RECENT_MAX)
  }
  /** One team's result at one table, on the caps its own overspending has left it. */
  const resultOf = (t, station) => tableResult(t, station, game.state.settings.budget, game.state.settings.stations)
  /** "over the CapEx cap" or "breaks FIA 5.2": why a finished board is not allowed. */
  const breachWords = (board) => {
    const b = board.breaches[0]
    return b.kind === "fia" ? `breaks FIA ${b.rule}` : `${b.title.charAt(0).toLowerCase()}${b.title.slice(1)}`
  }

  /* ---------------------------------------------------------------- one set of checks, whoever asks: a browser here, or a linked computer through /api/sync */

  /** Whether a team called `value` may be added now: { name } (cleaned), or { status, error }. */
  const newTeamProblem = (value) => {
    const closed = lockReason()
    if (closed) return { status: 409, error: closed }
    const checked = checkTeamName(value)
    if (checked.error) return checked
    if (game.state.teams.length >= MAX_TEAMS) return { status: 409, error: `All ${MAX_TEAMS} team places are taken. Pick your team from the list, or ask the host to remove one.` }
    return checked
  }
  /**
   * Add the team. On a computer that can be linked its id is random, so it is the same team on
   * every computer it reaches; on a cloud host it is the next number. `id` is given for a team
   * that was made on a linked computer.
   */
  const createTeam = (name, id) => {
    if (!id) {
      if (!game.linkable) game.state.teamSeq += 1
      id = game.linkable ? newTeamRef() : `t${game.state.teamSeq}`
    }
    const t = blankTeam(id, name, freeColor(game.state.teams))
    game.state.teams.push(t)
    return t
  }
  /** Why this dial cannot be locked to this setting, or null. */
  const dialProblem = (t, station, key, value) => {
    const d = decision(key)
    if (!d || d.station !== station || !validChoice(key, value)) return "That is not a setting on this table"
    if (isFinished(t, station)) return "This table is finished: its three choices are final"
    if (t.choices[key] !== undefined) return "That choice is locked: a locked choice is final"
    return null
  }
  const setDial = (t, station, key, value, at = Date.now()) => {
    t.choices[key] = value
    t.touched[station] = at
  }
  /** Lock one dial through every check (the phase, the table, the dial), finishing the table on its third. Returns null, or { status, error }. */
  const lockDial = (t, station, key, value, at = Date.now()) => {
    const reason = lockReason(t, station)
    if (reason) return { status: 409, error: reason }
    const why = dialProblem(t, station, key, value)
    if (why) return { status: 409, error: why }
    setDial(t, station, key, value, at)
    if (isFinished(t, station)) finishTable(t, station, at)
    return null
  }
  /** Why this team cannot enter the race now, or null. */
  const enterProblem = (t) => {
    if (game.state.race) return { status: 409, error: lockReason() }
    if (!finishedStations(t, game.state.settings.stations).length) return { status: 409, error: "Finish at least one table before entering the race" }
    return null
  }
  /** Why this team cannot be given upgrade `u` at this table, or null: finished, in the zone, once, and before the race. */
  const upgradeProblem = (t, station, u) => {
    if (!u) return { status: 400, error: "Pick one of this table's upgrades" }
    if (game.state.race) return { status: 409, error: "The race has started: upgrades are closed" }
    if (!isFinished(t, station)) return { status: 409, error: "This team has not finished this table" }
    const board = resultOf(t, station).board
    if (!board.inZone) return { status: 409, error: `This table is not in the zone (${board.allowed ? "off target" : breachWords(board)}), so it cannot be upgraded` }
    if (t.upgrades[station]) return { status: 409, error: "This team already has its upgrade at this table" }
    return null
  }
  const giveUpgrade = (t, station, u, by, at = Date.now()) => {
    t.upgrades[station] = { id: u.id, gain: u.gain, at, by: oneLine(by, 40) || stationOf(station).architect }
    note(t, station, "upgrade", `${t.name} earned an upgrade at ${stationOf(station).name}`)
  }

  function endPlay(by) {
    Object.assign(game.state.clock, { status: "ended", endsAt: null, remainingMs: 0, endedAt: Date.now(), endedBy: by })
  }

  /** The table's third choice has just locked: it is finished, it scores, and the projector's ticker says so. */
  function finishTable(t, station, at = Date.now()) {
    t.finished[station] = { at: finishTime(t, at) }
    const result = resultOf(t, station)
    t.finished[station] = finishRecord(result, t.finished[station].at)
    const name = stationOf(station).name
    if (result.blown) note(t, station, "budget", `${t.name} blew the budget at ${name}: ${secondsText(-result.blown.penalty).slice(1)} time penalty${Object.keys(result.blown.clawed).length ? ", and less to spend at its other tables" : ""}`)
    else if (result.board.allowed) note(t, station, "found", `${t.name} found ${result.board.seconds.toFixed(2)} s at ${name}`)
    else note(t, station, "blocked", `${t.name}: not allowed at ${name}, ${breachWords(result.board)}`)
  }

  /**
   * Expire a running timer from the clock, whenever a request arrives: nothing runs in the
   * background, so a restart, a sleeping laptop or an idle cloud host all keep time the same way.
   * Untimed play never expires.
   */
  function tick() {
    if (game.state.clock.status === "running" && Date.now() >= game.state.clock.endsAt) {
      endPlay("time")
      game.bump()
    }
    game.raceTick()
  }

  /** Why a team cannot join or change this table right now, or null. Play is open unless time is up or the race has started. */
  function lockReason(t, station) {
    if (game.state.race) return game.state.race.result ? "The race has run: decisions are locked" : "The race has started: decisions are locked"
    if (t?.entered) return "Your car is on the grid: it is locked"
    if (phaseOf(game.state) === "ended") return "Time is up: this table is locked"
    if (station && !game.state.settings.stations.includes(station)) return "That table is not in play"
    return null
  }

  return { stationOf, team, checkTeamName, anyLock, note, resultOf, newTeamProblem, createTeam, dialProblem, setDial, lockDial, enterProblem, upgradeProblem, giveUpgrade, endPlay, finishTable, tick, lockReason }
}
