/**
 * What a driver sees and feels of their own car beyond where it is: tyre marks, sparks, a shake, a
 * flash. Plain numbers in fixed buffers, moved on by time, so any renderer can draw them and no
 * frame makes garbage.
 */
import { spot } from "/js/race/field.js"

/** Tyre marks: the last few, as pairs of points in game metres. */
const MARKS = 140
const SPARKS = 26

export function createEffects() {
  return {
    marks: new Float32Array(MARKS * 4),
    markCount: 0,
    markHead: 0,
    /** Goes up whenever the marks change: a renderer that keeps them as a shape makes it again only then. */
    markSeq: 0,
    sparks: Array.from({ length: SPARKS }, () => ({ x: 0, y: 0, vx: 0, vy: 0, life: 0 })),
    /** 1 just after a crash, fading: the camera shake and the red edge to the screen. */
    shake: 0,
    flash: 0,
    /** Seconds for which the screen still says CONTACT after touching another car, and how many touches there have been. */
    bumped: 0,
    touches: 0,
    lastMarkX: 0,
    lastMarkY: 0,
    marking: false,
  }
}

function addMark(fx, x0, y0, x1, y1) {
  const i = fx.markHead * 4
  fx.marks[i] = x0
  fx.marks[i + 1] = y0
  fx.marks[i + 2] = x1
  fx.marks[i + 3] = y1
  fx.markHead = (fx.markHead + 1) % MARKS
  fx.markCount = Math.min(MARKS, fx.markCount + 1)
  fx.markSeq += 1
}

function burst(fx, x, y, count = 18) {
  let made = 0
  for (let i = 0; i < fx.sparks.length; i++) {
    const p = fx.sparks[i]
    if (p.life > 0 || made >= count) continue
    const a = (made / count) * Math.PI * 2 + made
    const speed = 6 + (made % 5) * 3
    p.x = x
    p.y = y
    p.vx = Math.cos(a) * speed
    p.vy = Math.sin(a) * speed
    p.life = 0.5 + (made % 3) * 0.12
    made += 1
  }
}

/** After each step of this browser's car: what the driver should see and feel of it. `hit` is 1 when it has just touched another car. */
export function feel(fx, car, wasCrashed, wasSurface, hit = 0) {
  if (car.crash > 0 && !wasCrashed) {
    const p = spot(car.dist, car.lat)
    burst(fx, p.x, p.y)
    fx.shake = 1
    fx.flash = 1
  } else if (hit === 1) {
    /* A touch: a few sparks and a jolt, once, however long the cars stay together. */
    if (fx.bumped <= 0.5) {
      fx.touches += 1
      const p = spot(car.dist + 2, car.lat)
      burst(fx, p.x, p.y, 6)
      fx.shake = Math.max(fx.shake, 0.4)
    }
    fx.bumped = 0.9
  } else if (car.surface === 1 && wasSurface !== 1) fx.shake = Math.max(fx.shake, 0.35)
  /* Sliding tyres leave their marks. */
  if (car.slide > 0.25 && car.crash <= 0) {
    const p = spot(car.dist - 1.6, car.lat)
    if (fx.marking) addMark(fx, fx.lastMarkX, fx.lastMarkY, p.x, p.y)
    fx.lastMarkX = p.x
    fx.lastMarkY = p.y
    fx.marking = true
  } else fx.marking = false
}

/** A frame of `elapsed` seconds has passed: everything fades and the sparks fly on. */
export function fade(fx, elapsed) {
  fx.shake = Math.max(0, fx.shake - elapsed * 2.2)
  fx.bumped = Math.max(0, fx.bumped - elapsed)
  fx.flash = Math.max(0, fx.flash - elapsed * 1.6)
  for (let i = 0; i < fx.sparks.length; i++) {
    const p = fx.sparks[i]
    if (p.life <= 0) continue
    p.life -= elapsed
    p.x += p.vx * elapsed
    p.y += p.vy * elapsed
  }
}

/** A new race: a clean track. */
export function clearMarks(fx) {
  fx.markCount = 0
  fx.markSeq += 1
}
