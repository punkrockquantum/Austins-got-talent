/**
 * The place, as numbers: the circuit in three dimensions and everything that stands round it,
 * worked out from the centreline (track.js) with a seeded generator, so it is the same on every
 * screen and every time. No drawing here and nothing of the browser: a renderer turns these lists
 * into instanced meshes (scene3d.js), and a test counts them.
 *
 * World coordinates are game metres: x and z are the drawing's x and y (so the circuit seen from
 * above is the map everyone knows), y is up.
 */
import { TRACK, LAP_M, ROAD_HALF_M, KERB_M, WALL_M, pointAt } from "./track.js"

const N = TRACK.n
const S = TRACK.scale
const TAU = Math.PI * 2

/** A small seeded generator (mulberry32): the same numbers for the same seed, on every device. */
export function seeded(seed) {
  let a = seed >>> 0
  return () => {
    a = (a + 0x6d2b79f5) >>> 0
    let t = a
    t = Math.imul(t ^ (t >>> 15), t | 1)
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61)
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296
  }
}

/**
 * The lie of the land: height in metres at fractions of the lap. The pit straight is the low
 * point; the road climbs steeply to the first corner, whose apex is over the crest, falls away
 * through the esses, rises to a second crest, drops to the hairpin and runs gently down the long
 * back straight to the stadium section.
 */
const PROFILE = [
  [0, 0], [0.028, 0.4], [0.086, 13.5], [0.116, 10.2], [0.157, 7.4], [0.2, 6.2], [0.246, 5.2], [0.291, 5.8], [0.33, 7],
  [0.368, 8.2], [0.407, 9], [0.464, 7.6], [0.484, 5], [0.54, 3.4], [0.62, 2.2], [0.707, 3.4], [0.74, 2.6], [0.755, 2],
  [0.818, 3.2], [0.872, 4.4], [0.905, 4], [0.933, 2], [0.97, 0.5],
]

function heights() {
  const out = new Float32Array(N)
  const k = PROFILE.length
  for (let i = 0; i < N; i++) {
    const s = i / N
    let j = 0
    while (j < k - 1 && PROFILE[j + 1][0] <= s) j++
    const a = PROFILE[j]
    const b = PROFILE[(j + 1) % k]
    const span = (b[0] - a[0] + 1) % 1 || 1
    const u = (s - a[0]) / span
    /* Eased between the marks: level at each mark, steepest half way. */
    out[i] = a[1] + (b[1] - a[1]) * (u * u * (3 - 2 * u))
  }
  /* Rounded off, so no crest is a crease. */
  const smooth = new Float32Array(N)
  for (let pass = 0; pass < 3; pass++) {
    for (let i = 0; i < N; i++) smooth[i] = (out[(i + N - 2) % N] + out[(i + N - 1) % N] * 2 + out[i] * 3 + out[(i + 1) % N] * 2 + out[(i + 2) % N]) / 9
    out.set(smooth)
  }
  return out
}

/** The road's height at each point of the lap, and at any distance along it. */
export const HEIGHT = heights()
export function heightAt(dist) {
  const f = (((dist / TRACK.ds) % N) + N) % N
  const i = Math.floor(f) % N
  return HEIGHT[i] + (HEIGHT[(i + 1) % N] - HEIGHT[i]) * (f - Math.floor(f))
}

const SPOT = { x: 0, y: 0, heading: 0 }
/** Where a point `dist` metres round the lap and `lat` metres to the driver's left is in the world; `into` is filled and returned. `heading` is the road's direction there (radians from +x towards +z). */
export function place(dist, lat, into = {}) {
  pointAt(dist, lat, SPOT)
  into.x = SPOT.x * S
  into.z = SPOT.y * S
  into.y = heightAt(dist)
  into.heading = SPOT.heading
  return into
}

/** The circuit's box in the world, and its middle. */
export const BOUNDS = (() => {
  let x0 = Infinity, x1 = -Infinity, z0 = Infinity, z1 = -Infinity
  for (let i = 0; i < N; i++) {
    x0 = Math.min(x0, TRACK.xs[i] * S)
    x1 = Math.max(x1, TRACK.xs[i] * S)
    z0 = Math.min(z0, TRACK.ys[i] * S)
    z1 = Math.max(z1, TRACK.ys[i] * S)
  }
  return { x0, x1, z0, z1, cx: (x0 + x1) / 2, cz: (z0 + z1) / 2 }
})()

