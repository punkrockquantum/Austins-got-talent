/**
 * The 3D race view's parts that need no browser: the quality controller (fed frame times), the
 * broadcast's director (fed a race), the generators of the place (seeded and bounded), the maps
 * made in code, and what the view adds to the download (the vendored engine, checked against its
 * record). The view itself is drawn and read back in tests/picture.browser.test.js.
 */
import { test } from "node:test"
import assert from "node:assert/strict"
import { createHash } from "node:crypto"
import { readFileSync, readdirSync } from "node:fs"
import { LEVELS, QUALITY, LEVEL_NOTES, TECHNIQUES, BUDGET, PIXELS, SETTLE_FRAMES, PROBE_FRAMES, WINDOW_FRAMES, startLevel, createQuality } from "../public/js/race/quality.js"
import { createDirector, cameraFor, CUT_MIN_S, SHOT_MIN_S, SHOT_MAX_S, CALM_MIN_S, START_HOLD_S } from "../public/js/race/director.js"
import { buildWorld, worldCounts, seeded, LIMITS, INSTANCE_FIELDS, HEIGHT, heightAt, nearRoad, STANDS } from "../public/js/race/world.js"
import { makeSurfaces, surfaceBytes } from "../public/js/race/textures3d.js"
import { TRACK, LAP_M, ROAD_HALF_M, WALL_M } from "../public/js/race/track.js"
import { pageGraph, importGraph } from "./helpers/sources.js"

const root = new URL("../", import.meta.url)
const read = (path) => readFileSync(new URL(path, root), "utf8")

/** Feed a controller `frames` frame times from `ms(q)`; returns every change it asked for. */
function feed(q, frames, ms) {
  const changes = []
  for (let i = 0; i < frames; i++) {
    const change = q.frame(typeof ms === "function" ? ms(q, i) : ms)
    if (change) changes.push({ ...change, at: i })
  }
  return changes
}
/** How far down a (level, scale) is: a bigger number is less picture. */
const depth = (level, scale) => LEVELS.indexOf(level) * 10 + (QUALITY[level] ? QUALITY[level].scales.indexOf(scale) : 0)

test("quality levels: high for a laptop, medium for a touch device, the flat view without WebGL2, and what each level switches off", () => {
  assert.deepEqual(LEVELS, ["high", "medium", "low", "2d"])
  assert.equal(startLevel({ touch: false }), "high")
  assert.equal(startLevel({ touch: true }), "medium")
  assert.equal(startLevel({ touch: false, webgl2: false }), "2d")
  assert.equal(startLevel({ touch: false, saved: "low" }), "low", "a level chosen or reached before is where it starts")
  assert.equal(startLevel({ touch: true, saved: "nonsense" }), "medium")
  const { high, medium, low } = QUALITY
  assert.ok(high.post && high.bloom > 0 && high.reflect > 0 && high.rays > 0 && high.msaa > 0 && high.shadows && high.crowd === 1, "high: every technique")
  assert.ok(medium.post && medium.bloom > 0 && medium.reflect > 0 && medium.reflect < high.reflect && medium.rays > 0 && medium.rays < high.rays && medium.msaa === 0 && medium.crowd < 1 && medium.far < high.far, "medium: bloom and grading, reflections at a lower resolution, cheaper shafts, a thinner crowd, a shorter view")
  assert.ok(!low.post && low.bloom === 0 && low.reflect === 0 && low.rays === 0 && !low.shadows && low.crowd < medium.crowd && low.far < medium.far, "low: no post-processing")
  assert.deepEqual([high.budgetMs, medium.budgetMs, low.budgetMs], [16.7, 33.4, 33.4], "60 frames a second on high, 30 on the others")
  for (const level of ["high", "medium", "low"]) {
    assert.ok(QUALITY[level].pixelRatio <= 1.5, `${level}: the device pixel ratio is capped`)
    assert.ok(PIXELS[level] <= 3_200_000, `${level}: the pixels drawn are capped whatever the screen`)
    assert.deepEqual([...QUALITY[level].scales].sort((a, b) => b - a), QUALITY[level].scales, `${level}: each resolution step is lower than the one before`)
    assert.ok(BUDGET[level].calls <= 200 && BUDGET[level].triangles <= 1_250_000, `${level}: bounded draw calls and triangles`)
  }
  assert.ok(BUDGET.medium.triangles < BUDGET.high.triangles && BUDGET.low.triangles < BUDGET.medium.triangles && BUDGET.low.passes === 1)
  assert.deepEqual(Object.keys(LEVEL_NOTES), LEVELS, "every level is described in words")
  assert.deepEqual(TECHNIQUES, ["instancing", "pbr", "reflections", "bloom", "shafts", "grading"], "the six techniques the owner named")
})

