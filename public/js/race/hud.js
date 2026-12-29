/**
 * The driver's instruments, as DOM over the driving view: position, lap and gap, the speed, the
 * start lights, the pit wall's cue, a line of words. The page tells it what is so on every frame;
 * it touches the document only when what it shows has changed, and the position and the gaps,
 * which nobody could read any faster, are worked out a few times a second, not sixty.
 */
import { LAP_M, WALL_M } from "/js/race/track.js"
import { BASE, RACE_LAPS } from "/js/race/physics.js"
import { runningOrder, LIGHTS } from "/js/race/raceday.js"

const KMH = 3.6
/** How often the position and the gaps are worked out. */
const STANDING_MS = 150

/** `nodes` are the HUD's elements by id (drive.html); `view` is the driving view, which carries the car's figures as data attributes for anyone looking at the page from outside (the tests do). */
export function createHud(nodes, view) {
  const shown = new Map()
  const say = (node, text) => {
    if (shown.get(node) === text) return
    shown.set(node, text)
    node.textContent = text
  }
  const lamps = [...nodes.lights.children]
  /* What is on the screen now, so that a frame that changes nothing writes nothing. */
  const was = { lightsHidden: null, lit: -1, go: null, cueHidden: null, lift: null, wide: null, crash: null, mode: -1, k1: NaN, k2: NaN, bar: -1, standingAt: 0, kmh: -1 }
  const flag = (node, name, key, on) => {
    if (was[key] === on) return
    was[key] = on
    node.classList.toggle(name, on)
  }

  /** Five red lights, a second apart, then all out. `t` is the race clock; null hides them. */
  function lights(t) {
    const on = t !== null && ((t < 0 && t >= -(LIGHTS + 0.5)) || (t >= 0 && t < 1.2))
    flag(nodes.lights, "hidden", "lightsHidden", !on)
    if (t === null) return
    const lit = t >= 0 ? 0 : Math.min(LIGHTS, Math.max(0, Math.floor(t + LIGHTS + 1)))
    if (lit !== was.lit) {
      was.lit = lit
      for (let i = 0; i < lamps.length; i++) lamps[i].classList.toggle("on", i < lit)
    }
    flag(nodes.lights, "go", "go", t >= 0 && t < 1.2)
  }

  /** The position and the gaps change slowly: they are worked out a few times a second, not on every frame. `own` is this browser's physics car. */
  function standing(cars, me, own, practising, touches) {
    const stamp = performance.now()
    if (stamp - was.standingAt <= STANDING_MS) return
    was.standingAt = stamp
    const order = runningOrder(cars)
    const row = order.find((c) => c.id === me?.id)
    say(nodes.hudPos, practising ? "Practice" : row ? `P${row.position}` : "P–")
    say(nodes.hudOf, practising ? "no one else on track" : `of ${order.length}`)
    say(nodes.hudLap, `Lap ${Math.min(RACE_LAPS, Math.max(1, Math.floor(Math.max(0, me?.d || 0) / LAP_M) + 1))}/${RACE_LAPS}`)
    const ahead = row && row.position > 1 ? order[row.position - 2] : null
    const behind = row ? order[row.position] : null
    const gapS = (a, b) => (Math.abs(a.d - b.d) / Math.max(20, me?.v || 0)).toFixed(1)
    say(nodes.hudGap, practising || !row ? " " : ahead ? `−${gapS(ahead, row)} s to P${ahead.position}` : behind ? `+${gapS(row, behind)} s ahead` : " ")
    if (own) {
      view.dataset.dist = own.dist.toFixed(1)
      view.dataset.lat = own.lat.toFixed(2)
      view.dataset.speed = own.v.toFixed(1)
      view.dataset.crashes = String(own.crashes)
      view.dataset.offs = String(own.offs)
      view.dataset.touches = String(touches)
      view.dataset.surface = String(own.surface)
      view.dataset.clock = own.t.toFixed(2)
    }
  }

  /** The speed is right on every frame (a crash reads 0 at once), and written only when the figure changes. */
  function speed(v) {
    const kmh = Math.round(Math.abs(v) * KMH)
    if (kmh === was.kmh) return
    was.kmh = kmh
    nodes.hudSpeed.textContent = String(kmh)
  }

  const bar = (percent) => {
    if (was.bar === percent) return
    was.bar = percent
    nodes.cueBar.style.width = `${percent}%`
  }
  /** The words change only when what they say does: `mode` is which message, `k1` and `k2` the figures in it. */
  const words = (mode, k1, k2) => {
    if (was.mode === mode && was.k1 === k1 && was.k2 === k2) return false
    was.mode = mode
    was.k1 = k1
    was.k2 = k2
    return true
  }

  /**
   * The pit wall: what has just happened to the car, or the braking cue. `active` is true while
   * this browser's car `own` is being driven and has not finished; `bumped` is the seconds CONTACT
   * still shows for; `leadS` how far ahead of a corner this car's cue starts.
   */
  function cue(cueNow, own, active, bumped, touch, leadS) {
    const crashed = active && own.crash > 0
    const sliding = active && !crashed && own.slide > 0.3
    const offRoad = active && !crashed && own.surface === 2
    const stuck = active && !crashed && Math.abs(own.lat) > WALL_M - 0.6 && Math.abs(own.v) < 2
    /* The braking cue matters more than what has just happened: LIFT is never hidden by CONTACT. */
    const touching = active && !crashed && bumped > 0 && !cueNow?.lift
    const happened = crashed || sliding || offRoad || stuck || touching
    flag(nodes.cue, "hidden", "cueHidden", !(active && (cueNow || happened)))
    flag(nodes.cue, "lift", "lift", Boolean(active && cueNow?.lift) && !happened)
    flag(nodes.cue, "wide", "wide", Boolean(sliding || offRoad || stuck || touching))
    flag(nodes.cue, "crash", "crash", Boolean(crashed))
    if (crashed) {
      const left = Math.max(1, Math.ceil(own.crash))
      if (words(1, left, own.damaged ? 1 : 0)) {
        say(nodes.cueWord, "CRASH")
        say(nodes.cueSub, `Back on the track in ${left}${own.damaged ? " · front wing damaged" : ""}`)
      }
      bar(Math.round((1 - own.crash / BASE.crashS) * 100))
    } else if (stuck) {
      if (words(2, touch ? 1 : 0, 0)) {
        say(nodes.cueWord, "BARRIER")
        say(nodes.cueSub, touch ? "Steer away and GO, or hold BRAKE to back out" : "Steer away and accelerate, or hold ↓ to back out")
      }
      bar(0)
    } else if (offRoad) {
      if (words(3, 0, 0)) {
        say(nodes.cueWord, "OFF TRACK")
        say(nodes.cueSub, "Steer back on to the road")
      }
      bar(0)
    } else if (touching) {
      if (words(4, 0, 0)) {
        say(nodes.cueWord, "CONTACT")
        say(nodes.cueSub, "You lose speed: go round")
      }
      bar(0)
    } else if (sliding) {
      if (words(5, 0, 0)) {
        say(nodes.cueWord, "SLIDING")
        say(nodes.cueSub, "Too fast for the corner")
      }
      bar(0)
    } else if (active && cueNow) {
      const kmh = Math.round(cueNow.target * KMH)
      if (words(6, cueNow.lift ? 1 : 0, cueNow.ahead ? -1 : kmh * 2 + (cueNow.left ? 1 : 0))) {
        say(nodes.cueWord, cueNow.lift ? "LIFT" : "Lift soon")
        say(nodes.cueSub, cueNow.ahead ? "Car ahead: go round it, or wait behind" : `${cueNow.left ? "◀ Left" : "Right ▶"} at ${kmh} km/h`)
      }
      bar(cueNow.ahead ? 0 : Math.round(Math.min(1, cueNow.inS / leadS) * 100))
    }
  }

  return { lights, standing, speed, cue, note: (text) => say(nodes.driveNote, text) }
}
