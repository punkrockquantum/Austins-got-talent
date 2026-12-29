/**
 * The saved game: what a new one holds, how a saved one (from this version or an older one) is
 * brought up to today's shape, and how free text from a request is cleaned before it is kept.
 * Nothing in a save is believed: every field is checked, and results are worked out again from the
 * choices. Nothing here reads a disk: `loadState` is handed the store.
 */
import { randomUUID, randomBytes } from "node:crypto"
import { STATIONS, TEAM_COLORS, BUDGET_LEVELS, DEFAULT_BUDGET, MAX_TEAMS, TEAM_NAME_MAX, RECENT_MAX, validChoice, currentOption, upgrade } from "../public/js/catalog.js"
import { tableResult, isFinished } from "../public/js/model.js"
import { GRID_SIZE, COMPUTER_MIN } from "../public/js/race/raceday.js"

export const STATION_IDS = STATIONS.map((s) => s.id)

/** Linked games: the most changes one sync request may carry, and the most a linked computer keeps waiting. */
export const SYNC_BATCH = 40
export const SYNC_QUEUE_MAX = 400
export const SYNC_NOTES_MAX = 12
export const SYNC_REFS_MAX = 100
const MAIN_HOST_MAX = 200

/** A short single line of free text from a request: no control characters, trimmed, capped. */
export const oneLine = (value, max) => String(value ?? "").replace(/[\u0000-\u001f\u007f]+/g, " ").trim().slice(0, max)

/** A team name as typed: control and invisible characters out, runs of spaces collapsed, trimmed. Not a string: empty. */
export const cleanTeamName = (value) => (typeof value === "string" ? value.normalize("NFC").replace(/[\u0000-\u001f\u007f-\u009f\u200b-\u200f\u202a-\u202e\u2060-\u2069\ufeff]+/g, " ").replace(/\s+/g, " ").trim() : "")
/** Two names are the same team name when they match ignoring case. */
export const nameKey = (name) => name.normalize("NFKC").toLowerCase()

/** A team id as the routes accept it, and the id a team gets when it is made on a computer that can be linked: random, so it is the same team everywhere. */
export const TEAM_ID = /^[a-z0-9]{1,8}$/
export const LINKED_TEAM_ID = /^x[a-z0-9]{7}$/
export const newTeamRef = () => `x${[...randomBytes(7)].map((byte) => (byte % 36).toString(36)).join("")}`

/**
 * The address of a main host, as typed: an http or https address with no user name or password in
 * it. Only its origin is kept, so nothing but that host's /api/ paths is ever asked for.
 * Returns { host } ("" for none) or { error }.
 */
export function cleanMainHost(value) {
  const text = String(value ?? "").trim()
  if (!text) return { host: "" }
  if (text.length > MAIN_HOST_MAX) return { error: `A main host address is ${MAIN_HOST_MAX} characters or fewer` }
  let url
  try {
    url = new URL(text)
  } catch {
    return { error: "Type the main host's whole address, starting with https:// (or http:// for a laptop on the room network)" }
  }
  if (url.protocol !== "https:" && url.protocol !== "http:") return { error: "A main host address starts with https:// or http://" }
  if (url.username || url.password) return { error: "A main host address has no user name or password in it" }
  if (!url.hostname) return { error: "That address has no host name" }
  return { host: url.origin }
}

/**
 * Where this computer's main host comes from, in order: the MAIN_HOST environment variable, then
 * the first line of main-host.txt that is not a comment (`file` is that file's text). The Host
 * controls field is the third source: it is saved with the game, and read in createApp.
 * Returns { host, source, error }: host "" when neither names one.
 */
export function mainHostFrom({ env = process.env, file = "" } = {}) {
  const fromEnv = String(env.MAIN_HOST || "").trim()
  const fromFile = String(file || "").split(/\r?\n/).map((line) => line.trim()).find((line) => line && !line.startsWith("#")) || ""
  const source = fromEnv ? "MAIN_HOST" : fromFile ? "main-host.txt" : ""
  const cleaned = cleanMainHost(fromEnv || fromFile)
  return { host: cleaned.host || "", source, error: cleaned.error || "" }
}

