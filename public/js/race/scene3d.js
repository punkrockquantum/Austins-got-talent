/**
 * The place in three dimensions: the Austin circuit with its hill, its kerbs and painted run-off,
 * barriers and fencing, grandstands full of people, the pit building, the start gantry, the tall
 * red tower, trees and scrub on dry grass under a big evening sky. Built once from world.js (what
 * stands where) and textures3d.js (what it is made of); drawn as instanced meshes so thousands of
 * things cost a handful of draw calls. Part of the 3D renderer (render3d.js): nothing here knows
 * about the race, the network or the page.
 */
import * as THREE from "/vendor/three/three.module.min.js"
import { TRACK, LAP_M, ROAD_HALF_M, WALL_M, RACING } from "/js/race/track.js"
import { GRID_GAP_M, GRID_LAT_M } from "/js/race/physics.js"
import { HEIGHT, BOUNDS, CORNER, INSTANCE_FIELDS, STAND_BASE, place, groundAt, nearRoad } from "/js/race/world.js"

const N = TRACK.n
const S = TRACK.scale
const DS = TRACK.ds

/** Where the low sun is: the direction to it, and its colour. Late afternoon, behind the first corner's hill as seen from the grid. */
export const SUN_DIR = new THREE.Vector3(-0.52, 0.27, -0.81).normalize()
export const SUN_COLOR = new THREE.Color(1.0, 0.8, 0.56)
/** Invented names for the boards: the computer cars' outfits and the event. None is a real company. */
export const BOARD_NAMES = ["PODIUM 2027", "AUSTIN GRAND PRIX", "BISCUIT TIN GP", "TURNIP RACING", "LAWNMOWER GP", "SOGGY BOTTOM", "PLAN B RACING", "SPARE PARTS", "WOBBLY WHEEL", "GRAVEL HUNTERS", "LATE BRAKERS", "BOLD STRATEGY", "PIT LANE PIGEONS", "TEAPOT RACING", "AUSTIN · TEXAS", "PODIUM 2027"]
const BOARD_INKS = [["#0b1220", "#f8fafc"], ["#f8fafc", "#b91c1c"], ["#1e3a8a", "#f8fafc"], ["#b91c1c", "#f8fafc"], ["#f8fafc", "#0b1220"], ["#facc15", "#0b1220"]]

/* ------------------------------------------------------------ textures and materials */

function dataTexture(bytes, size, { srgb = false, repeat = 1, aniso = 1 } = {}) {
  const t = new THREE.DataTexture(bytes, size, size, THREE.RGBAFormat)
  t.colorSpace = srgb ? THREE.SRGBColorSpace : THREE.NoColorSpace
  t.wrapS = t.wrapT = THREE.RepeatWrapping
  t.repeat.set(repeat, repeat)
  t.generateMipmaps = true
  t.minFilter = THREE.LinearMipmapLinearFilter
  t.magFilter = THREE.LinearFilter
  t.anisotropy = aniso
  t.needsUpdate = true
  return t
}

/** The three maps of one surface as textures, made once and shared by every material that uses it. */
function mapsOf(surface, options) {
  /* The surface's average colour: what it is painted when its maps are switched off. */
  let r = 0, g = 0, b = 0
  const step = 16 * 4
  for (let i = 0; i < surface.albedo.length; i += step) {
    r += surface.albedo[i]
    g += surface.albedo[i + 1]
    b += surface.albedo[i + 2]
  }
  const n = surface.albedo.length / step
  return {
    flat: new THREE.Color().setRGB(r / n / 255, g / n / 255, b / n / 255, THREE.SRGBColorSpace),
    map: dataTexture(surface.albedo, surface.size, { ...options, srgb: true }),
    normalMap: dataTexture(surface.normal, surface.size, options),
    orm: dataTexture(surface.orm, surface.size, options),
  }
}

/** A physically based material from a surface's maps. `flat` is the same material without them: what "PBR off" shows. */
function pbr(maps, extra = {}) {
  const m = new THREE.MeshStandardMaterial({ map: maps.map, normalMap: maps.normalMap, roughnessMap: maps.orm, metalnessMap: maps.orm, roughness: 1, metalness: 1, ...extra })
  m.userData.maps = { map: maps.map, normalMap: maps.normalMap, roughnessMap: maps.orm, metalnessMap: maps.orm }
  m.userData.tint = m.color.clone()
  m.userData.flat = maps.flat.clone().multiply(m.color)
  return m
}

function canvasTexture(width, height, paint) {
  const c = document.createElement("canvas")
  c.width = width
  c.height = height
  paint(c.getContext("2d"), width, height)
  const t = new THREE.CanvasTexture(c)
  t.colorSpace = THREE.SRGBColorSpace
  t.anisotropy = 4
  return t
}

/* ------------------------------------------------------------ geometry helpers */

/** Several geometries as one, each moved by its matrix and given one colour: one draw call instead of many. */
export function merged(parts) {
  let count = 0
  const flat = parts.map(([geometry, matrix, color]) => {
    const g = geometry.index ? geometry.toNonIndexed() : geometry.clone()
    if (matrix) g.applyMatrix4(matrix)
    count += g.attributes.position.count
    return [g, color]
  })
  const position = new Float32Array(count * 3)
  const normal = new Float32Array(count * 3)
  const uv = new Float32Array(count * 2)
  const color = new Float32Array(count * 3)
  let at = 0
  for (const [g, c] of flat) {
    const n = g.attributes.position.count
    position.set(g.attributes.position.array, at * 3)
    normal.set(g.attributes.normal.array, at * 3)
    if (g.attributes.uv) uv.set(g.attributes.uv.array, at * 2)
    for (let i = 0; i < n; i++) {
      color[(at + i) * 3] = c ? c[0] : 1
      color[(at + i) * 3 + 1] = c ? c[1] : 1
      color[(at + i) * 3 + 2] = c ? c[2] : 1
    }
    at += n
    g.dispose()
  }
  const out = new THREE.BufferGeometry()
  out.setAttribute("position", new THREE.BufferAttribute(position, 3))
  out.setAttribute("normal", new THREE.BufferAttribute(normal, 3))
  out.setAttribute("uv", new THREE.BufferAttribute(uv, 2))
  out.setAttribute("color", new THREE.BufferAttribute(color, 3))
  return out
}
export const moved = (x, y, z, rx = 0, ry = 0, rz = 0, sx = 1, sy = 1, sz = 1) => new THREE.Matrix4().compose(new THREE.Vector3(x, y, z), new THREE.Quaternion().setFromEuler(new THREE.Euler(rx, ry, rz)), new THREE.Vector3(sx, sy, sz))

