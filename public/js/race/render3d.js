/**
 * The race in three dimensions: the Austin circuit late on a damp afternoon, for the projector
 * (directed like a broadcast) and for a driver's iPad (from behind the team's own car). A
 * renderer (see renderer.js): it reads the scene and draws. The race, the network and the result
 * do not know it exists; when it cannot draw, the page shows the flat view instead.
 *
 * The six techniques, and where each is:
 *   procedural instancing   world.js decides what stands where; scene3d.js draws it as instanced meshes
 *   PBR textures            textures3d.js makes the maps; scene3d.js and car3d.js the materials; the sky lights them
 *   planar reflections      here (the mirrored camera) and in the road's shader in scene3d.js
 *   emissive bloom          post3d.js, fed by the lights in scene3d.js and car3d.js and the sparks here
 *   volumetric light        post3d.js, from the sun's place on the screen worked out here
 *   colour grading          post3d.js
 */
import * as THREE from "/vendor/three/three.module.min.js"
import { buildPlace, SUN_DIR, SUN_COLOR, S } from "/js/race/scene3d.js"
import { buildCars, CAR_SCALE, SIDE_M } from "/js/race/car3d.js"
import { createPost } from "/js/race/post3d.js"
import { makeSurfaces, surfaceBytes } from "/js/race/textures3d.js"
import { buildWorld, worldCounts, place, heightAt, nearRoad, BOUNDS } from "/js/race/world.js"
import { QUALITY, TECHNIQUES, PIXELS, BUDGET } from "/js/race/quality.js"
import { createDirector } from "/js/race/director.js"
import { TRACK, LAP_M, ROAD_HALF_M } from "/js/race/track.js"
import { LIGHTS } from "/js/race/raceday.js"
import { GRID_GAP_M } from "/js/race/physics.js"

export const kind = "world3d"
export { TECHNIQUES, BUDGET }

const PARTICLES = 420
const HAZE = new THREE.Color(0.62, 0.5, 0.4)

let prepared = null
/** The slow part that needs no graphics card: the maps and the lists of what stands where. Made once a page, however many times the view is opened. */
export function prepare() {
  if (!prepared) prepared = { surfaces: makeSurfaces(), world: buildWorld() }
  return prepared
}

const clamp = (x, lo, hi) => Math.min(hi, Math.max(lo, x))
const ease = (share, frameS) => 1 - (1 - share) ** (frameS * 60)

/**
 * `host` is the element the canvas goes into. Options: `view` ("driver" or "projector"), `level`
 * and `scale` to start on, `calm` (prefers-reduced-motion), `lost(again)` and `restored()` for a
 * graphics context that goes away and comes back.
 */
