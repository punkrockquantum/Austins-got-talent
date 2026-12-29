/**
 * The driver's page: one member of each team drives the car the team built, and really drives it.
 * On a keyboard: Up accelerates, Down brakes (and reverses from a standstill), Left and Right
 * steer; W, A, S, D do the same and Space accelerates. On a touch screen: a steering pad under the
 * left thumb, GO over BRAKE under the right, and touching anywhere else accelerates too. With no
 * steering the car follows the road, so a first-timer can finish; using the whole road is faster.
 * A braking cue from the pit wall says when to lift, and lifting on it brakes the car.
 *
 * This browser simulates its own car with the shared physics (race/physics.js), reports where it is
 * a few times a second, and draws everyone else from the live snapshot those reports return. Without
 * the seat it watches the team's car instead. Before the start the driver can practise.
 *
 * This file is the page: the lobby, the seat, and the loop that steps the car on the race clock.
 * The parts it runs are under race/: the hands (input.js), the network (net.js), every car on the
 * track (field.js), what a crash looks like (effects.js), the instruments (hud.js) and the
 * renderer that draws it all (renderer.js), which is downloaded when the driving view first opens
 * and which the car never waits for.
 */
import { LAP_M } from "/js/race/track.js"
import { carSetup, createCar, step, contactWith, closingOn, autopilot, keepUp, brakeCue, ASLEEP_S, RACE_M } from "/js/race/physics.js"
import { LIGHTS } from "/js/race/raceday.js"
import { carFor } from "/js/car.js"
import { carBars } from "/js/carview.js"
import { teamsOnly } from "/js/results.js"
import { raceTime } from "/js/report.js"
import { carIcon, carMark } from "/js/f1car.js"
import { raceFeed, LOST_MS, REFUSED_MAX } from "/js/race/net.js"
import { createField, setGrid, nextLine, placeField } from "/js/race/field.js"
import { createEffects, feel, fade, clearMarks } from "/js/race/effects.js"
import { createInput } from "/js/race/input.js"
import { createHud } from "/js/race/hud.js"
import { loadRenderer, newScene } from "/js/race/renderer.js"
import { createPicture, pictureMenu } from "/js/race/picture.js"
import { el, post, watchState, gameClock, installErrorLogging, instructionsButton, patchSlot, setText, qrImage, WORDS, mainHostOf, mainHostUp, hostLabel } from "/js/ui.js"

installErrorLogging("driver")

const params = new URLSearchParams(location.search)
const app = document.getElementById("app")
const view = document.getElementById("driveView")
const nodes = Object.fromEntries(["hudPos", "hudOf", "hudLap", "hudGap", "hudSpeed", "lights", "cue", "cueWord", "cueSub", "cueBar", "driveNote", "driveExit", "takeWheel", "viewSwitch", "padSteer", "padKnob", "padPedals", "padGo", "padBrake"].map((id) => [id, document.getElementById(id)]))
document.getElementById("tools").replaceChildren(pictureMenu(() => picture), instructionsButton("driver"))

const calm = matchMedia("(prefers-reduced-motion: reduce)").matches

let state = null
let teamId = params.get("team") || ""
/** Arriving from the hub's Drive button: take the seat on arrival if it is free, once. */
let takeOnArrival = params.get("take") === "1"
/** This browser's seat token for this game and team, if it holds the seat. */
let token = ""
let shape = ""
/** The car this browser simulates (the race, or practice), and the setup it runs on. */
let mine = null
let setup = null
let practising = false

const toast = (text) => {
  const node = el("div", { class: "toast" }, text)
  document.body.append(node)
  setTimeout(() => node.remove(), 2600)
}
const seatKey = () => `podium-seat-${state.id}-${teamId}`
const team = () => state?.teams.find((t) => t.id === teamId) || null
const entry = () => state?.race?.grid.find((g) => g.id === teamId) || null
const driving = () => Boolean(state?.race && !state.race.result && token && entry())

/* The network: the game's clock, the live race, this car's reports. */
const feed = raceFeed({
  onSeatLost() {
    localStorage.removeItem(seatKey())
    token = ""
  },
  onDone: () => watcher.refresh(),
})
const raceT = () => (feed.now() - state.race.startsAt) / 1000
/** Who this browser reports as: filled in place, so a report makes no garbage. */
const SEAT = { team: "", token: "" }

