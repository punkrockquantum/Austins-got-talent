/**
 * The cars, in three dimensions: the same modern Formula 1 car as the flat drawing (f1car.js),
 * built in code. A long narrow nose, a front wing with endplates, four exposed wheels that spin
 * and steer, sidepods narrowing to the rear, a cockpit with a halo and a helmet, an engine cover
 * with an airbox, a rear wing, a rear light. It is no real team's car: the livery is the team's
 * colour with its number or initial.
 *
 * Every car is the same few shapes, so the whole grid is drawn as instanced meshes: one draw call
 * for all the bodies (each in its colour), one for the carbon, one for forty-eight wheels, and so
 * on. Nothing is made per frame: the matrices are written into the buffers they were given.
 */
import * as THREE from "/vendor/three/three.module.min.js"
import { merged, moved } from "/js/race/scene3d.js"
import { place, heightAt } from "/js/race/world.js"
import { BASE } from "/js/race/physics.js"
import { WALL_M } from "/js/race/track.js"

/** The cars are drawn a little larger than life, as in the flat view: easier to tell apart on a projector. */
export const CAR_SCALE = 1.22
const WHEEL_R = 0.36
/** Where the wheels are: forward of the car's middle, and out from its centreline (front, rear). */
const AXLES = [[1.62, 0.8], [-1.55, 0.78]]
const MAX_CARS = 12
/** The furthest from the middle of the road a car is drawn: its side at the tyre wall. */
export const SIDE_M = WALL_M - 1.45

/** A body that changes section along its length: rings of points joined up, closed at both ends. Sections are [x, width, height, middle height, squareness]. */
function loft(sections, sides = 12) {
  const position = []
  const index = []
  for (const [x, w, h, y, square = 0.5] of sections) {
    for (let k = 0; k < sides; k++) {
      const a = (k / sides) * Math.PI * 2
      const c = Math.cos(a)
      const s = Math.sin(a)
      /* Between an ellipse and a rectangle: `square` pushes the corners out. */
      const e = 1 / (Math.abs(c) ** (2 + square * 6) + Math.abs(s) ** (2 + square * 6)) ** (1 / (2 + square * 6))
      position.push(x, y + s * e * h / 2, c * e * w / 2)
    }
  }
  const rings = sections.length
  for (let r = 0; r < rings - 1; r++) {
    for (let k = 0; k < sides; k++) {
      const a = r * sides + k
      const b = r * sides + ((k + 1) % sides)
      index.push(a, b, a + sides, b, b + sides, a + sides)
    }
  }
  for (const [ring, flip] of [[0, false], [rings - 1, true]]) {
    for (let k = 1; k < sides - 1; k++) {
      const a = ring * sides
      if (flip) index.push(a, a + k, a + k + 1)
      else index.push(a, a + k + 1, a + k)
    }
  }
  const g = new THREE.BufferGeometry()
  g.setAttribute("position", new THREE.Float32BufferAttribute(position, 3))
  g.setAttribute("uv", new THREE.Float32BufferAttribute(new Float32Array((position.length / 3) * 2), 2))
  g.setIndex(index)
  g.computeVertexNormals()
  return g
}

const box = (w, h, d, x, y, z, rx = 0, ry = 0, rz = 0) => [new THREE.BoxGeometry(w, h, d), moved(x, y, z, rx, ry, rz)]

/** The painted body: nose, tub, airbox and engine cover in one sweep, and a sidepod either side. */
function bodyGeometry() {
  const spine = loft([
    [2.78, 0.16, 0.1, 0.2, 0.3], [2.3, 0.3, 0.17, 0.25, 0.4], [1.5, 0.5, 0.3, 0.34, 0.5], [0.85, 0.74, 0.46, 0.4, 0.6], [0.3, 0.8, 0.52, 0.42, 0.6],
    [-0.25, 0.7, 0.86, 0.58, 0.35], [-0.9, 0.58, 0.74, 0.52, 0.3], [-1.6, 0.42, 0.46, 0.42, 0.3], [-2.25, 0.26, 0.24, 0.36, 0.3],
  ])
  const pod = (side) => loft([[0.95, 0.3, 0.3, 0.38, 0.7], [0.55, 0.62, 0.48, 0.36, 0.7], [-0.4, 0.66, 0.44, 0.34, 0.6], [-1.3, 0.46, 0.28, 0.3, 0.5], [-1.9, 0.2, 0.14, 0.27, 0.4]]).translate(0, 0, side * 0.62)
  return merged([
    [spine], [pod(1)], [pod(-1)], box(0.9, 0.34, 0.03, -1.3, 0.86, 0),
    /* The rear wing's endplates and its upper flap carry the livery: from behind, which is how its own driver sees it, a car is its team's colour. */
    box(0.62, 0.62, 0.035, -2.45, 0.78, 0.51), box(0.62, 0.62, 0.035, -2.45, 0.78, -0.51), box(0.3, 0.035, 1.0, -2.58, 1.02, 0, 0, 0, 0.42),
  ])
}

