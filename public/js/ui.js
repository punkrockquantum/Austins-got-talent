/** Small DOM, format and API helpers shared by every screen. */
import { qrMatrix, qrPath } from "./qr.js"
import { linkWords, hostLabel } from "./linkwords.js"

export function el(tag, attrs = {}, ...children) {
  const node = document.createElement(tag)
  for (const [key, value] of Object.entries(attrs || {})) {
    if (value === undefined || value === null || value === false) continue
    if (key === "class") node.className = value
    else if (key === "style" && typeof value === "object") Object.assign(node.style, value)
    else if (key.startsWith("on") && typeof value === "function") node.addEventListener(key.slice(2), value)
    else if (key === "html") node.innerHTML = value
    else node.setAttribute(key, value === true ? "" : value)
  }
  for (const child of children.flat()) {
    if (child === null || child === undefined || child === false) continue
    node.append(child instanceof Node ? child : document.createTextNode(String(child)))
  }
  return node
}

export function clock(ms) {
  if (!Number.isFinite(ms)) return "--:--"
  const s = Math.max(0, Math.round(ms / 1000))
  return `${String(Math.floor(s / 60)).padStart(2, "0")}:${String(s % 60).padStart(2, "0")}`
}

/* ---------------------------------------------------------------- API */

let pin = sessionStorage.getItem("podium-pin") || ""
let role = sessionStorage.getItem("podium-role") || ""
let station = sessionStorage.getItem("podium-station") || ""
let architectName = sessionStorage.getItem("podium-architect-name") || ""

/** The signed-in role; a Solutions Architect also has the one table they review (and an optional name). */
export function session() {
  return { pin, role, station, name: architectName }
}

export async function login(value, table = "", name = "") {
  const res = await post("/api/login", { pin: value, station: table || undefined }, false)
  pin = value
  role = res.role
  station = res.role === "architect" ? res.station : ""
  architectName = res.role === "architect" ? String(name || "").trim().slice(0, 40) : ""
  sessionStorage.setItem("podium-pin", pin)
  sessionStorage.setItem("podium-role", role)
  sessionStorage.setItem("podium-station", station)
  sessionStorage.setItem("podium-architect-name", architectName)
  return role
}

export function logout() {
  pin = ""
  role = ""
  station = ""
  architectName = ""
  for (const key of ["podium-pin", "podium-role", "podium-station", "podium-architect-name"]) sessionStorage.removeItem(key)
}

export async function post(url, body, withPin = true) {
  const auth = withPin && pin ? { "x-pin": pin, ...(station ? { "x-station": station } : {}) } : {}
  const res = await fetch(url, {
    method: "POST",
    headers: { "content-type": "application/json", ...auth },
    body: JSON.stringify(body || {}),
  })
  const data = await res.json().catch(() => ({}))
  if (!res.ok && res.status !== 207) throw new Error(data.error || `HTTP ${res.status}`)
  return data
}

/**
 * How much slower to poll when nothing has changed for a while: [quiet for at least this long, times
 * the normal interval]. A room in play changes every few seconds and polls at full speed; screens
 * left open before or after a session slow right down, which is what keeps a hosted game inside a
 * free plan's daily request allowance. A tap on the screen, or any change, is full speed again.
 */
const IDLE_STEPS = [[20 * 60_000, 30], [5 * 60_000, 5], [60_000, 2]]
/** While a timer is counting down the game must notice it reaching zero: never slower than this. */
const TIMED_MAX = 2

/**
 * Poll the shared state. `onState(state, offsetMs)` runs on every change; offset converts the
 * server clock to this iPad's clock for the countdown.
 */
