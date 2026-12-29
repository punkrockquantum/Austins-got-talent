/**
 * The driver's hands. On a keyboard: Up accelerates, Down brakes (and reverses from a standstill),
 * Left and Right steer; W, A, S, D do the same and Space accelerates. On a touch screen: a steering
 * pad under the left thumb, GO over BRAKE under the right, and touching anywhere else accelerates
 * too. While the driving view is open nothing under a thumb may scroll, zoom, select or open a menu.
 *
 * `read` fills one object with what the driver is asking of the car right now; nothing else about
 * the page is known here.
 */
const CODES = { go: ["ArrowUp", "KeyW", "Space"], brake: ["ArrowDown", "KeyS"], left: ["ArrowLeft", "KeyA"], right: ["ArrowRight", "KeyD"] }
const CONTROL_KEYS = new Set(Object.values(CODES).flat())
const clamp = (x, lo, hi) => Math.min(hi, Math.max(lo, x))

/**
 * `view` is the driving view; `steer`, `knob`, `pedals`, `go` and `brake` are the thumb pads in it.
 */
export function createInput({ view, steer, knob, pedals, go, brake }) {
  /** The keys held down, and what the thumbs are doing: steering (−1 right to 1 left), GO, BRAKE, and any touch elsewhere on the view (which accelerates). */
  const keysDown = new Set()
  const pad = { steer: 0, steerId: null, pedalId: null, go: false, brake: false, anywhere: new Set() }
  const keyHeld = (action) => {
    const codes = CODES[action]
    for (let i = 0; i < codes.length; i++) if (keysDown.has(codes[i])) return true
    return false
  }
  /** A touch screen shows the pads; a keyboard and a mouse do not need them. */
  let touch = matchMedia("(pointer: coarse)").matches
  const showPads = () => document.body.classList.toggle("touch-drive", touch)
  showPads()
  const viewOpen = () => !view.classList.contains("hidden")

  /** What the driver is asking of the car right now: one object, filled again every step. */
  const INPUT = { throttle: 0, brake: 0, steer: 0, assist: 0 }
  function read(cue, car) {
    const goNow = keyHeld("go") || pad.go || pad.anywhere.size > 0
    const brakeNow = keyHeld("brake") || pad.brake
    INPUT.throttle = goNow ? 1 : 0
    INPUT.brake = brakeNow ? 1 : 0
    /* Lift when the pit wall says LIFT and the car brakes for you: one thumb, or Space alone, still gets round. */
    if (!goNow && !brakeNow && cue?.lift && car && car.v > 0.5) INPUT.brake = 1
    INPUT.steer = clamp((keyHeld("left") ? 1 : 0) - (keyHeld("right") ? 1 : 0) + pad.steer, -1, 1)
    /* The edge of the road eases a thumb back more firmly than a key. */
    INPUT.assist = touch ? 1 : 0.6
    return INPUT
  }

  function steerFrom(e) {
    const box = steer.getBoundingClientRect()
    const x = clamp((e.clientX - (box.left + box.width / 2)) / (box.width * 0.36), -1, 1)
    pad.steer = -x
    knob.style.transform = `translateX(${(x * box.width * 0.36).toFixed(1)}px)`
  }
  function pedalFrom(e) {
    const box = pedals.getBoundingClientRect()
    const braking = e.clientY > box.top + box.height * 0.6
    pad.go = !braking
    pad.brake = braking
    go.classList.toggle("on", pad.go)
    brake.classList.toggle("on", pad.brake)
  }
  function releasePointer(id) {
    if (id === pad.steerId) {
      pad.steerId = null
      pad.steer = 0
      knob.style.transform = ""
    }
    if (id === pad.pedalId) {
      pad.pedalId = null
      pad.go = false
      pad.brake = false
      go.classList.remove("on")
      brake.classList.remove("on")
    }
    pad.anywhere.delete(id)
  }
  view.addEventListener("pointerdown", (e) => {
    if (!viewOpen() || e.target.closest?.("button, a")) return
    if (e.pointerType === "touch" && !touch) {
      touch = true
      showPads()
    }
    const on = e.target.closest?.(".pad")
    if (on === steer) {
      pad.steerId = e.pointerId
      steerFrom(e)
    } else if (on === pedals) {
      pad.pedalId = e.pointerId
      pedalFrom(e)
    } else pad.anywhere.add(e.pointerId)
    e.preventDefault()
  })
  window.addEventListener("pointermove", (e) => {
    if (e.pointerId === pad.steerId) steerFrom(e)
    else if (e.pointerId === pad.pedalId) pedalFrom(e)
  })
  for (const type of ["pointerup", "pointercancel"]) window.addEventListener(type, (e) => releasePointer(e.pointerId))
  function releaseAll() {
    keysDown.clear()
    releasePointer(pad.steerId)
    releasePointer(pad.pedalId)
    pad.anywhere.clear()
  }
  window.addEventListener("blur", releaseAll)
  window.addEventListener("keydown", (e) => {
    if (!CONTROL_KEYS.has(e.code) || !viewOpen() || e.metaKey || e.ctrlKey || e.altKey) return
    keysDown.add(e.code)
    /* The arrow keys and Space drive the car: they never scroll the page. */
    e.preventDefault()
  })
  window.addEventListener("keyup", (e) => keysDown.delete(e.code))
  /* While driving nothing may scroll, zoom, select or open a menu under the driver's thumb. */
  for (const type of ["touchmove", "gesturestart", "contextmenu", "selectstart", "dblclick"]) view.addEventListener(type, (e) => e.preventDefault(), { passive: false })
  /* A touch that starts on the view is the driver's: it never becomes a back-swipe, a zoom or a scroll. Buttons keep their tap. */
  view.addEventListener("touchstart", (e) => { if (!e.target.closest?.("button, a")) e.preventDefault() }, { passive: false })

  return {
    read,
    releaseAll,
    /** The last thing `read` filled in. */
    now: INPUT,
    /** True on a touch screen: the thumb pads show. */
    get touch() {
      return touch
    },
  }
}