export function create(host, { view = "projector", level = "high", scale = 1, calm = false, lost = () => {}, restored = () => {} } = {}) {
  const canvas = document.createElement("canvas")
  canvas.className = "world3d"
  canvas.setAttribute("aria-hidden", "true")
  const renderer = new THREE.WebGLRenderer({ canvas, antialias: false, alpha: false, stencil: false, powerPreference: "high-performance" })
  const gl = renderer.getContext()
  const hdr = renderer.extensions.has("EXT_color_buffer_float") || renderer.extensions.has("EXT_color_buffer_half_float")
  renderer.setPixelRatio(1)
  renderer.info.autoReset = false
  renderer.toneMapping = THREE.ACESFilmicToneMapping
  renderer.toneMappingExposure = 1
  renderer.shadowMap.type = THREE.PCFShadowMap
  renderer.shadowMap.autoUpdate = false
  host.prepend(canvas)

  const { surfaces, world } = prepare()
  const driver = view === "driver"
  const uniforms = { uReflect: { value: null }, uMirror: { value: new THREE.Matrix4() }, uMirrorPlane: { value: new THREE.Vector4(0, 1, 0, 0) }, uMirrorTexel: { value: new THREE.Vector2(0.002, 0.002) }, uReflectOn: { value: 0 }, uWet: { value: 0.85 } }
  const placeBuilt = buildPlace({ surfaces, world, uniforms, aniso: Math.min(8, renderer.capabilities.getMaxAnisotropy()), driver })
  const cars = buildCars({ maps: placeBuilt.maps })
  const root = new THREE.Scene()
  root.add(placeBuilt.group, cars.group)
  root.fog = new THREE.FogExp2(HAZE, 0.0011)

  /* The light: the low sun, and the sky all round (the procedural sky, blurred into an environment map: image-based lighting). */
  const sunLight = new THREE.DirectionalLight(SUN_COLOR, 4.4)
  sunLight.layers.enable(1)
  sunLight.shadow.bias = -0.0006
  sunLight.shadow.normalBias = 0.06
  root.add(sunLight, sunLight.target)
  /* What lights the scene when the sky's environment is switched off with the PBR maps: a plain sky-and-ground light. */
  const plainSky = new THREE.HemisphereLight(new THREE.Color(0.62, 0.7, 0.9), new THREE.Color(0.4, 0.34, 0.26), 0)
  plainSky.layers.enable(1)
  root.add(plainSky)
  let environment = null
  /** The sky, blurred into the map that lights everything. Made at the start, and again when a lost graphics context comes back (what was drawn into it went with the context). */
  function captureSky() {
    environment?.dispose()
    const pmrem = new THREE.PMREMGenerator(renderer)
    const skyOnly = new THREE.Scene()
    const parent = placeBuilt.sky.parent
    skyOnly.add(placeBuilt.sky)
    /* The sun's own disc is left out of the environment: the sun light is the sun. */
    placeBuilt.sky.material.uniforms.uDisc.value = 0
    environment = pmrem.fromScene(skyOnly, 0, 1, 6000)
    placeBuilt.sky.material.uniforms.uDisc.value = 1
    parent.add(placeBuilt.sky)
    pmrem.dispose()
  }
  captureSky()
  root.environment = environment.texture
  root.environmentIntensity = 0.62

  /* Smoke, dust and sparks: one set of points, written in place. */
  const particles = makeParticles()
  root.add(particles.points)
  /* Tyre marks laid by this browser's own car. */
  const skid = makeSkids()
  root.add(skid.mesh)

  const camera = new THREE.PerspectiveCamera(58, 16 / 9, 0.4, 900)
  const mirrorCamera = new THREE.PerspectiveCamera()
  mirrorCamera.layers.set(1)
  let mirrorTarget = null
  const post = hdr ? createPost(renderer) : null
  let director = driver ? null : createDirector({ cameras: world.cameras, calm })
  const techniques = { instancing: true, pbr: true, reflections: true, bloom: true, shafts: true, grading: true }
  const stats = { level, scale, width: 0, height: 0, calls: 0, triangles: 0, passes: 0, textures: 0, geometries: 0, programs: 0, textureBytes: 0, instances: 0, frames: 0, ready: false, shot: "", subject: "" }
  const panelDist = new Float32Array(world.panels.count)
  for (let i = 0; i < world.panels.count; i++) panelDist[i] = nearRoad(world.panels.data[i * 10], world.panels.data[i * 10 + 2]).i * TRACK.ds

  let Q = QUALITY[level]
  let gone = false
  let losses = 0
  let lit = -1
  let lastScene = null
  let visualTime = 0
  let cutSeen = -1
  let wasTouches = 0

  /* ------------------------------------------------------------ levels and techniques */

  const thin = (mesh, share) => {
    if (mesh) mesh.count = Math.max(1, Math.round(mesh.userData.all * share))
  }
  const SCENERY = ["barriers", "fences", "kerbs", "tyres", "stands", "standBases", "roofs", "crowd", "heads", "trees", "scrub", "boards", "posts", "panels", "masts", "lamps"]
  function applyLevel() {
    Q = QUALITY[stats.level] || QUALITY.low
    if (!post && Q.post) Q = QUALITY.low
    const I = placeBuilt.instanced
    thin(I.crowd, Q.crowd)
    thin(I.heads, Q.crowd)
    thin(I.trees, Q.trees)
    thin(I.scrub, Q.scrub)
    for (const name of SCENERY) I[name].visible = techniques.instancing
    camera.far = Q.far
    root.fog.density = Q.far < 500 ? 0.0019 : 0.0011
    const shadows = Q.shadows
    if (renderer.shadowMap.enabled !== shadows) {
      renderer.shadowMap.enabled = shadows
      sunLight.castShadow = shadows
      for (const m of [...placeBuilt.materials, ...cars.materials]) m.needsUpdate = true
    }
    if (shadows) {
      const size = stats.level === "high" ? 2048 : 1024
      if (sunLight.shadow.mapSize.x !== size) {
        sunLight.shadow.mapSize.set(size, size)
        sunLight.shadow.map?.dispose()
        sunLight.shadow.map = null
      }
    }
    cars.shadows.visible = !shadows
    const pbr = techniques.pbr
    for (const m of [...placeBuilt.materials, ...cars.materials]) {
      const maps = m.userData.maps
      if (!maps) continue
      const has = m.normalMap !== null || m.map !== null
      if (has === pbr) continue
      for (const [slot, texture] of Object.entries(maps)) m[slot] = pbr ? texture : null
      if (m.userData.flat) m.color.copy(pbr ? m.userData.tint : m.userData.flat)
      m.needsUpdate = true
    }
    root.environment = pbr ? environment.texture : null
    plainSky.intensity = pbr ? 0 : 1.6
    resize(true)
  }

  function resize(force = false) {
    const cw = canvas.clientWidth || host.clientWidth || 1
    const ch = canvas.clientHeight || host.clientHeight || 1
    let ratio = Math.min(window.devicePixelRatio || 1, Q.pixelRatio) * stats.scale
    const most = PIXELS[stats.level] || PIXELS.low
    if (cw * ch * ratio * ratio > most) ratio = Math.sqrt(most / (cw * ch))
    const w = Math.max(2, Math.round(cw * ratio))
    const h = Math.max(2, Math.round(ch * ratio))
    if (!force && w === stats.width && h === stats.height) return
    stats.width = w
    stats.height = h
    renderer.setSize(w, h, false)
    camera.aspect = w / h
    if (post && Q.post) post.resize(w, h, Q.msaa, Q.bloom)
    const mw = Math.max(2, Math.round(w * Q.reflect))
    const mh = Math.max(2, Math.round(h * Q.reflect))
    if (Q.reflect > 0 && post && (!mirrorTarget || mirrorTarget.width !== mw || mirrorTarget.height !== mh)) {
      mirrorTarget?.dispose()
      mirrorTarget = new THREE.WebGLRenderTarget(mw, mh, { type: THREE.HalfFloatType, minFilter: THREE.LinearFilter, magFilter: THREE.LinearFilter, depthBuffer: true, stencilBuffer: false })
      uniforms.uReflect.value = mirrorTarget.texture
      uniforms.uMirrorTexel.value.set(1 / mw, 1 / mh)
    }
    stats.textureBytes = surfaceBytes(surfaces) * 1.34 + (post && Q.post ? post.bytes : 0) + (Q.reflect > 0 ? mw * mh * 12 : 0) + (Q.shadows ? sunLight.shadow.mapSize.x ** 2 * 4 : 0) + 256 * 256 * 8 * 2
  }

  /* ------------------------------------------------------------ what moves */

  const P = { x: 0, y: 0, z: 0, heading: 0 }
  const color = new THREE.Color()

  function lights(scene) {
    const t = scene.t
    const on = t >= 0 ? 0 : Math.min(LIGHTS, Math.max(0, Math.floor(t + LIGHTS + 1)))
    if (on !== lit) {
      lit = on
      for (let k = 0; k < 5; k++) placeBuilt.startLights.setColorAt(k, k < on ? color.setRGB(5.5, 0.08, 0.05) : color.setRGB(0.05, 0.004, 0.004))
      placeBuilt.startLights.instanceColor.needsUpdate = true
    }
    /* The marshals' panels: green for the first seconds of the race, yellow (flashing) on the way to a crashed car, dark otherwise. */
    const flash = calm || Math.floor(scene.now / 330) % 2 === 0
    const list = scene.cars
    for (let i = 0; i < panelDist.length; i++) {
      let yellow = false
      for (let k = 0; k < list.length; k++) {
        const c = list[k]
        if (!c.crashed) continue
        const gap = (((c.d - panelDist[i]) % LAP_M) + LAP_M) % LAP_M
        if (gap < 170) yellow = true
      }
      if (yellow) color.setRGB(flash ? 9 : 0.3, flash ? 6.5 : 0.2, 0.1)
      else if (t >= 0 && t < 7) color.setRGB(0.2, 7, 0.9)
      else color.setRGB(0.03, 0.035, 0.04)
      placeBuilt.panels.setColorAt(i, color)
    }
    placeBuilt.panels.instanceColor.needsUpdate = true
  }

  /** Smoke from a crashed car, dust from one on the run-off, sparks when one hits something. */
  function effects(scene, dt) {
    const list = scene.cars
    const own = scene.own
    for (let i = 0; i < list.length; i++) {
      const c = list[i]
      if (c.f !== null && c.f !== undefined) continue
      const was = particles.crashed[i] === 1
      particles.crashed[i] = c.crashed ? 1 : 0
      if (!c.crashed && Math.abs(c.lat) <= ROAD_HALF_M + 0.8 && !(c.me && own && own.slide > 0.3)) continue
      place(c.d, c.lat, P)
      if (c.crashed) {
        if (!was) particles.burst(P.x, P.y + 0.4, P.z, 30)
        particles.smoke(P.x, P.y + 0.5, P.z, dt, 26, 0)
      } else if (Math.abs(c.lat) > ROAD_HALF_M + 0.8 && Math.abs(c.v) > 8) particles.smoke(P.x, P.y + 0.2, P.z, dt, 18, 1)
      else if (Math.abs(c.v) > 6) particles.smoke(P.x, P.y + 0.25, P.z, dt, 14, 2)
    }
    const fx = scene.fx
    if (fx && fx.touches !== wasTouches) {
      wasTouches = fx.touches
      const me = scene.focus
      if (me) {
        place(me.d + 2, me.lat, P)
        particles.burst(P.x, P.y + 0.4, P.z, 10)
      }
    }
    particles.step(dt)
    if (fx) skid.update(fx)
  }

  /* ------------------------------------------------------------ cameras */

  const eye = new THREE.Vector3()
  const aim = new THREE.Vector3()
  const wantEye = new THREE.Vector3()
  const wantAim = new THREE.Vector3()
  const focus = new THREE.Vector3()
  const slope = new THREE.Vector3(0, 1, 0)
  let wantFov = 58
  let headingNow = NaN
  let placed = false

  const findCar = (list, id) => {
    for (let i = 0; i < list.length; i++) if (list[i].id === id) return list[i]
    return null
  }
  const leaderOf = (list) => {
    let best = null
    for (let i = 0; i < list.length; i++) if (!best || list[i].d > best.d) best = list[i]
    return best
  }
  /** Turn `from` towards `to` (radians) by `share`, the short way round. */
  const turnTo = (from, to, share) => {
    let d = (to - from) % (Math.PI * 2)
    if (d > Math.PI) d -= Math.PI * 2
    if (d < -Math.PI) d += Math.PI * 2
    return from + d * share
  }

  /** From behind and above a car, looking up the road: `back` and `up` metres from it, aimed `ahead` metres beyond it. */
  function chase(c, dt, back, up, ahead) {
    place(c.d, clamp(c.lat, -SIDE_M, SIDE_M), P)
    focus.set(P.x, P.y, P.z)
    const road = place(c.d + 7, 0, CAM).heading
    headingNow = Number.isNaN(headingNow) ? road : turnTo(headingNow, road, ease(0.1, dt || 1 / 60))
    const fx = Math.cos(headingNow)
    const fz = Math.sin(headingNow)
    /* The camera keeps a little of the car's place across the road, so the road's edges move as the car does. */
    const ground = Math.max(heightAt(c.d - back) + 1.3, P.y + up)
    wantEye.set(P.x - fx * back, ground, P.z - fz * back)
    /* Never behind the fence: a camera that would be off the road's strip is drawn back to its edge. */
    const near = nearRoad(wantEye.x, wantEye.z)
    if (near.d > SIDE_M) {
      const cx = TRACK.xs[near.i] * S
      const cz = TRACK.ys[near.i] * S
      wantEye.x = cx + (wantEye.x - cx) * (SIDE_M / near.d)
      wantEye.z = cz + (wantEye.z - cz) * (SIDE_M / near.d)
    }
    /* Up a hill the camera looks up it, but never so far that the car drops out of the bottom of the picture. */
    wantAim.set(P.x + fx * ahead, P.y + clamp(heightAt(c.d + ahead) - P.y, -2.2, 0.9) + 0.6, P.z + fz * ahead)
  }

  const CAM = { x: 0, y: 0, z: 0, heading: 0 }
  function driverCamera(scene, dt) {
    const me = scene.focus
    if (!me) return false
    const tall = camera.aspect < 1
    /* A touch screen's pads cover the bottom of the picture: the camera sits a little further back and the whole picture is moved up, so the car and the road ahead are clear of them. */
    const pads = scene.touch
    chase(me, dt, tall ? 8.6 : pads ? 7.4 : 6.6, tall ? 3.9 : pads ? 3.05 : 2.75, tall ? 16 : 20)
    wantFov = (tall ? 72 : 57) + (scene.calm ? 0 : Math.min(7, Math.abs(me.v) * 0.075))
    lift = pads ? (tall ? 0.1 : 0.15) : 0
    /* The chase camera is fixed to the car: no easing of where it is, only of which way the road runs. */
    eye.copy(wantEye)
    aim.copy(wantAim)
    const jolt = scene.calm || !scene.fx ? 0 : scene.fx.shake
    if (jolt) {
      eye.x += Math.sin(scene.now / 17) * jolt * 0.16
      eye.y += Math.cos(scene.now / 13) * jolt * 0.12
    }
    stats.shot = "chase"
    stats.subject = me.id
    return true
  }

  function projectorCamera(scene, dt) {
    const list = scene.cars
    const shot = director.update(scene.t, list, scene.spot)
    const cut = shot.cuts !== cutSeen || !placed
    cutSeen = shot.cuts
    const c = shot.id ? findCar(list, shot.id) : null
    stats.shot = shot.kind
    stats.subject = c ? c.id : ""
    let follow = 0.12
    if (shot.kind === "walk" && c) {
      /* The grid walk: along the grid at head height, from car to car. */
      place(c.d, c.lat, P)
      focus.set(P.x, P.y, P.z)
      place(c.d + 5.6, Math.sign(c.lat || 1) * 7.4, CAM)
      wantEye.set(CAM.x, CAM.y + 1.45, CAM.z)
      wantAim.set(P.x, P.y + 0.55, P.z)
      wantFov = 42
      follow = 0.07
    } else if (shot.kind === "start") {
      /* The grid from behind, the five lights over it. */
      const back = list.length * GRID_GAP_M + 10
      place(-back, 0, CAM)
      place(-back * 0.5, 0, P)
      focus.set(P.x, P.y, P.z)
      wantEye.set(CAM.x, CAM.y + 7.5 + Math.max(0, scene.t) * 1.2, CAM.z)
      place(4, 0, P)
      wantAim.set(P.x, P.y + 2.2, P.z)
      wantFov = 36
      follow = 0.05
    } else if (shot.kind === "flyover") {
      /* Over the circuit, slowly, from the first corner's hill round towards the tower. */
      const a = -2.2 + (calm ? 0 : scene.t * 0.05)
      wantEye.set(BOUNDS.cx + Math.cos(a) * 290, 95, BOUNDS.cz + Math.sin(a) * 215)
      wantAim.set(BOUNDS.cx, 8, BOUNDS.cz)
      focus.copy(wantAim)
      wantFov = 50
      follow = 1
    } else if (shot.kind === "trackside" && c && shot.camera >= 0) {
      const at = world.cameras[shot.camera]
      place(c.d, c.lat, P)
      focus.set(P.x, P.y, P.z)
      wantEye.set(at.x, at.y, at.z)
      wantAim.set(P.x, P.y + 0.7, P.z)
      const far = Math.hypot(at.x - P.x, at.z - P.z)
      wantFov = clamp((2 * Math.atan(10 / Math.max(10, far)) * 180) / Math.PI, 7, 50)
      follow = 0.3
    } else if (shot.kind === "chase" && c) {
      chase(c, dt, 9.5, 3.4, 22)
      wantFov = 52
      follow = 1
    } else {
      /* From high above: the car and the part of the circuit it is on. */
      const s = c || leaderOf(list)
      if (s) place(s.d, s.lat, P)
      else place(0, 0, P)
      focus.set(P.x, P.y, P.z)
      const ox = P.x - BOUNDS.cx
      const oz = P.z - BOUNDS.cz
      const far = Math.hypot(ox, oz) || 1
      wantEye.set(P.x + (ox / far) * 75, P.y + 95, P.z + (oz / far) * 75)
      wantAim.set(P.x, P.y, P.z)
      wantFov = 34
      follow = 0.1
    }
    if (cut || follow >= 1) {
      eye.copy(wantEye)
      aim.copy(wantAim)
      camera.fov = wantFov
      if (cut) headingNow = NaN
    } else {
      const k = ease(follow, dt)
      /* A trackside camera stands still and pans; the others glide. */
      if (shot.kind === "trackside") eye.copy(wantEye)
      else eye.lerp(wantEye, k)
      aim.lerp(wantAim, ease(Math.max(follow, 0.22), dt))
    }
    return true
  }

  /* A camera held in one place (see look() below). */
  let held = null
  /* How far up the picture is moved, as a share of its height (the driver's view on a touch screen). */
  let lift = 0
  function project() {
    const w = stats.width
    const h = stats.height
    if (lift > 0) camera.setViewOffset(w, h, 0, Math.round(h * lift), w, h)
    else if (camera.view && camera.view.enabled) camera.clearViewOffset()
    camera.updateProjectionMatrix()
    camera.updateMatrixWorld()
  }

  function aimCamera(scene, dt) {
    if (held) {
      eye.set(held.eye[0], held.eye[1], held.eye[2])
      aim.set(held.aim[0], held.aim[1], held.aim[2])
      focus.copy(aim)
      wantFov = held.fov || 45
      stats.shot = "held"
      stats.subject = ""
      placed = true
      lift = 0
      camera.fov = wantFov
      camera.position.copy(eye)
      camera.lookAt(aim)
      project()
      return
    }
    const ok = driver ? driverCamera(scene, dt) : projectorCamera(scene, dt)
    if (!ok) {
      if (placed) return
      /* Nothing to follow yet: the grid from behind. */
      place(-30, 0, P)
      eye.set(P.x, P.y + 6, P.z)
      place(10, 0, P)
      aim.set(P.x, P.y + 2, P.z)
      focus.copy(aim)
    }
    placed = true
    camera.fov += (wantFov - camera.fov) * (dt ? ease(0.15, dt) : 1)
    camera.position.copy(eye)
    camera.lookAt(aim)
    project()
  }

  /* ------------------------------------------------------------ the frame */

  const mirrorPlane = new THREE.Plane()
  const clipOn = [mirrorPlane]
  const clipOff = []
  const rot = new THREE.Matrix4()
  const v1 = new THREE.Vector3()
  const v2 = new THREE.Vector3()
  const v3 = new THREE.Vector3()
  const sunAt = new THREE.Vector2()
  const forward = new THREE.Vector3()

  /** The mirrored picture for the damp road: the scene as seen from under the road, through the road's own plane where the camera is looking. */
  function drawMirror() {
    /*
     * The road's plane at the thing being watched. It tilts with the hill: through the road there and
     * the road nearest the camera when that is the same stretch (a camera on or beside the road sees
     * the road between the two), else along the road's own slope there.
     */
    const i = nearRoad(focus.x, focus.z).i
    const near = nearRoad(camera.position.x, camera.position.z)
    const hi = heightAt(i * TRACK.ds)
    const run = Math.hypot(focus.x - TRACK.xs[near.i] * S, focus.z - TRACK.ys[near.i] * S)
    if (near.d < 30 && run > 6 && run < 160) {
      v1.set(focus.x - TRACK.xs[near.i] * S, hi - heightAt(near.i * TRACK.ds), focus.z - TRACK.ys[near.i] * S).normalize()
    } else {
      const j = (i + 2) % TRACK.n
      const rise = (heightAt(j * TRACK.ds) - hi) / (2 * TRACK.ds)
      const h = Math.atan2((TRACK.ys[j] - TRACK.ys[i]), (TRACK.xs[j] - TRACK.xs[i]))
      v1.set(Math.cos(h), rise, Math.sin(h)).normalize()
    }
    slope.set(0, 1, 0).addScaledVector(v1, -v1.y).normalize()
    v2.set(focus.x, hi, focus.z)
    mirrorPlane.setFromNormalAndCoplanarPoint(slope, v2)
    uniforms.uMirrorPlane.value.set(slope.x, slope.y, slope.z, mirrorPlane.constant)
    if (mirrorPlane.distanceToPoint(camera.position) < 0.2) return false
    /* Where the camera and what it looks at would be in the mirror. */
    v1.copy(v2).sub(camera.position).reflect(slope).negate().add(v2)
    rot.extractRotation(camera.matrixWorld)
    v3.set(0, 0, -1).applyMatrix4(rot).add(camera.position)
    v3.subVectors(v2, v3).reflect(slope).negate().add(v2)
    mirrorCamera.position.copy(v1)
    mirrorCamera.up.set(0, 1, 0).applyMatrix4(rot).reflect(slope)
    mirrorCamera.lookAt(v3)
    mirrorCamera.near = camera.near
    mirrorCamera.far = camera.far
    mirrorCamera.updateMatrixWorld()
    mirrorCamera.projectionMatrix.copy(camera.projectionMatrix)
    mirrorCamera.projectionMatrixInverse.copy(camera.projectionMatrixInverse)
    uniforms.uMirror.value.multiplyMatrices(mirrorCamera.projectionMatrix, mirrorCamera.matrixWorldInverse)
    uniforms.uReflectOn.value = 0
    mirrorPlane.constant += 0.05
    renderer.clippingPlanes = clipOn
    renderer.setRenderTarget(mirrorTarget)
    renderer.render(root, mirrorCamera)
    renderer.clippingPlanes = clipOff
    return true
  }

  function frame(scene, dt) {
    resize()
    visualTime += dt
    placeBuilt.sway.value = calm ? 0 : visualTime
    placeBuilt.sky.material.uniforms.uTime.value = visualTime
    cars.update(scene.cars, scene.own, scene.now, dt, scene.calm, uniforms.uWet.value, SUN_DIR)
    lights(scene)
    effects(scene, dt)
    aimCamera(scene, dt)
    if (driver) {
      const cue = scene.cue
      const own = scene.own
      placeBuilt.zone(!!(cue && own), own ? own.dist + (cue ? cue.inS * Math.max(own.v, 1) : 0) : 0, !!cue?.lift)
    }
    /* The sun's light and its shadows stay with what is being watched. */
    const wide = clamp(camera.position.distanceTo(focus) * 0.9, 55, 170)
    sunLight.position.copy(focus).addScaledVector(SUN_DIR, 260)
    sunLight.target.position.copy(focus)
    sunLight.target.updateMatrixWorld()
    if (Q.shadows) {
      const s = sunLight.shadow.camera
      if (s.right !== wide) {
        s.left = -wide
        s.right = wide
        s.top = wide
        s.bottom = -wide
        s.near = 20
        s.far = 560
        s.updateProjectionMatrix()
      }
    }
    renderer.info.reset()
    let passes = 0
    const mirror = Q.reflect > 0 && techniques.reflections && mirrorTarget
    renderer.shadowMap.needsUpdate = false
    let mirrored = false
    if (mirror) {
      mirrored = drawMirror()
      if (mirrored) passes += 1
    }
    uniforms.uReflectOn.value = mirrored ? 1 : 0
    renderer.shadowMap.needsUpdate = Q.shadows
    if (Q.shadows) passes += 1
    if (post && Q.post) {
      renderer.setRenderTarget(post.scene)
      renderer.render(root, camera)
      /* Where the sun is on the screen, and how much of it is in front of the camera. */
      camera.getWorldDirection(forward)
      const facing = forward.dot(SUN_DIR)
      v1.copy(camera.position).addScaledVector(SUN_DIR, 1000).project(camera)
      sunAt.set(v1.x * 0.5 + 0.5, v1.y * 0.5 + 0.5)
      const shafts = techniques.shafts && Q.rays > 0 ? clamp((facing - 0.15) * 2.2, 0, 1) * 0.8 : 0
      post.finish({ bloom: techniques.bloom && Q.bloom > 0 ? 0.3 : 0, shafts, steps: Q.rays, sunAt, grade: techniques.grading, time: visualTime })
      passes += 1 + post.passes
    } else {
      renderer.setRenderTarget(null)
      renderer.render(root, camera)
      passes += 1
    }
    stats.calls = renderer.info.render.calls
    stats.triangles = renderer.info.render.triangles
    stats.passes = passes
    stats.textures = renderer.info.memory.textures
    stats.geometries = renderer.info.memory.geometries
    stats.programs = renderer.info.programs ? renderer.info.programs.length : 0
    stats.frames += 1
    stats.fov = camera.fov
    stats.far = camera.position.distanceTo(focus)
  }

  /* ------------------------------------------------------------ a context that goes away */

  const onLost = (event) => {
    event.preventDefault()
    gone = true
    losses += 1
    lost(losses > 1)
  }
  const onRestored = () => {
    gone = false
    lit = -1
    stats.width = 0
    captureSky()
    applyLevel()
    restored()
  }
  canvas.addEventListener("webglcontextlost", onLost)
  canvas.addEventListener("webglcontextrestored", onRestored)

  stats.instances = Object.values(worldCounts(world)).reduce((a, b) => a + b, 0)
  applyLevel()

  return {
    kind, canvas, stats, techniques,
    /** Compile every shader before the first frame is wanted: resolves when the view can draw without a hitch. */
    async warm(scene) {
      aimCamera(scene, 0)
      if (post && Q.post) renderer.setRenderTarget(post.scene)
      await renderer.compileAsync(root, camera)
      renderer.setRenderTarget(null)
      await new Promise((resolve) => setTimeout(resolve, 0))
      if (gone) return
      /* One whole frame that nobody sees, and a wait for the graphics card to finish it: every pass has compiled and every texture is uploaded before the first frame that matters. */
      frame(scene, 0)
      gl.readPixels(0, 0, 1, 1, gl.RGBA, gl.UNSIGNED_BYTE, ONE_PIXEL)
      placed = false
      stats.ready = true
    },
    /**
     * Hold the camera in one place, looking at another (`{ eye: [x, y, z], aim: [x, y, z], fov }`, in
     * the world's metres), or let it go again with null. Two pictures can only be compared when the
     * director has not cut between them: the tests that switch a technique off and on use this.
     */
    look(at) {
      held = at || null
      placed = false
    },
    /** A new race: the director starts again. */
    restart() {
      if (!driver) director = createDirector({ cameras: world.cameras, calm })
      placed = false
      cutSeen = -1
      headingNow = NaN
    },
    /** One frame. Returns false when there is nothing to draw on (the context is lost): the page shows the flat view. */
    draw(scene) {
      if (gone || gl.isContextLost()) return false
      lastScene = scene
      frame(scene, Math.min(0.1, Math.max(0, scene.frameS)))
      return true
    },
    /** A new level or resolution step from the quality controller. */
    apply(next, step) {
      stats.level = next
      stats.scale = step
      applyLevel()
    },
    /** Switch one of the six techniques off or on. */
    set(name, on) {
      if (!Object.hasOwn(techniques, name)) throw new Error(`No technique is called ${name}`)
      techniques[name] = !!on
      applyLevel()
    },
    /**
     * Draw the last scene again, with time standing still, and read the picture back: its
     * average colour, how much of it is not black, and a small grid of brightness to compare
     * one picture with another. For the tests; nothing in the game calls it.
     */
    probe(cols = 32, rows = 18) {
      if (!lastScene || gone) return null
      frame(lastScene, 0)
      const w = stats.width
      const h = stats.height
      const pixels = new Uint8Array(w * h * 4)
      renderer.setRenderTarget(null)
      gl.readPixels(0, 0, w, h, gl.RGBA, gl.UNSIGNED_BYTE, pixels)
      const grid = new Array(cols * rows).fill(0)
      const seen = new Array(cols * rows).fill(0)
      const mean = [0, 0, 0]
      let lit = 0
      for (let y = 0; y < h; y += 2) {
        for (let x = 0; x < w; x += 2) {
          const o = (y * w + x) * 4
          const l = pixels[o] * 0.2126 + pixels[o + 1] * 0.7152 + pixels[o + 2] * 0.0722
          const cell = Math.min(rows - 1, Math.floor(((h - 1 - y) / h) * rows)) * cols + Math.min(cols - 1, Math.floor((x / w) * cols))
          grid[cell] += l
          seen[cell] += 1
          mean[0] += pixels[o]
          mean[1] += pixels[o + 1]
          mean[2] += pixels[o + 2]
          if (l > 6) lit += 1
        }
      }
      const count = seen.reduce((a, b) => a + b, 0)
      return { width: w, height: h, mean: mean.map((m) => m / count), lit: lit / count, grid: grid.map((g, i) => g / Math.max(1, seen[i])) }
    },
    /** Lose the graphics context and bring it back, as a tired device does. For the tests. */
    lose() {
      renderer.extensions.get("WEBGL_lose_context")?.loseContext()
    },
    restore() {
      renderer.extensions.get("WEBGL_lose_context")?.restoreContext()
    },
    dispose() {
      canvas.removeEventListener("webglcontextlost", onLost)
      canvas.removeEventListener("webglcontextrestored", onRestored)
      root.traverse((o) => {
        o.geometry?.dispose()
        const m = o.material
        if (m) for (const one of Array.isArray(m) ? m : [m]) {
          for (const value of Object.values(one)) if (value && value.isTexture) value.dispose()
          one.dispose()
        }
      })
      environment.dispose()
      mirrorTarget?.dispose()
      post?.dispose()
      sunLight.shadow.map?.dispose()
      renderer.dispose()
      canvas.remove()
    },
  }
}