export function watchState(onState, intervalMs = 1000) {
  let version = 0
  let game = ""
  let last = null
  let offset = 0
  let stopped = false
  let timer = null
  let busy = false
  let quietSince = Date.now()
  const pace = () => {
    const quiet = Date.now() - quietSince
    const idle = IDLE_STEPS.find(([after]) => quiet >= after)?.[1] || 1
    const slow = last?.clock?.status === "running" ? Math.min(idle, TIMED_MAX) : idle
    return Math.min(30_000, intervalMs * Math.max(slow, document.hidden ? 3 : 1))
  }
  const tick = async () => {
    if (stopped || busy) return
    busy = true
    clearTimeout(timer)
    let changed = false
    try {
      const res = await fetch(`/api/state${version ? `?since=${version}&game=${encodeURIComponent(game)}` : ""}`, { cache: "no-store" })
      if (!res.ok) throw new Error(`HTTP ${res.status}`)
      const data = await res.json()
      offset = data.now - Date.now()
      if (!data.unchanged) {
        version = data.version
        game = data.id
        last = data
        changed = true
        quietSince = Date.now()
      }
      document.body.classList.remove("offline")
      showLink(last?.link, data.now)
    } catch {
      document.body.classList.add("offline")
    }
    if (changed) {
      try {
        onState(last, offset)
      } catch (err) {
        console.error("[podium] could not render the game state", err)
      }
    }
    busy = false
    timer = setTimeout(tick, pace())
  }
  /** Someone is here, or something just happened: poll at full speed again, starting now if the wait was long. */
  const wake = () => {
    const slow = pace() > intervalMs
    quietSince = Date.now()
    if (slow) tick()
  }
  document.addEventListener("visibilitychange", () => {
    if (!document.hidden) tick()
  })
  document.addEventListener("pointerdown", wake, { passive: true })
  document.addEventListener("keydown", wake, { passive: true })
  window.addEventListener("online", () => tick())
  tick()
  return {
    stop: () => {
      stopped = true
    },
    refresh: () => {
      version = 0
      quietSince = Date.now()
    },
    offset: () => offset,
    state: () => last,
  }
}

/* ------------------------------------------------------------ linked games: where this computer's results go */

/** How long a note about a change the main host did not take stays on screen. */
const NOTE_MS = 3 * 60_000
const dismissed = new Set()

/**
 * The link indicator: one small pill fixed in a corner of every screen of a computer that can be
 * linked to a main host, saying where its results go; tap it for a sentence more. Above it, for a
 * few minutes, anything the main host did not take from this computer. Both sit outside the page's
 * flow and are patched in place, so they never move the page or its scroll position. A game that
 * cannot be linked (a cloud host) shows neither.
 */
export function showLink(link, now = Date.now()) {
  const words = linkWords(link)
  let badge = document.getElementById("linkBadge")
  if (!words) {
    badge?.remove()
    document.getElementById("linkNotes")?.remove()
    return
  }
  if (!badge) {
    badge = el("button", { id: "linkBadge", class: "link-badge", type: "button", "aria-live": "polite", onclick: () => badge.classList.toggle("open") }, el("i", {}), el("span", { class: "link-text" }), el("small", { class: "link-more" }))
    document.body.append(el("div", { id: "linkNotes", class: "link-notes", role: "status" }), badge)
    document.body.classList.add("has-link")
  }
  if (badge.dataset.tone !== words.tone) badge.dataset.tone = words.tone
  setText(badge.children[1], words.text)
  setText(badge.children[2], words.more)
  const notes = (link.notes || []).filter((n) => now - n.at < NOTE_MS && !dismissed.has(n.at)).slice(0, 3)
  patchSlot(document.getElementById("linkNotes"), JSON.stringify(notes.map((n) => n.at)), () => notes.map((n) => el("div", { class: "link-note", "data-team": n.team },
    el("span", {}, n.name && !n.text.startsWith(n.name) ? `${n.name}: ${n.text}` : n.text),
    el("button", { class: "link-note-close", type: "button", "aria-label": "Dismiss", onclick: () => { dismissed.add(n.at); showLink(link, now) } }, "\u00d7"))))
}

