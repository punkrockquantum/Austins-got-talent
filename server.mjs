/**
 * Podium game server: serves the iPad app and keeps one shared game state.
 * No dependencies. `node server.mjs` (localhost) or `node server.mjs --lan` (every iPad on the Wi-Fi).
 *
 * Env: PORT (8080), HOST_PIN, LEADER_PIN (the Solutions Architect PIN), RACE_PIN, DATA_DIR (./data),
 * MAIN_HOST (the address of the main host this computer's game is linked to; or main-host.txt).
 * On a cloud host (HOSTING.md): HOST (the address to listen on, 0.0.0.0 in a container) and
 * TRUST_PROXY (which proxy to believe about a visitor's address: cloudflare, render, fly, xff or none).
 * Every PIN defaults to the one event PIN in DEFAULT_PINS below. PIN values are never logged, never
 * sent to a client and never written to the saved game.
 *
 * The game needs no setup: it is open for play the moment the server runs. Teams add themselves on
 * a table iPad; the timer is optional and, like the race and every other host control, needs the PIN.
 *
 * Importing this file starts nothing and touches no disk: `createApp` builds the game, and only
 * running it directly (`node server.mjs`) opens a port. A cloud host imports `createApp`, passes its
 * own `store` and calls `handle` itself (cloud/worker.mjs).
 *
 * This file is the entry point and holds the PIN defaults; the game itself is in server/:
 *   http.mjs    JSON answers, request bodies, the visitor's address
 *   state.mjs   a new game, and a saved one brought up to today's shape
 *   guard.mjs   PIN checks and per-address limits
 *   rules.mjs   the tables: teams, dials, results, upgrades
 *   race.mjs    the race: grid, seats, drivers' reports, classification
 *   sync.mjs    linked games, both sides (the loop that drives the link is link.mjs)
 *   routes.mjs  every /api/ route, and `handle`
 * and, loaded by address and only under Node, so that a cloud host bundles none of it:
 *   node.mjs    the saved game's file, the listen address
 *   static.mjs  the files under public/
 *   launch.mjs  `node server.mjs`: the port, the log, the browser, the link loop
 */
import { loadState } from "./server/state.mjs"
import { guard } from "./server/guard.mjs"
import { rules } from "./server/rules.mjs"
import { racing } from "./server/race.mjs"
import { linking } from "./server/sync.mjs"
import { reaching } from "./server/reach.mjs"
import { router } from "./server/routes.mjs"

export { proxyTrust, clientAddress, proxySummary } from "./server/http.mjs"
export { cleanMainHost, mainHostFrom, blankState, migrateState, RACE_FORMAT, SYNC_BATCH, SYNC_QUEUE_MAX } from "./server/state.mjs"

/** One PIN for the host, the Solutions Architects and the race password. Override with HOST_PIN, LEADER_PIN, RACE_PIN. */
export const DEFAULT_PINS = { host: "SKO27", leader: "SKO27", race: "SKO27" }
export const PIN_NAMES = { host: "HOST_PIN", leader: "LEADER_PIN", race: "RACE_PIN" }
/**
 * The PINs in force: the environment, then the defaults. Nothing else (in particular nothing in the
 * saved game) can set a PIN. Values are never logged: only which names came from the environment.
 */
export const resolvePins = (env = process.env) => Object.fromEntries(Object.entries(PIN_NAMES).map(([key, name]) => [key, String(env[name] || DEFAULT_PINS[key])]))
export const pinSummary = (env = process.env) => Object.entries(PIN_NAMES).map(([key, name]) => `${name} (${env[name] ? "from the environment" : "default"})`).join(", ")

/*
 * The half that needs a computer to stand on: files and a listen address. It is loaded by address,
 * and only under Node, so a bundler for a cloud host never follows it and the hosted game holds no
 * code that reads a disk.
 */
const underNode = typeof process !== "undefined" && Boolean(process.versions?.node) && globalThis.navigator?.userAgent !== "Cloudflare-Workers" && String(import.meta.url || "").startsWith("file:")
const beside = (name) => new URL(name, import.meta.url).href
const node = underNode ? await import(beside("./server/node.mjs")).catch(() => null) : null
export const fileStore = node?.fileStore
export const hostFromEnv = node?.hostFromEnv
export const bindAddress = node?.bindAddress

/**
 * `env` is the process environment (tests pass their own); PINs come from it or the defaults, never
 * from the saved game. `store` is where the game is kept (see fileStore in server/node.mjs): a cloud
 * host passes its own. `mainHost` makes this a computer that can be linked to a main host: the
 * address from MAIN_HOST or main-host.txt (see mainHostFrom), or "" when neither sets one and Host
 * controls may. Left out (a cloud host), the game can be a main host but never links to one.
 * `reach` says how a laptop's game can be reached from the room (see server/reach.mjs); left out,
 * the game is reached at whatever address its pages were opened at.
 *
 * The game is one object, `game`, that every part in server/ is handed: the state, the store, the
 * PINs, and each part's functions once it has been made. Nothing in it uses a timer or the network.
 */
export function createApp({ dataDir, env = process.env, store = node.fileStore(dataDir || node.DATA_DIR), mainHost, reach } = {}) {
  const game = { env, store, pins: resolvePins(env), files: node?.files, state: loadState(store) }
  game.save = () => store.save(game.state)
  game.bump = () => {
    game.state.version += 1
    game.save()
  }
  Object.assign(game, guard(game))
  Object.assign(game, linking(game, mainHost))
  Object.assign(game, reaching(game, reach))
  Object.assign(game, rules(game))
  Object.assign(game, racing(game))
  const handle = router(game)
  /* `close` is kept for callers that stop an app: nothing runs in the background, so there is nothing to stop. */
  return { handle, save: game.save, getState: () => game.state, close: () => {}, link: game.link }
}

if (node?.isDirectRun(import.meta.url)) await (await import(beside("./server/launch.mjs"))).launch({ createApp, resolvePins, pinSummary })