/** How far a point is from the middle of the road, and the height of the road nearest to it. */
const NEAR = { d: 0, h: 0, i: 0 }
export function nearRoad(x, z, into = NEAR) {
  let best = Infinity
  let at = 0
  for (let i = 0; i < N; i += 2) {
    const dx = TRACK.xs[i] * S - x
    const dz = TRACK.ys[i] * S - z
    const d = dx * dx + dz * dz
    if (d < best) {
      best = d
      at = i
    }
  }
  into.d = Math.sqrt(best)
  into.h = HEIGHT[at]
  into.i = at
  return into
}

/**
 * The ground's height anywhere: the road's own height beside the road, a blend of the nearest
 * stretches between two of them, and low rolling hills further out.
 */
export function groundAt(x, z) {
  let sum = 0
  let weight = 0
  let nearest = Infinity
  for (let i = 0; i < N; i += 2) {
    const dx = TRACK.xs[i] * S - x
    const dz = TRACK.ys[i] * S - z
    const d2 = dx * dx + dz * dz
    if (d2 < nearest) nearest = d2
    const w = 1 / (d2 * d2 + 40)
    sum += HEIGHT[i] * w
    weight += w
  }
  const d = Math.sqrt(nearest)
  const hills = 5 + 4.5 * Math.sin(x * 0.011 + 1.3) * Math.cos(z * 0.013 - 0.4) + 3 * Math.sin((x + z) * 0.023) + 2.2 * Math.cos((x - 2 * z) * 0.017)
  const out = Math.min(1, Math.max(0, (d - 45) / 160))
  const far = Math.min(1, Math.max(0, (d - 180) / 260))
  /* A little under the road beside it, so the verge never pokes through the kerb. */
  return (sum / weight) * (1 - out) + (hills + far * far * 30) * out - (d > WALL_M ? Math.min(0.5, (d - WALL_M) * 0.08) : 0)
}

/** True where the road bends enough to be a corner, a few points either side included. */
export const CORNER = (() => {
  const raw = new Uint8Array(N)
  for (let i = 0; i < N; i++) raw[i] = TRACK.curv[i] > 0.011 ? 1 : 0
  const out = new Uint8Array(N)
  for (let i = 0; i < N; i++) for (let k = -4; k <= 4; k++) if (raw[(i + k + N) % N]) out[i] = 1
  return out
})()
/** Which side the outside of the bend is at a point: +1 the driver's left, -1 the right. */
export const outsideOf = (i) => (TRACK.kappa[i] > 0 ? -1 : 1)

/** The most of each thing the world may hold, whatever the seed: what a renderer's budget is counted against. */
export const LIMITS = { crowd: 6000, trees: 700, scrub: 1600, barriers: 820, fences: 460, tyres: 320, kerbs: 900, panels: 24, floods: 40, boards: 170, stands: 170, marks: 60 }

/** A list of instances: position, turn about the upright, size, colour. A list that is full takes no more. */
const FIELDS = 10
function list(cap) {
  return { count: 0, cap, data: new Float32Array(cap * FIELDS) }
}
function add(set, x, y, z, turn, sx, sy, sz, r = 1, g = 1, b = 1) {
  if (set.count >= set.cap) return
  const o = set.count * FIELDS
  const d = set.data
  d[o] = x
  d[o + 1] = y
  d[o + 2] = z
  d[o + 3] = turn
  d[o + 4] = sx
  d[o + 5] = sy
  d[o + 6] = sz
  d[o + 7] = r
  d[o + 8] = g
  d[o + 9] = b
  set.count += 1
}
export const INSTANCE_FIELDS = FIELDS

