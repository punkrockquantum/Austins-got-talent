/**
 * Which picture a page shows: the race in three dimensions when the device can draw it and keep
 * up, the flat view otherwise. The flat view (render2d.js, rendermap.js) is always there; the 3D
 * view (render3d.js) is asked for on top of it, and anything that goes wrong with it (no WebGL2,
 * a download that fails, a shader that will not compile, a graphics context that is lost, a
 * device too slow) ends with the flat view on the screen and the race carrying on. Nothing here
 * touches the car, the network or the result.
 *
 * The level of detail is chosen by measuring (quality.js) and only ever steps down; a choice made
 * by hand is kept on the device.
 */
import { loadRenderer } from "/js/race/renderer.js"
import { createQuality, startLevel, LEVELS, LEVEL_NOTES } from "/js/race/quality.js"

export const CHOICES = ["auto", "high", "medium", "low", "2d"]
export const CHOICE_NAMES = { auto: "3D, automatic", high: "3D, high", medium: "3D, medium", low: "3D, low", "2d": "Flat (2D)" }
/** What a device shows until someone chooses otherwise. */
export const DEFAULT_CHOICE = "auto"
/** Said on the screen, not only in a tooltip: a flat picture with no reason given looks like a fault. */
export const NO_WEBGL2 = "This browser cannot draw the 3D view (it has no WebGL2), so it shows the flat view. Try Chrome or Safari, with hardware acceleration on."
/** How long a reason stays on the screen. */
const NOTE_MS = 12_000
const KEY = "podium-picture"
/** The lowest level the automatic choice has had to step down to on this device: it starts there next time rather than measuring its way down again. */
const REACHED = "podium-picture-reached"

const read = (key) => {
  try {
    return localStorage.getItem(key) || ""
  } catch {
    return ""
  }
}
const write = (key, value) => {
  try {
    if (value) localStorage.setItem(key, value)
    else localStorage.removeItem(key)
  } catch {
    /* A browser that keeps nothing: the choice lasts for this page. */
  }
}
export const savedChoice = () => (CHOICES.includes(read(KEY)) ? read(KEY) : DEFAULT_CHOICE)

let webgl2 = null
/** Whether this browser can make a WebGL2 context at all: asked once. */
export function hasWebgl2() {
  if (webgl2 !== null) return webgl2
  try {
    const gl = document.createElement("canvas").getContext("webgl2")
    webgl2 = Boolean(gl)
    gl?.getExtension("WEBGL_lose_context")?.loseContext()
  } catch {
    webgl2 = false
  }
  return webgl2
}

const pause = () => new Promise((resolve) => setTimeout(resolve, 0))

/**
 * The picture for one view. `view` is "driver" or "projector"; `host` is the element the 3D
 * canvas goes into (it is given the class "three" while the 3D view is the one on screen);
 * `touch()` says whether this is a touch device; `changed(picture)` is called whenever the state
 * changes. States: "flat" (the 2D view), "loading", "ready" (3D on screen), "lost" (the graphics
 * context has gone for a moment: flat until it is back).
 */