/** The main host a linked computer's screens point to for the race and the event, or "" when this game is not linked. */
export const mainHostOf = (state) => state?.link?.host || ""
/** True when this computer is linked and the main host is answering it. */
export const mainHostUp = (state) => Boolean(state?.link?.host) && state.link.status === "ok"
export { hostLabel }

/** The game clock, or null when the state is missing or from an older server: callers show "Reconnecting". */
export function gameClock(state) {
  const c = state?.clock
  return c && typeof c.status === "string" ? c : null
}

/** Log any uncaught error with context and show a visible notice instead of a silent blank page. */
export function installErrorLogging(screen) {
  const notice = (err) => {
    console.error(`[podium] ${screen}: unexpected error`, err)
    if (document.getElementById("errorNotice")) return
    document.body.append(el("div", { id: "errorNotice", class: "error-notice" }, `Something went wrong on this ${screen} screen. It has been logged; reload the page if it does not recover.`))
    setTimeout(() => document.getElementById("errorNotice")?.remove(), 8000)
  }
  window.addEventListener("error", (e) => notice(e.error || e.message))
  window.addEventListener("unhandledrejection", (e) => notice(e.reason))
}

export const INSTRUCTIONS = {
  team: {
    title: "Teams",
    steps: [
      "Open any table on its iPad. First time: type your team name and tap Add your team. After that, tap your team in the list. Your team hub shows the four tables, your seconds found and your position.",
      "Read the brief first. It opens the first time you come to a table: the problem, the rules and the figures of every setting. Then Go to the choices. Read the brief on the mission card opens it again at any time.",
      "Talk to your Solutions Architect, then choose. Tap a setting and the game asks Are you sure? Back to the brief takes you to the part about that decision; Lock it in locks the choice for good. You get one go at each of the three choices.",
      "Before the third choice locks, the board shows only what your locked choices decide: for each target and cap, the band that is still possible. It narrows with every lock. Nothing on it says what the customer has now.",
      "The third lock gives your result at once: seconds found per lap, each target hit or missed, how it compares with the customer's setup, what would have found more time, and the principle behind the table.",
      "One budget for your whole team. Go over a table's CapEx or yearly OpEx cap and you take a time penalty on the ladder (0.10 to 0.40 s a lap), and the overspend comes out of the caps at the tables you have not finished yet. Those tables and your hub say by how much.",
      "In the zone? Make your case to your Solutions Architect in person: a strong argument can earn one upgrade worth 1–2%.",
      "Each table builds one part of your car: CFD is aero grip, Datacenter & Power is power, OEMs is consistency, Connectivity is the pit wall. A table you do not finish stays on the standard setup; over a cap or breaking an FIA rule costs you that attribute and a start penalty in the race.",
      "When you have done as many tables as you can, tap Enter the race on your hub. That locks your car. Then one tap on Drive and your team's iPad has the wheel: one iPad per team, and anyone else who opens your car watches.",
      "The pill in the corner says where your results go. Linked to the main host: every table and the big screen see what you do. Main host not reachable: carry on, this computer keeps everything and sends it when the link is back.",
    ],
  },
  driver: {
    title: "Drivers",
    steps: [
      "One iPad per team. Tap Drive on your team hub; or scan the QR code on the projector (or type the short address beside it) and tap your team. That device has the car: a second one is told so and watches. Reload the page, or lose the Wi-Fi for a moment, and the seat is still yours when you are back; the autopilot drives in between. If the iPad has died, the host frees the seat and another iPad can Take the wheel, even in the middle of the race.",
      "On a keyboard: Up accelerates, Down brakes (and backs the car up from a standstill), Left and Right steer. W, A, S and D do the same, and Space accelerates.",
      "On an iPad or a phone: slide your left thumb on the steering pad, and hold GO with your right; slide down to BRAKE. With one hand, GO alone gets you round: the car follows the road by itself. Hold the iPad in landscape to see more of the road ahead. The screen stays awake while you practise and race where the browser allows it; if the page says it cannot, set Auto-Lock to Never for the race. There is no sound.",
      "Every corner has a speed, set by your car's aero grip. When the pit wall says LIFT, lift off: the car brakes for you. The green line on the road is the fast way round: out wide, in to the corner, out wide again.",
      "Too fast and the car slides wide, over the kerb and into the barrier. A crash costs about four seconds, then you are back on the track; a very fast one damages the front wing. Nobody is out of the race.",
      "Twelve cars race: the teams, and grey computer cars that fill the grid. Go round them. If the pit wall says LIFT for a car ahead, lift (or go round): touch the back of it and you drop in behind it, slower; drive into it at speed and you crash. A car that runs into you costs you nothing.",
      "The picture is in 3D, from behind your car, in practice and in the race, on a device that can draw it. If you would rather see the circuit from above, tap 2D view (top left); tap 3D view to go back. A device that cannot keep up changes to the flat view by itself, and the car drives the same in both. If the button says 3D is off, this browser cannot draw 3D: tap it for the reason, or open the page in Chrome or Safari.",
      "Practise while you wait. The race is three laps from five red lights: the grid is the ladder, so most seconds found starts on pole, and the three best teams start ahead of every computer car.",
      "If nobody drives a car, or a driver's connection drops, the autopilot drives it at the pace the car deserves.",
      "The podium and the points are for the teams, by the order you finish in among yourselves. Your result also says how many computer cars you beat.",
    ],
  },
  architect: {
    title: "Solutions Architects (SA)",
    steps: [
      "On your own phone or laptop (never a team iPad) open the host page, enter the host PIN, pick your table and tap Open my table.",
      "Teams read the brief first, and every choice asks Are you sure? and sends them back to the brief and to you. Be at the table while they choose: help them reason, and leave the choice to them. Each team sees a dial's settings in its own order, so go by a setting's name, never its position.",
      "You see every team that has finished your table: its three choices, FIT, seconds found and whether it is in the zone or blew the budget. Nothing waits for you: a table counts the moment its third choice locks.",
      "Talk the result through with the team. The question on their screen is a good start.",
      "In the zone and well argued? Tap Add upgrade and pick one feature. One upgrade per team per table: it adds 1–2% to that part of their car and cannot be removed. Upgrades close when the race starts.",
      "A table that is not in the zone shows why (the missed target or the breach) and cannot be upgraded. A team that blew a budget at another table arrives at yours with smaller caps: your view says by how much.",
    ],
  },
  host: {
    title: "Session host",
    steps: [
      "Nothing to set up: the game is open the moment a page is open. Teams add themselves on the table iPads, and the budget level is Standard unless you change it before the first lock.",
      "The timer is optional. Start timer (40 minutes unless you change it), Pause, add or remove minutes, or Reset timer to go back to no timer. When a timer reaches zero every table locks; Start timer or Reset timer reopens play.",
      "Watch the progress grid: each team against each table is not started, 1 of 3, 2 of 3 or done with its seconds, FIT and any upgrade. A table over its CapEx or OpEx cap shows its time penalty, and the team's other tables show what came off their caps. Rename or remove a team to fix a typo. Add upgrade lets you add a Solutions Architect's upgrade at any table.",
      "iPads and the room, at the top of Host controls, shows the address iPads open and whether this game can be reached from other devices at all. A game started for this computer only cannot be: close it, start it again and answer 2 (the room). If the computer has several network addresses (a VPN, a second network) and the one shown does not open on an iPad, pick another there, or type the address yourself.",
      "The grid panel shows who has entered the race and which teams have an iPad in the seat (no iPad yet, iPad ready, practising). Start race whenever the room is ready: any team that has not entered is entered with the car it has, and a car with no iPad races on autopilot until one takes the wheel. Computer cars fill the grid to twelve (ten teams get two, three teams get nine): they are in the race and in the classification, and take no points and no place on the podium. Free seat releases a team's seat for a replacement iPad, before the start or during the race.",
      "The race is three laps, about two minutes. Then Show readouts. Clear the race reopens play and releases the grid. Restart the experience empties the game for the next group.",
      "Several computers, one event: each table's computer can run its own copy of the game, linked to one main host. Everything teams do on a linked computer goes to the main host, and the main host's game comes back to every computer. Run the event (the timer, the teams, the race, restart) from the main host's Host controls and show its Projector. The pill in the corner of every screen says whether that computer is linked, and how many changes are waiting if the main host cannot be reached.",
    ],
  },
  projector: {
    title: "Projector",
    steps: [
      "Shows the lap-time ladder as teams add themselves: a car moves right the moment its team finishes a table, and the ticker shows the latest results. The grid panel is the race lobby: one large QR code and a short address for the iPads, and for each team whether its iPad is in the seat yet (no iPad yet, iPad ready, practising).",
      "Start race needs the race password, which is the host PIN. First a flight over the circuit, then a grid walk: each team's car in turn, with its name, colour and grid place. Then five red lights, and every car moves live on the circuit with the timing tower beside it: the teams' cars in their colours with their names, the computer cars that fill the grid in grey. A car that crashes smokes and its line in the tower says CRASH until it is back.",
      "The race is shown in 3D, as a broadcast would: trackside cameras, a view from behind a car and one from high above, cutting to the leader, to close fights and to crashes, with a caption naming the car in shot and a small map of the circuit that always shows every car. Picture (top right) sets how much is drawn: 3D, automatic measures this computer and steps down by itself; Flat (2D) is the circuit from above. If the 3D view cannot run, the projector shows the 2D view and the race goes on.",
      "After the flag: the teams' podium (each step says how many computer cars that team beat) and the classification of every car, then readouts cycle through every team and What we learned; tap one to hold it on screen.",
    ],
  },
}