const watcher = watchState((next, off) => {
  state = next
  feed.fromState(off)
  if (!gameClock(state)) return
  token = teamId ? localStorage.getItem(seatKey()) || "" : ""
  /* A seat the game no longer knows (the host freed it, or the race was cleared) is not ours any more. */
  if (token && !state.seats?.[teamId]) {
    localStorage.removeItem(seatKey())
    token = ""
  }
  if (takeOnArrival && team()) {
    takeOnArrival = false
    history.replaceState(null, "", `${location.pathname}?team=${encodeURIComponent(teamId)}`)
    if (!token && !state.seats?.[teamId] && !state.race?.result && !mainHostOf(state)) seat("claim")
  }
  render()
})

/* The driver's hands, the instruments, every car on the track, and what a crash looks like. */
const input = createInput({ view, steer: nodes.padSteer, knob: nodes.padKnob, pedals: nodes.padPedals, go: nodes.padGo, brake: nodes.padBrake })
const hud = createHud(nodes, view)
const grid = createField()
const fx = createEffects()
const scene = newScene()
scene.calm = calm
scene.fx = fx
/** Every car on the track, and the race clock it was last placed at: contact reads how far each has moved on since. */
let field = grid.cars
let fieldT = 0

/**
 * The renderer: downloaded the first time the driving view is wanted (and asked for as soon as a
 * team is chosen, so it is there well before the lights). Until it has arrived, and if it never
 * does, the car is still stepped and reported: only the picture waits.
 */
let renderer = null
let wanted = false
/** How many times the picture has failed: after a few it is left off, and the instruments carry on alone. */
let failures = 0
const FAILURES_MAX = 3
/**
 * The 3D view, on top of the flat one, for a device that can draw it (picture.js). One tap on the
 * driving view swaps between the two, and the choice stays on this device.
 */
const picture = createPicture({
  view: "driver", host: view, calm, touch: () => input.touch,
  changed(p) {
    setText(nodes.viewSwitch, switchWord(p))
    nodes.viewSwitch.title = p.why
    const menu = document.getElementById("pictureChoice")
    if (menu && p.available && menu.value !== p.choice) menu.value = p.choice
  },
})
/** The 3D view was wanted and is not shown: it stopped, or could not keep up. */
const gaveUp = (p) => p.choice !== "2d" && p.state === "flat" && p.why !== ""
/** The button always says where the picture stands: a flat view with no word about it looks like a fault. */
function switchWord(p) {
  if (!p.available) return "3D is off: why?"
  if (gaveUp(p)) return "Try 3D again"
  return p.choice === "2d" ? "3D view" : "2D view"
}
let lastThree = "auto"
nodes.viewSwitch.addEventListener("click", () => {
  if (!picture.available) return picture.explain()
  if (gaveUp(picture)) return picture.choose(picture.choice)
  if (picture.choice !== "2d") lastThree = picture.choice
  return picture.choose(picture.choice === "2d" ? lastThree : "2d")
})
nodes.viewSwitch.classList.remove("hidden")
setText(nodes.viewSwitch, switchWord(picture))

function wantRenderer() {
  picture.start()
  if (wanted || failures >= FAILURES_MAX) return
  wanted = true
  loadRenderer("chase2d")
    .then((mod) => { renderer = mod.create({ road: document.getElementById("road"), mini: document.getElementById("miniMap") }) })
    .catch((err) => {
      wanted = false
      failures += 1
      console.error("[podium] the driving view could not be loaded", err)
    })
}

const viewOpen = () => !view.classList.contains("hidden")

/* ------------------------------------------------------------ the lobby: choose a team, take the seat, see the car */

function renderChooser() {
  if (shape !== "choose") {
    shape = "choose"
    app.replaceChildren(el("div", { class: "workspace-single" }, el("div", { class: "panel step-zero" },
      el("h2", {}, "Who are you driving for?"), el("p", { class: "muted" }, "One iPad per team drives the car the team built. Tap your team: this device then has its car."),
      el("div", { id: "driveTeams" }))))
  }
  patchSlot(document.getElementById("driveTeams"), JSON.stringify(state.teams.map((t) => [t.id, t.name, t.color, Boolean(state.seats?.[t.id])])), () => (state.teams.length
    ? el("div", { class: "team-grid" }, state.teams.map((t) => el("button", { class: "team-button", "data-team": t.id, "data-seat": state.seats?.[t.id] ? "taken" : "free", onclick: () => chooseTeam(t.id) }, el("i", { style: `background:${t.color}` }), el("b", {}, t.name), el("span", {}, state.seats?.[t.id] ? "Taken: another device has this car. Tap to watch" : "Free: tap to take the wheel"))))
    : el("p", { class: "muted", id: "noTeams" }, "No teams yet. Teams add themselves on the table iPads.")))
}

