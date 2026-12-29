/**
 * Node only: `node server.mjs`. Opens the port, prints where the pages are, opens the browser when a
 * launcher asks for it, saves on the way out, and starts the link loop on a computer that can be
 * linked. Loaded by address from server.mjs, and only when the server is run directly: importing the
 * game starts none of this, and a cloud host never has it.
 */
import { createServer } from "node:http"
import { spawn } from "node:child_process"
import { networkInterfaces } from "node:os"
import { existsSync, readFileSync, writeFileSync, mkdirSync } from "node:fs"
import { join } from "node:path"
import { pathToFileURL } from "node:url"
import { STATIONS } from "../public/js/catalog.js"
import { proxySummary } from "./http.mjs"
import { mainHostFrom } from "./state.mjs"
import { ROOT, bindAddress, hostFromEnv, roomAddresses } from "./node.mjs"

/**
 * Who the game is for, when a launcher asks (PODIUM_ASK) and there is someone to answer: this
 * computer only, or the room. One plain question, because the address a game listens on cannot
 * change while it runs. Enter repeats the last answer, which is kept beside the saved game.
 */
async function askRoom(dataDir) {
  const file = join(dataDir, "room-mode.txt")
  let last = ""
  try {
    last = readFileSync(file, "utf8").trim()
  } catch {}
  const usual = last === "room" ? "2" : "1"
  const { createInterface } = await import("node:readline/promises")
  const rl = createInterface({ input: process.stdin, output: process.stdout })
  console.log("")
  console.log("Who is playing?")
  console.log("  1  This computer only.")
  console.log("  2  The room: iPads, phones and other laptops on the same Wi-Fi open this game.")
  console.log("     Anyone on that network can then open its pages while this window is open;")
  console.log("     the host's controls still need the host PIN. The first time, this computer")
  console.log("     may ask whether to allow incoming connections: allow them.")
  let answer = ""
  try {
    answer = (await rl.question(`Type 1 or 2, then Enter [${usual}]: `)).trim()
  } catch {}
  rl.close()
  const room = (answer || usual).startsWith("2")
  try {
    mkdirSync(dataDir, { recursive: true })
    writeFileSync(file, room ? "room\n" : "local\n")
  } catch {}
  return room
}