/**
 * A ribbon laid along the lap: `lats` are the positions across the road of its columns, `keep(i)`
 * says which stretches exist, `lift` raises it a little over what lies under it. Each vertex
 * carries where it is across the road (uv.x in metres / `tile`), along it (uv.y), and optionally
 * the racing line's position and how hard cars brake there.
 */
function ribbon(lats, { keep = () => true, lift = 0, tile = 8, across = null, extra = false } = {}) {
  const cols = lats.length
  const position = []
  const uv = []
  const line = []
  const index = []
  const P = { x: 0, y: 0, z: 0, heading: 0 }
  for (let i = 0; i <= N; i++) {
    const at = i % N
    for (let c = 0; c < cols; c++) {
      const lat = typeof lats[c] === "function" ? lats[c](at) : lats[c]
      place(at * DS, lat, P)
      position.push(P.x, P.y + lift, P.z)
      uv.push(across ? across(c, cols) : lat / tile, (i * DS) / tile)
      if (extra) {
        /* Cars brake on the way in to a corner: the thirty metres before one are rubbered. */
        let brake = 0
        for (let k = 2; k <= 9; k++) if (CORNER[(at + k) % N]) brake = Math.max(brake, 1 - Math.abs(k - 5) / 6)
        line.push(lat, RACING[at], CORNER[at] ? Math.max(brake, 0.45) : brake)
      }
    }
    if (i < N && keep(at)) {
      for (let c = 0; c < cols - 1; c++) {
        const a = i * cols + c
        const b = a + cols
        index.push(a, b, a + 1, a + 1, b, b + 1)
      }
    }
  }
  const g = new THREE.BufferGeometry()
  g.setAttribute("position", new THREE.Float32BufferAttribute(position, 3))
  g.setAttribute("uv", new THREE.Float32BufferAttribute(uv, 2))
  if (extra) g.setAttribute("aLine", new THREE.Float32BufferAttribute(line, 3))
  g.setIndex(index)
  g.computeVertexNormals()
  return g
}

const M = new THREE.Matrix4()
const Q = new THREE.Quaternion()
const V = new THREE.Vector3()
const K = new THREE.Vector3()
const UP = new THREE.Vector3(0, 1, 0)
const C = new THREE.Color()

/** An instanced mesh from one of the world's lists: one draw call for all of it. `share` of the list can be drawn later by setting `count`. */
function instanced(geometry, material, set, { colors = false, turn = 0, lift = 0, cell = false } = {}) {
  const mesh = new THREE.InstancedMesh(geometry, material, Math.max(1, set.count))
  const cells = cell ? new Float32Array(set.count * 2) : null
  for (let i = 0; i < set.count; i++) {
    const o = i * INSTANCE_FIELDS
    const d = set.data
    Q.setFromAxisAngle(UP, d[o + 3] + turn)
    M.compose(V.set(d[o], d[o + 1] + lift, d[o + 2]), Q, K.set(d[o + 4], d[o + 5], d[o + 6]))
    mesh.setMatrixAt(i, M)
    if (colors) mesh.setColorAt(i, C.setRGB(d[o + 7], d[o + 8], d[o + 9]))
    if (cells) {
      cells[i * 2] = d[o + 7] % 4
      cells[i * 2 + 1] = Math.floor(d[o + 7] / 4)
    }
  }
  if (cells) geometry.setAttribute("aCell", new THREE.InstancedBufferAttribute(cells, 2))
  mesh.count = set.count
  mesh.userData.all = set.count
  mesh.instanceMatrix.needsUpdate = true
  if (mesh.instanceColor) mesh.instanceColor.needsUpdate = true
  mesh.frustumCulled = false
  return mesh
}

/** Show one cell of a four-by-four sheet on each instance: the boards and the corner markers share one texture each. */
function cellMaterial(material, cells) {
  material.onBeforeCompile = (shader) => {
    shader.vertexShader = shader.vertexShader.replace("#include <common>", "#include <common>\nattribute vec2 aCell;").replace("#include <uv_vertex>", `#include <uv_vertex>\n#ifdef USE_MAP\nvMapUv = (uv + aCell) / ${cells.toFixed(1)};\n#endif`)
  }
  return material
}

/* ------------------------------------------------------------ the sky */

const SKY_VERTEX = `
varying vec3 vDir;
void main() {
  vDir = normalize(position);
  vec4 p = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
  gl_Position = p.xyww;
}`
const SKY_FRAGMENT = `
uniform vec3 uSun;
uniform vec3 uSunColor;
uniform float uTime;
uniform float uDisc;
varying vec3 vDir;
float hash(vec2 p) { return fract(sin(dot(p, vec2(127.1, 311.7))) * 43758.5453); }
float noise(vec2 p) {
  vec2 i = floor(p); vec2 f = fract(p); f = f * f * (3.0 - 2.0 * f);
  return mix(mix(hash(i), hash(i + vec2(1.0, 0.0)), f.x), mix(hash(i + vec2(0.0, 1.0)), hash(i + vec2(1.0, 1.0)), f.x), f.y);
}
float fbm(vec2 p) { float s = 0.0; float a = 0.5; for (int i = 0; i < 5; i++) { s += noise(p) * a; p = p * 2.03 + 7.1; a *= 0.5; } return s; }
void main() {
  vec3 d = normalize(vDir);
  float up = max(d.y, 0.0);
  float toSun = max(dot(d, uSun), 0.0);
  /* A big evening sky: deep blue overhead, paling to a warm haze at the horizon, brightest under the sun. */
  vec3 zenith = vec3(0.07, 0.2, 0.58);
  vec3 horizon = mix(vec3(0.74, 0.7, 0.68), vec3(1.3, 0.8, 0.42), pow(toSun, 3.0) * 0.85 + 0.15);
  vec3 col = mix(horizon, zenith, pow(up, 0.42));
  col += uSunColor * (pow(toSun, 9.0) * 0.3 + pow(toSun, 90.0) * 1.4);
  /* What is left of a passing shower: broken cloud, grey underneath, lit gold on the side of the sun. */
  vec2 q = d.xz / (d.y + 0.18) * 1.1 + vec2(uTime * 0.004, 0.0);
  float cover = smoothstep(0.46, 0.78, fbm(q)) * smoothstep(0.02, 0.22, d.y);
  float thick = fbm(q * 2.3 + 3.0);
  vec3 cloud = mix(vec3(0.3, 0.32, 0.4), vec3(1.05, 0.9, 0.76), thick) + uSunColor * pow(toSun, 4.0) * 0.9;
  col = mix(col, cloud, cover * 0.85);
  /* The sun itself, far brighter than anything else in the picture. */
  col += uSunColor * smoothstep(0.99955, 0.99985, dot(d, uSun)) * 40.0 * (1.0 - cover) * uDisc;
  /* Below the horizon: haze, so the land's edge is never a hard line. */
  col = mix(col, vec3(0.5, 0.44, 0.36), smoothstep(0.0, -0.08, d.y));
  gl_FragColor = vec4(col, 0.0);
}`

