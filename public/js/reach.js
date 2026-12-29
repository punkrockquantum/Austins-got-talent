/**
 * The address the room is given: what the QR codes hold and what is read out. An iPad cannot run
 * the game; it opens the address of the computer that does, so "this page's own address" is only
 * right when other devices can open it too. Pure: the page passes its own origin, the main host
 * it is linked to (if any) and what the game says about how it can be reached (`state.reach`,
 * from server/reach.mjs).
 */
import { hostLabel } from "./linkwords.js"

const LOOPBACK = /^(localhost|127(\.\d{1,3}){3}|\[::1\]|.+\.localhost)$/i
/** True for an address that means "this computer" wherever it is opened: no other device can use it. */
export function isLoopback(origin) {
  try {
    return LOOPBACK.test(new URL(origin).hostname)
  } catch {
    return false
  }
}

/**
 * Where the room opens the game: { url, source, others, open, why }.
 *
 * In order: the main host a linked computer points to (the race is run there); the address the
 * organiser set; the address this page was opened at, when that is not this computer's private
 * one; then the game's own address on the room's network, likeliest first, with the rest in
 * `others`. `open` is false when there is nothing another device could open: the game was started
 * for this computer only (`why` "local"), or it is open to the room but the computer has no
 * network (`why` "network"). A game that does not say how it was started (a hosted one) is
 * reached where its page is.
 */
export function roomAddress({ origin, link = "", reach = null }) {
  const urls = Array.isArray(reach?.urls) ? reach.urls : []
  const rest = (url) => urls.filter((u) => u !== url)
  if (link) return { url: link, source: "main", others: [], open: true, why: "" }
  if (reach?.set) return { url: reach.set, source: "set", others: rest(reach.set), open: true, why: "" }
  if (!isLoopback(origin) || !reach || reach.mode === "hosted") return { url: origin, source: "page", others: rest(origin), open: true, why: "" }
  if (reach.mode !== "room") return { url: "", source: "none", others: [], open: false, why: "local" }
  if (!urls.length) return { url: "", source: "none", others: [], open: false, why: "network" }
  return { url: urls[0], source: "network", others: urls.slice(1), open: true, why: "" }
}

/** The room's address for a page: its own origin, its state. */
export const roomOf = (state, origin = location.origin) => roomAddress({ origin, link: state?.link?.host || "", reach: state?.reach })

/** The address as it is typed: no http://, and a page by its short name. */
export const typedAddress = (room, page = "") => `${hostLabel(room.url)}${page ? `/${page}` : ""}`

/** Why the room cannot join, and what the organiser does about it: { line, help }, or null when it can. */
export function roomProblem(room) {
  if (room.open) return null
  if (room.why === "network") return { line: "This computer is not on a network, so iPads and phones cannot reach the game.", help: "Join the room's Wi-Fi on this computer. The address appears here by itself: no restart is needed." }
  return { line: "This game was started for this computer only, so iPads and phones cannot join it.", help: "To open it to the room: close the game's window, start it again and answer 2 (the room). From a terminal: npm run start:lan. Teams and results are kept." }
}