/** A button that opens the role's instructions in a drawer. */
export function instructionsButton(role) {
  return el("button", { class: "btn small-btn", onclick: () => openInstructions(role), "aria-label": "Instructions" }, "Instructions")
}

export function openInstructions(role) {
  document.getElementById("drawer")?.remove()
  const roles = role === "team" ? ["team", "driver", "architect"] : [role]
  const close = () => document.getElementById("drawer")?.remove()
  const drawer = el("div", { id: "drawer", class: "drawer-back", onclick: (e) => e.target.id === "drawer" && close() },
    el("div", { class: "drawer", role: "dialog", "aria-modal": "true" },
      ...roles.map((id) => el("section", {}, el("h2", {}, INSTRUCTIONS[id].title), el("ol", {}, INSTRUCTIONS[id].steps.map((s) => el("li", {}, s))))),
      el("button", { class: "btn primary", onclick: close }, "Close")))
  document.body.append(drawer)
}

/** How long a sheet that opens under a finger ignores taps: a double tap on a setting cannot reach "Lock it in". */
export const SURE_ARM_MS = 600

/**
 * "Are you sure?" before a choice locks. A sheet over the page (never the browser's confirm): it
 * names the decision and the setting tapped, says that it locks for good, and sends the team back
 * to the brief and to its Solutions Architect. The words are the same whichever setting was
 * tapped. Resolves "brief" (Back to the brief: the safer action, and where the focus starts),
 * "lock" (Lock it in) or null (Escape, the close button, a tap outside): only "lock" locks.
 *
 * The sheet is fixed over the page and changes nothing in it, so the page neither scrolls nor
 * shifts. Focus stays inside it and goes back to `returnTo` when it closes. For SURE_ARM_MS after
 * it opens it ignores taps and clicks, so a double tap on a setting cannot lock through it.
 */