test("the quality controller: a device that keeps up is left alone; one that does not steps down, resolution first, and never back up", () => {
  const fine = createQuality({ level: "high" })
  assert.deepEqual(feed(fine, 5000, 12), [], "12 ms a frame on high: nothing changes")
  assert.deepEqual([fine.level, fine.scale()], ["high", 1])

  /* A little over budget at the start: a lower resolution first, then the next level, where it holds. */
  const close = createQuality({ level: "high" })
  const steps = feed(close, 4000, 25)
  assert.deepEqual(steps.map((s) => [s.level, s.scale]), [["high", 0.85], ["medium", 1]], "25 ms on high: the resolution drops, then the level; 25 ms is inside medium's budget")
  assert.equal(steps[0].at, SETTLE_FRAMES + PROBE_FRAMES - 1, "the first decision comes after the frames it lets settle and the short measurement")
  assert.match(steps[0].why, /25 ms a frame at the start/)

  /* A device whose frame time depends on what it is asked to draw: it settles where it fits. */
  const cost = { high: 60, medium: 24, low: 9 }
  const device = createQuality({ level: "high" })
  const path = feed(device, 6000, (q) => cost[q.level] * q.scale() ** 2)
  assert.deepEqual(path.map((s) => s.level), ["medium"], "far out of its depth at the start: a whole level down at once")
  assert.deepEqual([device.level, device.scale()], ["medium", 1])
  assert.deepEqual(feed(device, 20000, 5), [], "and it never steps back up, however fast the frames then come: it cannot oscillate")

  /* Slow frames later in the race (the device warms up): a window with too many of them steps down once. */
  const warm = createQuality({ level: "medium" })
  assert.deepEqual(feed(warm, SETTLE_FRAMES + PROBE_FRAMES, 30), [])
  assert.deepEqual(feed(warm, WINDOW_FRAMES, (q, i) => (i % 4 === 0 ? 60 : 30)), [], "a quarter of the frames slow: still inside what a viewer forgives")
  const later = feed(warm, WINDOW_FRAMES, (q, i) => (i % 5 < 2 ? 60 : 30))
  assert.deepEqual(later.map((s) => [s.level, s.scale]), [["medium", 0.8]], "two in five slow: one step down")
  assert.match(later[0].why, /40% of frames over 43 ms/)
})