/** One tap: the team is chosen and, when its seat is free, this device is in it. A team that is taken is watched. */
function chooseTeam(id) {
  teamId = id
  history.replaceState(null, "", `${location.pathname}?team=${encodeURIComponent(id)}`)
  token = localStorage.getItem(seatKey()) || ""
  shape = ""
  render()
  if (!token && !state.seats?.[id] && !state.race?.result) seat("claim")
}

async function seat(action) {
  try {
    const res = await post(`/api/teams/${teamId}/seat`, { action, token }, false)
    token = res.seat ? res.token : ""
    if (token) localStorage.setItem(seatKey(), token)
    else localStorage.removeItem(seatKey())
    watcher.refresh()
    render()
  } catch (err) {
    toast(err.message)
    watcher.refresh()
  }
}

/** Tell the lobby on the projector that this car's driver is practising (or has stopped). Nothing depends on it arriving. */
const sayPractice = (on) => token && post(`/api/teams/${teamId}/seat`, { action: "practice", token, on }, false).catch(() => {})

/**
 * Keep the screen awake while the driving view is open, where the browser can (a secure address:
 * https, or this computer itself). A lock is dropped when the page is hidden, so it is asked for
 * again when the page comes back.
 */
let wake = null
async function keepAwake(on) {
  try {
    if (on && !wake && navigator.wakeLock && document.visibilityState === "visible") {
      const lock = await navigator.wakeLock.request("screen")
      wake = lock
      lock.addEventListener("release", () => { if (wake === lock) wake = null })
    } else if (!on && wake) {
      const lock = wake
      wake = null
      await lock.release()
    }
  } catch {
    wake = null
  }
}
document.addEventListener("visibilitychange", () => keepAwake(viewOpen()))

/** What this device could do better for its driver, in plain words: shown in the lobby, before the race. */
function driveHints() {
  const hints = []
  if (!navigator.wakeLock) hints.push(["wake", "This page cannot keep the screen awake at this address. Before the race, set Auto-Lock to Never (Settings, Display & Brightness), or the screen may dim while you wait for the lights."])
  if (input.touch && matchMedia("(orientation: portrait)").matches) hints.push(["turn", "Turn this device to landscape for a longer view of the road ahead."])
  if (input.touch && navigator.standalone === false) hints.push(["home", "For a full screen with no address bar: before you take the wheel, tap Share, then Add to Home Screen, and open Podium from there."])
  return hints
}

const keycap = (label, cls = "") => el("kbd", { class: `keycap ${cls}`.trim() }, label)
/** The controls for the device in the driver's hands: the arrow keys drawn for a keyboard, the thumb pads for a touch screen. */
function controlsCard() {
  if (input.touch) {
    return el("div", { class: "controls-card touch", id: "controlsTouch" },
      el("div", { class: "controls-phone", "aria-hidden": "true" },
        el("span", { class: "controls-pad steer" }, "◀  ▶"), el("span", { class: "controls-pad go" }, "GO"), el("span", { class: "controls-pad brake" }, "BRAKE")),
      el("ul", { class: "controls-list" },
        el("li", {}, el("b", {}, "Right thumb: "), "hold ", el("b", {}, "GO"), " to accelerate, slide down to ", el("b", {}, "BRAKE"), "."),
        el("li", {}, el("b", {}, "Left thumb: "), "slide left and right to steer."),
        el("li", {}, el("b", {}, "One hand? "), "GO alone gets you round: the car follows the road. Steering is what makes it fast.")))
  }
  return el("div", { class: "controls-card keys", id: "controlsKeys" },
    el("div", { class: "controls-keys", "aria-hidden": "true" },
      el("div", { class: "keys-row" }, keycap("↑")),
      el("div", { class: "keys-row" }, keycap("←"), keycap("↓"), keycap("→"))),
    el("ul", { class: "controls-list" },
      el("li", {}, keycap("↑"), " accelerate  ", keycap("↓"), " brake, and reverse from a standstill"),
      el("li", {}, keycap("←"), " ", keycap("→"), " steer"),
      el("li", { class: "muted" }, "W A S D do the same, and Space accelerates.")))
}