export function confirmLock({ station, decision, option, returnTo = null }) {
  return new Promise((resolve) => {
    document.getElementById("sureDialog")?.remove()
    const openedAt = performance.now()
    const armed = () => performance.now() - openedAt >= SURE_ARM_MS
    const done = (value) => {
      document.removeEventListener("keydown", onKey, true)
      back.remove()
      if (returnTo?.isConnected) returnTo.focus({ preventScroll: true })
      resolve(value)
    }
    const act = (value) => () => armed() && done(value)
    const brief = el("button", { class: "btn primary big-btn", id: "sureBrief", type: "button", onclick: act("brief") }, WORDS.backToBrief)
    const lock = el("button", { class: "btn go big-btn", id: "sureLock", type: "button", onclick: act("lock") }, WORDS.lockItIn)
    const close = el("button", { class: "btn small-btn quiet sure-close", id: "sureClose", type: "button", "aria-label": "Close without locking", onclick: act(null) }, "✕")
    const sheet = el("div", { class: "drawer confirm sure fresh", role: "alertdialog", "aria-modal": "true", "aria-labelledby": "sureTitle", "aria-describedby": "sureText" },
      close,
      el("h2", { id: "sureTitle" }, WORDS.areYouSure),
      el("p", { class: "sure-choice", id: "sureChoice" }, `${decision.name}: `, el("b", {}, option.name)),
      el("div", { id: "sureText" },
        el("p", {}, "This locks the choice for your team. It cannot be changed."),
        el("p", {}, `Before you lock it: go back to the brief for ${station.name}, and talk it through with your Solutions Architect.`)),
      el("div", { class: "sure-actions" }, brief, lock))
    const back = el("div", { id: "sureDialog", class: "drawer-back sure-back", onclick: (e) => e.target === back && armed() && done(null) }, sheet)
    const order = [brief, lock, close]
    function onKey(e) {
      if (e.key === "Escape") {
        e.preventDefault()
        e.stopPropagation()
        return done(null)
      }
      /* Enter and Space act on the focused button once the sheet is armed; until then they do nothing (a key held down on the setting cannot lock). */
      if ((e.key === "Enter" || e.key === " ") && !armed()) return e.preventDefault()
      if (e.key !== "Tab") return
      e.preventDefault()
      const at = order.indexOf(document.activeElement)
      order[(at + (e.shiftKey ? order.length - 1 : 1) + order.length) % order.length].focus({ preventScroll: true })
    }
    document.addEventListener("keydown", onKey, true)
    document.body.append(back)
    brief.focus({ preventScroll: true })
    setTimeout(() => sheet.classList.remove("fresh"), SURE_ARM_MS)
  })
}