/** Everything bare carbon: the floor, the halo, the rear wing, the suspension, and the black of the cockpit. */
function carbonGeometry() {
  const parts = [
    box(3.5, 0.05, 1.56, -0.2, 0.09, 0),
    box(0.7, 0.05, 1.0, -2.1, 0.13, 0, 0, 0, -0.12),
    /* The rear wing's main plane and beam wing, on a pillar (its endplates and flap are painted: see the body). */
    box(0.42, 0.04, 1.0, -2.38, 0.93, 0, 0, 0, 0.16),
    box(0.3, 0.035, 1.0, -2.5, 0.52, 0, 0, 0, 0.3),
    box(0.1, 0.5, 0.06, -2.3, 0.55, 0),
    box(0.5, 0.05, 0.6, -2.35, 0.34, 0),
    /* The cockpit opening. */
    box(0.8, 0.06, 0.44, 0.1, 0.69, 0),
  ]
  /* The halo: a hoop from either side of the cockpit to a pillar in front of the driver. */
  const hoop = new THREE.CatmullRomCurve3([new THREE.Vector3(-0.42, 0.78, 0.33), new THREE.Vector3(0.05, 0.9, 0.34), new THREE.Vector3(0.5, 0.9, 0.2), new THREE.Vector3(0.66, 0.88, 0), new THREE.Vector3(0.5, 0.9, -0.2), new THREE.Vector3(0.05, 0.9, -0.34), new THREE.Vector3(-0.42, 0.78, -0.33)])
  parts.push([new THREE.TubeGeometry(hoop, 20, 0.045, 6)])
  parts.push(box(0.07, 0.3, 0.06, 0.72, 0.76, 0, 0, 0, -0.5))
  /* Suspension arms and the floor's edges. */
  for (const [x, track] of AXLES) {
    for (const side of [1, -1]) {
      for (const [dx, y] of [[0.22, 0.44], [-0.22, 0.44], [0.16, 0.26], [-0.16, 0.26]]) {
        parts.push([new THREE.BoxGeometry(0.035, 0.03, track - 0.3), moved(x + dx * 0.5, y, side * (track + 0.3) / 2, Math.atan2(y - 0.36, track) * side * 0.3, dx * side * 0.9, 0)])
      }
    }
  }
  return merged(parts)
}

/** Half a front wing: the main plane, two flaps and an endplate. One half can be lost in a heavy crash. */
function wingGeometry(side) {
  const z = side * 0.5
  return merged([
    box(0.5, 0.035, 0.98, 2.55, 0.11, z),
    box(0.3, 0.03, 0.9, 2.38, 0.2, z * 1.08, 0, 0, 0.3),
    box(0.22, 0.03, 0.8, 2.26, 0.28, z * 1.2, 0, 0, 0.45),
    box(0.56, 0.26, 0.03, 2.5, 0.2, side * 0.98),
  ])
}