/** A number from a request body: a JSON number or a numeric string, nothing else. */
export const numberOf = (value) => (typeof value === "number" ? value : typeof value === "string" && value.trim() ? Number(value) : NaN)

const budgetOf = (value) => (BUDGET_LEVELS.some((b) => b.id === value) ? value : DEFAULT_BUDGET)

/** The timer when nothing is running: play is open and nothing expires. */
export const openClock = () => ({ status: "open", totalMs: 0, endsAt: null, remainingMs: null, endedAt: null, endedBy: null, pausedAt: null })

/**
 * What linked games remember, saved with the game and never sent to a browser as it is.
 * On a linked computer: `host` (the main host typed into Host controls), `via` (the address the
 * link was last made through), `game` (the main host's game this computer's data belongs to; null
 * until it has reached one), `full` (true until the
 * first answer of a link: everything here is then sent), `queue` (changes the main host has not
 * confirmed), `moved` (a team made here that turned out to be another computer's team: old id →
 * its id) and `notes` (changes the main host did not take, for the screen).
 * On a main host: `refs` (the same, for teams merged by name) and `gone` (ids of removed teams,
 * so a computer that was away cannot bring one back).
 */
export const blankSync = () => ({ host: "", via: "", game: null, full: true, queue: [], moved: {}, notes: [], refs: {}, gone: [] })

/** The kinds of change a linked computer sends: each is written once and never changes. */
const SYNC_OPS = ["team", "lock", "enter", "upgrade"]
const shortText = (value, max) => (typeof value === "string" && value.length <= max ? value : null)
/** One change from a sync request or a saved queue, in a known shape and bounded, or null. Whether it is allowed is decided when it is applied. */
export function cleanOp(raw) {
  if (!raw || typeof raw !== "object" || !SYNC_OPS.includes(raw.op)) return null
  const at = Number.isFinite(raw.at) && raw.at > 0 ? raw.at : 0
  const isId = (value) => typeof value === "string" && TEAM_ID.test(value)
  if (raw.op === "team") return isId(raw.ref) && shortText(raw.name, 200) !== null ? { op: "team", ref: raw.ref, name: raw.name } : null
  if (!isId(raw.team)) return null
  if (raw.op === "enter") return { op: "enter", team: raw.team, at }
  if (!STATION_IDS.includes(raw.station)) return null
  if (raw.op === "lock") return shortText(raw.key, 24) && shortText(raw.value, 24) ? { op: "lock", team: raw.team, station: raw.station, key: raw.key, value: currentOption(raw.key, raw.value), at } : null
  return shortText(raw.upgrade, 24) ? { op: "upgrade", team: raw.team, station: raw.station, upgrade: raw.upgrade, by: oneLine(raw.by, 40), at } : null
}

/** Saved link bookkeeping, checked field by field: a damaged or hand-edited save can never put anything else there. */
function migrateSync(saved) {
  const from = plainObject(saved)
  const isId = (value) => typeof value === "string" && TEAM_ID.test(value)
  const ids = (map) => Object.fromEntries(Object.entries(plainObject(map)).filter(([a, b]) => isId(a) && isId(b)).slice(-SYNC_REFS_MAX))
  return {
    host: cleanMainHost(from.host).host || "",
    via: cleanMainHost(from.via).host || "",
    game: typeof from.game === "string" && from.game && from.game.length <= 64 ? from.game : null,
    full: from.full !== false,
    queue: (Array.isArray(from.queue) ? from.queue : []).map(cleanOp).filter(Boolean).slice(0, SYNC_QUEUE_MAX),
    moved: ids(from.moved),
    notes: (Array.isArray(from.notes) ? from.notes : []).filter((n) => n && Number.isFinite(n.at) && typeof n.text === "string").map((n) => ({ at: n.at, team: isId(n.team) ? n.team : "", name: oneLine(n.name, TEAM_NAME_MAX), text: oneLine(n.text, 240) })).slice(0, SYNC_NOTES_MAX),
    refs: ids(from.refs),
    gone: (Array.isArray(from.gone) ? from.gone : []).filter(isId).slice(-SYNC_REFS_MAX),
  }
}