export function createPicture({ view, host, calm = false, touch = () => false, changed = () => {} }) {
  const picture = { view, state: "flat", level: "2d", why: "", choice: savedChoice(), renderer: null, available: hasWebgl2() }
  /* A page has one picture, and says where it is: that is how the tests (and anyone at the browser's console) reach it. */
  globalThis.podiumPicture = picture
  let quality = null
  let run = 0
  let lastDraw = 0
  let lastScene = null
  const note = document.createElement("div")
  note.className = "picture-note hidden"
  note.setAttribute("role", "status")
  host.append(note)

  let noteTimer = 0
  /** A line over the picture: while the 3D view loads, and for a few seconds when it is not shown, with the reason. */
  const tell = (text, ms = 0) => {
    clearTimeout(noteTimer)
    note.textContent = text
    note.classList.toggle("hidden", !text)
    if (text && ms) noteTimer = setTimeout(() => tell(""), ms)
  }
  const say = (state, why = "") => {
    picture.state = state
    picture.why = why
    host.classList.toggle("three", state === "ready")
    host.dataset.picture = state
    if (state === "loading") tell("Loading the 3D view…")
    else tell(state === "ready" ? "" : why, NOTE_MS)
    changed(picture)
  }
  /** Why the 3D view is not the one on the screen, said again (a tap on the driver's button). */
  picture.explain = () => tell(picture.why || (picture.available ? "" : NO_WEBGL2), NOTE_MS)
  const drop = () => {
    run += 1
    const old = picture.renderer
    picture.renderer = null
    if (old) {
      try {
        old.dispose()
      } catch (err) {
        console.warn("[podium] the 3D view did not close cleanly", err)
      }
    }
  }
  const flat = (why) => {
    drop()
    picture.level = "2d"
    say("flat", why)
  }

  /** Ask for the 3D view (if the choice and the device allow it). Safe to call again and again. */
  picture.start = async () => {
    if (picture.renderer || picture.state === "loading") return
    if (picture.choice === "2d") return flat("")
    if (!picture.available) return flat(NO_WEBGL2)
    const mine = ++run
    say("loading")
    try {
      const mod = await loadRenderer("world3d")
      await pause()
      if (mine !== run) return
      mod.prepare()
      await pause()
      if (mine !== run) return
      const reached = picture.choice === "auto" ? read(REACHED) : ""
      if (reached === "2d") return flat("This device could not keep up with the 3D view when it was tried. Choose a 3D level to try again.")
      const start = startLevel({ touch: touch(), saved: picture.choice === "auto" ? reached : picture.choice })
      quality = createQuality({ level: start, manual: picture.choice !== "auto" })
      const renderer = mod.create(host, {
        view, level: start, scale: quality.scale(), calm,
        lost: (again) => {
          if (again) flat("The graphics context was lost twice: the flat view from here on.")
          else say("lost", "The graphics context was lost: the flat view until it is back.")
        },
        restored: () => {
          if (picture.renderer !== renderer) return
          quality.choose(picture.choice === "auto" ? "auto" : picture.level, picture.level)
          say("ready")
        },
      })
      picture.renderer = renderer
      picture.level = start
      await renderer.warm(lastScene || BLANK)
      if (mine !== run || picture.renderer !== renderer) return
      lastDraw = 0
      say("ready")
    } catch (err) {
      if (mine !== run) return
      console.warn("[podium] the 3D view could not start; the flat view stays", err)
      flat("The 3D view could not start on this device.")
    }
  }

  /**
   * One frame. Returns true when the 3D view drew it, false when the page should draw the flat
   * one. The time between frames feeds the quality controller.
   */
  picture.draw = (scene) => {
    lastScene = scene
    if (picture.state !== "ready") return false
    const now = performance.now()
    const ms = lastDraw ? now - lastDraw : 0
    lastDraw = now
    try {
      if (!picture.renderer.draw(scene)) return false
    } catch (err) {
      console.warn("[podium] the 3D view stopped drawing; the flat view takes over", err)
      flat("The 3D view stopped drawing on this device.")
      return false
    }
    const change = document.hidden ? null : quality.frame(ms)
    if (change) {
      if (picture.choice === "auto") write(REACHED, change.level)
      if (change.level === "2d") flat(`This device cannot keep up with the 3D view (${change.why}).`)
      else {
        picture.renderer.apply(change.level, change.scale)
        picture.level = change.level
        say("ready", change.why)
      }
    }
    return picture.state === "ready"
  }

  /** A choice made by hand (or "auto"): remembered on this device, and applied now. */
  picture.choose = (choice) => {
    if (!CHOICES.includes(choice)) return
    picture.choice = choice
    write(KEY, choice === DEFAULT_CHOICE ? "" : choice)
    write(REACHED, "")
    drop()
    if (choice === "2d") return say("flat", "")
    picture.state = "flat"
    return picture.start()
  }

  picture.dispose = () => {
    drop()
    clearTimeout(noteTimer)
    note.remove()
    host.classList.remove("three")
    delete host.dataset.picture
  }
  return picture
}

/** A scene with nothing in it: what the 3D view compiles itself against before there is a race to show. */
const BLANK = { now: 0, frameS: 0, t: -60, cars: [], focus: null, own: null, cue: null, spot: "", fx: null, calm: false, touch: false }

/**
 * The menu that chooses the picture: automatic, a fixed level, or the flat view. `pictureOf()`
 * returns the page's picture (or null while there is none); the choice is kept either way.
 */
export function pictureMenu(pictureOf, { id = "pictureChoice" } = {}) {
  const select = document.createElement("select")
  select.id = id
  select.setAttribute("aria-label", "Picture: 3D or flat")
  for (const choice of CHOICES) {
    const option = document.createElement("option")
    option.value = choice
    option.textContent = CHOICE_NAMES[choice]
    option.title = choice === "auto" ? "Measures this device and picks the level it can hold" : LEVEL_NOTES[choice]
    select.append(option)
  }
  select.value = savedChoice()
  if (!hasWebgl2()) {
    select.value = "2d"
    select.disabled = true
    select.title = NO_WEBGL2
  }
  select.addEventListener("change", () => {
    const picture = pictureOf()
    if (picture) picture.choose(select.value)
    else {
      write(KEY, select.value === DEFAULT_CHOICE ? "" : select.value)
      write(REACHED, "")
    }
  })
  const label = document.createElement("label")
  label.className = "picture-choice"
  label.append("Picture ", select)
  return label
}

export { LEVELS }