/** A confirmation dialog that returns a promise (iPad Safari blocks window.confirm in some kiosk modes). */
export function confirmDialog(text, yes = "Yes", no = "Cancel") {
  return new Promise((resolve) => {
    const done = (value) => {
      back.remove()
      resolve(value)
    }
    const back = el("div", { class: "drawer-back" },
      el("div", { class: "drawer confirm" }, el("p", {}, text),
        el("div", { class: "row" }, el("button", { class: "btn danger", onclick: () => done(true) }, yes), el("button", { class: "btn", onclick: () => done(false) }, no))))
    document.body.append(back)
  })
}

/* ------------------------------------------------------------ shared station components (one look on every table) */

/** One vocabulary for the same action on every table, the host and the projector. */
export const WORDS = {
  chooseTeam: "Choose your team",
  addTeam: "Add your team",
  noTimer: "No timer",
  hostPin: "Host PIN",
  switchTeam: "Switch team",
  teamHub: "Team hub",
  mission: "Mission",
  scenario: "Scenario",
  secondsFound: "Seconds found per lap",
  fit: "FIT",
  inZone: "In the zone",
  close: "Close",
  offTarget: "Off target",
  notAllowed: "Not allowed",
  overCap: "Over the cap",
  standardSetup: "The standard setup",
  howProviderHelps: "How a provider helps",
  principle: "The principle",
  oneShot: "Read the brief, talk to your SA, choose, confirm. A locked choice is final.",
  tapToChoose: "Tap a setting to choose",
  hintWaits: "The bands show what is still possible. The result comes with the third lock.",
  areYouSure: "Are you sure?",
  backToBrief: "Back to the brief",
  lockItIn: "Lock it in",
  readBrief: "Read the brief",
  goToChoices: "Go to the choices",
  comparedWithToday: "Compared with the customer's setup today",
  budgetBlown: "Budget blown",
  locked: "Locked",
  lockedCount: (n, of = 3) => `Locked ${n} of ${of}`,
  allLocked: "All three locked",
  nextTable: "Next table",
  foundMore: "What would have found more time",
  winningSetup: "Nothing: that is a winning setup.",
  talkItThrough: "Talk it through with your Solutions Architect",
  makeYourCase: "In the zone: make your case to your Solutions Architect for an upgrade",
  addUpgrade: "Add upgrade",
  solutionsArchitect: "Solutions Architect",
  sa: "SA",
  notStarted: "Not started",
  done: "Done",
  finished: "Finished",
  notPlayed: "Not played",
  returnHome: "Return to home",
  instructions: "Instructions",
  runRace: "Start race",
  enterRace: "Enter the race",
  onGrid: "On the grid",
  drive: "Drive",
  racePassword: "Race password",
}