/** A new game: no teams, the Standard budget, every table in play, no timer. Open for play at once. */
export function blankState() {
  return {
    id: randomUUID(),
    version: 1,
    settings: { budget: DEFAULT_BUDGET, stations: [...STATION_IDS] },
    clock: openClock(),
    readout: null,
    teams: [],
    /* The last team number handed out: ids are never reused, so an iPad can never mistake a new team for a removed one. */
    teamSeq: 0,
    race: null,
    /* The latest results, newest first, for the projector's ticker. */
    recent: [],
    /* Who holds each car's driving seat: team id → { hash, at }. The seat's token itself is only ever in the driver's browser. */
    seats: {},
    /* The address the organiser set for the room's iPads ("" for none): this computer's own, never sent on to a linked one. */
    room: { address: "" },
    sync: blankSync(),
  }
}

/**
 * The shape of a saved race. Format 4 has computer cars on the grid and ranks the teams among
 * themselves; a format 3 race (teams only) is brought up to it on load. A save holding any other
 * shape has its race cleared on load.
 */
export const RACE_FORMAT = 4
const RACE_FORMAT_TEAMS_ONLY = 3
const TEAM_KEYS = ["choices", "touched", "finished", "upgrades"]
/** A computer car's id on the grid (a team's is t1, t2, …), a colour, and the most cars a saved grid may hold. */
const COMPUTER_ID = /^n\d{1,2}$/
const HEX_COLOR = /^#[0-9a-f]{6}$/i
const MAX_GRID = Math.max(GRID_SIZE, MAX_TEAMS + COMPUTER_MIN)

/** `entered` is null until the team enters the race (or the host's start enters it): { at, by }. */
export const blankTeam = (id, name, color) => ({ id, name, color, ...Object.fromEntries(TEAM_KEYS.map((key) => [key, {}])), entered: null })
/** The first of the ten colours no team is using (in order, so the first ten teams get them in order). */
export const freeColor = (teams) => TEAM_COLORS.find((c) => !teams.some((t) => t.color === c)) || TEAM_COLORS[teams.length % TEAM_COLORS.length]
export const plainObject = (value) => (value && typeof value === "object" && !Array.isArray(value) ? value : {})

/**
 * What the game records when a table's third choice locks: when, and the result as it stood. The
 * time is what matters: the order a team's tables finished in decides whose caps an overspend
 * comes out of (model.js, budgetLedger), and everything else is worked out again from the choices.
 */
export const finishRecord = (result, at) => ({ at, fit: result.fit, seconds: result.seconds, status: result.state, inZone: result.inZone, ...(result.blown ? { penalty: result.blown.penalty } : {}) })
/** A table finishes after every table the team finished before it, whatever a clock says: the order is never a tie and never runs backwards. */
export const finishTime = (team, at) => Math.max(at, ...Object.values(team.finished).map((f) => (Number.isFinite(f?.at) ? f.at + 1 : 0)))

/**
 * Bring a saved team up to today's game: a table whose three dials hold a choice is finished,
 * whatever an older game said about its review. Only the team's identity, choices, finish times
 * and upgrades are kept: queues, pitches, reviews, attempts, "last time" ghosts and read-brief
 * flags from older saves are dropped.
 */