function makeSky() {
  const material = new THREE.ShaderMaterial({
    uniforms: { uSun: { value: SUN_DIR }, uSunColor: { value: SUN_COLOR }, uTime: { value: 0 }, uDisc: { value: 1 } },
    vertexShader: SKY_VERTEX, fragmentShader: SKY_FRAGMENT, side: THREE.BackSide, depthWrite: false, depthTest: true, fog: false, blending: THREE.NoBlending,
  })
  const sky = new THREE.Mesh(new THREE.SphereGeometry(1, 32, 16), material)
  sky.frustumCulled = false
  sky.renderOrder = 10
  sky.onBeforeRender = (renderer, scene, camera) => sky.position.copy(camera.position)
  return sky
}

/* ------------------------------------------------------------ the road */

/**
 * The asphalt's material: the PBR maps, then what a race weekend does to a road. A darker,
 * smoother line where the cars run; rubber laid down in the braking zones; and what a shower
 * left behind: damp patches off the line that darken the road, flatten its grain and mirror the
 * sky and the cars (the mirrored picture is `uReflect`, drawn at reduced resolution by render3d).
 */
function roadMaterial(maps, marks, damp, uniforms) {
  const m = pbr(maps, { normalScale: new THREE.Vector2(0.7, 0.7) })
  m.onBeforeCompile = (shader) => {
    Object.assign(shader.uniforms, uniforms, { uMarks: { value: marks }, uDamp: { value: damp } })
    shader.vertexShader = shader.vertexShader
      .replace("#include <common>", "#include <common>\nattribute vec3 aLine;\nvarying vec3 vLine;\nvarying vec3 vWorld;")
      .replace("#include <begin_vertex>", "#include <begin_vertex>\nvLine = aLine;\nvWorld = (modelMatrix * vec4(position, 1.0)).xyz;")
    shader.fragmentShader = shader.fragmentShader
      .replace("#include <common>", `#include <common>
varying vec3 vLine;
varying vec3 vWorld;
uniform sampler2D uMarks;
uniform sampler2D uDamp;
uniform sampler2D uReflect;
uniform mat4 uMirror;
uniform vec4 uMirrorPlane;
uniform vec2 uMirrorTexel;
uniform float uReflectOn;
uniform float uWet;
float podiumWet;`)
      .replace("#include <map_fragment>", `#include <map_fragment>
  float offLine = abs(vLine.x - vLine.y);
  float groove = 1.0 - smoothstep(0.6, 2.2, offLine);
  vec4 rubber = texture2D(uMarks, vec2(vLine.x * 0.16 + 0.5, vWorld.x * 0.011 + vWorld.z * 0.013));
  float laid = rubber.a * vLine.z * (0.4 + 0.6 * groove);
  diffuseColor.rgb *= 1.0 - 0.3 * groove;
  diffuseColor.rgb = mix(diffuseColor.rgb, vec3(0.012), laid);
  /* Damp: pooled where the land lets it, dried first where the cars run. */
  float pool = texture2D(uDamp, vWorld.xz / 64.0).r;
  podiumWet = uWet * pool * (0.25 + 0.75 * smoothstep(0.8, 3.0, offLine)) * smoothstep(${(ROAD_HALF_M + 0.4).toFixed(1)}, ${(ROAD_HALF_M - 1.2).toFixed(1)}, abs(vLine.x) - 1.4);
  diffuseColor.rgb *= 1.0 - 0.5 * podiumWet;`)
      .replace("#include <roughnessmap_fragment>", `#include <roughnessmap_fragment>
  roughnessFactor = mix(roughnessFactor * (1.0 - 0.3 * groove), 0.07, podiumWet);`)
      .replace("#include <normal_fragment_maps>", `#include <normal_fragment_maps>
#ifdef USE_NORMALMAP_TANGENTSPACE
  normal = normalize(mix(normal, nonPerturbedNormal, podiumWet * 0.92));
#endif`)
      .replace("#include <opaque_fragment>", `
  if (uReflectOn > 0.0 && podiumWet > 0.01) {
    vec4 mirrored = uMirror * vec4(vWorld, 1.0);
    vec2 at = mirrored.xy / mirrored.w * 0.5 + 0.5 + normal.xy * 0.012;
    /* Four samples round the point: a damp road is not a sheet of glass, and a mirrored picture drawn small does not show its pixels. */
    vec2 blur = uMirrorTexel * 1.3;
    vec3 seen = (texture2D(uReflect, clamp(at + blur * vec2(1.0, 0.4), 0.001, 0.999)).rgb + texture2D(uReflect, clamp(at + blur * vec2(-0.4, 1.0), 0.001, 0.999)).rgb
      + texture2D(uReflect, clamp(at + blur * vec2(-1.0, -0.4), 0.001, 0.999)).rgb + texture2D(uReflect, clamp(at + blur * vec2(0.4, -1.0), 0.001, 0.999)).rgb) * 0.25;
    float fresnel = 0.03 + 0.97 * pow(1.0 - clamp(dot(normalize(vViewPosition), normal), 0.0, 1.0), 5.0);
    /* The mirror is one flat plane and the road is not: where the road has climbed or dropped away from it, the mirrored picture would be of the wrong place, so it fades to the sky's own reflection. */
    float onPlane = 1.0 - smoothstep(0.2, 0.8, abs(dot(uMirrorPlane.xyz, vWorld) + uMirrorPlane.w));
    outgoingLight = mix(outgoingLight, seen, clamp(podiumWet * fresnel * uReflectOn * 1.5, 0.0, 0.72) * onPlane);
  }
#include <opaque_fragment>`)
  }
  m.customProgramCacheKey = () => "podium-road"
  return m
}