test("the quality controller ends in the flat view when nothing else holds, ignores a page that slept, and leaves a choice made by hand alone", () => {
  const weak = createQuality({ level: "high" })
  const fall = feed(weak, 2000, 400)
  assert.deepEqual(fall.map((s) => s.level), ["medium", "low", "2d"], "400 ms a frame whatever it draws: a level at a time, down to the flat view")
  assert.ok(fall.at(-1).at < 3 * (SETTLE_FRAMES + PROBE_FRAMES), "in three short measurements")
  assert.equal(weak.level, "2d")
  assert.deepEqual(feed(weak, 5000, 400), [], "and there it stays")
  assert.deepEqual(feed(weak, 5000, 5), [])

  /* Whatever the frame times, the picture only ever gets lighter, and in a bounded number of steps. */
  const rand = seeded(7)
  for (let round = 0; round < 40; round++) {
    const q = createQuality({ level: round % 2 ? "medium" : "high" })
    const mood = 5 + rand() * 90
    let last = depth(q.level, q.scale())
    const changes = feed(q, 6000, () => mood * (0.4 + rand() * 1.6))
    for (const change of changes) {
      const now = depth(change.level, change.scale)
      assert.ok(now > last, `round ${round}: every change is a step down (${JSON.stringify(change)})`)
      last = now
    }
    assert.ok(changes.length <= 8, `round ${round}: no more steps than there are steps to take`)
  }

  const slept = createQuality({ level: "high" })
  assert.deepEqual(feed(slept, 400, (q, i) => (i % 3 === 0 ? 5000 : 10)), [], "a frame of five seconds is a page in the background, not a slow device")
  assert.deepEqual(feed(slept, 400, 0), [], "and the first frame, with no time before it, counts for nothing")

  const manual = createQuality({ level: "high", manual: true })
  assert.deepEqual(feed(manual, 3000, 400), [], "a level chosen by hand is never changed")
  assert.deepEqual(manual.choose("low"), { level: "low", scale: 0.85, why: "chosen by hand" })
  assert.deepEqual(feed(manual, 3000, 400), [])
  assert.equal(manual.choose("auto", "medium").level, "medium", "automatic again: it measures from the level the device starts on")
  assert.deepEqual(feed(manual, 400, 400).map((s) => s.level), ["low", "2d"])
})

/** A field of twelve: four teams' cars and eight computer cars, running at steady speeds. */
const field = () => Array.from({ length: 12 }, (_, i) => ({ id: i < 4 ? `t${i + 1}` : `c${i - 3}`, g: { npc: i >= 4 }, d: -8 * i, v: 0, speed: 52 - i * 0.9, f: null, crashed: false }))
/** Run a director over a race: `seconds` at 30 frames a second from `from`. `each(t, cars)` may change the field. Returns the cuts. */
function direct(director, cars, { from = -20, seconds = 120, each = () => {}, spot = () => "" } = {}) {
  const cuts = []
  let seen = director.cuts
  for (let frame = 0; frame <= seconds * 30; frame++) {
    const t = from + frame / 30
    for (const c of cars) {
      if (t > 0 && !c.crashed && c.f === null) c.d += c.speed / 30
      c.v = t > 0 && !c.crashed ? c.speed : 0
    }
    each(t, cars)
    const shot = director.update(t, cars, spot(t))
    if (shot.cuts !== seen) {
      seen = shot.cuts
      cuts.push({ t: Math.round(t * 1000) / 1000, kind: shot.kind, id: shot.id, camera: shot.camera })
    }
  }
  return cuts
}

