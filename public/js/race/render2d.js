/**
 * The driver's view, on a canvas: the road from above, the car low on the screen pointing up it,
 * everyone else where the field has them, and a corner map of the whole circuit. A renderer (see
 * renderer.js): it reads the scene and draws. It makes no garbage of its own: no arrays, objects
 * or strings are made per frame.
 */
import { TRACK, ROAD_HALF_M, KERB_M, WALL_M, RACING, pointAt } from "/js/race/track.js"
import { BASE } from "/js/race/physics.js"
import { roadGap, spot, ease } from "/js/race/field.js"
import { drawCar, DRIVE_SCALE } from "/js/f1car.js"

export const kind = "chase2d"

const clamp = (x, lo, hi) => Math.min(hi, Math.max(lo, x))
/** The circuit in game metres: the centreline and the racing line. */
const N = TRACK.n
const CX = Float32Array.from(TRACK.xs, (x) => x * TRACK.scale)
const CY = Float32Array.from(TRACK.ys, (y) => y * TRACK.scale)
const RX = Float32Array.from(CX, (x, i) => x + TRACK.nx[i] * RACING[i])
const RY = Float32Array.from(CY, (y, i) => y + TRACK.ny[i] * RACING[i])
/* Dash patterns, made once. */
const SOLID = []
const KERB_DASH = [4, 4]
const CENTRE_DASH = [3, 9]
const LINE_DASH = [6, 6]
/** How often the corner map is painted again: cars move a pixel or two on it in this time. */
const MAP_MS = 66
const SPOT = { x: 0, y: 0, heading: 0 }
/** One car's look, filled again for each car. */
const LOOK = { color: "", mark: "", steer: 0, braking: false, damaged: false, outline: false }

/** A stretch of a line round the lap, traced on to the canvas: points `from` to `to` counted from the point the camera is at. */
function trace(g, xs, ys, i0, from, to) {
  g.beginPath()
  for (let k = from; k <= to; k++) {
    const i = (((i0 + k) % N) + N) % N
    g.lineTo(xs[i], ys[i])
  }
}

/**
 * The road near the camera, as canvas paths. Tracing the road point by point on every frame hands
 * the canvas a thousand numbers sixty times a second; instead the stretch is kept as a path and
 * made again only when the camera has moved on a block of points (about once a second at speed).
 * It runs from the block behind the camera to the block beyond what the screen can show.
 */
const BLOCK = 16
function roadAhead() {
  const road = { first: NaN, last: NaN, centre: null, racing: null }
  const build = (xs, ys, first, last) => {
    const path = new Path2D()
    for (let k = first; k <= last; k++) {
      const i = ((k % N) + N) % N
      path.lineTo(xs[i], ys[i])
    }
    return path
  }
  /** The stretch covering points `i0 + from` to `i0 + to`; returns true when it has been made again. */
  road.cover = (i0, from, to) => {
    const first = Math.floor((i0 + from) / BLOCK) * BLOCK
    const last = Math.ceil((i0 + to) / BLOCK) * BLOCK
    if (first === road.first && last === road.last) return false
    road.first = first
    road.last = last
    road.centre = build(CX, CY, first, last)
    road.racing = build(RX, RY, first, last)
    return true
  }
  return road
}
/** Dashes that stay where they are on the road while the camera moves: the pattern is anchored to the lap, not to the stretch being drawn. `first` is the point the stretch starts at. */
const anchor = (g, first, period) => { g.lineDashOffset = (((first * TRACK.ds) % period) + period) % period }