/* ------------------------------------------------------------ smoke, dust, sparks */

const PARTICLE_VERTEX = `
attribute vec4 aLook;
uniform float uScale;
varying vec4 vLook;
void main() {
  vLook = aLook;
  vec4 mv = modelViewMatrix * vec4(position, 1.0);
  gl_Position = projectionMatrix * mv;
  gl_PointSize = clamp(aLook.x * uScale / max(0.1, -mv.z), 0.0, 220.0);
}`
const PARTICLE_FRAGMENT = `
uniform vec3 uSun;
varying vec4 vLook;
void main() {
  vec2 p = gl_PointCoord - 0.5;
  float r = dot(p, p) * 4.0;
  if (r > 1.0) discard;
  float soft = (1.0 - r) * (1.0 - r);
  if (vLook.z > 2.5) {
    /* A spark: far brighter than white, and it adds to what is behind it. */
    gl_FragColor = vec4(vec3(16.0, 7.0, 1.6) * soft * soft * vLook.y, 0.0);
  } else {
    /* Smoke (grey), dust (the colour of the ground) or tyre smoke (pale), lit by the low sun. */
    vec3 tone = vLook.z < 0.5 ? vec3(0.34, 0.33, 0.33) : vLook.z < 1.5 ? vec3(0.62, 0.5, 0.36) : vec3(0.8, 0.8, 0.82);
    float a = soft * vLook.y;
    gl_FragColor = vec4(tone * (0.5 + uSun * 0.9) * a, a);
  }
}`

