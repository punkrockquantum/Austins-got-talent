/**
 * How much picture a device gets. Four levels, from everything to the flat view:
 *
 *   high     the projector's laptop: every technique
 *   medium   an iPad: instancing, PBR, bloom and grading; reflections at a quarter of the
 *            resolution, light shafts cheap, a thinner crowd, a shorter view
 *   low      no post-processing at all
 *   2d       the flat view (render2d.js, rendermap.js): no WebGL
 *
 * The controller here only counts: it is handed the time each frame took and says when to step
 * down. It first lowers the resolution inside a level, then the level; it never steps up by
 * itself, so it cannot oscillate; and a level chosen by hand is left alone. No drawing, no
 * browser: a test feeds it frame times.
 */
export const LEVELS = ["high", "medium", "low", "2d"]

/**
 * What each level draws. `scale` steps are the resolutions tried before the level is given up;
 * `budgetMs` is the frame time the level must hold (60 a second on high, 30 on an iPad).
 */
export const QUALITY = {
  high: { budgetMs: 16.7, pixelRatio: 1.5, msaa: 4, post: true, bloom: 5, reflect: 0.5, rays: 32, crowd: 1, trees: 1, scrub: 1, far: 900, shadows: true, scales: [1, 0.85] },
  medium: { budgetMs: 33.4, pixelRatio: 1.25, msaa: 0, post: true, bloom: 4, reflect: 0.25, rays: 12, crowd: 0.4, trees: 0.6, scrub: 0.4, far: 520, shadows: true, scales: [1, 0.8, 0.65] },
  low: { budgetMs: 33.4, pixelRatio: 1, msaa: 0, post: false, bloom: 0, reflect: 0, rays: 0, crowd: 0.15, trees: 0.35, scrub: 0.15, far: 380, shadows: false, scales: [0.85, 0.65, 0.5] },
}

/** What each level switches off, in words: the same list the README and the settings menu show. */
export const LEVEL_NOTES = {
  high: "Everything: instancing, PBR materials, planar reflections at half resolution, bloom, light shafts, grading, 4x anti-aliasing.",
  medium: "Reflections at quarter resolution, cheaper light shafts, no anti-aliasing, 40% of the crowd, a shorter view.",
  low: "No post-processing: no bloom, reflections, light shafts or grading pass; 15% of the crowd; lower resolution.",
  "2d": "The flat view: no WebGL at all.",
}

/** The six techniques by name: each can be switched off and on (the tests do, and so can anyone curious, from the console). */
export const TECHNIQUES = ["instancing", "pbr", "reflections", "bloom", "shafts", "grading"]
/** The most pixels a level draws, whatever the screen: a 4K projector is drawn at this and scaled up. */
export const PIXELS = { high: 3_200_000, medium: 2_000_000, low: 1_300_000 }
/**
 * What the 3D view promises to stay under on each level: draw calls, triangles and passes in a
 * frame, and megabytes of textures and render targets on the graphics card (the tests hold it to
 * them, in a real frame).
 */
export const BUDGET = {
  high: { calls: 190, triangles: 1_250_000, passes: 16, textureMB: 140 },
  medium: { calls: 170, triangles: 700_000, passes: 13, textureMB: 110 },
  low: { calls: 80, triangles: 260_000, passes: 1, textureMB: 90 },
}

/** Frames ignored after a change (shaders compile, textures upload), frames in the first measurement, and in each window after it. */
export const SETTLE_FRAMES = 20
export const PROBE_FRAMES = 30
export const WINDOW_FRAMES = 120
/** A frame this long is a page that slept, not a slow device. */
const ASLEEP_MS = 2000
/** Over budget by this much is slow; this share of slow frames in a window is too many. */
const SLOW = 1.3
const SLOW_SHARE = 0.3

/** The level a device starts on before anything is measured: a touch device is an iPad or a phone. */
export const startLevel = ({ touch = false, webgl2 = true, saved = "" } = {}) => (!webgl2 ? "2d" : LEVELS.includes(saved) ? saved : touch ? "medium" : "high")

/**
 * A controller. `level` is where to start; `manual` fixes it there. Call `frame(ms)` once a frame
 * with the time since the last one: it returns null, or { level, scale, why } when the picture
 * must change (the caller applies it, or swaps to the flat view when level is "2d").
 */
export function createQuality({ level = "high", manual = false } = {}) {
  const q = { level, step: 0, manual, settle: SETTLE_FRAMES, probing: true, seen: 0, slow: 0, sum: 0, changes: 0 }
  const scales = () => (QUALITY[q.level] ? QUALITY[q.level].scales : [1])
  q.scale = () => scales()[q.step]
  const restart = () => {
    q.settle = SETTLE_FRAMES
    q.seen = 0
    q.slow = 0
    q.sum = 0
  }
  const down = (why) => {
    if (q.step < scales().length - 1) q.step += 1
    else {
      q.level = LEVELS[Math.min(LEVELS.length - 1, LEVELS.indexOf(q.level) + 1)]
      q.step = 0
    }
    q.changes += 1
    restart()
    return { level: q.level, scale: q.scale(), why }
  }
  /** A whole level down at once: what the first measurement does when the device is far out of its depth. */
  const drop = (why) => {
    q.step = scales().length - 1
    return down(why)
  }
  q.frame = (ms) => {
    if (q.manual || q.level === "2d" || !(ms > 0) || ms > ASLEEP_MS) return null
    if (q.settle > 0) {
      q.settle -= 1
      return null
    }
    const budget = QUALITY[q.level].budgetMs
    q.seen += 1
    q.sum += ms
    if (ms > budget * SLOW) q.slow += 1
    if (q.probing) {
      if (q.seen < PROBE_FRAMES) return null
      const mean = q.sum / q.seen
      q.probing = mean > budget * SLOW
      /* Twice over budget at the start: a whole level down at once, and measure again. A little over: try a lower resolution first. */
      if (mean > budget * 2) return drop(`${mean.toFixed(0)} ms a frame at the start`)
      if (mean > budget * SLOW) return down(`${mean.toFixed(0)} ms a frame at the start`)
      restart()
      q.settle = 0
      return null
    }
    if (q.seen < WINDOW_FRAMES) return null
    const share = q.slow / q.seen
    const mean = q.sum / q.seen
    restart()
    q.settle = 0
    return share > SLOW_SHARE ? down(`${Math.round(share * 100)}% of frames over ${Math.round(budget * SLOW)} ms (${mean.toFixed(0)} ms on average)`) : null
  }
  /** The level is chosen by hand: it stays there until chosen again. "auto" hands it back. */
  q.choose = (choice, start = "high") => {
    q.manual = choice !== "auto"
    q.level = q.manual ? choice : start
    q.step = 0
    q.probing = !q.manual
    restart()
    return { level: q.level, scale: q.scale(), why: q.manual ? "chosen by hand" : "automatic" }
  }
  return q
}