/** `host` is { road, mini }: the canvas for the road and the small one for the corner map. */
export function create({ road, mini }) {
  const g = road.getContext("2d")
  const m = mini.getContext("2d")
  const stretch = roadAhead()
  let marksPath = null
  let marksSeq = -1
  let smoothZoom = 0
  let mapAt = 0
  let miniBase = null

  function sizeCanvas() {
    /* Sharp on a high-density phone, without painting more pixels than an iPad already does. */
    const ratio = Math.min(window.devicePixelRatio || 1, 3, Math.sqrt(4_200_000 / Math.max(1, road.clientWidth * road.clientHeight)))
    const w = Math.max(1, Math.round(road.clientWidth * ratio))
    const h = Math.max(1, Math.round(road.clientHeight * ratio))
    if (road.width !== w || road.height !== h) {
      road.width = w
      road.height = h
    }
    return ratio
  }

  /** The whole circuit, once, for the corner map. */
  function miniTrack() {
    if (miniBase) return miniBase
    const c = document.createElement("canvas")
    c.width = mini.width
    c.height = mini.height
    const ctx = c.getContext("2d")
    const s = Math.min((c.width - 12) / 1000, (c.height - 12) / 600)
    ctx.translate(6, 6)
    ctx.scale(s, s)
    ctx.beginPath()
    for (let i = 0; i <= N; i++) ctx.lineTo(TRACK.xs[i % N], TRACK.ys[i % N])
    ctx.strokeStyle = "#8b93a3"
    ctx.lineWidth = 9
    ctx.lineJoin = "round"
    ctx.stroke()
    miniBase = { canvas: c, s }
    return miniBase
  }

  /** The corner map: the whole circuit with every car on it. */
  function drawMap(scene) {
    const base = miniTrack()
    const cars = scene.cars
    m.clearRect(0, 0, mini.width, mini.height)
    m.drawImage(base.canvas, 0, 0)
    for (let i = 0; i < cars.length; i++) {
      const c = cars[i]
      const mine = c === scene.focus
      const p = pointAt(c.d, 0, SPOT)
      m.beginPath()
      m.arc(6 + p.x * base.s, 6 + p.y * base.s, mine ? 5 : 3.5, 0, Math.PI * 2)
      m.fillStyle = c.g.color
      m.fill()
      m.lineWidth = mine ? 2 : 1
      m.strokeStyle = mine ? "#fff" : "#000"
      m.stroke()
    }
  }

  function draw(scene) {
    const ratio = sizeCanvas()
    const w = road.width
    const h = road.height
    const now = scene.now
    const cars = scene.cars
    const fx = scene.fx
    const own = scene.own
    g.setTransform(1, 0, 0, 1, 0, 0)
    g.fillStyle = "#12261a"
    g.fillRect(0, 0, w, h)
    const me = scene.focus
    if (!me) return
    const at = spot(me.d, me.lat)
    const cx = at.x
    const cy = at.y
    const heading = at.heading
    /* The car sits low on the screen pointing up the road: higher where the thumb pads take the bottom of a phone. More road ahead the faster it goes. */
    const carY = h * (scene.touch ? (h > w ? 0.56 : 0.62) : 0.7)
    const ahead = scene.calm ? 60 : 40 + 44 * Math.min(1, Math.abs(me.v) / 88)
    const zoom = clamp(carY / ahead, 3.2 * ratio, 11 * ratio)
    smoothZoom = smoothZoom ? smoothZoom + (zoom - smoothZoom) * ease(0.08, scene.frameS) : zoom
    const jolt = scene.calm || !fx ? 0 : fx.shake
    g.translate(w / 2 + (jolt ? Math.sin(now / 17) * jolt * 6 * ratio : 0), carY + (jolt ? Math.cos(now / 13) * jolt * 5 * ratio : 0))
    g.rotate(-heading - Math.PI / 2)
    g.scale(smoothZoom, smoothZoom)
    g.translate(-cx, -cy)
    const i0 = Math.floor((((me.d / TRACK.ds) % N) + N) % N)
    const from = -14
    const to = Math.min(N - 20, Math.ceil((ahead * 1.9 + 30) / TRACK.ds))
    stretch.cover(i0, from, to)
    g.lineJoin = "round"
    g.lineCap = "butt"
    /* From the outside in: the barrier, the run-off strip, the kerbs, the tarmac. */
    g.strokeStyle = "#c4cad4"
    g.lineWidth = WALL_M * 2 + 1.1
    g.stroke(stretch.centre)
    g.strokeStyle = "#4c5340"
    g.lineWidth = WALL_M * 2
    g.stroke(stretch.centre)
    g.strokeStyle = "#f3f4f6"
    g.lineWidth = KERB_M * 2
    g.stroke(stretch.centre)
    g.setLineDash(KERB_DASH)
    anchor(g, stretch.first, 8)
    g.strokeStyle = "#dc2626"
    g.stroke(stretch.centre)
    g.setLineDash(SOLID)
    g.strokeStyle = "#2b3038"
    g.lineWidth = ROAD_HALF_M * 2
    g.stroke(stretch.centre)
    /* The pit wall's braking zone, painted on the road from the point to lift. */
    const cue = scene.cue
    if (cue && own) {
      const start = Math.round((cue.inS * Math.max(own.v, 1)) / TRACK.ds)
      trace(g, CX, CY, i0, start, start + 7)
      g.strokeStyle = cue.lift ? "rgba(239,68,68,0.55)" : "rgba(239,68,68,0.3)"
      g.lineWidth = ROAD_HALF_M * 2
      g.stroke()
    }
    /* The middle of the road, and the fast way round. */
    g.setLineDash(CENTRE_DASH)
    anchor(g, stretch.first, 12)
    g.strokeStyle = "rgba(255,255,255,0.2)"
    g.lineWidth = 0.3
    g.stroke(stretch.centre)
    g.setLineDash(LINE_DASH)
    g.strokeStyle = "rgba(74,222,128,0.5)"
    g.lineWidth = 0.55
    g.stroke(stretch.racing)
    g.setLineDash(SOLID)
    /* The start and finish line: two rows of squares across the road. */
    const line = spot(0, 0)
    g.save()
    g.translate(line.x, line.y)
    g.rotate(line.heading)
    for (let k = 0; k < 11; k++) {
      g.fillStyle = k % 2 ? "#111" : "#fff"
      g.fillRect(-1, -ROAD_HALF_M + k, 1, 1)
      g.fillStyle = k % 2 ? "#fff" : "#111"
      g.fillRect(0, -ROAD_HALF_M + k, 1, 1)
    }
    g.restore()
    /* Tyre marks: one shape, made again only when a mark is laid. */
    if (fx && fx.markCount) {
      if (fx.markSeq !== marksSeq) {
        marksSeq = fx.markSeq
        const marks = fx.marks
        marksPath = new Path2D()
        for (let k = 0; k < fx.markCount; k++) {
          marksPath.moveTo(marks[k * 4], marks[k * 4 + 1])
          marksPath.lineTo(marks[k * 4 + 2], marks[k * 4 + 3])
        }
      }
      g.strokeStyle = "rgba(0,0,0,0.5)"
      g.lineWidth = 1.5
      g.stroke(marksPath)
    }
    /* The cars: everyone else first, this one on top. */
    for (let pass = 0; pass < 2; pass++) {
      for (let i = 0; i < cars.length; i++) {
        const c = cars[i]
        if ((c === me) !== (pass === 1)) continue
        /* Only what is near enough on the road to be on the screen, whatever lap it is on. */
        const gap = roadGap(c.d, me.d)
        if (c !== me && (gap > ahead * 2 + 40 || gap < -60 || c.f !== null)) continue
        const p = spot(c.d, c.lat)
        g.save()
        g.translate(p.x, p.y)
        /* A crashed car spins where it stopped, unless motion is to be kept calm. */
        const spin = c.crashed && !scene.calm ? (c === me && own ? (1 - own.crash / BASE.crashS) * Math.PI * 3 : (now / 160) % (Math.PI * 2)) : 0
        g.rotate(p.heading - c.yaw + spin)
        g.scale(DRIVE_SCALE, DRIVE_SCALE)
        LOOK.color = c.g.color
        LOOK.mark = c.mark
        LOOK.steer = c.steer
        LOOK.braking = c.braking
        LOOK.damaged = c === me && c.damaged
        LOOK.outline = c === me
        drawCar(g, LOOK)
        if (c.crashed) {
          g.fillStyle = "rgba(190,190,190,0.5)"
          g.beginPath()
          g.arc(-1.4, 0.4, 1.3 + ((now / 90) % 3) * 0.3, 0, Math.PI * 2)
          g.arc(0.6, -0.5, 1 + ((now / 70) % 3) * 0.3, 0, Math.PI * 2)
          g.fill()
        }
        g.restore()
      }
    }
    /* Sparks from a crash. */
    if (fx) {
      g.fillStyle = "#ffd166"
      for (let i = 0; i < fx.sparks.length; i++) {
        const p = fx.sparks[i]
        if (p.life > 0) g.fillRect(p.x - 0.25, p.y - 0.25, 0.5, 0.5)
      }
      /* A red edge to the screen for a moment after a crash, unless flashes are to be avoided. */
      if (fx.flash > 0.02 && !scene.calm) {
        g.setTransform(1, 0, 0, 1, 0, 0)
        g.strokeStyle = `rgba(239,68,68,${(fx.flash * 0.7).toFixed(2)})`
        g.lineWidth = 26 * ratio
        g.strokeRect(0, 0, w, h)
      }
    }
    map(scene)
  }

  /** The corner map alone, a few times a second: what is drawn of the flat view while the 3D view has the road. */
  function map(scene) {
    const now = scene.now
    if (now - mapAt >= MAP_MS || now < mapAt) {
      mapAt = now
      drawMap(scene)
    }
  }

  return { kind, draw, map, dispose() {} }
}
