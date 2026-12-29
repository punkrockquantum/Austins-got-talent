/**
 * The broadcast's director: which car the projector's camera is on, and from where. It decides from
 * the race alone (the clock and where the cars are), never from the frame rate or from chance, so
 * the same race is directed the same way on every projector, and a test can check it.
 *
 * Before the lights: a flyover of the circuit, the grid walk (the car the walk is at), then the
 * grid from behind with the start lights in shot. In the race: the leader, a close fight or a
 * crash, from a trackside camera, from behind the car, or from high above, cutting no more often
 * than a viewer can follow. No drawing here: render3d.js puts the camera where a shot says.
 */
import { LAP_M } from "./track.js"

/** Seconds: the shortest any shot lasts, the shortest before an ordinary cut, and the longest a shot is held. Calm (prefers-reduced-motion) is slower. */
export const CUT_MIN_S = 1.5
export const SHOT_MIN_S = 4
export const SHOT_MAX_S = 11
export const CALM_MIN_S = 8
export const CALM_MAX_S = 20
/** Cars this close on the road are a fight. */
export const FIGHT_M = 14
/** A crash is news for this long, and the same car's crash is not shown twice within it. */
const CRASH_NEWS_S = 6
/** The grid is shown from behind, the lights over it, from this many seconds before the start until the field is away. */
const LIGHTS_S = 8
export const START_HOLD_S = 3.5
/** The order of ordinary shots: mostly trackside, sometimes from behind the car, now and then from above. */
const PATTERN = ["trackside", "trackside", "chase", "trackside", "overview", "trackside", "chase"]

const ahead = (from, to) => (((to - from) % LAP_M) + LAP_M) % LAP_M

/** The trackside camera a car at `dist` is coming towards: the nearest one ahead of it, unless it is only just ahead. */
export function cameraFor(cameras, dist) {
  let best = -1
  let gap = Infinity
  for (let i = 0; i < cameras.length; i++) {
    const g = ahead(dist, cameras[i].dist)
    if (g >= 12 && g < gap) {
      gap = g
      best = i
    }
  }
  return best
}

/**
 * A director for one race. `update(t, cars, spot)` is called once a frame with the race clock,
 * the field (each car: id, d, v, crashed, f, g.npc) and the grid walk's car; it returns the shot,
 * one object kept and changed in place: { kind, id, camera, since, cuts, cut }.
 */
