/**
 * The source of the game, for the tests that read it: the server (its entry point and every file
 * under server/), and what a cloud host bundles (everything reached by a static import from
 * cloud/worker.mjs).
 */
import { readFileSync, readdirSync } from "node:fs"
import { dirname, join, resolve } from "node:path"
import { fileURLToPath } from "node:url"

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "../..")
const read = (path) => readFileSync(join(ROOT, path), "utf8")

/** Every file of the server, as paths from the repository root: server.mjs first. */
export const SERVER_FILES = ["server.mjs", ...readdirSync(join(ROOT, "server")).filter((name) => name.endsWith(".mjs")).sort().map((name) => `server/${name}`)]
/** The server's whole source as one text. */
export const serverSource = () => SERVER_FILES.map(read).join("\n")

/** The driver's page as one text: the page itself and the parts of the race front end it runs (not the simulation, which the server shares). */
export const DRIVER_FILES = ["public/js/drive.js", ...["net", "field", "input", "effects", "hud", "renderer", "render2d"].map((name) => `public/js/race/${name}.js`)]
export const driverSource = () => DRIVER_FILES.map(read).join("\n")
/** The projector's page and the parts it runs. */
export const PROJECTOR_FILES = ["public/js/raceview.js", ...["net", "field", "tower", "renderer", "rendermap"].map((name) => `public/js/race/${name}.js`)]
export const projectorSource = () => PROJECTOR_FILES.map(read).join("\n")

/** What `from` imports with a static `import` or `export … from`: specifiers as written. */
export function staticImports(source) {
  const found = []
  for (const m of source.matchAll(/^\s*(?:import|export)\s[^"'\n]*?\bfrom\s+["']([^"']+)["']/gm)) found.push(m[1])
  for (const m of source.matchAll(/^\s*import\s+["']([^"']+)["']/gm)) found.push(m[1])
  for (const m of source.matchAll(/^\s*(?:import|export)\s*\{[^}]*\}\s*from\s+["']([^"']+)["']/gm)) if (!found.includes(m[1])) found.push(m[1])
  return found
}

/**
 * Every file reached from `entry` by static imports (what a bundler follows), as paths from the
 * repository root, and the built-in modules they name (`node:…`).
 */
export function importGraph(entry) {
  const files = new Set()
  const builtins = new Set()
  const queue = [entry]
  while (queue.length) {
    const file = queue.pop()
    if (files.has(file)) continue
    files.add(file)
    for (const spec of staticImports(read(file))) {
      if (spec.startsWith("node:") || spec.startsWith("cloudflare:")) builtins.add(spec)
      else if (spec.startsWith(".")) queue.push(join(dirname(file), spec).replaceAll("\\", "/"))
      else throw new Error(`${file} imports ${spec}: not a file of this game and not a built-in`)
    }
  }
  return { files: [...files].sort(), builtins: [...builtins].sort() }
}