test("the director: a flyover, the grid walk, the lights from behind the grid, then the race; the same race is always directed the same way", () => {
  const { cameras } = buildWorld()
  const walk = (t) => (t >= -15 && t < -8 ? `t${1 + Math.floor((t + 15) / 1.75)}` : "")
  const opening = createDirector({ cameras })
  assert.equal(opening.kind, "flyover", "it opens over the circuit")
  const cuts = direct(opening, field(), { spot: walk })
  assert.deepEqual(cuts.slice(0, 5).map((c) => [c.t, c.kind, c.id]), [[-15, "walk", "t1"], [-13.233, "walk", "t2"], [-11.5, "walk", "t3"], [-9.733, "walk", "t4"], [-8, "start", ""]], "before the start: the flyover, each team's car in turn, then the grid from behind")
  const first = cuts[5]
  assert.ok(Math.abs(first.t - START_HOLD_S) < 0.05, `the grid is held until the field is away (${first.t} s)`)
  assert.deepEqual(direct(createDirector({ cameras }), field(), { spot: walk }), cuts, "a second director, the same race: the same cuts at the same times")

  const racing = cuts.slice(5)
  assert.ok(racing.length >= 10 && racing.length <= Math.ceil((100 - START_HOLD_S) / SHOT_MIN_S), `a cut every few seconds, not a frantic one (${racing.length} in the race)`)
  for (let i = 1; i < racing.length; i++) {
    const gap = racing[i].t - racing[i - 1].t
    assert.ok(gap >= SHOT_MIN_S - 0.05 && gap <= SHOT_MAX_S + 0.05, `shot ${i} lasts ${gap.toFixed(2)} s: between ${SHOT_MIN_S} and ${SHOT_MAX_S}`)
  }
  const kinds = new Set(racing.map((c) => c.kind))
  assert.deepEqual([...kinds].sort(), ["chase", "overview", "trackside"], "trackside cameras, a view from behind the car and one from high above")
  assert.ok(racing.filter((c) => c.kind === "trackside").length > racing.length / 2, "mostly trackside, as a broadcast is")
  for (const c of racing.filter((c) => c.kind === "trackside")) assert.ok(c.camera >= 0 && c.camera < cameras.length, "a trackside shot is from one of the circuit's cameras")
  const subjects = new Set(racing.map((c) => c.id))
  for (const id of ["t1", "t2", "t3", "t4"]) assert.ok(subjects.has(id), `${id} is shown: every team is found by the cameras`)

  /* The camera a car is coming towards. */
  assert.equal(cameraFor([], 100), -1, "no cameras: no trackside shot")
  const ahead = cameraFor(cameras, 100)
  assert.ok((((cameras[ahead].dist - 100) % LAP_M) + LAP_M) % LAP_M >= 12, "the nearest camera ahead of the car, not one it is already passing")
})

test("the director cuts to a team's crash, but not at once and not twice, and with motion kept calm it cuts far less", () => {
  const { cameras } = buildWorld()
  const crashAt = 30.4
  const crash = (t, cars) => {
    const car = cars.find((c) => c.id === "t3")
    car.crashed = t >= crashAt && t < crashAt + 25
  }
  const cuts = direct(createDirector({ cameras }), field(), { from: 0, seconds: 90, each: crash })
  const before = cuts.filter((c) => c.t < crashAt).at(-1)
  const to = cuts.find((c) => c.t >= crashAt)
  assert.deepEqual([to.kind, to.id], ["trackside", "t3"], "the crash is shown from trackside")
  assert.ok(to.t - crashAt < CUT_MIN_S + 0.1, `within a moment (${(to.t - crashAt).toFixed(2)} s)`)
  assert.ok(to.t - before.t >= CUT_MIN_S - 0.05, `but never sooner than a viewer can take in the shot before (${(to.t - before.t).toFixed(2)} s)`)
  const after = cuts[cuts.indexOf(to) + 1]
  assert.notEqual(after.id, "t3", "and the broadcast moves on to another car: the same crash is not news twice")
  assert.ok(after.t - to.t >= SHOT_MIN_S - 0.05, "after the crash has had a shot's ordinary length")
  for (let i = 1; i < cuts.length; i++) assert.ok(cuts[i].t - cuts[i - 1].t >= CUT_MIN_S - 0.05, `no two cuts closer than ${CUT_MIN_S} s`)

  /* A computer car's crash is no reason to cut. */
  const quiet = direct(createDirector({ cameras }), field(), { from: 0, seconds: 60, each: (t, cars) => { cars[7].crashed = t > 20.2 } })
  const plain = direct(createDirector({ cameras }), field(), { from: 0, seconds: 20 })
  assert.deepEqual(quiet.filter((c) => c.t <= 20), plain, "the race is directed the same until then")
  const next = quiet.find((c) => c.t > 20.2)
  assert.ok(next.t - quiet.filter((c) => c.t <= 20.2).at(-1).t >= SHOT_MIN_S - 0.05, "and the shot runs its ordinary length")

  const calm = direct(createDirector({ cameras, calm: true }), field(), { from: 0, seconds: 90, each: crash })
  assert.deepEqual([calm[0].kind, calm[1].t], ["start", START_HOLD_S], "calm: the start is shown as ever")
  for (let i = 2; i < calm.length; i++) assert.ok(calm[i].t - calm[i - 1].t >= CALM_MIN_S - 0.05, `calm: every shot of the race lasts at least ${CALM_MIN_S} s, crash or not (${(calm[i].t - calm[i - 1].t).toFixed(2)} s)`)
  assert.ok(calm.length < cuts.length / 1.5, `calm: fewer cuts (${calm.length} against ${cuts.length})`)

  /* A subject that finishes is left after a moment, and a race with nobody left to watch is shown from above. */
  const done = field()
  const end = direct(createDirector({ cameras }), done, { from: 0, seconds: 40, each: (t, cars) => { if (t > 30) for (const c of cars) c.f = 100 } })
  assert.equal(end.at(-1).kind, "overview")
  assert.ok(end.at(-1).t - end.at(-2).t >= CUT_MIN_S - 0.05)
})