/** Grandstands: from and to as fractions of the lap, the side (+1 the driver's left), rows, and how far back from the barrier. */
export const STANDS = [
  { name: "main", from: 0.952, to: 1.036, side: -1, rows: 14, back: 7, roof: true },
  { name: "turn1", from: 0.062, to: 0.108, side: -1, rows: 12, back: 9 },
  { name: "esses", from: 0.178, to: 0.226, side: 1, rows: 9, back: 8 },
  { name: "hairpin", from: 0.468, to: 0.5, side: -1, rows: 9, back: 9 },
  { name: "turn12", from: 0.688, to: 0.722, side: -1, rows: 10, back: 9 },
  { name: "stadium", from: 0.742, to: 0.79, side: 1, rows: 11, back: 10 },
  { name: "turn19", from: 0.888, to: 0.918, side: -1, rows: 8, back: 9 },
]
export const ROW_DEEP = 0.95
export const ROW_HIGH = 0.55
export const STAND_BASE = 1.4

/** Shirts in a crowd: mostly light and bright, as on a hot afternoon. */
const SHIRTS = [[0.92, 0.9, 0.86], [0.86, 0.2, 0.18], [0.16, 0.3, 0.62], [0.95, 0.78, 0.2], [0.2, 0.55, 0.35], [0.9, 0.5, 0.15], [0.55, 0.75, 0.9], [0.1, 0.1, 0.12], [0.8, 0.8, 0.82], [0.93, 0.6, 0.66]]

/** The turn about the upright that points an instance's long side along the road at a point, its far side away from the road on `side`. */
const turnFor = (heading, side) => -heading + (side > 0 ? Math.PI : 0)

/** How long a four-metre step of the lap is at `lat` metres across the road: longer round the outside of a corner, shorter round the inside. */
const A = { x: 0, y: 0, z: 0, heading: 0 }
const B = { x: 0, y: 0, z: 0, heading: 0 }
export function spanAt(i, lat) {
  place((i - 0.5) * TRACK.ds, lat, A)
  place((i + 0.5) * TRACK.ds, lat, B)
  return Math.hypot(A.x - B.x, A.z - B.z)
}

/**
 * Everything that stands round the circuit, from one seed. Each list is in an order that can be
 * cut short anywhere (a weaker device draws the first part of it) and still looks evenly spread.
 */