function renderLobby(t) {
  if (shape !== `lobby:${t.id}:${input.touch}`) {
    shape = `lobby:${t.id}:${input.touch}`
    app.replaceChildren(el("div", { class: "workspace-single" },
      el("section", { class: "panel drive-lobby", id: "driveLobby" },
        el("div", { class: "hub-team" }, carIcon({ color: t.color, mark: carMark(t), width: 92 }), el("h2", { id: "driveTeam" }, t.name),
          el("a", { class: "btn small-btn quiet link-btn", href: "/station.html", id: "backToHub" }, WORDS.teamHub)),
        el("div", { id: "seatSlot" }),
        el("div", { id: "hintSlot" }),
        el("h3", {}, "How to drive"),
        controlsCard(),
        el("ol", { class: "drive-how", id: "driveHow" },
          el("li", {}, "Every corner has a speed. When the pit wall says ", el("b", {}, "LIFT"), ", lift off: the car brakes for you."),
          el("li", {}, "Too fast and the car slides wide, over the kerb and into the barrier. A crash costs about four seconds; nobody is out of the race."),
          el("li", {}, "The green line on the road is the fast way round: out wide, in to the corner, out wide again. Three laps."),
          el("li", {}, "Twelve cars race: the teams, and grey computer cars that fill the grid. Go round them, or lift when the pit wall says LIFT for a car ahead: touch it and you lose speed, drive into the back of it and you crash.")),
        el("h3", {}, "Your car"), el("div", { id: "carSlot" }))))
  }
  const seatHeld = Boolean(state.seats?.[t.id])
  const raceOn = Boolean(state.race)
  patchSlot(document.getElementById("seatSlot"), JSON.stringify([seatHeld, Boolean(token), raceOn, Boolean(t.entered)]), () => {
    const status = t.entered ? "Your team is on the grid. The host starts the race when the room is ready." : "Your team has not entered yet: enter from the team hub, or the host's start enters you with the car you have."
    if (token) return el("div", { class: "seat mine", id: "seatMine" },
      el("b", {}, "You are the driver."), el("span", {}, status),
      el("div", { class: "actions" },
        el("button", { class: "btn primary big-btn", id: "practise", onclick: startPractice }, "Practise while you wait"),
        el("button", { class: "btn small-btn quiet", id: "releaseSeat", onclick: () => seat("release") }, "Give up the seat")))
    if (seatHeld) return el("div", { class: "seat taken", id: "seatTaken" }, el("b", {}, "Another device is driving for this team."), el("span", {}, "One iPad per team: you will watch the race from here. The driver can give up the seat, or the host can free it for this device."))
    return el("div", { class: "seat free", id: "seatFree" },
      el("b", {}, "This car has no driver yet."), el("span", {}, `${status} Without a driver the autopilot races it.`),
      el("button", { class: "btn primary big-btn", id: "claimSeat", onclick: () => seat("claim") }, "Take the wheel"))
  })
  const hints = driveHints()
  patchSlot(document.getElementById("hintSlot"), JSON.stringify(hints.map((h) => h[0])), () => (hints.length ? el("ul", { class: "drive-hints", id: "driveHints" }, hints.map(([id, text]) => el("li", { "data-hint": id }, text))) : null))
  const car = carFor(t, state.settings.budget, state.settings.stations)
  patchSlot(document.getElementById("carSlot"), JSON.stringify(car.attributes.map((a) => [a.id, a.pct, a.reason])), () => carBars(car))
}

function renderResult(t) {
  const row = state.race.result.classification.find((c) => c.id === t.id)
  const key = `result:${t.id}:${state.race.startsAt}`
  if (shape === key) return
  shape = key
  const time = raceTime(row?.time)
  const teams = teamsOnly(state.race.result.classification).length
  app.replaceChildren(el("div", { class: "workspace-single" }, el("section", { class: "panel drive-lobby", id: "driveResult" },
    el("div", { class: "hub-team" }, carIcon({ color: t.color, mark: carMark(t), width: 92 }), el("h2", {}, t.name)),
    row ? el("div", { class: "hub-stats" },
      el("div", { class: "hub-stat big" }, el("b", { id: "resultPos" }, `P${row.teamPosition}`), el("span", {}, `of ${teams} team${teams === 1 ? "" : "s"}`)),
      row.npcs ? el("div", { class: "hub-stat" }, el("b", { id: "resultBeat" }, `${row.beat} of ${row.npcs}`), el("span", {}, "computer cars beaten")) : null,
      el("div", { class: "hub-stat" }, el("b", {}, time), el("span", {}, row.driver ? "driven" : "on autopilot")),
      el("div", { class: "hub-stat" }, el("b", {}, `P${row.grid}`), el("span", {}, "on the grid"))) : el("p", {}, "This team did not race."),
    el("a", { class: "btn primary big-btn link-btn", id: "readoutLink", href: `/race.html?team=${encodeURIComponent(t.id)}` }, "Open your readout"))))
}

