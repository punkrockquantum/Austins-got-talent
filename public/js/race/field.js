/**
 * The field: every car on the track as a page shows it, whichever way it is drawn. The car this
 * browser drives comes from its own physics; a computer car is exactly where its run puts it at
 * this moment of the race; every other car glides towards where the live snapshot says it is.
 * The driver's page and the projector both keep one, so a car is in the same place on every screen.
 *
 * The list is rebuilt only when the grid changes; each frame updates it in place and makes no
 * garbage.
 */
import { TRACK, LAP_M, ROAD_HALF_M, pointAt } from "/js/race/track.js"
import { BASE, RACE_M, GRID_GAP_M, GRID_LAT_M, timeAt, lateralAt, distanceAt } from "/js/race/physics.js"
import { timelineFor } from "/js/race/raceday.js"
import { carMark } from "/js/f1car.js"

const clamp = (x, lo, hi) => Math.min(hi, Math.max(lo, x))
const SPOT = { x: 0, y: 0, heading: 0 }

/** How far ahead of `b` on the road `a` is, in metres round the lap (negative: behind), whatever laps the two are on. */
export const roadGap = (a, b) => {
  const gap = (a - b) % LAP_M
  return gap > LAP_M / 2 ? gap - LAP_M : gap < -LAP_M / 2 ? gap + LAP_M : gap
}

/** Where a car at `dist` along the lap and `lat` across the road is, in game metres, and which way the road points there. One shared answer: read it before asking again. */
export function spot(dist, lat) {
  pointAt(dist, lat, SPOT)
  SPOT.x *= TRACK.scale
  SPOT.y *= TRACK.scale
  return SPOT
}

/** How much of the way to its target a value eases in a frame of `frameS` seconds, for one that eases `share` of it every sixtieth of a second: the same in a second at any frame rate. */
export const ease = (share, frameS) => 1 - (1 - share) ** (frameS * 60)

/**
 * `cars` is the field, in grid order: each car's grid entry `g`, where it is (`d` metres from the
 * line, `lat` across the road), how fast (`v`), whether it has finished (`f`), crashed, or is being
 * driven (`mode` "d"), and what a drawing needs (`yaw`, `steer`, `braking`, `mark`). `focus` is the
 * car this browser follows (its own), `t` the race clock the field was last placed at.
 */
export function createField() {
  return { cars: [], focus: null, key: "", t: 0 }
}

/** Put `grid` on the track, on its grid slots, unless it is there already (`key` names the race). `ownId` is the team this browser follows. */
export function setGrid(field, key, grid, ownId) {
  if (key === field.key) return
  field.key = key
  field.cars = grid.map((g) => ({ g, id: g.id, me: g.id === ownId, mark: carMark(g), d: -g.slot * GRID_GAP_M, lat: g.slot % 2 ? GRID_LAT_M : -GRID_LAT_M, v: 0, f: null, mode: "a", crashed: false, yaw: 0, steer: 0, braking: false, damaged: false, line: null, base: g.slot % 2 ? GRID_LAT_M : -GRID_LAT_M, shift: 0, want: 0, wasLat: 0, wasD: 0, auto: false, passing: false }))
  field.focus = field.cars.find((c) => c.me) || field.cars[0] || null
}

/** A car on autopilot is where its own run puts it across the road: worked out one car a frame, the first time it is needed. `own` is the car this browser is driving, which needs none. */
export function nextLine(field, own) {
  const cars = field.cars
  for (let i = 0; i < cars.length; i++) {
    const c = cars[i]
    if (c.line || (own && c.me)) continue
    c.line = timelineFor(c.g)
    return
  }
}

const inSnap = (snap, id) => {
  const cars = snap?.cars
  if (!cars) return null
  for (let i = 0; i < cars.length; i++) if (cars[i].id === id) return cars[i]
  return null
}

/**
 * Place every car for this frame. `t` is the race clock (seconds after lights out), `now` the
 * game's time, `snap` the last live snapshot, `frameS` the seconds the last frame took. `own` is
 * the physics car this browser is driving (or null: every car comes from the race), and
 * `ownBraking` whether its driver is slowing it.
 */