/** A wheel: the tyre, the rim, and a mark on the sidewall so that it can be seen to turn. Its axle is the z axis. */
function wheelGeometry() {
  const tyre = [0.045, 0.045, 0.048]
  const rim = [0.55, 0.57, 0.6]
  const mark = [0.95, 0.8, 0.1]
  const flatZ = Math.PI / 2
  const parts = [
    [new THREE.CylinderGeometry(WHEEL_R, WHEEL_R, 0.4, 20), moved(0, 0, 0, flatZ, 0, 0), tyre],
    [new THREE.CylinderGeometry(0.2, 0.2, 0.42, 12), moved(0, 0, 0, flatZ, 0, 0), rim],
  ]
  for (const z of [0.204, -0.204]) {
    parts.push([new THREE.RingGeometry(0.24, 0.28, 20, 1, 0, 1.9), moved(0, 0, z, 0, z > 0 ? 0 : Math.PI, 0), mark])
    parts.push([new THREE.RingGeometry(0.24, 0.28, 20, 1, Math.PI, 1.9), moved(0, 0, z, 0, z > 0 ? 0 : Math.PI, 0), mark])
  }
  return merged(parts)
}

/** The driver's helmet and the mirrors: one small mesh, the same on every car. */
function detailGeometry() {
  return merged([
    [new THREE.SphereGeometry(0.15, 12, 8), moved(0.02, 0.76, 0), [0.93, 0.93, 0.9]],
    box(0.05, 0.07, 0.16, 0.62, 0.68, 0.5, 0, 0, 0),
    box(0.05, 0.07, 0.16, 0.62, 0.68, -0.5, 0, 0, 0),
  ].map((p) => (p.length === 2 ? [p[0], p[1], [0.05, 0.05, 0.06]] : p)))
}

/**
 * The grid of cars. `surfaces`' maps come from scene3d (the carbon, the paint's flake, the
 * rubber); `grid` is the race's grid. Returns { group, update(cars, scene, dt), dispose() }.
 */
