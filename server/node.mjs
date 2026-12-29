/**
 * Node only: everything the game needs from the computer it runs on. Where it keeps the saved game
 * (a file), the static files it serves, the address it listens on, and whether it was started
 * directly. `server.mjs` loads this file by address and only under Node, so a cloud host that
 * bundles the game never sees the file system.
 */
import { existsSync, readFileSync, writeFileSync, renameSync, mkdirSync } from "node:fs"
import { join, dirname, resolve } from "node:path"
import { fileURLToPath, pathToFileURL } from "node:url"
import { isIP } from "node:net"
import { staticFiles } from "./static.mjs"

/** The folder the game was unpacked into: server.mjs, public/ and data/ are in it. */
export const ROOT = dirname(dirname(fileURLToPath(import.meta.url)))
export const DATA_DIR = join(ROOT, "data")
export const files = staticFiles(join(ROOT, "public"))

/** HOST from the environment when it is an IP address (a container sets 0.0.0.0), else "": some shells put the machine's name there. */
export const hostFromEnv = (env = process.env) => (isIP(String(env.HOST || "").trim()) ? String(env.HOST).trim() : "")
/** Where to listen: HOST when a cloud host or container sets it, every interface with --lan, otherwise this machine only. */
export const bindAddress = ({ env = process.env, argv = process.argv } = {}) => hostFromEnv(env) || (argv.includes("--lan") ? "0.0.0.0" : "127.0.0.1")

/**
 * Where the game is kept: `load()` returns what was saved (or null when nothing was) and
 * `save(state)` writes it. This is the only place the game touches a disk. The default keeps
 * `state.json` in `dataDir`, written atomically; a damaged file is set aside, never overwritten.
 */
export function fileStore(dataDir) {
  const file = join(dataDir, "state.json")
  return {
    load: () => (existsSync(file) ? JSON.parse(readFileSync(file, "utf8")) : null),
    save(state) {
      try {
        mkdirSync(dataDir, { recursive: true })
        const tmp = `${file}.${process.pid}.tmp`
        writeFileSync(tmp, JSON.stringify(state))
        renameSync(tmp, file)
      } catch (err) {
        console.error("[podium] could not save state:", err.message)
      }
    },
    setAside(reason) {
      const aside = `${file}.damaged-${Date.now()}`
      try {
        renameSync(file, aside)
      } catch {}
      console.error(`[podium] could not read ${file} (${reason}); kept it as ${aside} and started a blank game`)
    },
  }
}

export function lanAddresses(networkInterfaces) {
  let ifaces
  try {
    ifaces = networkInterfaces()
  } catch (err) {
    console.error(`[podium] Could not list network interfaces (${err.code || err.message}).`)
    return []
  }
  return Object.values(ifaces)
    .flat()
    .filter((i) => i && (i.family === "IPv4" || i.family === 4) && !i.internal)
    .map((i) => i.address)
}

/** True when the file at `url` is the one Node was started with (`node server.mjs`), not one that was imported. */
export function isDirectRun(url) {
  const entry = process.argv[1]
  if (!entry) return false
  try {
    return url === pathToFileURL(resolve(entry)).href
  } catch {
    return false
  }
}