/* ------------------------------------------------------------ the place */

/**
 * Build it. `surfaces` are the PBR maps (textures3d.js), `world` the lists of what stands where
 * (world.js), `uniforms` what the road's shader shares with the renderer (the mirrored picture).
 * Returns the parts a renderer needs to hold: the group, what moves, and how to thin it out.
 */
export function buildPlace({ surfaces, world, uniforms, aniso = 4, driver = false }) {
  const group = new THREE.Group()
  const maps = {}
  for (const [name, surface] of Object.entries(surfaces)) if (name !== "marks" && name !== "damp") maps[name] = mapsOf(surface, { aniso: name === "asphalt" || name === "runoff" ? aniso : 1 })
  const marksMap = dataTexture(surfaces.marks.albedo, surfaces.marks.size, { aniso })
  const dampMap = dataTexture(surfaces.damp.albedo, surfaces.damp.size)
  const materials = []
  const keep = (material) => {
    materials.push(material)
    return material
  }
  const instancedMeshes = {}
  /** Reflected in the damp road: only what is worth the second drawing. */
  const mirror = (object) => {
    object.layers.enable(1)
    return object
  }
  const put = (object, { shadow = false, receive = true, reflect = false } = {}) => {
    object.castShadow = shadow
    object.receiveShadow = receive
    if (reflect) mirror(object)
    group.add(object)
    return object
  }

  /* The sky and the light. */
  const sky = mirror(makeSky())
  sky.scale.setScalar(2500)
  group.add(sky)

  /* The road: asphalt, the shoulders either side (painted run-off at the corners, plain apron on the straights), the grass verge that carries it down to the land. */
  const road = new THREE.Mesh(ribbon([-ROAD_HALF_M, -ROAD_HALF_M / 2, 0, ROAD_HALF_M / 2, ROAD_HALF_M], { extra: true }), keep(roadMaterial(maps.asphalt, marksMap, dampMap, uniforms)))
  put(road)
  const painted = keep(pbr(maps.runoff, { polygonOffset: true, polygonOffsetFactor: -1, polygonOffsetUnits: -1 }))
  const apron = keep(pbr(maps.asphalt, { color: new THREE.Color(1.18, 1.18, 1.14) }))
  for (const side of [1, -1]) {
    const shoulder = [side * ROAD_HALF_M, side * WALL_M]
    const paint = new THREE.Mesh(ribbon(shoulder, { keep: (i) => CORNER[i] === 1, tile: 10, across: (c) => c }), painted)
    const plain = new THREE.Mesh(ribbon(shoulder, { keep: (i) => CORNER[i] === 0, tile: 6 }), apron)
    put(paint)
    put(plain)
  }
  const grassMaps = mapsOf(surfaces.grass, { repeat: 1 })
  const grass = keep(pbr(grassMaps))
  /* Seen from a camera tower or from the air a tiled field shows its tiles: the grass is mixed with itself at a far larger scale, and drifts between straw and olive across the land. */
  grass.onBeforeCompile = (shader) => {
    shader.vertexShader = shader.vertexShader.replace("#include <common>", "#include <common>\nvarying vec3 vLand;").replace("#include <begin_vertex>", "#include <begin_vertex>\nvLand = (modelMatrix * vec4(position, 1.0)).xyz;")
    shader.fragmentShader = shader.fragmentShader.replace("#include <common>", "#include <common>\nvarying vec3 vLand;").replace("#include <map_fragment>", `#include <map_fragment>
#ifdef USE_MAP
  vec3 wide = texture2D(map, vLand.xz / 83.0 + 0.37).rgb;
  vec3 wider = texture2D(map, vLand.zx / 311.0 + 0.11).rgb;
  float drift = 0.5 + 0.5 * sin(vLand.x * 0.013 + sin(vLand.z * 0.017) * 2.0);
  diffuseColor.rgb = mix(diffuseColor.rgb, wide, 0.45) * (0.55 + wider.g * 1.6) * mix(vec3(1.12, 1.0, 0.8), vec3(0.8, 0.98, 0.7), drift);
#endif`)
  }
  grass.customProgramCacheKey = () => "podium-grass"
  for (const side of [1, -1]) {
    const edge = (i) => {
      const P = place(i * DS, side * (WALL_M + 15))
      return groundAt(P.x, P.z) - HEIGHT[i] - 0.7
    }
    const verge = ribbon([side * (WALL_M - 0.2), side * (WALL_M + 15)], { tile: 7 })
    /* The outer edge goes down to the land (and a little under it), so the two meet without a step. */
    const pos = verge.attributes.position
    for (let i = 0; i <= N; i++) pos.setY(i * 2 + 1, HEIGHT[i % N] + edge(i % N))
    verge.computeVertexNormals()
    put(new THREE.Mesh(verge, grass))
  }
  /* White lines at the road's edge, the start line's squares and the grid's boxes: paint on the asphalt. */
  const white = keep(new THREE.MeshStandardMaterial({ color: 0xe9e9e4, roughness: 0.55, polygonOffset: true, polygonOffsetFactor: -2, polygonOffsetUnits: -2 }))
  for (const side of [1, -1]) put(new THREE.Mesh(ribbon([side * (ROAD_HALF_M - 0.32), side * (ROAD_HALF_M - 0.08)], { lift: 0.012 }), white))
  const paintParts = []
  const P = { x: 0, y: 0, z: 0, heading: 0 }
  const flat = new THREE.PlaneGeometry(1, 1).rotateX(-Math.PI / 2)
  for (let k = 0; k < 11; k++) {
    for (let row = 0; row < 2; row++) {
      place(row - 0.5, -ROAD_HALF_M + k + 0.5, P)
      const shade = (k + row) % 2 ? 0.93 : 0.02
      paintParts.push([flat, moved(P.x, P.y + 0.015, P.z, 0, -P.heading, 0), [shade, shade, shade]])
    }
  }
  for (let slot = 0; slot < 12; slot++) {
    const lat = slot % 2 ? GRID_LAT_M : -GRID_LAT_M
    place(-slot * GRID_GAP_M + 3.4, lat, P)
    paintParts.push([flat, moved(P.x, P.y + 0.015, P.z, 0, -P.heading, 0, 0.18, 1, 2.6), [0.93, 0.93, 0.9]])
    for (const edge of [-1.3, 1.3]) {
      place(-slot * GRID_GAP_M + 2.6, lat + edge, P)
      paintParts.push([flat, moved(P.x, P.y + 0.015, P.z, 0, -P.heading, 0, 1.6, 1, 0.14), [0.93, 0.93, 0.9]])
    }
  }
  put(new THREE.Mesh(merged(paintParts), keep(new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.5, polygonOffset: true, polygonOffsetFactor: -3, polygonOffsetUnits: -3 }))))

  /* The land: dry grass over low hills, sunk a little beside the road so the verge sits on top of it. */
  const reach = 520
  const cols = 120
  const rows = 96
  const land = new THREE.PlaneGeometry(BOUNDS.x1 - BOUNDS.x0 + reach * 2, BOUNDS.z1 - BOUNDS.z0 + reach * 2, cols, rows).rotateX(-Math.PI / 2)
  land.translate(BOUNDS.cx, 0, BOUNDS.cz)
  {
    const pos = land.attributes.position
    const uv = land.attributes.uv
    for (let i = 0; i < pos.count; i++) {
      const x = pos.getX(i)
      const z = pos.getZ(i)
      const near = nearRoad(x, z).d
      pos.setY(i, groundAt(x, z) - (near < 17 ? 1.6 : near < 24 ? 1.6 * (24 - near) / 7 : 0))
      uv.setXY(i, x / 9, z / 9)
    }
    land.computeVertexNormals()
  }
  put(new THREE.Mesh(land, grass))

  /* ---- instanced: everything there is a lot of ---- */
  const concrete = keep(pbr(maps.concrete))
  const box = (w, h, d, y = h / 2) => new THREE.BoxGeometry(w, h, d).translate(0, y, 0)
  instancedMeshes.barriers = put(instanced(box(1, 1.05, 0.5), concrete, world.barriers), { shadow: true, reflect: true })
  const fence = keep(pbr(maps.fence, { alphaTest: 0.5, side: THREE.DoubleSide, metalness: 1 }))
  maps.fence.map.repeat.set(1, 1)
  instancedMeshes.fences = put(instanced(new THREE.PlaneGeometry(1, 2.8).translate(0, 1.4, 0), fence, world.fences), { receive: false })
  const kerbPaint = keep(pbr(maps.kerb, { polygonOffset: true, polygonOffsetFactor: -2, polygonOffsetUnits: -2 }))
  instancedMeshes.kerbs = put(instanced(box(1, 0.09, 1), kerbPaint, world.kerbs, { colors: true }))
  const rubber = keep(pbr(maps.rubber))
  /* Six stacks to a four-metre section; squeezed along the road here because the instance stretches them back. */
  const tyreStack = merged([0, 1, 2, 3, 4, 5].map((k) => [new THREE.CylinderGeometry(0.33, 0.33, 1.0, 8), moved((k - 2.5) / 6, 0.5, 0, 0, 0, 0, 1 / (DS * 1.02), 1, 1)]))
  instancedMeshes.tyres = put(instanced(tyreStack, rubber, world.tyres, { colors: true }), { shadow: true })

  /* Grandstands: a concrete base, the raked steps, a roof on the main one. */
  const rake = new THREE.BufferGeometry()
  {
    const v = [-0.5, 0, -0.5, 0.5, 0, -0.5, 0.5, 1, 0.5, -0.5, 1, 0.5, -0.5, 0, 0.5, 0.5, 0, 0.5]
    rake.setAttribute("position", new THREE.Float32BufferAttribute(v, 3))
    rake.setAttribute("uv", new THREE.Float32BufferAttribute([0, 0, 0.125, 0, 0.125, 0.4, 0, 0.4, 0, 0, 0, 0], 2))
    rake.setIndex([0, 2, 1, 0, 3, 2, 3, 5, 2, 3, 4, 5, 0, 4, 3, 1, 2, 5])
    rake.computeVertexNormals()
  }
  const steel = keep(new THREE.MeshStandardMaterial({ color: 0x8d949c, roughness: 0.45, metalness: 0.8 }))
  const rakeFlat = rake.toNonIndexed()
  rakeFlat.computeVertexNormals()
  /* The steps are painted with rows of seats and the far-off look of people in them: a stand reads as full from across the circuit, and a device that draws a thinner crowd still shows a busy one. */
  const seats = canvasTexture(256, 256, (g, w, h) => {
    g.fillStyle = "#5b6470"
    g.fillRect(0, 0, w, h)
    const shirts = ["#e8e4da", "#d8433b", "#2c4f9e", "#f2c63a", "#35915c", "#e58330", "#8fc0e6", "#1c1c20", "#cfd0d4", "#ee9aa8"]
    let n = 7
    for (let row = 0; row < 32; row++) {
      for (let seat = 0; seat < 40; seat++) {
        n = (n * 1103515245 + 12345) >>> 0
        if (n % 9 === 0) continue
        g.fillStyle = shirts[(n >>> 8) % shirts.length]
        g.fillRect(seat * 6.4 + 0.8, row * 8 + 1.2, 4.6, 4.4)
      }
      g.fillStyle = "rgba(0,0,0,0.35)"
      g.fillRect(0, row * 8 + 6.2, w, 1.8)
    }
  })
  seats.wrapS = seats.wrapT = THREE.RepeatWrapping
  const steps = keep(new THREE.MeshStandardMaterial({ map: seats, roughness: 0.9 }))
  instancedMeshes.stands = put(instanced(rakeFlat, steps, world.stands, { lift: STAND_BASE }), { shadow: true, reflect: true })
  const bases = { count: world.stands.count, data: Float32Array.from(world.stands.data) }
  for (let i = 0; i < bases.count; i++) bases.data[i * INSTANCE_FIELDS + 5] = 1
  instancedMeshes.standBases = put(instanced(box(1, STAND_BASE, 1), concrete, bases), { shadow: true })
  /* The roof, and the wall at the back of the stand that carries it. */
  instancedMeshes.roofs = put(instanced(merged([[new THREE.BoxGeometry(1, 0.3, 1)], [new THREE.BoxGeometry(1, 5.2, 0.04), moved(0, -2.6, 0.47)], [new THREE.BoxGeometry(0.06, 5.2, 0.5), moved(0.47, -2.6, 0.24)]]), steel, world.roofs), { shadow: true, reflect: true })

  /* The crowd: thousands of people, each a body in a shirt and a head, swaying a little. Two draw calls. */
  const sway = { value: 0 }
  const alive = (material) => {
    material.onBeforeCompile = (shader) => {
      shader.uniforms.uSway = sway
      shader.vertexShader = shader.vertexShader.replace("#include <common>", "#include <common>\nuniform float uSway;").replace("#include <begin_vertex>", `#include <begin_vertex>
#ifdef USE_INSTANCING
  float who = instanceMatrix[3].x * 1.7 + instanceMatrix[3].z * 2.3;
  transformed.y += (0.5 + 0.5 * sin(uSway * (1.6 + fract(who) * 1.4) + who)) * 0.07 * step(0.3, position.y);
  transformed.x += sin(uSway * 0.9 + who * 1.3) * 0.03 * position.y;
#endif`)
    }
    return keep(material)
  }
  const body = merged([[new THREE.BoxGeometry(0.46, 0.62, 0.28), moved(0, 0.36, 0)], [new THREE.BoxGeometry(0.14, 0.34, 0.14), moved(-0.27, 0.62, 0)], [new THREE.BoxGeometry(0.14, 0.34, 0.14), moved(0.27, 0.62, 0)]])
  const head = new THREE.IcosahedronGeometry(0.135, 0).translate(0, 0.83, 0)
  const bodies = instanced(body, alive(new THREE.MeshStandardMaterial({ roughness: 0.9 })), world.crowd, { colors: true })
  const heads = new THREE.InstancedMesh(head, alive(new THREE.MeshStandardMaterial({ roughness: 0.8 })), Math.max(1, world.crowd.count))
  heads.instanceMatrix = bodies.instanceMatrix
  const SKIN = [[0.93, 0.76, 0.62], [0.78, 0.57, 0.42], [0.55, 0.38, 0.27], [0.36, 0.25, 0.18], [0.85, 0.66, 0.5]]
  for (let i = 0; i < world.crowd.count; i++) {
    /* A head in five is under a hat the colour of something. */
    const tone = SKIN[i % SKIN.length]
    if (i % 5 === 3) heads.setColorAt(i, C.setRGB(0.9, 0.9, 0.85))
    else heads.setColorAt(i, C.setRGB(tone[0], tone[1], tone[2]))
  }
  heads.count = world.crowd.count
  heads.userData.all = world.crowd.count
  heads.frustumCulled = false
  instancedMeshes.crowd = put(bodies, { receive: false })
  instancedMeshes.heads = put(heads, { receive: false })

  /* Trees (live oak: a short trunk under a wide crown) and scrub. */
  const bark = [0.3, 0.22, 0.16]
  const tree = merged([
    [new THREE.CylinderGeometry(0.22, 0.32, 2.4, 5), moved(0, 1.2, 0), bark],
    [new THREE.IcosahedronGeometry(2.3, 1), moved(0, 3.9, 0, 0, 0, 0, 1.2, 0.8, 1.2)],
    [new THREE.IcosahedronGeometry(1.6, 1), moved(1.5, 3.2, 0.7, 0, 0.6, 0, 1.1, 0.75, 1.1)],
    [new THREE.IcosahedronGeometry(1.4, 0), moved(-1.3, 3.0, -0.8, 0, 1.6, 0, 1.1, 0.7, 1.1)],
  ])
  const leaf = keep(new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.95, flatShading: true }))
  instancedMeshes.trees = put(instanced(tree, leaf, world.trees, { colors: true }), { shadow: true, reflect: true })
  instancedMeshes.scrub = put(instanced(merged([[new THREE.IcosahedronGeometry(0.8, 0), moved(0, 0.3, 0, 0, 0, 0, 1, 0.55, 1)]]), leaf, world.scrub, { colors: true }))

  /* Trackside boards and the driver's corner markers: one sheet of invented names, one of numbers and arrows. */
  const boardSheet = canvasTexture(1024, 512, (g, w, h) => {
    for (let i = 0; i < 16; i++) {
      const x = (i % 4) * (w / 4)
      const y = h - (Math.floor(i / 4) + 1) * (h / 4)
      const [paper, ink] = BOARD_INKS[i % BOARD_INKS.length]
      g.fillStyle = paper
      g.fillRect(x, y, w / 4, h / 4)
      g.fillStyle = ink
      g.font = `900 ${BOARD_NAMES[i].length > 13 ? 25 : 31}px system-ui, sans-serif`
      g.textAlign = "center"
      g.textBaseline = "middle"
      g.fillText(BOARD_NAMES[i], x + w / 8, y + h / 8, w / 4 - 16)
    }
  })
  const boardPaint = keep(cellMaterial(new THREE.MeshStandardMaterial({ map: boardSheet, roughness: 0.45 }), 4))
  instancedMeshes.boards = put(instanced(box(1, 0.95, 0.08, 0), boardPaint, world.boards, { cell: true }), { reflect: true })
  const markSheet = canvasTexture(512, 512, (g, w, h) => {
    const cells = [["100", "#14532d", "#ffffff"], ["50", "#14532d", "#ffffff"], ["◀", "#facc15", "#111111"], ["▶", "#facc15", "#111111"]]
    cells.forEach(([text, paper, ink], i) => {
      const x = (i % 4) * (w / 4)
      const y = h - h / 4
      g.fillStyle = paper
      g.fillRect(x, y, w / 4, h / 4)
      g.fillStyle = ink
      g.font = `900 ${text.length > 2 ? 58 : 84}px system-ui, sans-serif`
      g.textAlign = "center"
      g.textBaseline = "middle"
      g.fillText(text, x + w / 8, y + h / 8 + 4)
    })
  })
  const markPaint = keep(cellMaterial(new THREE.MeshBasicMaterial({ map: markSheet }), 4))
  const markBoard = merged([[new THREE.BoxGeometry(1.5, 1.1, 0.06), moved(0, 1.75, 0)]])
  instancedMeshes.marks = put(instanced(markBoard, markPaint, world.marks, { cell: true, turn: Math.PI / 2 }))
  instancedMeshes.marks.visible = driver
  instancedMeshes.markPosts = put(instanced(box(0.1, 1.25, 0.1), steel, world.marks))
  instancedMeshes.markPosts.visible = driver

  /* Marshal posts and their light panels; floodlight masts and their lamps. The lit faces are the brightest things in the picture after the sun. */
  const post = merged([[new THREE.BoxGeometry(0.14, 2.7, 0.14), moved(0, 1.35, 0)], [new THREE.BoxGeometry(1.1, 0.8, 0.22), moved(0, 2.9, 0)]])
  const dark = keep(new THREE.MeshStandardMaterial({ color: 0x15181d, roughness: 0.6, metalness: 0.4 }))
  instancedMeshes.posts = put(instanced(post, dark, world.panels))
  const glow = () => keep(new THREE.MeshBasicMaterial({ toneMapped: false, fog: false }))
  const panels = put(instanced(new THREE.PlaneGeometry(0.95, 0.65).rotateY(Math.PI).translate(0, 2.9, -0.12), glow(), world.panels, { colors: true }), { receive: false, reflect: true })
  instancedMeshes.panels = panels
  const mast = merged([[new THREE.CylinderGeometry(0.16, 0.26, 17, 6), moved(0, 8.5, 0)], [new THREE.BoxGeometry(2.8, 1.2, 0.35), moved(0, 17.4, -0.3, -0.5, 0, 0)]])
  instancedMeshes.masts = put(instanced(mast, steel, world.floods), { shadow: true })
  const lamps = put(instanced(new THREE.PlaneGeometry(2.5, 0.95).rotateY(Math.PI).translate(0, 0, -0.2).rotateX(-0.5).translate(0, 17.4, -0.32), glow(), world.floods, { colors: true }), { receive: false, reflect: true })
  for (let i = 0; i < world.floods.count; i++) lamps.setColorAt(i, C.setRGB(7, 6.2, 4.6))
  lamps.instanceColor.needsUpdate = true
  instancedMeshes.lamps = lamps

  /* ---- landmarks: one of each ---- */
  const sites = world.sites
  const turnOf = (site) => -site.heading

  /* The start gantry over the line, with five lights facing the grid. */
  const gantry = new THREE.Group()
  gantry.position.set(sites.gantry.x, sites.gantry.y, sites.gantry.z)
  gantry.rotation.y = turnOf(sites.gantry)
  const span = WALL_M * 2 + 1.6
  const frame = merged([
    [new THREE.BoxGeometry(0.5, 7.4, 0.5), moved(0, 3.7, -span / 2)],
    [new THREE.BoxGeometry(0.5, 7.4, 0.5), moved(0, 3.7, span / 2)],
    [new THREE.BoxGeometry(0.7, 1.1, span), moved(0, 7.2, 0)],
    ...[-2, -1, 0, 1, 2].map((k) => [new THREE.BoxGeometry(0.4, 1.0, 1.25), moved(-0.1, 6.0, k * 1.55)]),
  ])
  const gantryFrame = new THREE.Mesh(frame, dark)
  gantryFrame.castShadow = true
  mirror(gantryFrame)
  gantry.add(gantryFrame)
  /* Each light is two rows of lamps; they face back down the road, towards the grid. */
  const lampFace = merged([-0.22, 0.22].flatMap((y) => [-0.38, -0.13, 0.13, 0.38].map((z) => [new THREE.CircleGeometry(0.1, 12).rotateY(-Math.PI / 2), moved(-0.32, 6.0 + y, z)])))
  const startLights = new THREE.InstancedMesh(lampFace, glow(), 5)
  for (let k = 0; k < 5; k++) {
    startLights.setMatrixAt(k, M.makeTranslation(0, 0, (k - 2) * 1.55))
    startLights.setColorAt(k, C.setRGB(0.05, 0.004, 0.004))
  }
  startLights.instanceColor.needsUpdate = true
  mirror(startLights)
  gantry.add(startLights)
  group.add(gantry)

  /* The pit building on the inside of the pit straight: garages below, a glass front above, a roof that overhangs. */
  const pitGroup = new THREE.Group()
  pitGroup.position.set(sites.pits.x, sites.pits.y, sites.pits.z)
  pitGroup.rotation.y = turnOf(sites.pits)
  const garages = canvasTexture(1024, 128, (g, w, h) => {
    g.fillStyle = "#c9ccd0"
    g.fillRect(0, 0, w, h)
    for (let k = 0; k < 16; k++) {
      g.fillStyle = "#1b1e24"
      g.fillRect(k * 64 + 6, 58, 52, 70)
      g.fillStyle = "#31465e"
      g.fillRect(k * 64 + 4, 10, 56, 34)
      g.fillStyle = ["#b91c1c", "#1d4ed8", "#e5e7eb"][k % 3]
      g.fillRect(k * 64, 48, 64, 6)
    }
  })
  const pitWall = new THREE.Mesh(new THREE.BoxGeometry(sites.pits.length, 8, 12).translate(0, 4, 0), keep(new THREE.MeshStandardMaterial({ map: garages, roughness: 0.7 })))
  const pitRoof = new THREE.Mesh(new THREE.BoxGeometry(sites.pits.length + 4, 0.5, 17).translate(0, 8.5, 0), steel)
  for (const part of [pitWall, pitRoof]) {
    part.castShadow = true
    part.receiveShadow = true
    mirror(part)
    pitGroup.add(part)
  }
  /* The pit wall itself, with the pit lane between it and the garages. */
  const lane = new THREE.Mesh(new THREE.BoxGeometry(sites.pits.length + 30, 0.06, 9.5).translate(0, 0.0, 10.6), apron)
  lane.receiveShadow = true
  pitGroup.add(lane)
  group.add(pitGroup)

  /* The tower: a white stair core, a deck at the top, and a veil of red tubes sweeping down one side to the ground. */
  const towerParts = [
    [new THREE.CylinderGeometry(1.5, 1.9, 44, 10), moved(0, 22, 0), [0.86, 0.86, 0.84]],
    [new THREE.CylinderGeometry(6.2, 5.2, 1.0, 16), moved(0, 44.5, 0), [0.8, 0.8, 0.8]],
    [new THREE.CylinderGeometry(6.4, 6.4, 0.25, 16), moved(0, 46.3, 0), [0.75, 0.08, 0.06]],
  ]
  const red = [0.72, 0.05, 0.04]
  for (let k = 0; k < 18; k++) {
    const a = (k / 17 - 0.5) * 1.7
    const curve = new THREE.CatmullRomCurve3([
      new THREE.Vector3(Math.sin(a) * 2.4, 46, -2 - Math.cos(a) * 1.5),
      new THREE.Vector3(Math.sin(a) * 4.5, 36, -5 - Math.cos(a) * 2),
      new THREE.Vector3(Math.sin(a) * 7.5, 20, -9 - Math.cos(a) * 3),
      new THREE.Vector3(Math.sin(a) * 12, 6, -16 - Math.cos(a) * 5),
      new THREE.Vector3(Math.sin(a) * 15.5, 0, -24 - Math.cos(a) * 6),
    ])
    towerParts.push([new THREE.TubeGeometry(curve, 14, 0.24, 5), null, red])
  }
  const tower = new THREE.Mesh(merged(towerParts), keep(new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.4, metalness: 0.3 })))
  tower.position.set(sites.tower.x, groundAt(sites.tower.x, sites.tower.z) - 0.4, sites.tower.z)
  tower.rotation.y = Math.atan2(BOUNDS.cx - sites.tower.x, BOUNDS.cz - sites.tower.z) + Math.PI
  put(tower, { shadow: true, reflect: true })

  /* Two big screens: they give off light of their own. */
  const screenFace = canvasTexture(512, 256, (g, w, h) => {
    const wash = g.createLinearGradient(0, 0, w, h)
    wash.addColorStop(0, "#0b2a6b")
    wash.addColorStop(1, "#7a0c0c")
    g.fillStyle = wash
    g.fillRect(0, 0, w, h)
    g.fillStyle = "#ffffff"
    g.font = "900 64px system-ui, sans-serif"
    g.textAlign = "center"
    g.fillText("PODIUM 2027", w / 2, 110)
    g.font = "700 40px system-ui, sans-serif"
    g.fillText("AUSTIN GRAND PRIX", w / 2, 180)
  })
  const screenGlow = keep(new THREE.MeshBasicMaterial({ map: screenFace, toneMapped: false, fog: false, color: new THREE.Color(2.4, 2.4, 2.4) }))
  const screens = []
  for (const site of [sites.screen, sites.screen2]) {
    const screen = new THREE.Group()
    screen.position.set(site.x, site.y, site.z)
    screen.rotation.y = turnOf(site) + (site === sites.screen ? 0 : Math.PI)
    const back = new THREE.Mesh(merged([[new THREE.BoxGeometry(13, 6.6, 0.6), moved(0, 8.3, 0)], [new THREE.BoxGeometry(0.5, 5, 0.5), moved(-5, 2.5, 0)], [new THREE.BoxGeometry(0.5, 5, 0.5), moved(5, 2.5, 0)]]), dark)
    back.castShadow = true
    const face = new THREE.Mesh(new THREE.PlaneGeometry(12.4, 6).translate(0, 8.3, 0.32), screenGlow)
    mirror(face)
    screen.add(back, face)
    screens.push(face)
    group.add(screen)
  }

  /* ---- what the driver is given on the road: the fast line, and the pit wall's braking zone ---- */
  const lineGeometry = ribbon([(i) => RACING[i] - 0.17, (i) => RACING[i] + 0.17], { keep: (i) => i % 3 !== 2, lift: 0.03 })
  const racingLine = new THREE.Mesh(lineGeometry, keep(new THREE.MeshBasicMaterial({ color: new THREE.Color(0.2, 1.4, 0.5), transparent: true, opacity: 0.55, depthWrite: false, polygonOffset: true, polygonOffsetFactor: -4, polygonOffsetUnits: -4 })))
  racingLine.visible = driver
  racingLine.renderOrder = 2
  group.add(racingLine)
  const zoneRings = 9
  const zoneGeometry = new THREE.BufferGeometry()
  zoneGeometry.setAttribute("position", new THREE.BufferAttribute(new Float32Array(zoneRings * 2 * 3), 3).setUsage(THREE.DynamicDrawUsage))
  const zoneIndex = []
  for (let r = 0; r < zoneRings - 1; r++) zoneIndex.push(r * 2, r * 2 + 2, r * 2 + 1, r * 2 + 1, r * 2 + 2, r * 2 + 3)
  zoneGeometry.setIndex(zoneIndex)
  const brakeZone = new THREE.Mesh(zoneGeometry, keep(new THREE.MeshBasicMaterial({ color: new THREE.Color(1.6, 0.12, 0.1), transparent: true, opacity: 0.4, depthWrite: false, side: THREE.DoubleSide, polygonOffset: true, polygonOffsetFactor: -4, polygonOffsetUnits: -4 })))
  brakeZone.frustumCulled = false
  brakeZone.visible = false
  brakeZone.renderOrder = 2
  group.add(brakeZone)

  const ZP = { x: 0, y: 0, z: 0, heading: 0 }
  return {
    group, sky, instanced: instancedMeshes, materials, racingLine, brakeZone, startLights, panels, screens, sway, maps, grassMaps, marksMap, dampMap,
    /** Lay the braking zone on the road from `from` metres round the lap, for `rings` points; hidden when `on` is false. */
    zone(on, from, lift) {
      brakeZone.visible = on
      if (!on) return
      const pos = zoneGeometry.attributes.position
      for (let r = 0; r < zoneRings; r++) {
        for (let s = 0; s < 2; s++) {
          place(from + r * DS, s ? ROAD_HALF_M : -ROAD_HALF_M, ZP)
          pos.setXYZ(r * 2 + s, ZP.x, ZP.y + 0.035, ZP.z)
        }
      }
      pos.needsUpdate = true
      brakeZone.material.opacity = lift ? 0.42 : 0.2
    },
  }
}

export { THREE, LAP_M, S }