/** Primary (one per screen), secondary (default), go (positive) or danger buttons, all the same size. */
export function button(label, onclick, { kind = "secondary", disabled = false, small = false, title } = {}) {
  const cls = ["btn", kind === "secondary" ? "" : kind, small ? "small-btn" : ""].filter(Boolean).join(" ")
  return el("button", { class: cls, onclick, disabled, title }, label)
}

/** The one banner for locked, time-up, not-in-play and reconnecting states. */
export function stateBanner(text, tone = "warn") {
  return text ? el("div", { class: `state-banner ${tone}`, role: "status" }, text) : null
}

/** A QR code for an address, as an SVG a phone camera can read; null when the address is too long to encode. */
export function qrImage(text, label = "QR code") {
  const matrix = qrMatrix(text)
  if (!matrix) return null
  const { d, side } = qrPath(matrix)
  const svg = document.createElementNS("http://www.w3.org/2000/svg", "svg")
  svg.setAttribute("viewBox", `0 0 ${side} ${side}`)
  svg.setAttribute("class", "qr")
  svg.setAttribute("role", "img")
  svg.setAttribute("aria-label", label)
  svg.setAttribute("shape-rendering", "crispEdges")
  svg.innerHTML = `<rect width="${side}" height="${side}" fill="#fff"/><path d="${d}" fill="#000"/>`
  return svg
}

export function teamChip(team) {
  return el("span", { class: "team-chip" }, el("i", { style: `background:${team.color}` }), team.name)
}

/**
 * Replace a container's children without moving the page: the scroll position is captured before
 * and restored after, in the same frame, so an unavoidable rebuild never snaps the reader back to
 * the top. If the new content is shorter the browser clamps, which is the best any rebuild can do.
 */
export function replaceKeepingScroll(container, ...children) {
  const x = window.scrollX
  const y = window.scrollY
  const active = document.activeElement
  const focusId = active && active !== document.body ? active.id : ""
  container.replaceChildren(...children.flat().filter(Boolean))
  if (focusId) document.getElementById(focusId)?.focus?.({ preventScroll: true })
  if (window.scrollX !== x || window.scrollY !== y) window.scrollTo(x, y)
}

/** Set a node's text only when it changed, so live updates never disturb layout or selection. */
export function setText(node, text) {
  if (node && node.textContent !== String(text)) node.textContent = String(text)
}

/**
 * Rebuild one region of a page only when its content key changes. `build()` returns the new
 * children; the region keeps its node (and the page its scroll position) when the key matches.
 * Returns true when the region was rebuilt.
 */
export function patchSlot(slot, key, build) {
  if (!slot) return false
  const next = String(key)
  if (slot.dataset.key === next) return false
  slot.dataset.key = next
  replaceKeepingScroll(slot, build())
  return true
}