test("the place is generated from the track and a seed: the same every time, inside its limits, and nothing stands on the road", () => {
  const world = buildWorld(2027)
  const again = buildWorld(2027)
  const counts = worldCounts(world)
  assert.deepEqual(worldCounts(again), counts)
  for (const name of Object.keys(counts)) assert.deepEqual(again[name].data, world[name].data, `${name}: the same seed makes the same ${name}`)
  assert.deepEqual(again.cameras, world.cameras)
  assert.deepEqual(again.sites, world.sites)
  const other = buildWorld(99)
  assert.notDeepEqual(other.trees.data, world.trees.data, "another seed scatters the trees elsewhere")
  assert.deepEqual(other.barriers.data, world.barriers.data, "but the barriers follow the road, whatever the seed")

  assert.deepEqual(Object.keys(counts).sort(), ["barriers", "boards", "crowd", "fences", "floods", "kerbs", "marks", "panels", "roofs", "scrub", "stands", "trees", "tyres"])
  for (const [name, count] of Object.entries(counts)) {
    const limit = LIMITS[name] ?? LIMITS.stands
    assert.ok(count > 0 && count <= limit, `${name}: ${count} of at most ${limit}`)
    assert.equal(world[name].data.length, limit * INSTANCE_FIELDS)
    for (let i = 0; i < count * INSTANCE_FIELDS; i++) assert.ok(Number.isFinite(world[name].data[i]), `${name}: every number is a number`)
  }
  assert.ok(counts.crowd >= 5000, `thousands of people (${counts.crowd})`)
  assert.ok(counts.trees >= 500 && counts.scrub >= 1000 && counts.barriers >= 600 && counts.kerbs >= 300 && counts.panels >= 12 && counts.floods >= 10 && counts.boards >= 40)
  const total = Object.values(counts).reduce((a, b) => a + b, 0)
  assert.ok(total <= Object.values(LIMITS).reduce((a, b) => a + b, 0) + LIMITS.stands, `${total} instances in all, bounded whatever the seed`)

  /* People differ: many shirt colours, not a block of one. */
  const shirts = new Set()
  for (let i = 0; i < counts.crowd; i++) shirts.add(Array.from(world.crowd.data.subarray(i * INSTANCE_FIELDS + 7, i * INSTANCE_FIELDS + 10), (v) => Math.round(v * 8)).join())
  assert.ok(shirts.size >= 12, `the crowd is dressed in many colours (${shirts.size})`)

  /* Nothing that would be hit stands on the road or its run-off; the people are behind the barrier. */
  const offRoad = (name, least) => {
    for (let i = 0; i < counts[name]; i++) {
      const o = i * INSTANCE_FIELDS
      const near = nearRoad(world[name].data[o], world[name].data[o + 2])
      assert.ok(near.d >= least, `${name} ${i} is ${near.d.toFixed(1)} m from the centre of the road (at least ${least})`)
    }
  }
  offRoad("trees", WALL_M + 5)
  offRoad("scrub", WALL_M + 2)
  offRoad("crowd", WALL_M + 3)
  offRoad("stands", WALL_M + 3)
  offRoad("barriers", WALL_M - 0.5)
  offRoad("tyres", ROAD_HALF_M + 2)
  offRoad("floods", WALL_M)
  offRoad("boards", ROAD_HALF_M + 2)
  offRoad("kerbs", ROAD_HALF_M - 0.5)
  for (const camera of world.cameras) assert.ok(nearRoad(camera.x, camera.z).d >= WALL_M, "a trackside camera stands behind the barrier")
  assert.ok(world.cameras.length >= 10 && world.cameras.length <= 20)

  /* The landmarks. */
  for (const site of ["gantry", "pits", "tower", "screen"]) assert.ok(world.sites[site], `the ${site} has its place`)
  assert.ok(nearRoad(world.sites.tower.x, world.sites.tower.z).d > WALL_M + 8, "the observation tower stands clear of the road")
  assert.ok(STANDS.some((s) => s.name === "main" && s.roof) && STANDS.length >= 6, "a main grandstand with a roof on the pit straight, and stands at the corners")
})