/* ------------------------------------------------------------ the car: stepped on the race clock, whatever the screen does */

/** Place every car for this frame; `own` is this browser's car while it is driving it. */
function place(t, own) {
  const key = practising ? `practice:${teamId}` : `race:${state.race?.startsAt}:${state.race?.grid.length}`
  if (key !== grid.key) {
    const t0 = team()
    setGrid(grid, key, practising ? [{ id: teamId, name: t0?.name || "", color: t0?.color || "#e10600", slot: 1, car: null, hold: 0 }] : state.race?.grid || [], teamId)
  }
  placeField(grid, t, feed.now(), feed.snap, frameS, own, input.now.brake > 0 || (input.now.throttle === 0 && Boolean(own) && own.v > 1))
  field = grid.cars
  fieldT = grid.t
}

/**
 * Contact is decided here, for this browser's car only, against every other car where this page
 * has it: a touch or a crash is this driver's to pay for. The others are never moved by it. They
 * were placed when the last frame was drawn and have moved on since, each at its own speed.
 */
const touchOthers = () => contactWith(mine, field, mine.t - fieldT)

/**
 * The pit wall watches the road ahead as well as the corners: closing fast on a car on this car's
 * line, it says LIFT, and lifting brakes the car as it does for a corner. Going round is the other
 * answer. `cue` is the corner's cue (or null); a corner that already says LIFT is left as it is.
 */
const AHEAD = { inS: 0, lift: true, target: 0, left: false, ahead: true }
const OTHER = { dist: 0, lat: 0, v: 0, crashed: false }
function carAhead(cue) {
  if (cue?.lift || !mine || !driving() || mine.finished) return cue
  for (let i = 0; i < field.length; i++) {
    const c = field[i]
    if (c.me || c.f !== null || c.passing) continue
    OTHER.dist = c.d
    OTHER.lat = c.lat
    OTHER.v = c.v
    OTHER.crashed = c.crashed
    if (!closingOn(mine, OTHER)) continue
    AHEAD.target = c.v
    return AHEAD
  }
  return cue
}

/** One step of this browser's car, and what the driver sees of it. `alone` skips contact (practice, and a gap the page slept through). */
let lastCue = null
function drive(hands, alone = false) {
  const wasCrashed = mine.crash > 0
  const wasSurface = mine.surface
  step(mine, setup, hands)
  feel(fx, mine, wasCrashed, wasSurface, alone ? 0 : touchOthers())
}

/**
 * Advance this browser's car to the race clock, however many steps the frame owes: the driver's
 * hands, or the autopilot across a gap the page slept through (as the server's covers it).
 */
const driveStep = (asleep) => drive(asleep ? autopilot(mine, setup) : input.read(lastCue, mine), asleep)
function advance(t) {
  if (mine) keepUp(mine, t, driveStep)
}

/**
 * Taking a car over part-way through a race: a page that was reloaded, an iPad that replaces one
 * the host freed, or a car whose reports the officials stopped taking. The car here starts from
 * where the officials have it (the autopilot has been driving it), not from the grid, so the
 * driver carries on from that point and the next report is one the officials accept.
 */
const RESUME_AFTER_S = 1
let resuming = false
let wasSeated = false
function resumeFromOfficials() {
  resuming = true
  feed.restart()
}
function takeOver(snap) {
  const g = entry()
  let c = null
  for (let i = 0; i < snap.cars.length; i++) if (snap.cars[i].id === teamId) c = snap.cars[i]
  resuming = false
  if (!g || !c) return
  mine = createCar({ slot: g.slot, hold: g.hold })
  mine.t = Math.max(0, snap.t)
  mine.dist = c.d
  mine.v = Math.max(0, c.v)
  mine.lat = Number.isFinite(c.l) ? c.l : Number.isFinite(grid.focus?.lat) ? grid.focus.lat : 0
  if (c.f !== null) {
    mine.dist = RACE_M
    mine.v = 0
    mine.finished = true
    mine.finishT = c.f
  }
}