function makeParticles() {
  const position = new Float32Array(PARTICLES * 3)
  const look = new Float32Array(PARTICLES * 4)
  const velocity = new Float32Array(PARTICLES * 3)
  const life = new Float32Array(PARTICLES)
  const span = new Float32Array(PARTICLES)
  const geometry = new THREE.BufferGeometry()
  geometry.setAttribute("position", new THREE.BufferAttribute(position, 3).setUsage(THREE.DynamicDrawUsage))
  geometry.setAttribute("aLook", new THREE.BufferAttribute(look, 4).setUsage(THREE.DynamicDrawUsage))
  const material = new THREE.ShaderMaterial({
    uniforms: { uScale: { value: 600 }, uSun: { value: SUN_COLOR } },
    vertexShader: PARTICLE_VERTEX, fragmentShader: PARTICLE_FRAGMENT, transparent: true, depthWrite: false, fog: false,
    blending: THREE.CustomBlending, blendSrc: THREE.OneFactor, blendDst: THREE.OneMinusSrcAlphaFactor, blendSrcAlpha: THREE.OneFactor, blendDstAlpha: THREE.OneMinusSrcAlphaFactor,
  })
  const points = new THREE.Points(geometry, material)
  points.frustumCulled = false
  points.renderOrder = 5
  points.onBeforeRender = (renderer) => {
    material.uniforms.uScale.value = renderer.getDrawingBufferSize(SIZE).y * 0.9
  }
  let head = 0
  let owed = 0
  /* A small generator of its own: the same smoke every time, and no garbage. */
  let seed = 12345
  const rnd = () => {
    seed = (seed * 1664525 + 1013904223) >>> 0
    return seed / 4294967296
  }
  const add = (x, y, z, vx, vy, vz, seconds, size, sort) => {
    const i = head
    head = (head + 1) % PARTICLES
    position[i * 3] = x
    position[i * 3 + 1] = y
    position[i * 3 + 2] = z
    velocity[i * 3] = vx
    velocity[i * 3 + 1] = vy
    velocity[i * 3 + 2] = vz
    life[i] = seconds
    span[i] = seconds
    look[i * 4] = size
    look[i * 4 + 2] = sort
  }
  return {
    points,
    crashed: new Uint8Array(32),
    /** A steady stream from one place: `rate` puffs a second. `sort` 0 smoke, 1 dust, 2 tyre smoke. */
    smoke(x, y, z, dt, rate, sort) {
      owed += dt * rate
      while (owed >= 1) {
        owed -= 1
        add(x + (rnd() - 0.5) * 1.6, y, z + (rnd() - 0.5) * 1.6, (rnd() - 0.5) * 1.4, 0.9 + rnd() * 1.4, (rnd() - 0.5) * 1.4, sort === 0 ? 1.9 : 1.1, sort === 0 ? 2.4 : 1.7, sort)
      }
    },
    /** Sparks, all at once. */
    burst(x, y, z, count) {
      for (let k = 0; k < count; k++) {
        const a = rnd() * Math.PI * 2
        const speed = 5 + rnd() * 11
        add(x, y, z, Math.cos(a) * speed, 2 + rnd() * 6, Math.sin(a) * speed, 0.35 + rnd() * 0.45, 0.17, 3)
      }
    },
    step(dt) {
      for (let i = 0; i < PARTICLES; i++) {
        if (life[i] <= 0) {
          look[i * 4 + 1] = 0
          continue
        }
        life[i] -= dt
        const spark = look[i * 4 + 2] > 2.5
        position[i * 3] += velocity[i * 3] * dt
        position[i * 3 + 1] += velocity[i * 3 + 1] * dt
        position[i * 3 + 2] += velocity[i * 3 + 2] * dt
        if (spark) velocity[i * 3 + 1] -= 14 * dt
        else look[i * 4] += dt * 2.6
        const left = Math.max(0, life[i] / span[i])
        look[i * 4 + 1] = spark ? left : Math.min(1, (1 - left) * 8) * left * 0.55
      }
      geometry.attributes.position.needsUpdate = true
      geometry.attributes.aLook.needsUpdate = true
    },
  }
}
const SIZE = new THREE.Vector2()
const ONE_PIXEL = new Uint8Array(4)