test("the circuit has real elevation: a steep climb from the line to the first corner, the highest point of the lap, and a lap that closes", () => {
  assert.equal(HEIGHT.length, TRACK.n)
  const top = HEIGHT.indexOf(Math.max(...HEIGHT))
  const crest = top * TRACK.ds
  assert.ok(crest > 90 && crest < 200, `the top of the hill is at the first corner (${crest} m into the lap)`)
  assert.ok(HEIGHT[top] - heightAt(40) > 10, `a climb of ${(HEIGHT[top] - heightAt(40)).toFixed(1)} m`)
  let steepest = 0
  for (let i = 0; i < TRACK.n; i++) steepest = Math.max(steepest, Math.abs(HEIGHT[(i + 1) % TRACK.n] - HEIGHT[i]) / TRACK.ds)
  assert.ok(steepest > 0.08 && steepest < 0.25, `steep, but a road (${(steepest * 100).toFixed(1)}% at its steepest)`)
  assert.ok(Math.abs(heightAt(0) - heightAt(LAP_M)) < 1e-9 && Math.abs(HEIGHT[0] - HEIGHT[TRACK.n - 1]) < TRACK.ds * 0.2, "the end of the lap meets its start")
  assert.ok(Math.abs(heightAt(0)) < 0.5 && Math.abs(heightAt(LAP_M - 40) - heightAt(0)) < 1.5, "the grid stands on level ground")
  assert.equal(heightAt(-4), heightAt(LAP_M - 4), "a car on the grid, behind the line, is on the road")
})