function startPractice() {
  const t = team()
  if (!t || state.race) return
  setup = carSetup(carFor(t, state.settings.budget, state.settings.stations).values)
  mine = createCar({ slot: 1, hold: 0 })
  practiceT = 0
  practising = true
  grid.key = ""
  shape = ""
  sayPractice(true)
  render()
}

function stopPractice() {
  sayPractice(false)
  practising = false
  mine = null
  grid.key = ""
  shape = ""
  input.releaseAll()
  render()
}
nodes.driveExit.addEventListener("click", stopPractice)
nodes.takeWheel.addEventListener("click", () => seat("claim"))

/** One step of practice: round and round the lap, alone. */
function practiceStep() {
  drive(input.read(lastCue, mine), true)
  if (mine.dist >= LAP_M) mine.dist -= LAP_M
}

/** The frame's picture and instruments, from the car as it now stands. `own` is this browser's car while it is driving it; returns the pit wall's cue for the corner ahead. */
function show(t, own) {
  place(t, own)
  const cue = own && !own.finished && own.crash <= 0 ? brakeCue(own, setup) : null
  scene.now = feed.now()
  scene.frameS = frameS
  scene.t = t
  scene.cars = field
  scene.focus = grid.focus
  scene.own = own
  scene.cue = cue
  scene.touch = input.touch
  const three = picture.draw(scene)
  if (renderer) {
    try {
      if (three) renderer.map(scene)
      else renderer.draw(scene)
    } catch (err) {
      /* A picture that cannot be drawn never stops the car: the page goes on without it and asks for a fresh one. */
      console.error("[podium] the driving view stopped drawing", err)
      renderer = null
      wanted = false
      failures += 1
      wantRenderer()
    }
  }
  return cue
}

function instruments(cue, t) {
  const me = grid.focus
  hud.standing(field, me, mine, practising, fx.touches)
  hud.speed(me?.v || 0)
  hud.cue(cue, mine, Boolean(mine) && (driving() || practising) && !mine.finished && (practising || t >= 0), fx.bumped, input.touch, setup?.cueLeadS || 1)
}

let lastFrame = performance.now()
/** The seconds the last frame took, as they really were: everything that moves on the screen moves by time, not by frames. A page that slept counts ASLEEP_S, no more. */
let frameS = 0
/** The practice clock: it keeps time with the wall clock while the page is awake. */
let practiceT = 0
function frame(stamp) {
  const elapsed = Math.min(ASLEEP_S, Math.max(0, (stamp - lastFrame) / 1000))
  lastFrame = stamp
  frameS = elapsed
  try {
    if (viewOpen() && state) {
      fade(fx, elapsed)
      if (practising) {
        /* Practice runs on its own clock, lap after lap, at the same speed on every screen: a slow one makes more steps to a frame, not a slower car. */
        practiceT += elapsed
        keepUp(mine, practiceT, practiceStep)
        lastCue = show(0, mine)
        instruments(lastCue, 0)
        hud.lights(null)
        hud.note(input.touch ? "Practice: GO, BRAKE and steer. The race starts when the host says so." : "Practice: ↑ accelerate, ↓ brake, ← → steer. The race starts when the host says so.")
      } else if (state.race && !state.race.result && !mainHostOf(state)) {
        const t = raceT()
        const seated = driving()
        /* A seat taken after the start, or reports the officials no longer take: carry on from where they have the car. */
        if (seated && ((!wasSeated && t > RESUME_AFTER_S) || feed.refused >= REFUSED_MAX)) resumeFromOfficials()
        wasSeated = seated
        if (resuming && feed.snap) takeOver(feed.snap)
        if (seated && !resuming) advance(t)
        nextLine(grid, seated)
        SEAT.team = teamId
        SEAT.token = token
        feed.exchange(Date.now(), seated, seated && !resuming && t >= 0 ? mine : null, SEAT)
        hud.lights(t)
        lastCue = carAhead(show(t, seated ? mine : null))
        instruments(lastCue, t)
        const g = entry()
        const lost = Date.now() - feed.lastAnswer > LOST_MS && t > -6
        hud.note(!g ? "This team is not on the grid." : lost ? "No answer from the game: check this device's connection. The autopilot has your car until it is back." : t < 0 ? (seated ? (t < -(LIGHTS + 1) ? "On the grid. The room is meeting the teams: five red lights next." : "Lights out and away we go: accelerate when the five red lights go out.") : "Watching: the autopilot or another device drives this car.")
          : mine?.finished && seated ? "Finished! Waiting for the others." : seated ? (resuming ? "Taking over from the autopilot…" : t < g.hold ? `FIA start penalty: held for ${g.hold.toFixed(1)} s` : "") : state.seats?.[teamId] ? "Watching: another device is driving this car." : "Watching: the autopilot has this car. Tap Take the wheel to drive it.")
      }
    }
  } catch (err) {
    console.error("[podium] drive frame", err)
  }
  requestAnimationFrame(frame)
}
requestAnimationFrame(frame)