export function createDirector({ cameras = [], calm = false } = {}) {
  const shot = { kind: "flyover", id: "", camera: -1, since: -Infinity, cuts: 0, cut: false }
  const minS = calm ? CALM_MIN_S : SHOT_MIN_S
  const maxS = calm ? CALM_MAX_S : SHOT_MAX_S
  let turn = 0
  let round = 0
  const shown = new Map()

  const set = (t, kind, id, camera) => {
    if (shot.kind === kind && shot.id === id && shot.camera === camera) return
    shot.kind = kind
    shot.id = id
    shot.camera = camera
    shot.since = t
    shot.cuts += 1
    shot.cut = true
  }
  const find = (cars, id) => {
    for (let i = 0; i < cars.length; i++) if (cars[i].id === id) return cars[i]
    return null
  }

  /** Who is worth watching now: a fresh crash, else the closest fight near the front, else the leader; every third calm choice is the next team in turn, so every team is seen. */
  function subject(t, cars) {
    let leader = null
    let crash = null
    for (let i = 0; i < cars.length; i++) {
      const c = cars[i]
      if (c.f !== null && c.f !== undefined) continue
      if (!leader || c.d > leader.d) leader = c
      if (c.crashed && !(t - (shown.get(c.id) ?? -Infinity) < CRASH_NEWS_S * 3) && (!crash || (crash.g?.npc && !c.g?.npc))) crash = c
    }
    if (crash) return { car: crash, why: "crash" }
    let fight = null
    let best = Infinity
    for (let i = 0; i < cars.length; i++) {
      const a = cars[i]
      if (a.crashed || (a.f !== null && a.f !== undefined)) continue
      for (let j = 0; j < cars.length; j++) {
        const b = cars[j]
        if (i === j || b.crashed || (b.f !== null && b.f !== undefined)) continue
        const gap = a.d - b.d
        /* `b` is the chaser, just behind `a`; a fight with a team's car in it, and nearer the front, counts for more. */
        if (gap <= 0 || gap > FIGHT_M) continue
        const score = gap + (a.g?.npc && b.g?.npc ? 40 : 0) + (leader ? Math.min(60, (leader.d - a.d) / 20) : 0)
        if (score < best) {
          best = score
          fight = b
        }
      }
    }
    round += 1
    if (round % 3 === 0) {
      const teams = cars.filter((c) => !c.g?.npc && !c.crashed && (c.f === null || c.f === undefined))
      if (teams.length) return { car: teams[(round / 3) % teams.length], why: "team" }
    }
    if (fight) return { car: fight, why: "fight" }
    return leader ? { car: leader, why: "leader" } : null
  }

  shot.update = (t, cars, spot) => {
    shot.cut = false
    if (spot) {
      set(t, "walk", spot, -1)
      return shot
    }
    if (t < START_HOLD_S) {
      set(t, t < -LIGHTS_S ? "flyover" : "start", "", -1)
      return shot
    }
    const held = t - shot.since
    const racing = shot.kind === "trackside" || shot.kind === "chase" || shot.kind === "overview"
    const on = racing ? find(cars, shot.id) : null
    /* A crash that has been shown stays shown for as long as the car sits there: it is news once. */
    for (let i = 0; i < cars.length; i++) if (cars[i].crashed && shown.has(cars[i].id)) shown.set(cars[i].id, t)
    /* A stopped car is not held for long: the race is elsewhere. */
    const stale = racing && on && on.crashed && held >= (calm ? minS : CRASH_NEWS_S)
    /* A crash is worth cutting to, but never sooner than a viewer can take in the shot before it; with motion kept calm it waits its turn. */
    let news = null
    if (racing && held >= (calm ? minS : CUT_MIN_S)) {
      for (let i = 0; i < cars.length; i++) {
        const c = cars[i]
        if (c.crashed && c.id !== shot.id && !(t - (shown.get(c.id) ?? -Infinity) < CRASH_NEWS_S * 3) && !c.g?.npc) news = c
      }
    }
    /* The car has gone past the trackside camera: time for the next one, once the shot has run its least. */
    const passed = shot.kind === "trackside" && on && shot.camera >= 0 && ahead(cameras[shot.camera].dist, on.d) < LAP_M / 2 && ahead(cameras[shot.camera].dist, on.d) > 38
    const gone = racing && (!on || (on.f !== null && on.f !== undefined))
    if (racing && !news && !gone && !stale && held < maxS && !(passed && held >= minS)) return shot
    if (racing && !news && !gone && held < minS) return shot
    /* Its car has finished or gone: the shot is left, but not in the instant after a cut. */
    if (racing && !news && gone && held < CUT_MIN_S) return shot
    const pick = news ? { car: news, why: "crash" } : subject(t, cars)
    if (!pick) {
      set(t, "overview", "", -1)
      return shot
    }
    if (pick.why === "crash") shown.set(pick.car.id, t)
    let kind = PATTERN[turn % PATTERN.length]
    turn += 1
    if (pick.why === "crash") kind = "trackside"
    let camera = -1
    if (kind === "trackside") {
      camera = cameraFor(cameras, pick.car.d)
      if (camera < 0) kind = "chase"
    }
    set(t, kind, pick.car.id, camera)
    /* The same car from the same place again is no cut at all: the shot simply carries on. */
    if (!shot.cut) shot.since = t
    return shot
  }
  return shot
}
