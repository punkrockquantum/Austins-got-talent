/**
 * Node only: the pages, scripts and styles under public/, served from disk. (A cloud host serves
 * them itself and never loads this file.)
 *
 * A reload must be cheap on a venue's Wi-Fi and must never show an old build after an update, so
 * every file is sent with `cache-control: no-cache` and an ETag made from its bytes: the browser
 * keeps its copy, asks each time whether it still stands, and is answered with a bodiless 304 when
 * it does. Text is sent gzipped to a browser that takes it. A file is hashed and compressed once,
 * and again only when it changes on disk.
 */
import { readFile, stat } from "node:fs/promises"
import { join, normalize, extname, sep } from "node:path"
import { createHash } from "node:crypto"
import { gzipSync } from "node:zlib"
import { send, SAFE_HEADERS } from "./http.mjs"

const TYPES = {
  ".html": "text/html; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".svg": "image/svg+xml",
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".webp": "image/webp",
  ".txt": "text/plain; charset=utf-8",
  ".webmanifest": "application/manifest+json",
}
/** What is worth compressing, and from what size. */
const TEXT = new Set([".html", ".js", ".css", ".json", ".svg", ".txt", ".webmanifest"])
const GZIP_MIN = 1024
/** The most files whose hash and compressed bytes are kept: more than public/ holds. */
const KEPT_MAX = 300

/** True when the browser's If-None-Match names this file as it is now, in either encoding. */
const stillStands = (header, tag) => String(header || "").split(",").some((part) => {
  const given = part.trim().replace(/^W\//, "")
  return given === `"${tag}"` || given === `"${tag}-gz"`
})

/** The static file server for the folder `root`: `files(req, res, pathname)`. */
export function staticFiles(root) {
  /** path → what is known of the file as it was last read: its stamp on disk, its ETag, and its gzipped bytes once someone has asked for them. */
  const kept = new Map()
  const known = async (path, info) => {
    const stamp = `${info.size}:${info.mtimeMs}:${info.ctimeMs}:${info.ino}`
    const have = kept.get(path)
    if (have && have.stamp === stamp) return have
    const data = await readFile(path)
    const fresh = { stamp, tag: createHash("sha256").update(data).digest("base64url").slice(0, 22), gz: null, data }
    if (kept.size >= KEPT_MAX) kept.clear()
    kept.set(path, fresh)
    return fresh
  }
  return async function files(req, res, pathname) {
    let decoded
    try {
      decoded = decodeURIComponent(pathname)
    } catch {
      return send(res, 400, { error: "Bad path" })
    }
    if (decoded.includes("\0")) return send(res, 400, { error: "Bad path" })
    const clean = normalize(decoded).replace(/^([/\\])+/, "")
    let path = join(root, clean || "index.html")
    if (path !== root && !path.startsWith(root + sep)) return send(res, 403, { error: "Forbidden" })
    try {
      /* A page can be typed without its ending (/drive for /drive.html), which is what a cloud host's file server does too: the address read out in a room is short. */
      let info = await stat(path).catch((err) => {
        if (extname(path)) throw err
        path = `${path}.html`
        return stat(path)
      })
      if (info.isDirectory()) {
        path = join(path, "index.html")
        info = await stat(path)
      }
      const file = await known(path, info)
      const ext = extname(path)
      const text = TEXT.has(ext)
      const zip = text && info.size >= GZIP_MIN && /\bgzip\b/.test(String(req.headers?.["accept-encoding"] || ""))
      const headers = { "content-type": TYPES[ext] || "application/octet-stream", "cache-control": "no-cache", etag: `"${file.tag}${zip ? "-gz" : ""}"`, ...(text ? { vary: "accept-encoding" } : {}), ...SAFE_HEADERS }
      if (stillStands(req.headers?.["if-none-match"], file.tag)) {
        res.writeHead(304, headers)
        return res.end()
      }
      /* The bytes were read to make the ETag; they are kept only until they have been sent once, the compressed ones for as long as the file stands. */
      const data = file.data || (await readFile(path))
      file.data = null
      if (!zip) {
        res.writeHead(200, headers)
        return res.end(data)
      }
      if (!file.gz) file.gz = gzipSync(data)
      res.writeHead(200, { ...headers, "content-encoding": "gzip" })
      return res.end(file.gz)
    } catch {
      return send(res, 404, { error: "Not found" })
    }
  }
}