/* ------------------------------------------------------------ render */

/**
 * On a linked computer the race is run on the main host, so driving happens there: this page
 * says so and gives the way, and never shows a seat it could not keep.
 */
function renderElsewhere() {
  const host = mainHostOf(state)
  const up = mainHostUp(state)
  const url = `${host}/drive.html${team() ? `?team=${encodeURIComponent(teamId)}` : ""}`
  view.classList.add("hidden")
  app.classList.remove("hidden")
  document.body.classList.remove("driving")
  if (shape !== "elsewhere") {
    shape = "elsewhere"
    app.replaceChildren(el("div", { class: "workspace-single" }, el("div", { class: "panel elsewhere", id: "driveElsewherePage" }, el("div", { id: "elsewhereSlot" }))))
  }
  patchSlot(document.getElementById("elsewhereSlot"), JSON.stringify([url, up]), () => [
    el("h2", {}, "Drive on the main host"),
    el("p", {}, "This computer is linked to a main host, and the race is run there. Your car is driven from the main host's page."),
    up ? el("a", { class: "btn primary big-btn link-btn", id: "driveOnMain", href: url }, WORDS.drive)
      : el("p", { class: "state-banner info", id: "driveUnreachable", role: "status" }, "This computer cannot reach the main host right now, so it cannot drive. Use a phone: scan this code, or type the address under it."),
    qrImage(url, "QR code: drive on the main host"),
    el("p", { class: "muted" }, `${hostLabel(host)}/drive.html`),
  ])
}

function render() {
  if (!state || !gameClock(state)) return
  if (mainHostOf(state)) return renderElsewhere()
  const t = team()
  setText(document.getElementById("driveTitle"), t ? t.name : "Drive")
  setText(document.getElementById("driveSub"), t ? (token ? "You are the driver" : "Watching") : "One driver per team")
  const racing = Boolean(state.race && !state.race.result)
  /* The race takes over from practice the moment the host starts it. */
  if (racing && practising) {
    practising = false
    mine = null
    grid.key = ""
  }
  const showView = Boolean(t) && (racing || practising)
  if (!showView && viewOpen()) input.releaseAll()
  view.classList.toggle("hidden", !showView)
  app.classList.toggle("hidden", showView)
  document.body.classList.toggle("driving", showView)
  nodes.driveExit.classList.toggle("hidden", !practising)
  /* A car with no device at its wheel can be taken over during the race: a late iPad, or a replacement for one the host freed. */
  nodes.takeWheel.classList.toggle("hidden", !(racing && t && !token && !state.seats?.[teamId] && entry()))
  keepAwake(showView)
  if (!t) {
    teamId = ""
    return renderChooser()
  }
  /* A team is chosen: the driving view will be wanted, so its renderer is fetched now, behind the lobby. */
  wantRenderer()
  if (racing) {
    const g = entry()
    if (g && (!mine || shape !== `race:${state.race.startsAt}`)) {
      /* A page that comes to a race already running picks its car up from the officials (see takeOver); one whose race was restarted on a new clock while it drove starts again from the grid. */
      if (!mine) wasSeated = false
      shape = `race:${state.race.startsAt}`
      setup = carSetup(g.car)
      mine = createCar({ slot: g.slot, hold: g.hold })
      feed.restart()
      clearMarks(fx)
      grid.key = ""
      resuming = false
    }
    return
  }
  if (practising) return
  mine = null
  if (state.race?.result) return renderResult(t)
  renderLobby(t)
}