export function buildCars({ maps, marks }) {
  const group = new THREE.Group()
  const materials = []
  const keep = (m) => {
    materials.push(m)
    return m
  }
  const mesh = (geometry, material, count = MAX_CARS) => {
    const m = new THREE.InstancedMesh(geometry, material, count)
    m.count = 0
    m.frustumCulled = false
    m.castShadow = true
    m.layers.enable(1)
    group.add(m)
    return m
  }
  /* Clear-coated paint over metallic flake: the livery, in each team's colour. */
  const paint = keep(new THREE.MeshPhysicalMaterial({ normalMap: maps.flake.normalMap, normalScale: new THREE.Vector2(0.18, 0.18), roughnessMap: maps.flake.orm, metalnessMap: maps.flake.orm, roughness: 1, metalness: 1, clearcoat: 1, clearcoatRoughness: 0.06 }))
  paint.userData.maps = { normalMap: maps.flake.normalMap, roughnessMap: maps.flake.orm, metalnessMap: maps.flake.orm }
  maps.flake.normalMap.repeat.set(6, 6)
  maps.flake.orm.repeat.set(6, 6)
  const carbon = keep(new THREE.MeshPhysicalMaterial({ map: maps.carbon.map, normalMap: maps.carbon.normalMap, roughnessMap: maps.carbon.orm, metalnessMap: maps.carbon.orm, roughness: 1, metalness: 1, clearcoat: 0.6, clearcoatRoughness: 0.2 }))
  carbon.userData.maps = { map: maps.carbon.map, normalMap: maps.carbon.normalMap, roughnessMap: maps.carbon.orm, metalnessMap: maps.carbon.orm }
  for (const t of [maps.carbon.map, maps.carbon.normalMap, maps.carbon.orm]) t.repeat.set(3, 3)
  const rubber = keep(new THREE.MeshStandardMaterial({ vertexColors: true, normalMap: maps.rubber.normalMap, roughnessMap: maps.rubber.orm, roughness: 1, metalness: 0.1 }))
  rubber.userData.maps = { normalMap: maps.rubber.normalMap, roughnessMap: maps.rubber.orm }
  const plain = keep(new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.4 }))

  const bodies = mesh(bodyGeometry(), paint)
  const carbons = mesh(carbonGeometry(), carbon)
  const wings = [mesh(wingGeometry(1), paint), mesh(wingGeometry(-1), paint)]
  const details = mesh(detailGeometry(), plain)
  const wheels = mesh(wheelGeometry(), rubber, MAX_CARS * 4)
  /* The rear light: it glows, brighter under braking, and blinks as a rain light while the road is damp. */
  const lights = mesh(new THREE.BoxGeometry(0.06, 0.13, 0.16).translate(-2.42, 0.36, 0), keep(new THREE.MeshBasicMaterial({ toneMapped: false, fog: false })))
  lights.castShadow = false
  /* The number or initial on the nose and on the engine cover: one sheet for the grid, a cell each. */
  const sheet = document.createElement("canvas")
  sheet.width = sheet.height = 512
  const ink = sheet.getContext("2d")
  const sheetTexture = new THREE.CanvasTexture(sheet)
  sheetTexture.colorSpace = THREE.SRGBColorSpace
  const plate = new THREE.PlaneGeometry(0.46, 0.46).rotateX(-Math.PI / 2).rotateY(-Math.PI / 2)
  const plates = merged([[plate, moved(1.78, 0.505, 0, 0, 0, -0.1)], [plate, moved(-0.95, 0.9, 0, 0, 0, 0.12, 0.8, 1, 0.8)]])
  const markMaterial = keep(new THREE.MeshBasicMaterial({ map: sheetTexture, transparent: true, depthWrite: false, polygonOffset: true, polygonOffsetFactor: -2, polygonOffsetUnits: -2 }))
  markMaterial.onBeforeCompile = (shader) => {
    shader.vertexShader = shader.vertexShader.replace("#include <common>", "#include <common>\nattribute vec2 aCell;").replace("#include <uv_vertex>", "#include <uv_vertex>\n#ifdef USE_MAP\nvMapUv = (uv + aCell) / 4.0;\n#endif")
  }
  const cells = new Float32Array(MAX_CARS * 2)
  for (let i = 0; i < MAX_CARS; i++) {
    cells[i * 2] = i % 4
    cells[i * 2 + 1] = Math.floor(i / 4)
  }
  plates.setAttribute("aCell", new THREE.InstancedBufferAttribute(cells, 2))
  const numbers = mesh(plates, markMaterial)
  numbers.castShadow = false
  /* A soft shadow under each car, stretched away from the low sun: the cars sit on the road even where no shadow map is drawn. */
  const shade = document.createElement("canvas")
  shade.width = shade.height = 64
  {
    const g = shade.getContext("2d")
    const fall = g.createRadialGradient(32, 32, 4, 32, 32, 31)
    fall.addColorStop(0, "rgba(0,0,0,0.75)")
    fall.addColorStop(1, "rgba(0,0,0,0)")
    g.fillStyle = fall
    g.fillRect(0, 0, 64, 64)
  }
  const shadows = mesh(new THREE.PlaneGeometry(1, 1).rotateX(-Math.PI / 2), keep(new THREE.MeshBasicMaterial({ map: new THREE.CanvasTexture(shade), transparent: true, depthWrite: false, polygonOffset: true, polygonOffsetFactor: -1, polygonOffsetUnits: -1 })))
  shadows.castShadow = false
  shadows.layers.disable(1)
  shadows.renderOrder = 1

  const spin = new Float32Array(MAX_CARS)
  let painted = ""
  const P = { x: 0, y: 0, z: 0, heading: 0 }
  const pos = new THREE.Vector3()
  const quat = new THREE.Quaternion()
  const tilt = new THREE.Quaternion()
  const size = new THREE.Vector3(CAR_SCALE, CAR_SCALE, CAR_SCALE)
  const body = new THREE.Matrix4()
  const local = new THREE.Matrix4()
  const out = new THREE.Matrix4()
  const euler = new THREE.Euler(0, 0, 0, "YXZ")
  const wheelQ = new THREE.Quaternion()
  const wheelE = new THREE.Euler(0, 0, 0, "YXZ")
  const wheelP = new THREE.Vector3()
  const one = new THREE.Vector3(1, 1, 1)
  const color = new THREE.Color()
  const hidden = new THREE.Matrix4().makeScale(0, 0, 0)
  const UP = new THREE.Vector3(0, 1, 0)

  /** Write each car's number or initial on the sheet, once per grid. */
  function paintMarks(cars) {
    const key = cars.map((c) => `${c.id}:${c.mark}`).join("|")
    if (key === painted) return
    painted = key
    ink.clearRect(0, 0, 512, 512)
    ink.textAlign = "center"
    ink.textBaseline = "middle"
    ink.font = "900 88px system-ui, sans-serif"
    ink.lineWidth = 10
    for (let i = 0; i < cars.length && i < MAX_CARS; i++) {
      const x = (i % 4) * 128 + 64
      const y = 512 - Math.floor(i / 4) * 128 - 64
      ink.save()
      ink.translate(x, y)
      ink.strokeStyle = "rgba(0,0,0,0.85)"
      ink.strokeText(cars[i].mark, 0, 6, 116)
      ink.fillStyle = "#ffffff"
      ink.fillText(cars[i].mark, 0, 6, 116)
      ink.restore()
    }
    sheetTexture.needsUpdate = true
  }

  return {
    group, materials, shadows,
    /**
     * Put every car where the field has it. `cars` is the field (field.js), `own` the physics car
     * this browser drives (for its spin in a crash), `now` wall-clock milliseconds, `dt` the
     * seconds since the last frame, `calm` keeps a crashed car from spinning, `wet` how damp the
     * road is (rain lights blink).
     */
    update(cars, own, now, dt, calm, wet, sun) {
      const n = Math.min(cars.length, MAX_CARS)
      paintMarks(cars)
      for (let i = 0; i < n; i++) {
        const c = cars[i]
        /* The rules stop a car's middle at the wall; the picture stops its side there, so a car in the barrier is against it and not through it. */
        place(c.d, Math.max(-SIDE_M, Math.min(SIDE_M, c.lat)), P)
        const rise = Math.atan2(heightAt(c.d + 2) - heightAt(c.d - 2), 4)
        const twirl = c.crashed && !calm ? (c.me && own ? (1 - own.crash / BASE.crashS) * Math.PI * 3 : (now / 160) % (Math.PI * 2)) : 0
        euler.set(0, -(P.heading - c.yaw + twirl), rise)
        quat.setFromEuler(euler)
        pos.set(P.x, P.y + 0.02, P.z)
        body.compose(pos, quat, size)
        bodies.setMatrixAt(i, body)
        carbons.setMatrixAt(i, body)
        details.setMatrixAt(i, body)
        numbers.setMatrixAt(i, body)
        lights.setMatrixAt(i, body)
        /* A heavy crash takes the right half of the front wing with it. */
        wings[0].setMatrixAt(i, c.damaged ? hidden : body)
        wings[1].setMatrixAt(i, body)
        color.set(c.g.color)
        bodies.setColorAt(i, color)
        wings[0].setColorAt(i, color)
        wings[1].setColorAt(i, color)
        /* Brake light, or the rain light's slow blink. */
        const blink = wet > 0.2 && Math.floor(now / 260 + i) % 2 === 0
        if (c.braking) color.setRGB(9, 0.5, 0.3)
        else if (blink) color.setRGB(3.2, 0.12, 0.08)
        else color.setRGB(0.35, 0.02, 0.02)
        lights.setColorAt(i, color)
        /* The wheels: turning with the road speed, the fronts steered. */
        spin[i] = (spin[i] + (c.v * dt) / (WHEEL_R * CAR_SCALE)) % (Math.PI * 2)
        for (let w = 0; w < 4; w++) {
          const axle = AXLES[w >> 1]
          const side = w & 1 ? -1 : 1
          wheelE.set(0, w < 2 ? -(c.steer || 0) * 0.35 : 0, -spin[i])
          wheelQ.setFromEuler(wheelE)
          local.compose(wheelP.set(axle[0], WHEEL_R, side * axle[1]), wheelQ, one)
          out.multiplyMatrices(body, local)
          wheels.setMatrixAt(i * 4 + w, out)
        }
        /* The shadow: on the road, long and away from the sun. */
        tilt.setFromAxisAngle(UP, -(P.heading - c.yaw))
        pos.set(P.x - sun.x * 1.6, P.y + 0.03, P.z - sun.z * 1.6)
        local.compose(pos, tilt, wheelP.set(7.6 * CAR_SCALE, 1, 3.4 * CAR_SCALE))
        shadows.setMatrixAt(i, local)
      }
      for (const m of [bodies, carbons, details, numbers, lights, wings[0], wings[1], shadows]) {
        m.count = n
        m.instanceMatrix.needsUpdate = true
        if (m.instanceColor) m.instanceColor.needsUpdate = true
      }
      wheels.count = n * 4
      wheels.instanceMatrix.needsUpdate = true
    },
  }
}
