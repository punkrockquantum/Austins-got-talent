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

/** Adapters that are not the room's network: VPNs, tunnels, virtual machines, containers, Apple's device-to-device links. */
const VIRTUAL_ADAPTER = /^(utun|tun|tap|ppp|ipsec|wg|zt|docker|br-|veth|vmnet|vboxnet|virbr|bridge|awdl|llw|anpi|gif|stf)|vethernet|virtual|vmware|hyper-v|wsl|vpn|zerotier|tailscale|anyconnect|globalprotect|forti|wireguard|tunnel/i
const ROOM_ADAPTER = /^(en|eth|wlan|wl|wi-?fi|ethernet)/i

/**
 * This computer's addresses on the networks it is joined to, the likeliest room network first:
 * [{ address, name, virtual }]. A home or venue network (192.168, then 10, then 172.16 to 31) on a
 * Wi-Fi or Ethernet adapter comes before anything on a VPN, a tunnel or a virtual machine's
 * adapter, and before carrier-grade addresses (100.64/10, which mesh VPNs use). Addresses a
 * computer gives itself when no network answers (169.254) are left out: nothing can reach them.
 * The order is a best guess, so every screen that shows the first also lists the rest.
 */
export function roomAddresses(networkInterfaces) {
  let ifaces
  try {
    ifaces = networkInterfaces()
  } catch {
    return []
  }
  const found = []
  for (const [name, list] of Object.entries(ifaces || {})) {
    for (const i of list || []) {
      if (!i || (i.family !== "IPv4" && i.family !== 4) || i.internal || !isIP(String(i.address)) || i.address.startsWith("169.254.")) continue
      const [a, b] = i.address.split(".").map(Number)
      const virtual = VIRTUAL_ADAPTER.test(name) || (a === 100 && b >= 64 && b <= 127)
      const range = a === 192 && b === 168 ? 0 : a === 10 ? 1 : a === 172 && b >= 16 && b <= 31 ? 2 : 3
      found.push({ address: i.address, name, virtual, rank: (virtual ? 100 : 0) + range * 2 + (ROOM_ADAPTER.test(name) ? 0 : 1) })
    }
  }
  return found.sort((x, y) => x.rank - y.rank).map(({ address, name, virtual }) => ({ address, name, virtual }))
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