test("the surfaces are made in code from a seed: albedo, normal and roughness maps for every material, inside the texture budget", () => {
  const surfaces = makeSurfaces()
  const digest = (s) => createHash("sha256").update(s.albedo).update(s.normal).update(s.orm).digest("hex")
  const again = makeSurfaces()
  assert.deepEqual(Object.keys(surfaces), ["asphalt", "marks", "runoff", "kerb", "concrete", "grass", "carbon", "flake", "rubber", "fence", "damp"])
  for (const [name, s] of Object.entries(surfaces)) {
    assert.ok(Number.isInteger(Math.log2(s.size)) && s.size >= 64 && s.size <= 512, `${name}: ${s.size} pixels square, a power of two`)
    for (const map of ["albedo", "normal", "orm"]) assert.equal(s[map].length, s.size * s.size * 4, `${name} has its ${map} map`)
    assert.equal(digest(again[name]), digest(s), `${name}: the same every time`)
    const spread = new Set(s.albedo).size
    assert.ok(spread > (s.alpha ? 1 : 4), `${name} is a texture, not one flat colour (${spread} values)`)
  }
  assert.notEqual(digest(makeSurfaces(5).asphalt), digest(surfaces.asphalt), "another seed, another stretch of asphalt")
  /* A normal map points mostly out of the surface, and roughness and metalness are where a PBR material reads them (green and blue). */
  const up = surfaces.asphalt.normal
  let z = 0
  for (let i = 2; i < up.length; i += 4) z += up[i]
  assert.ok(z / (up.length / 4) > 180, "asphalt's normals point out of the road")
  const mean = (data, channel) => { let sum = 0; for (let i = channel; i < data.length; i += 4) sum += data[i]; return sum / (data.length / 4) / 255 }
  assert.ok(mean(surfaces.asphalt.orm, 1) > 0.7 && mean(surfaces.asphalt.orm, 2) < 0.1, "asphalt is rough and not a metal")
  assert.ok(mean(surfaces.rubber.orm, 1) > 0.7, "rubber is rough")
  assert.ok(mean(surfaces.flake.orm, 1) < 0.6, "paint is smoother")
  const bytes = surfaceBytes(surfaces)
  assert.ok(bytes < 16 * 1024 * 1024, `${(bytes / 1024 / 1024).toFixed(1)} MB of generated maps on the graphics card`)
  assert.ok(bytes / 1024 / 1024 < BUDGET.low.textureMB, "well inside even the lowest level's texture budget")
})

