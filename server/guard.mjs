/**
 * Who may do what: the PIN checks (constant time, counted per visitor address) and the courtesy
 * limits on the routes that need no PIN. All of it is in memory: a restart forgets the counts, never
 * a PIN. PIN values come in with `game.pins` and are never logged, sent or saved.
 */
import { timingSafeEqual, createHash } from "node:crypto"
import { send, proxyTrust, clientAddress } from "./http.mjs"
import { STATION_IDS } from "./state.mjs"

const PIN_FAILURE_LIMIT = 10
export const PIN_FAILURE_WINDOW_MS = 5 * 60_000
/** Teams join without a PIN, so one address may only add so many (the ten-team limit is the main guard). */
const TEAM_CREATE_LIMIT = 30
const TEAM_CREATE_WINDOW_MS = 10 * 60_000
/** Entering the race and taking or leaving a driver's seat need no PIN either: one address gets this many a minute. */
const GRID_ACTION_LIMIT = 60
const GRID_ACTION_WINDOW_MS = 60_000

/** Constant-time comparison of two short secrets (hashed first so lengths never leak). */
export function sameSecret(given, expected) {
  const a = createHash("sha256").update(String(given ?? "")).digest()
  const b = createHash("sha256").update(String(expected)).digest()
  return timingSafeEqual(a, b)
}

export function guard(game) {
  const { host: hostPin, leader: architectPin, race: racePin } = game.pins
  const isHost = (req) => sameSecret(req.headers["x-pin"], hostPin)
  const isArchitect = (req) => sameSecret(req.headers["x-pin"], architectPin) || isHost(req)
  const racePasswordOk = (value) => sameSecret(value, racePin)
  const pinFailures = new Map()
  const trust = proxyTrust(game.env)
  const clientIp = (req) => clientAddress(req, trust)
  const clearPinFailures = (req) => pinFailures.delete(clientIp(req))
  const pinRateLimited = (req) => {
    const now = Date.now()
    const entry = pinFailures.get(clientIp(req))
    if (!entry || entry.resetAt <= now) {
      if (entry) pinFailures.delete(clientIp(req))
      return false
    }
    return entry.count >= PIN_FAILURE_LIMIT
  }
  const failedPin = (req) => {
    const now = Date.now()
    const ip = clientIp(req)
    const entry = pinFailures.get(ip)
    if (!entry || entry.resetAt <= now) pinFailures.set(ip, { count: 1, resetAt: now + PIN_FAILURE_WINDOW_MS })
    else entry.count += 1
  }
  const protectedRoute = (key) => key === "POST /api/login" || key === "POST /api/race/run" || key.startsWith("POST /api/host/") || key.startsWith("POST /api/architect/")
  const requireHost = (req, res) => {
    if (isHost(req)) {
      clearPinFailures(req)
      return false
    }
    failedPin(req)
    send(res, 403, { error: "Host PIN required" })
    return true
  }
  /**
   * Why this request may not act as the Solutions Architect (SA) of `station`, or null. The host may
   * act for any table; an SA only for the table chosen at login (sent as the x-station header).
   */
  const architectBlocked = (req, station) => {
    if (!STATION_IDS.includes(station)) return [400, "Unknown table"]
    if (isHost(req)) {
      clearPinFailures(req)
      return null
    }
    if (!isArchitect(req)) {
      failedPin(req)
      return [403, "Host PIN required"]
    }
    if (req.headers["x-station"] !== station) return [403, "You are signed in as the Solutions Architect of another table"]
    clearPinFailures(req)
    return null
  }

  /** New teams per address, in memory: a courtesy limit on a route that needs no PIN. */
  const teamCreates = new Map()
  const teamCreateLimited = (req) => {
    const entry = teamCreates.get(clientIp(req))
    return Boolean(entry) && entry.resetAt > Date.now() && entry.count >= TEAM_CREATE_LIMIT
  }
  const countTeamCreate = (req) => {
    const now = Date.now()
    const ip = clientIp(req)
    const entry = teamCreates.get(ip)
    if (!entry || entry.resetAt <= now) teamCreates.set(ip, { count: 1, resetAt: now + TEAM_CREATE_WINDOW_MS })
    else entry.count += 1
  }

  /** Entering and seat changes per address, in memory: enough for any room, too few to keep the game busy saving. */
  const gridActions = new Map()
  const gridActionLimited = (req) => {
    const now = Date.now()
    const ip = clientIp(req)
    const entry = gridActions.get(ip)
    if (!entry || entry.resetAt <= now) {
      gridActions.set(ip, { count: 1, resetAt: now + GRID_ACTION_WINDOW_MS })
      return false
    }
    entry.count += 1
    return entry.count > GRID_ACTION_LIMIT
  }

  /** A restart of the experience starts these counts again. */
  const forgetLimits = () => {
    teamCreates.clear()
    gridActions.clear()
  }

  /** Signing in: the host's PIN, or the Solutions Architect's with the table it is for. */
  function login(req, res, body) {
    const pin = String(body?.pin || "")
    const station = typeof body?.station === "string" ? body.station : ""
    /* A login that names a table is a Solutions Architect signing in: with one event PIN for every role, the table decides the view. */
    if (station && sameSecret(pin, architectPin)) {
      if (!STATION_IDS.includes(station)) return send(res, 400, { error: "Pick the table you are the Solutions Architect for" })
      clearPinFailures(req)
      return send(res, 200, { role: "architect", station })
    }
    if (sameSecret(pin, hostPin)) {
      clearPinFailures(req)
      return send(res, 200, { role: "host" })
    }
    if (sameSecret(pin, architectPin)) return send(res, 400, { error: "Pick the table you are the Solutions Architect for" })
    failedPin(req)
    return send(res, 403, { error: "Wrong PIN" })
  }

  return { isHost, isArchitect, racePasswordOk, clientIp, clearPinFailures, pinRateLimited, failedPin, protectedRoute, requireHost, architectBlocked, teamCreateLimited, countTeamCreate, gridActionLimited, forgetLimits, login }
}