export function placeField(field, t, now, snap, frameS, own, ownBraking) {
  const cars = field.cars
  const age = snap ? Math.min(0.8, Math.max(0, (now - snap.now) / 1000)) : 0
  /* How far a car may be moved over in this frame (five metres a second), and how much of the way to where it is reported it glides. */
  const slide = frameS * 5
  const glide = ease(0.25, frameS)
  field.t = t
  for (let i = 0; i < cars.length; i++) {
    const c = cars[i]
    if (own && c.me) {
      c.d = own.dist
      c.lat = own.lat
      c.v = own.v
      c.f = own.finishT
      c.yaw = own.yaw
      c.steer = own.steer
      c.crashed = own.crash > 0
      c.damaged = Boolean(own.damaged)
      c.braking = ownBraking
      c.mode = "d"
      c.auto = false
      continue
    }
    c.wasLat = c.lat
    c.wasD = c.d
    c.want = c.base
    let told = false
    if (c.g.npc && c.line) {
      /* A computer car is exactly where its run puts it at this moment of the race: no need to wait to be told. */
      c.d = distanceAt(c.line, t)
      c.base = lateralAt(c.line, t)
      const speed = (distanceAt(c.line, t + 0.25) - c.d) / 0.25
      c.braking = speed < c.v - 0.1
      c.v = speed
      c.f = c.line.finishT !== null && t >= c.line.finishT ? c.line.finishT : null
    } else {
      const s = inSnap(snap, c.id)
      if (!s) continue
      const target = s.f !== null ? RACE_M : Math.min(RACE_M, s.d + s.v * Math.min(1, s.m === "d" ? age + Math.max(0, snap.t - (s.at ?? snap.t)) : age))
      c.d = Math.abs(target - c.d) > 60 ? target : c.d + (target - c.d) * glide
      /* Across the road: where its driver says it is, or where its autopilot run has it at that distance. */
      told = s.l !== undefined
      const side = told ? s.l : c.line ? lateralAt(c.line, timeAt(c.line, c.d)) : c.base
      c.base += (side - c.base) * glide
      c.braking = s.v < c.v - 0.4
      c.v = s.v
      c.f = s.f
      c.mode = s.m
      c.crashed = Boolean(s.x)
    }
    c.auto = !told && c.f === null
    c.want = c.base
  }
  /* Cars on autopilot make room for each other on this screen; then each is drawn where that leaves it. */
  makeRoom(cars, own && !own.finished && own.crash <= 0 ? field.focus : null)
  for (let i = 0; i < cars.length; i++) {
    const c = cars[i]
    if (own && c.me) continue
    c.shift += clamp((c.auto ? c.want - c.base : 0) - c.shift, -slide, slide)
    c.lat = c.base + c.shift
    c.yaw = c.d - c.wasD > 0.05 ? clamp((c.lat - c.wasLat) / (c.d - c.wasD), -0.5, 0.5) : 0
  }
}

/**
 * Cars on autopilot each follow their own line and know nothing of one another, so two of them can
 * want the same piece of road. On this screen they make room: cars that would be drawn in each
 * other are moved apart, each staying on the side of the other it is already on, as far as the
 * road goes, and they come back to their lines when they are clear. One that comes up behind the
 * car this page drives (`me`) goes round it in the same way, and comes back once it is clear ahead.
 * A car that this driver catches holds its line: going round it, or not, is the driver's business,
 * and physics.js says what touching it costs. Sets each car's `want`: where across the road it
 * should be drawn.
 */
const BESIDE_M = BASE.carWidth + 0.2
const NOSE_TO_TAIL_M = BASE.carLength + 1
const SIDE_ROOM_M = ROAD_HALF_M - 0.4
function makeRoom(cars, me) {
  for (let pass = 0; pass < 3; pass++) {
    for (let i = 0; i < cars.length; i++) {
      const a = cars[i]
      if (!a.auto) continue
      if (me) {
        /* It goes round this driver's car from the moment it comes up behind it until it is clear of it. */
        const gap = roadGap(a.d, me.d)
        if (pass === 0) a.passing = Math.abs(gap) < NOSE_TO_TAIL_M && (a.passing || gap < 0)
        if (a.passing) {
          const side = a.lat === me.lat ? (me.lat >= 0 ? -1 : 1) : Math.sign(a.lat - me.lat)
          const short = BESIDE_M - (a.want - me.lat) * side
          if (short > 0) a.want = clamp(a.want + side * short, -SIDE_ROOM_M, SIDE_ROOM_M)
        }
      }
      for (let j = 0; j < i; j++) {
        const b = cars[j]
        if (!b.auto || Math.abs(roadGap(a.d, b.d)) >= NOSE_TO_TAIL_M) continue
        const side = a.lat === b.lat ? 1 : Math.sign(a.lat - b.lat)
        const short = BESIDE_M - (a.want - b.want) * side
        if (short <= 0) continue
        a.want = clamp(a.want + (side * short) / 2, -SIDE_ROOM_M, SIDE_ROOM_M)
        b.want = clamp(b.want - (side * short) / 2, -SIDE_ROOM_M, SIDE_ROOM_M)
      }
    }
  }
}