export function buildWorld(seed = 2027) {
  const rand = seeded(seed)
  const P = { x: 0, y: 0, z: 0, heading: 0 }
  const world = {
    seed,
    stands: list(LIMITS.stands), roofs: list(LIMITS.stands), crowd: list(LIMITS.crowd), trees: list(LIMITS.trees), scrub: list(LIMITS.scrub),
    barriers: list(LIMITS.barriers), fences: list(LIMITS.fences), tyres: list(LIMITS.tyres), kerbs: list(LIMITS.kerbs), panels: list(LIMITS.panels),
    floods: list(LIMITS.floods), boards: list(LIMITS.boards), marks: list(LIMITS.marks), cameras: [], sites: {},
  }
  const inStand = new Int8Array(N)

  /* Grandstands, one module to each point of the lap they run along, and the people in them. */
  const people = []
  for (const stand of STANDS) {
    const i0 = Math.round(stand.from * N)
    const i1 = Math.round(stand.to * N)
    const deep = stand.rows * ROW_DEEP
    for (let k = i0; k < i1; k++) {
      const i = k % N
      const front = WALL_M + stand.back
      const mid = stand.side * (front + deep / 2)
      /* Round the inside of a tight corner the modules would pile into each other: no stand there. */
      if (spanAt(i, stand.side * front) < TRACK.ds * 0.7) continue
      inStand[i] = stand.side
      place(i * TRACK.ds, mid, P)
      const turn = turnFor(P.heading, stand.side)
      add(world.stands, P.x, P.y, P.z, turn, spanAt(i, stand.side * (front + deep)) * 1.03, stand.rows * ROW_HIGH, deep)
      if (stand.roof) add(world.roofs, P.x, P.y + STAND_BASE + stand.rows * ROW_HIGH + 4.6, P.z, turn, spanAt(i, mid) * 1.04, 1, deep + 3)
      for (let row = 0; row < stand.rows; row++) {
        const lat = stand.side * (front + 0.5 + row * ROW_DEEP)
        for (let seat = 0; seat < 5; seat++) {
          if (rand() < 0.14) continue
          place(i * TRACK.ds + (seat - 2 + (rand() - 0.5) * 0.3) * 0.78, lat, P)
          const shirt = SHIRTS[Math.floor(rand() * SHIRTS.length)]
          const tone = 0.8 + rand() * 0.3
          people.push([P.x, P.y + STAND_BASE + row * ROW_HIGH + 0.05, P.z, rand() * TAU, 0.9 + rand() * 0.25, shirt[0] * tone, shirt[1] * tone, shirt[2] * tone])
        }
      }
    }
  }
  /* Shuffled, so that the first third of the list is a thinner crowd in every stand, not one full stand. */
  for (let i = people.length - 1; i > 0; i--) {
    const j = Math.floor(rand() * (i + 1))
    const swap = people[i]
    people[i] = people[j]
    people[j] = swap
  }
  for (const p of people) add(world.crowd, p[0], p[1], p[2], p[3], p[4], p[4], p[4], p[5], p[6], p[7])

  /* Round the lap: barriers both sides, fencing where people are near, kerbs and tyre walls at the corners, boards on the straights. */
  for (let i = 0; i < N; i++) {
    const dist = i * TRACK.ds
    const out = outsideOf(i)
    for (const side of [1, -1]) {
      const wide = spanAt(i, side * (WALL_M + 0.35)) * 1.02
      place(dist, side * (WALL_M + 0.35), P)
      add(world.barriers, P.x, P.y, P.z, turnFor(P.heading, side), wide, 1, 1)
      const crowded = inStand[i] === side
      if (crowded || (CORNER[i] && side === out)) add(world.fences, P.x, P.y + 1, P.z, turnFor(P.heading, side), wide, 1, 1)
      if (CORNER[i]) {
        place(dist, side * (ROAD_HALF_M + KERB_M) / 2, P)
        const red = i % 2 === 0
        add(world.kerbs, P.x, P.y, P.z, turnFor(P.heading, side), spanAt(i, side * KERB_M) * 1.02, 1, KERB_M - ROAD_HALF_M, red ? 0.78 : 0.95, red ? 0.07 : 0.95, red ? 0.06 : 0.95)
      }
    }
    if (CORNER[i] && TRACK.curv[i] > 0.02) {
      place(dist, out * (WALL_M - 0.45), P)
      const white = i % 3 === 0
      add(world.tyres, P.x, P.y, P.z, turnFor(P.heading, out), spanAt(i, out * (WALL_M - 0.45)) * 1.02, 1, 1, white ? 0.9 : 0.06, white ? 0.9 : 0.06, white ? 0.9 : 0.06)
    }
    if (!CORNER[i] && i % 3 === 0) {
      for (const side of [1, -1]) {
        const cell = Math.floor(rand() * 16)
        if (inStand[i] === side) continue
        place(dist, side * (WALL_M + 0.95), P)
        add(world.boards, P.x, P.y + 1.05, P.z, turnFor(P.heading, side), TRACK.ds * 2.6, 1, 1, cell, 0, 0)
      }
    }
  }

  /* Marshal posts with light panels, every hundred metres or so, on the outside. */
  for (let k = 0; k < LIMITS.panels; k++) {
    const i = Math.round(((k + 0.35) / LIMITS.panels) * N) % N
    place(i * TRACK.ds, outsideOf(i) * (WALL_M + 1.6), P)
    add(world.panels, P.x, P.y, P.z, turnFor(P.heading, outsideOf(i)), 1, 1, 1, i, 0, 0)
  }
  /* Corner markers for the driver: boards 100 and 50 metres before each corner's turn-in, on the outside, and an arrow at the corner. */
  for (const turn of TRACK.turns) {
    for (const [back, kind] of [[100, 0], [50, 1], [8, turn.hand === "L" ? 2 : 3]]) {
      const i = (((turn.i - Math.round((back + 18) / TRACK.ds)) % N) + N) % N
      if (kind < 2 && CORNER[i]) continue
      const side = turn.hand === "L" ? -1 : 1
      place(i * TRACK.ds, side * (KERB_M + 1.4), P)
      add(world.marks, P.x, P.y, P.z, turnFor(P.heading, side), 1, 1, 1, kind, 0, 0)
    }
  }

  /* Floodlights: tall masts round the stadium section, the pit straight and the first corner. */
  for (const [from, to, every] of [[0.95, 1.05, 9], [0.72, 0.84, 8], [0.06, 0.11, 8], [0.46, 0.5, 7]]) {
    for (let k = Math.round(from * N); k < Math.round(to * N); k += every) {
      const i = k % N
      const side = inStand[i] || outsideOf(i)
      place(i * TRACK.ds, side * (WALL_M + 4.5), P)
      add(world.floods, P.x, P.y, P.z, turnFor(P.heading, side), 1, 1, 1)
    }
  }

  /* Landmarks. */
  const at = (s, lat, name, extra = {}) => {
    place(s * LAP_M, lat, P)
    world.sites[name] = { x: P.x, y: P.y, z: P.z, heading: P.heading, ...extra }
  }
  at(0, 0, "gantry")
  at(0.995, WALL_M + 16, "pits", { length: 150 })
  at(0.935, WALL_M + 6, "screen")
  at(0.765, -(WALL_M + 5), "screen2")
  /* The tower stands in the middle of the long right-hander after the stadium section. */
  {
    let x = 0, z = 0, count = 0
    for (let i = Math.round(0.775 * N); i < Math.round(0.865 * N); i++) {
      x += TRACK.xs[i] * S
      z += TRACK.ys[i] * S
      count += 1
    }
    world.sites.tower = { x: x / count, y: 0, z: z / count, heading: 0 }
  }

  /* Trees and scrub: scattered over the land by rejection, never on the road, the stands or the paddock. */
  const clear = (x, z, margin) => {
    const near = nearRoad(x, z)
    if (near.d < WALL_M + margin) return false
    if (inStand[near.i] && near.d < WALL_M + 30) return false
    for (const site of Object.values(world.sites)) if (Math.hypot(site.x - x, site.z - z) < 26) return false
    return true
  }
  const scatter = (set, tries, margin, reach, make) => {
    for (let k = 0; k < tries && set.count < set.cap; k++) {
      const x = BOUNDS.x0 - reach + rand() * (BOUNDS.x1 - BOUNDS.x0 + reach * 2)
      const z = BOUNDS.z0 - reach + rand() * (BOUNDS.z1 - BOUNDS.z0 + reach * 2)
      /* Drawn every time, kept or not, so that each thing's look does not depend on where the others fell. */
      const a = rand(), b = rand(), c = rand()
      if (clear(x, z, margin)) make(x, groundAt(x, z), z, a, b, c)
    }
  }
  /* Most of them near the circuit, where the cameras are; the rest thin out towards the hills. */
  const tree = (x, y, z, a, b, c) => add(world.trees, x, y, z, a * TAU, 0.8 + b * 0.9, 0.8 + c * 0.6, 0.8 + b * 0.9, 0.2 + c * 0.1, 0.3 + a * 0.12, 0.12 + c * 0.05)
  const bush = (x, y, z, a, b, c) => add(world.scrub, x, y, z, a * TAU, 0.6 + b * 1.2, 0.4 + c * 0.6, 0.6 + a * 1.2, 0.3 + b * 0.14, 0.34 + c * 0.1, 0.16)
  const near = (set, share, tries, margin, reach, make) => {
    const cap = set.cap
    set.cap = Math.round(cap * share)
    scatter(set, tries, margin, reach, make)
    set.cap = cap
  }
  near(world.trees, 0.72, 2400, 10, 70, tree)
  scatter(world.trees, 1400, 10, 300, tree)
  near(world.scrub, 0.7, 4200, 4, 60, bush)
  scatter(world.scrub, 2600, 4, 240, bush)

  /* Where the broadcast's trackside cameras stand: on the outside of each corner worth watching and along the straights, above the fence. */
  for (const s of [0.02, 0.075, 0.13, 0.2, 0.3, 0.39, 0.475, 0.56, 0.65, 0.715, 0.765, 0.83, 0.91, 0.96]) {
    const i = Math.round(s * N) % N
    /* Across the road from a stand, so the crowd is behind the cars; otherwise on the outside. Just behind the barrier, on a platform that looks over the fence. */
    const side = inStand[i] ? -inStand[i] : outsideOf(i)
    place(i * TRACK.ds, side * (WALL_M + 1.5), P)
    world.cameras.push({ x: P.x, y: P.y + 4.6, z: P.z, dist: i * TRACK.ds })
  }
  return world
}

/** How many of each thing a world holds. */
export function worldCounts(world) {
  const out = {}
  for (const [name, value] of Object.entries(world)) if (value && typeof value.count === "number") out[name] = value.count
  return out
}
