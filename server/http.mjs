/**
 * Plain HTTP, and nothing else: a JSON answer out, a bounded JSON body in, the two headers every
 * response carries, and the address a request is counted under. Nothing here reads a disk or keeps
 * time, so a cloud host bundles it as it is.
 */
import { Buffer } from "node:buffer"

const MAX_BODY = 64 * 1024
export const JSON_TYPE = "application/json; charset=utf-8"

/** The request header that carries the visitor's address behind each proxy TRUST_PROXY can name. */
const PROXY_HEADERS = { cloudflare: "cf-connecting-ip", render: "cf-connecting-ip", fly: "fly-client-ip", xff: "x-forwarded-for" }
const LOOPBACK = /^(127\.|::1$|::ffff:127\.)/
/**
 * Which proxy to believe about a visitor's address, from TRUST_PROXY: "cloudflare", "render", "fly" or
 * "xff". Unset is "tunnel" (the laptop: only the Cloudflare tunnel running on this same machine is
 * believed). Anything else, a typo included, is "none", so a mistake can never open the header to forgery.
 */
export function proxyTrust(env = process.env) {
  const value = String(env.TRUST_PROXY || "").trim().toLowerCase()
  if (!value) return "tunnel"
  return Object.hasOwn(PROXY_HEADERS, value) ? value : "none"
}
/**
 * The address a request is rate limited under. Anyone can type a forwarded-address header, so one is
 * believed only when TRUST_PROXY names the proxy in front of the server; otherwise the address is the
 * socket's own. In "tunnel" mode CF-Connecting-IP counts only on a connection from this machine, which
 * is how the tunnel arrives. Of a list, the last entry counts: the one the nearest proxy wrote.
 */
export function clientAddress(req, trust = "tunnel") {
  const socket = String(req.socket?.remoteAddress || "unknown")
  const header = trust === "tunnel" ? (LOOPBACK.test(socket) ? PROXY_HEADERS.cloudflare : null) : Object.hasOwn(PROXY_HEADERS, trust) ? PROXY_HEADERS[trust] : null
  const forwarded = header ? String(req.headers[header] || "").split(",").pop().trim() : ""
  return (forwarded || socket).slice(0, 128)
}
/** One log line saying where visitor addresses come from. */
export function proxySummary(env = process.env) {
  const trust = proxyTrust(env)
  if (trust === "tunnel") return "the connecting address, or CF-Connecting-IP from this machine's tunnel (TRUST_PROXY is not set)"
  if (trust === "none") return "the connecting address (TRUST_PROXY names no proxy: cloudflare, render, fly or xff)"
  return `the ${PROXY_HEADERS[trust]} header (TRUST_PROXY=${trust})`
}

/** Sent with every response: no content sniffing, and no address of ours passed on to other sites. */
export const SAFE_HEADERS = { "x-content-type-options": "nosniff", "referrer-policy": "no-referrer" }

export function sendText(res, status, text) {
  res.writeHead(status, { "content-type": JSON_TYPE, "cache-control": "no-store", ...SAFE_HEADERS })
  res.end(text)
}
export const send = (res, status, payload) => sendText(res, status, JSON.stringify(payload))

export function readJson(req) {
  return new Promise((resolve, reject) => {
    let size = 0
    const chunks = []
    req.on("data", (chunk) => {
      size += chunk.length
      if (size > MAX_BODY) {
        reject(Object.assign(new Error("Request too large"), { status: 413 }))
        req.destroy()
        return
      }
      chunks.push(chunk)
    })
    req.on("end", () => {
      if (!chunks.length) return resolve({})
      try {
        resolve(JSON.parse(Buffer.concat(chunks).toString("utf8")))
      } catch {
        reject(Object.assign(new Error("Invalid JSON"), { status: 400 }))
      }
    })
    req.on("error", reject)
  })
}