test("the 3D engine is vendored, unchanged and recorded: the files match their published hashes, nothing comes from another server, and nothing is installed", () => {
  const dir = "public/vendor/three/"
  const record = read(`${dir}README.md`)
  const rows = [...record.matchAll(/^\| `([^`]+)` \| (\d+) \| `([0-9a-f]{64})` \|$/gm)].map((m) => ({ file: m[1], bytes: Number(m[2]), sha256: m[3] }))
  assert.deepEqual(rows.map((r) => r.file), ["three.module.min.js", "three.core.min.js", "LICENSE"])
  assert.deepEqual(readdirSync(new URL(dir, root)).sort(), ["LICENSE", "README.md", "three.core.min.js", "three.module.min.js"], "the core, its licence and its record: no add-ons, nothing else")
  let total = 0
  for (const row of rows) {
    const data = readFileSync(new URL(dir + row.file, root))
    assert.equal(data.length, row.bytes, `${row.file} is the size recorded`)
    assert.equal(createHash("sha256").update(data).digest("hex"), row.sha256, `${row.file} is byte for byte the file recorded`)
    total += data.length
    /* A host of static files takes files of up to 25 MiB each: these are a small fraction of that. */
    assert.ok(data.length < 512 * 1024, `${row.file} is under half a megabyte`)
  }
  assert.ok(total < 760 * 1024, `the engine adds ${(total / 1024).toFixed(0)} KB to the download as written (about a quarter of that gzipped)`)
  assert.match(record, /`three` 0\.184\.0 \(r184\)/)
  assert.match(record, /https:\/\/registry\.npmjs\.org\/three\/-\/three-0\.184\.0\.tgz/)
  assert.match(record, /sha512-[A-Za-z0-9+/]{86}==/, "the package's integrity, as the registry publishes it")
  assert.match(read(`${dir}LICENSE`), /The MIT License[\s\S]*three\.js authors[\s\S]*Permission is hereby granted, free of charge/)
  assert.match(read(`${dir}three.module.min.js`), /@license[\s\S]{0,80}Three\.js Authors[\s\S]{0,40}SPDX-License-Identifier: MIT/)
  assert.match(read(`${dir}three.module.min.js`), /REVISION/)
  const imports = [...read(`${dir}three.module.min.js`).matchAll(/from\s*"([^"]+)"/g)].map((m) => m[1])
  assert.deepEqual([...new Set(imports)], ["./three.core.min.js"], "the module imports its own core and nothing else")
  assert.match(read("README.md"), /three\.js[\s\S]{0,400}MIT/, "the README carries the licence notice")

  /* No package, no lockfile, no build step, and no other server at run time. */
  const pkg = JSON.parse(read("package.json"))
  assert.equal(pkg.dependencies, undefined)
  assert.equal(pkg.devDependencies, undefined)
  for (const file of readdirSync(new URL("public/js/race/", root))) {
    const source = read(`public/js/race/${file}`)
    assert.ok(!/https?:\/\/(?!www\.w3\.org)/.test(source.replace(/\/\*[\s\S]*?\*\//g, "")), `race/${file} names no other server`)
    assert.ok(!/unpkg|jsdelivr|cdnjs|esm\.sh|skypack/.test(source), `race/${file} uses no CDN`)
  }
  for (const page of ["race.html", "drive.html"]) assert.ok(!/(?:src|href)\s*=\s*["']?(?:https?:)?\/\/|(?:from|import)\s*\(?\s*["'](?:https?:)?\/\//.test(read(`public/${page}`).replace(/<a [^>]*>/g, "")), `${page} loads nothing from another server`)
})

test("the 3D view is fetched only on the race pages, only when it is wanted, and the simulation never depends on it", () => {
  const heavy = ["/js/race/render3d.js", "/js/race/scene3d.js", "/js/race/car3d.js", "/js/race/post3d.js", "/js/race/textures3d.js", "/js/race/world.js", "/js/race/director.js", "/vendor/three/three.module.min.js"]
  for (const page of ["race.html", "drive.html"]) {
    const graph = pageGraph(page)
    for (const url of heavy) assert.ok(!graph.scripts.includes(url), `${page} does not download ${url} before it runs`)
    assert.ok(graph.scripts.includes("/js/race/picture.js") && graph.scripts.includes("/js/race/quality.js"), `${page} carries only the small part that decides`)
    assert.ok(!graph.preloads.some((url) => url.startsWith("/vendor/")), `${page} does not preload the engine`)
  }
  assert.match(read("public/js/race/renderer.js"), /world3d: \(\) => import\("\/js\/race\/render3d\.js"\)/, "the 3D renderer is behind the renderer interface, fetched when asked for")
  for (const page of ["index.html", "station.html", "host.html"]) {
    const graph = pageGraph(page)
    for (const url of [...graph.scripts, ...graph.lazy]) assert.ok(!/picture|render3d|vendor/.test(url), `${page} has nothing of the 3D view (${url})`)
  }
  /* The simulation, the network and the result: none of them imports a renderer or the quality controller. */
  for (const file of ["physics", "raceday", "track", "net", "field", "input", "effects"]) {
    const graph = importGraph(`public/js/race/${file}.js`, { web: true })
    for (const reached of graph.files) assert.ok(!/render|picture|quality|scene3d|car3d|post3d|vendor/.test(reached), `race/${file}.js does not reach ${reached}`)
  }
  for (const file of importGraph("server.mjs").files) assert.ok(!/render|picture|quality|world\.js|director|vendor/.test(file), `the server does not load ${file}`)
  for (const file of importGraph("cloud/worker.mjs").files) assert.ok(!/render|picture|quality|world\.js|director|vendor/.test(file), `a cloud host does not bundle ${file}`)
  /* A failure in the 3D view is reported as a warning and answered with the flat view: never an error that stops the page. */
  const picture = read("public/js/race/picture.js")
  assert.ok(!/console\.error/.test(picture))
  assert.match(picture, /catch \(err\) \{\s*if \(mine !== run\) return\s*console\.warn\([^\n]*\n\s*flat\(/, "a 3D view that cannot start leaves the flat view")
  assert.match(picture, /catch \(err\) \{\s*console\.warn\("\[podium\] the 3D view stopped drawing[^\n]*\n\s*flat\(/, "and one that throws while drawing hands over to it")
})
