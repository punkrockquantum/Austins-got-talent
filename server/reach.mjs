/**
 * Where the room finds this game. iPads and phones cannot run it: they open the address of the
 * computer that does, so that computer has to know an address they can reach and say when there is
 * none. What a computer's addresses are comes from whoever started the game (`reach`, from
 * server/launch.mjs on a laptop); a hosted game is handed none and is reached at its own address.
 * The organiser can set the address instead (Host controls, or ROOM_ADDRESS), for a tunnel or a
 * name the venue gave the laptop. Nothing here reads a network: `reach.addresses()` does, and it
 * is asked again only when a request arrives and the last answer is a few seconds old.
 */
import { send } from "./http.mjs"

export const ROOM_ADDRESS_MAX = 200
/** How often the computer's addresses are read again (Wi-Fi joined after the game was started, a VPN switched off). */
const REACH_EVERY_MS = 5000

/**
 * The room's address as the organiser typed it: http or https, no user name or password, and only
 * the origin is kept. "192.168.1.20:8080" is taken as http. Returns { address } ("" for none) or { error }.
 */
export function cleanRoomAddress(value) {
  const text = String(value ?? "").trim()
  if (!text) return { address: "" }
  if (text.length > ROOM_ADDRESS_MAX) return { error: `An address is ${ROOM_ADDRESS_MAX} characters or fewer` }
  let url
  try {
    url = new URL(/^[a-z][a-z0-9+.-]*:\/\//i.test(text) ? text : `http://${text}`)
  } catch {
    return { error: "Type the address the iPads open, for example http://192.168.1.20:8080" }
  }
  if (url.protocol !== "https:" && url.protocol !== "http:") return { error: "The address starts with http:// or https://" }
  if (url.username || url.password) return { error: "The address has no user name or password in it" }
  if (!url.hostname) return { error: "That address has no host name" }
  return { address: url.origin }
}

/**
 * `reach` is { room, port, addresses, fixed }: whether the game was opened to the room's network
 * (it listens on every adapter) or to this computer only, the port, a function that lists this
 * computer's network addresses (likeliest first), and an address set outside the game
 * (ROOM_ADDRESS). Left out: a hosted game, or one embedded in a test.
 */
export function reaching(game, reach) {
  const known = reach !== undefined && reach !== null
  const fixed = known ? cleanRoomAddress(reach.fixed).address || "" : ""
  const list = () => {
    if (!known || !reach.room) return []
    try {
      return reach.addresses().slice(0, 8).map((ip) => `http://${ip}${reach.port === 80 ? "" : `:${reach.port}`}`)
    } catch {
      return []
    }
  }
  let urls = list()
  let readAt = Date.now()
  /** What every screen is told: how the game was opened, this computer's addresses, and the address the organiser set. */
  const reachInfo = () => ({ mode: !known ? "hosted" : reach.room ? "room" : "local", urls, set: fixed || game.state.room.address, fixed: Boolean(fixed) })
  /** Read the addresses again when a request finds the last reading old; screens hear of a change with their next poll. */
  function reachTick(now = Date.now()) {
    if (!known || !reach.room || now - readAt < REACH_EVERY_MS) return
    readAt = now
    const next = list()
    if (next.join() === urls.join()) return
    urls = next
    game.bump()
  }
  /** The organiser sets (or clears, with "") the address the room is given. Saved with the game; PINs apply. */
  function setRoomAddress(req, res, body) {
    if (game.requireHost(req, res)) return
    if (fixed) return send(res, 409, { error: "The address is set by ROOM_ADDRESS on this computer: change it there" })
    const cleaned = cleanRoomAddress(typeof body?.address === "string" ? body.address : "")
    if (cleaned.error) return send(res, 400, { error: cleaned.error })
    if (cleaned.address !== game.state.room.address) {
      game.state.room = { address: cleaned.address }
      game.bump()
    }
    return game.sendState(res)
  }
  return { reachInfo, reachTick, setRoomAddress }
}