function migrateTeam(saved, budget, stations = STATION_IDS) {
  const entered = plainObject(saved.entered)
  const team = { id: saved.id, name: saved.name, color: saved.color, ...Object.fromEntries(TEAM_KEYS.map((key) => [key, { ...plainObject(saved[key]) }])), entered: Number.isFinite(entered.at) ? { at: entered.at, by: entered.by === "host" ? "host" : "team" } : null }
  /* An old lock-in filled unchosen dials with the standard setup: those count as locked too. */
  for (const plan of Object.values(plainObject(saved.plans))) for (const [key, value] of Object.entries(plainObject(plan?.choices))) if (team.choices[key] === undefined) team.choices[key] = value
  for (const [key, value] of Object.entries(team.choices)) {
    team.choices[key] = currentOption(key, value)
    if (!validChoice(key, team.choices[key])) delete team.choices[key]
  }
  const now = Date.now()
  const time = (value) => (Number.isFinite(value) && value > 0 ? value : null)
  for (const key of ["touched", "finished", "upgrades"]) for (const id of Object.keys(team[key])) if (!STATION_IDS.includes(id)) delete team[key][id]
  for (const station of STATION_IDS) {
    if (time(team.touched[station]) === null) delete team.touched[station]
    if (!isFinished(team, station)) {
      delete team.finished[station]
      delete team.upgrades[station]
      continue
    }
    team.finished[station] = { at: time(team.finished[station]?.at) ?? time(plainObject(saved.submitted)[station]) ?? team.touched[station] ?? now }
  }
  /* Every finish time is known: now each finished table's result, with what the tables before it took off its caps. */
  for (const station of Object.keys(team.finished)) {
    const result = tableResult({ ...team, upgrades: {} }, station, budget, stations)
    team.finished[station] = finishRecord(result, team.finished[station].at)
    const u = upgrade(station, team.upgrades[station]?.id)
    if (u && result.inZone) team.upgrades[station] = { id: u.id, gain: u.gain, at: time(team.upgrades[station].at) ?? now, by: oneLine(team.upgrades[station].by, 40) || "Solutions Architect" }
    else delete team.upgrades[station]
  }
  return team
}

/**
 * Bring a saved clock up to the optional timer. The old lobby and brief phases (and anything
 * unreadable) become open, untimed play; a running or paused timer carries on; a game whose time
 * was up, or whose race has run, stays ended.
 */
function migrateClock(saved, raced) {
  const c = saved && typeof saved === "object" ? saved : {}
  const totalMs = Number.isFinite(c.totalMs) && c.totalMs > 0 ? c.totalMs : 0
  if (raced || c.status === "ended") return { ...openClock(), status: "ended", totalMs, remainingMs: 0, endedAt: Number.isFinite(c.endedAt) ? c.endedAt : Date.now(), endedBy: oneLine(c.endedBy, 24) || "time" }
  if (c.status === "running" && Number.isFinite(c.endsAt)) return { ...openClock(), status: "running", totalMs, endsAt: c.endsAt }
  if (c.status === "paused" && Number.isFinite(c.remainingMs)) return { ...openClock(), status: "paused", totalMs, remainingMs: Math.max(0, c.remainingMs), pausedAt: Number.isFinite(c.pausedAt) ? c.pausedAt : null }
  return openClock()
}

