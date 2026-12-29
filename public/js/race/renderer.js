/**
 * How the race gets on to a screen. A renderer draws; it decides nothing. The simulation
 * (physics.js), the network (net.js), the field (field.js) and the driver's hands (input.js) run
 * the same whichever renderer is on the page, whether it keeps up or not, and whether there is one
 * at all: a page whose renderer has not loaded yet, or has failed, still drives and still reports.
 *
 * A renderer is a module with one export:
 *
 *   create(host, options) → renderer     `host` is what the page gives it to draw into
 *     renderer.kind                      its name, as in RENDERERS below
 *     renderer.draw(scene)               one frame
 *     renderer.dispose()                 give the page back as it was found
 *
 * and `scene` is one object the page keeps and fills in place before every frame (see newScene):
 * a renderer reads it and never changes it.
 *
 * Renderers are loaded only by the page that needs them, when it needs them: a page that is still
 * in its lobby has downloaded none. `chase2d` is the driver's view from above and behind, on a
 * canvas; `map` is the projector's circuit from above, in SVG; `world3d` is the race in three
 * dimensions for either page (WebGL2, with three.js from /vendor), asked for through picture.js,
 * which puts the flat view back whenever it cannot draw.
 */
export const RENDERERS = {
  chase2d: () => import("/js/race/render2d.js"),
  map: () => import("/js/race/rendermap.js"),
  world3d: () => import("/js/race/render3d.js"),
}

const loading = new Map()
/** The renderer module called `kind`, downloaded once. The promise rejects if it cannot be loaded: the page carries on without. */
export function loadRenderer(kind) {
  if (!Object.hasOwn(RENDERERS, kind)) return Promise.reject(new Error(`No renderer is called ${kind}`))
  if (!loading.has(kind)) loading.set(kind, RENDERERS[kind]().catch((err) => {
    loading.delete(kind)
    throw err
  }))
  return loading.get(kind)
}

/** The scene a page hands its renderer: filled in place every frame, never replaced. */
export function newScene() {
  return {
    /** Wall-clock milliseconds, for what only animates (smoke, a spin), and the seconds the last frame took. */
    now: 0,
    frameS: 0,
    /** The race clock: seconds after lights out (negative before). */
    t: 0,
    /** The field (field.js): every car, and the one to follow (or null). */
    cars: [],
    focus: null,
    /** This browser's own physics car while it is driving it, and the pit wall's braking cue for it. */
    own: null,
    cue: null,
    /** The id of the car the grid walk is at, before the lights ("" when it is at none). */
    spot: "",
    /** Tyre marks, sparks, shake and flash (effects.js), or null on a page with no car of its own. */
    fx: null,
    /** Keep motion calm (prefers-reduced-motion), and thumb pads cover the bottom of the screen. */
    calm: false,
    touch: false,
  }
}