export async function launch({ createApp, resolvePins, pinSummary }) {
  const dataDir = process.env.DATA_DIR || join(ROOT, "data")
  const asked = Boolean(process.env.PODIUM_ASK) && !process.argv.includes("--lan") && !hostFromEnv() && Boolean(process.stdin.isTTY) ? await askRoom(dataDir) : false
  if (asked) process.argv.push("--lan")
  const lan = process.argv.includes("--lan")
  const port = Number(process.env.PORT) || 8080
  if (!Number.isInteger(port) || port < 1 || port > 65535) {
    console.error(`[podium] PORT must be a whole number from 1 to 65535 (got "${process.env.PORT}"). Example: PORT=8080 npm start`)
    process.exit(1)
  }
  const bind = bindAddress()
  /* Open the game in the default browser. The launchers ask for it (PODIUM_OPEN=1): the server knows the moment it is ready. */
  const openBrowser = (url) => {
    if (process.env.PODIUM_NO_OPEN) return
    const [command, args, options] = process.platform === "win32" ? ["cmd", ["/c", "start", "", url], { windowsHide: true }] : [process.platform === "darwin" ? "open" : "xdg-open", [url], { detached: true }]
    try {
      spawn(command, args, { stdio: "ignore", ...options }).on("error", () => {}).unref()
    } catch {}
  }
  /* The main host this computer is linked to, if any: MAIN_HOST, then main-host.txt beside this file (Host controls can set one when neither does). */
  const hostFile = join(ROOT, "main-host.txt")
  const configured = mainHostFrom({ file: existsSync(hostFile) ? readFileSync(hostFile, "utf8") : "" })
  /* A container on a cloud host (HOST is set) is a main host, like the hosted game: it never links to another. */
  const linkable = !hostFromEnv()
  /* How the room reaches a laptop's game: its addresses on the networks it has joined, read when asked for. A container is reached at its own address. */
  const addresses = () => roomAddresses(networkInterfaces)
  const reach = linkable ? { room: lan, port, addresses: () => addresses().map((a) => a.address), fixed: process.env.ROOM_ADDRESS || "" } : undefined
  const app = createApp({ dataDir, mainHost: linkable ? configured : undefined, reach })
  const server = createServer(app.handle)
  server.on("error", async (err) => {
    if (err.code === "EADDRINUSE") {
      const url = `http://localhost:${port}/`
      const running = await fetch(`http://127.0.0.1:${port}/api/health`, { signal: AbortSignal.timeout(1500) })
        .then((res) => res.json())
        .then((body) => body?.app === "podium")
        .catch(() => false)
      if (running) {
        console.log(`[podium] Podium is already running at ${url} (the background service or another window). Opening it.`)
        if (process.platform === "darwin" || process.env.PODIUM_OPEN) openBrowser(url)
        process.exit(0)
      }
      console.error(`[podium] Port ${port} is used by another program.${process.platform === "win32" ? "" : ` See it with: lsof -nP -iTCP:${port} -sTCP:LISTEN`}`)
      console.error(`[podium] Stop that program (or restart this computer), or pick another port: PORT=8181 npm start`)
    } else if (err.code === "EACCES") {
      console.error(`[podium] This computer will not allow port ${port}. Use a port above 1024: PORT=8080 npm start`)
    } else if (lan) {
      console.error(`[podium] Could not open a LAN address (${err.code || err.message}). Stay on this computer instead: npm start`)
    } else {
      console.error(`[podium] Could not start: ${err.message}`)
    }
    process.exit(1)
  })
  for (const signal of ["SIGINT", "SIGTERM"]) {
    process.on(signal, () => {
      console.log(`[podium] ${new Date().toISOString()} ${signal} received (pid ${process.pid}): state saved, stopping`)
      app.save()
      server.close()
      process.exit(0)
    })
  }
  server.listen(port, bind, () => {
    const base = `http://localhost:${port}`
    console.log(`[podium] ${new Date().toISOString()} Podium 2027 is running on this computer (pid ${process.pid}).`)
    console.log(`[podium] Landing     ${base}/`)
    console.log(`[podium] Host console ${base}/host.html`)
    console.log(`[podium] Projector    ${base}/race.html`)
    for (const station of STATIONS) console.log(`[podium] ${station.name.padEnd(28)} ${base}/station.html?station=${station.id}`)
    if (lan) {
      const found = addresses()
      if (!found.length) {
        console.error(`[podium] Open to the room, but this computer has no network address (Wi-Fi off, or the adapter list is blocked). iPads cannot join yet.`)
        console.error(`[podium] Join the room's Wi-Fi: the address appears on the Projector and in Host controls by itself, with no restart.`)
      } else {
        found.forEach((a, i) => console.log(`[podium] ${i === 0 ? "iPads       " : "  or        "} http://${a.address}:${port}/${a.virtual ? `   (${a.name}: a VPN or virtual adapter, unlikely to be the room's network)` : i === 0 ? "" : `   (${a.name})`}`))
        console.log(`[podium] Open to the room: anyone on the same network can open these pages; host actions need the host PIN. The Projector shows the address as a QR code.`)
        console.log(`[podium] If iPads cannot open it: allow incoming connections for Node when this computer asks, switch a VPN off, and check the iPads are on the same Wi-Fi (not a guest network that isolates devices).`)
      }
    } else {
      console.log(`[podium] This computer only: iPads cannot join. For the room, stop this and ${process.env.PODIUM_ASK ? "start it again, answering 2" : "run: npm run start:lan"}`)
    }
    if (hostFromEnv()) console.log(`[podium] Listening on ${bind}:${port} (HOST from the environment: a cloud host or container).`)
    console.log(`[podium] Failed PINs are counted per visitor address: ${proxySummary()}.`)
    console.log(`[podium] PINs in use: ${pinSummary()}. Values are never printed (the default is the event PIN in the README).`)
    if (linkable && configured.error) console.error(`[podium] ${configured.source} holds an address Podium cannot use. ${configured.error}.`)
    /* The link loop lives in its own file, loaded here and nowhere else: a cloud host never has it. */
    if (linkable) {
      import(pathToFileURL(join(ROOT, "link.mjs")).href)
        .then(({ startLink }) => startLink(app, { pin: () => resolvePins().leader, log: (line) => console.log(`[podium] ${line}`) }))
        .catch((err) => console.error(`[podium] Could not start the link to a main host: ${err.message}. Results stay on this computer.`))
    }
    if (process.env.PODIUM_OPEN) openBrowser(`${base}/`)
  })
}