/** Saved teams keep their id, name and colour; anything missing or repeated is filled in. Returns the last team number in use. */
function migrateTeamIdentity(teams, seq) {
  const seen = new Set()
  let last = Math.max(Number.isInteger(seq) && seq > 0 ? seq : 0, ...teams.map((t) => Number(/^t(\d{1,7})$/.exec(String(t.id))?.[1]) || 0))
  teams.forEach((team, i) => {
    if (typeof team.id !== "string" || !TEAM_ID.test(team.id) || seen.has(team.id)) team.id = `t${++last}`
    seen.add(team.id)
    team.name = cleanTeamName(team.name).slice(0, TEAM_NAME_MAX) || `Team ${i + 1}`
    if (typeof team.color !== "string" || !/^#[0-9a-f]{3,8}$/i.test(team.color)) team.color = TEAM_COLORS[i % TEAM_COLORS.length]
  })
  return last
}

/** The saved ticker: only well-formed entries about teams still in the game, newest first, capped. */
function migrateRecent(saved, teams) {
  if (!Array.isArray(saved)) return []
  return saved
    .filter((e) => e && Number.isFinite(e.at) && teams.some((t) => t.id === e.team) && STATION_IDS.includes(e.station) && typeof e.kind === "string" && typeof e.text === "string")
    .map((e) => ({ at: e.at, team: e.team, station: e.station, kind: oneLine(e.kind, 16), text: oneLine(e.text, 160) }))
    .slice(0, RECENT_MAX)
}

/** A saved race in today's format: a grid of cars, a start time and, once it is over, a classification. Anything else is not kept. */
function migrateRace(saved, teams) {
  if (!saved || typeof saved !== "object" || ![RACE_FORMAT, RACE_FORMAT_TEAMS_ONLY].includes(saved.format) || !Number.isFinite(saved.startsAt) || !Array.isArray(saved.grid) || !saved.grid.length || saved.grid.length > MAX_GRID) return null
  const computer = (g) => saved.format === RACE_FORMAT && g.npc === true && COMPUTER_ID.test(String(g.id)) && typeof g.name === "string" && g.name.length <= 40 && Number.isInteger(g.number) && typeof g.color === "string" && HEX_COLOR.test(g.color) && Number.isFinite(g.share) && Number.isFinite(g.bias)
  if (!saved.grid.every((g) => g && (g.npc ? computer(g) : teams.some((t) => t.id === g.id)) && Number.isInteger(g.slot) && plainObject(g.car) === g.car && Number.isFinite(g.hold))) return null
  if (new Set(saved.grid.map((g) => g.id)).size !== saved.grid.length || !saved.grid.some((g) => !g.npc)) return null
  const result = saved.result && Array.isArray(saved.result.classification) && Number.isFinite(saved.result.finishedAt) ? saved.result : null
  /* A race run before there were computer cars: every row is a team's, in the order they finished. */
  const rows = (list) => (saved.format === RACE_FORMAT ? list : list.map((row) => ({ ...row, teamPosition: row.position, beat: 0, npcs: 0 })))
  return { format: RACE_FORMAT, startedBy: oneLine(saved.startedBy, 24) || "host", startsAt: saved.startsAt, grid: saved.grid, result: result && { ...result, classification: rows(result.classification) } }
}

/** Saved seats: only for teams still in the game, and only the hash of the seat's token (and whether its driver is practising). */
function migrateSeats(saved, teams) {
  return Object.fromEntries(Object.entries(plainObject(saved)).filter(([id, seat]) => teams.some((t) => t.id === id) && /^[0-9a-f]{64}$/.test(String(seat?.hash)) && Number.isFinite(seat?.at)).map(([id, seat]) => [id, { hash: seat.hash, at: seat.at, ...(seat.practising === true ? { practising: true } : {}) }]))
}

/**
 * A saved game brought up to today's shape. Only the game's own keys are kept: a stray key in the
 * save (say `pins`) never reaches the state or the clients. A race saved by an older version cannot
 * be shown by this one, so it is cleared exactly as "Clear the race" would: play reopens, untimed,
 * with every team and choice kept.
 */
export function migrateState(saved) {
  if (!saved || typeof saved !== "object" || !Array.isArray(saved.teams)) throw new Error("not a Podium state file")
  const base = blankState()
  const stations = (Array.isArray(saved.settings?.stations) ? saved.settings.stations : []).filter((id) => STATION_IDS.includes(id))
  const budget = budgetOf(saved.settings?.budget)
  const teams = saved.teams.filter((team) => team && typeof team === "object").map((team) => ({ ...team }))
  const teamSeq = migrateTeamIdentity(teams, saved.teamSeq)
  const race = migrateRace(saved.race, teams)
  const staleRace = Boolean(saved.race) && !race
  const inPlay = stations.length ? stations : [...STATION_IDS]
  const loaded = {
    id: typeof saved.id === "string" && saved.id ? saved.id : base.id,
    version: Number.isInteger(saved.version) && saved.version > 0 ? saved.version : base.version,
    settings: { budget, stations: inPlay },
    clock: staleRace ? openClock() : migrateClock(saved.clock, Boolean(race)),
    readout: race?.result && saved.readout ? { startedAt: Number(saved.readout.startedAt) || Date.now() } : null,
    teams: teams.map((team) => migrateTeam(team, budget, inPlay)),
    teamSeq,
    race,
    recent: [],
    seats: {},
    room: { address: cleanMainHost(saved.room?.address).host || "" },
    sync: migrateSync(saved.sync),
  }
  loaded.recent = migrateRecent(saved.recent, loaded.teams)
  loaded.seats = migrateSeats(saved.seats, loaded.teams)
  return loaded
}

/** Load the saved game; one that cannot be read is set aside rather than silently replaced. */
export function loadState(store) {
  try {
    const saved = store.load()
    return saved === null || saved === undefined ? blankState() : migrateState(saved)
  } catch (err) {
    store.setAside?.(err.message)
    return blankState()
  }
}