/* ------------------------------------------------------------ tyre marks */

const SKIDS = 140
function makeSkids() {
  const position = new Float32Array(SKIDS * 4 * 3)
  const index = []
  for (let k = 0; k < SKIDS; k++) index.push(k * 4, k * 4 + 1, k * 4 + 2, k * 4 + 1, k * 4 + 3, k * 4 + 2)
  const geometry = new THREE.BufferGeometry()
  geometry.setAttribute("position", new THREE.BufferAttribute(position, 3).setUsage(THREE.DynamicDrawUsage))
  geometry.setIndex(index)
  geometry.setDrawRange(0, 0)
  const mesh = new THREE.Mesh(geometry, new THREE.MeshBasicMaterial({ color: 0x050505, transparent: true, opacity: 0.55, depthWrite: false, side: THREE.DoubleSide, polygonOffset: true, polygonOffsetFactor: -3, polygonOffsetUnits: -3 }))
  mesh.frustumCulled = false
  mesh.renderOrder = 1
  let seq = -1
  return {
    mesh,
    /** The marks as the effects have them (pairs of points in game metres), as strips on the road; made again only when a mark is laid. */
    update(fx) {
      if (fx.markSeq === seq) return
      seq = fx.markSeq
      const marks = fx.marks
      for (let k = 0; k < fx.markCount; k++) {
        const x0 = marks[k * 4]
        const z0 = marks[k * 4 + 1]
        const x1 = marks[k * 4 + 2]
        const z1 = marks[k * 4 + 3]
        const len = Math.hypot(x1 - x0, z1 - z0) || 1
        const nx = (-(z1 - z0) / len) * 0.75 * CAR_SCALE
        const nz = ((x1 - x0) / len) * 0.75 * CAR_SCALE
        const y0 = nearRoad(x0, z0).h + 0.02
        const y1 = nearRoad(x1, z1).h + 0.02
        /* Two tyres: the strip is drawn as the pair's outer edges, thin enough to read as marks. */
        position.set([x0 - nx, y0, z0 - nz, x0 - nx * 0.6, y0, z0 - nz * 0.6, x1 - nx, y1, z1 - nz, x1 - nx * 0.6, y1, z1 - nz * 0.6], k * 12)
      }
      geometry.setDrawRange(0, fx.markCount * 6)
      geometry.attributes.position.needsUpdate = true
    },
  }
}
