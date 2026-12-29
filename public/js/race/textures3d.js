/**
 * The materials of the place, made in code when the 3D view loads: no image is downloaded. Each
 * surface is a set of physically based maps worked out pixel by pixel from seeded noise: albedo
 * (colour), a normal map from its height, and roughness and metalness (packed as green and blue
 * of one map, with occlusion in red, as three.js reads them). Nothing of the browser here: plain
 * arrays of bytes, so a test can make them twice and count their memory.
 */
import { seeded } from "./world.js"

const clamp = (x) => (x < 0 ? 0 : x > 1 ? 1 : x)

/** Value noise that tiles over `period` lattice cells, and a few octaves of it. */
function lattice(seed, period) {
  const rand = seeded(seed)
  const cells = new Float32Array(period * period)
  for (let i = 0; i < cells.length; i++) cells[i] = rand()
  return (x, y) => {
    const xi = Math.floor(x)
    const yi = Math.floor(y)
    const fx = x - xi
    const fy = y - yi
    const u = fx * fx * (3 - 2 * fx)
    const v = fy * fy * (3 - 2 * fy)
    const x0 = ((xi % period) + period) % period
    const y0 = ((yi % period) + period) % period
    const x1 = (x0 + 1) % period
    const y1 = (y0 + 1) % period
    const a = cells[y0 * period + x0]
    const b = cells[y0 * period + x1]
    const c = cells[y1 * period + x0]
    const d = cells[y1 * period + x1]
    return a + (b - a) * u + (c - a) * v + (a - b - c + d) * u * v
  }
}
function octaves(seed, base, count) {
  const layers = []
  for (let o = 0; o < count; o++) layers.push(lattice(seed + o * 101, base << o))
  return (u, v) => {
    let sum = 0
    let amp = 0.5
    for (let o = 0; o < count; o++) {
      sum += layers[o](u * (base << o), v * (base << o)) * amp
      amp *= 0.5
    }
    return sum / (1 - 0.5 ** count)
  }
}

/**
 * One surface: `paint(u, v, out)` fills out = { r, g, b, h, rough, metal, ao, a } for the point
 * (u, v) in 0..1, and the maps are made from it. The normal map is the slope of `h`, `bump` deep.
 */
function surface(size, bump, paint, { alpha = false } = {}) {
  const n = size * size
  const albedo = new Uint8Array(n * 4)
  const normal = new Uint8Array(n * 4)
  const orm = new Uint8Array(n * 4)
  const height = new Float32Array(n)
  const out = { r: 0, g: 0, b: 0, h: 0, rough: 1, metal: 0, ao: 1, a: 1 }
  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      const i = y * size + x
      out.a = 1
      out.ao = 1
      out.metal = 0
      paint(x / size, y / size, out)
      albedo[i * 4] = clamp(out.r) * 255
      albedo[i * 4 + 1] = clamp(out.g) * 255
      albedo[i * 4 + 2] = clamp(out.b) * 255
      albedo[i * 4 + 3] = clamp(out.a) * 255
      orm[i * 4] = clamp(out.ao) * 255
      orm[i * 4 + 1] = clamp(out.rough) * 255
      orm[i * 4 + 2] = clamp(out.metal) * 255
      orm[i * 4 + 3] = 255
      height[i] = out.h
    }
  }
  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      const i = y * size + x
      const dx = (height[y * size + ((x + 1) % size)] - height[y * size + ((x + size - 1) % size)]) * bump
      const dy = (height[((y + 1) % size) * size + x] - height[((y + size - 1) % size) * size + x]) * bump
      const len = Math.hypot(dx, dy, 1)
      normal[i * 4] = (-dx / len * 0.5 + 0.5) * 255
      normal[i * 4 + 1] = (-dy / len * 0.5 + 0.5) * 255
      normal[i * 4 + 2] = (1 / len * 0.5 + 0.5) * 255
      normal[i * 4 + 3] = 255
    }
  }
  return { size, albedo, normal, orm, alpha }
}

/** A five-pointed star: true inside it, for a point (x, y) from its middle and an outer radius r. */
function inStar(x, y, r) {
  const angle = Math.atan2(x, -y)
  const d = Math.hypot(x, y)
  const wedge = Math.PI / 5
  const a = Math.abs(((angle % (2 * wedge)) + 2 * wedge) % (2 * wedge) - wedge)
  /* The edge of a star runs from a point (radius r) to a notch (radius 0.4 r) across each wedge. */
  const inner = r * 0.4
  const edge = (r * inner * Math.sin(wedge)) / (r * Math.sin(a) + inner * Math.sin(wedge - a))
  return d < edge
}

/** Every surface of the place. `seed` fixes them; the sizes are what the texture budget counts. */
export function makeSurfaces(seed = 2027) {
  const big = octaves(seed + 1, 4, 5)
  const fine = octaves(seed + 2, 32, 3)
  const grit = lattice(seed + 3, 256)
  const blotch = octaves(seed + 4, 3, 4)
  const rand = seeded(seed + 5)

  /* Asphalt: dark binder, pale aggregate showing through, patches that have worn smoother. */
  const stones = lattice(seed + 6, 128)
  const asphalt = surface(512, 1.5, (u, v, o) => {
    const stone = stones(u * 128, v * 128)
    const speck = grit(u * 256, v * 256)
    const worn = big(u, v)
    const agg = stone > 0.62 ? (stone - 0.62) * 1.6 : 0
    const base = 0.3 + worn * 0.07 + agg * 0.2 + (speck - 0.5) * 0.03
    o.r = base * 1.02
    o.g = base
    o.b = base * 1.04
    o.h = agg * 0.7 + speck * 0.3 + fine(u, v) * 0.25
    o.rough = 0.95 - agg * 0.12 - (worn > 0.55 ? (worn - 0.55) * 0.3 : 0)
  })

  /* Tyre marks and rubber: long dark streaks along the road (v), laid over the asphalt where cars brake and turn. Alpha is how much rubber. */
  const streak = octaves(seed + 7, 8, 3)
  const marks = surface(256, 0, (u, v, o) => {
    const lane = streak(u, v * 0.06)
    const fade = streak(u * 0.5 + 0.3, v * 0.4)
    const rubber = clamp((lane - 0.52) * 5) * clamp(fade * 1.6 - 0.3)
    o.r = o.g = o.b = 0.03
    o.a = rubber * 0.85
    o.rough = 0.6
    o.h = 0
  }, { alpha: true })

  /* Painted run-off: a blue field with white stars beside the track, then red and white bands. */
  const paintNoise = octaves(seed + 8, 16, 3)
  const runoff = surface(512, 1.2, (u, v, o) => {
    const wear = paintNoise(u, v)
    const chip = grit(u * 256, v * 256) > 0.93 - wear * 0.1 ? 0.55 : 1
    let r, g, b
    if (v < 0.4) {
      /* Two rows of stars, staggered. */
      const row = v < 0.2 ? 0 : 1
      const cu = ((u * 8 + row * 0.5) % 1) - 0.5
      const cv = (v - (row ? 0.3 : 0.1)) / 0.2 * 0.5
      const star = inStar(cu, cv * 2, 0.34)
      r = star ? 0.93 : 0.05
      g = star ? 0.93 : 0.14
      b = star ? 0.93 : 0.42
    } else {
      const band = Math.floor((v - 0.4) / 0.15) % 2 === 0
      r = band ? 0.75 : 0.93
      g = band ? 0.06 : 0.93
      b = band ? 0.07 : 0.93
    }
    o.r = r * chip * (0.85 + wear * 0.2)
    o.g = g * chip * (0.85 + wear * 0.2)
    o.b = b * chip * (0.85 + wear * 0.2)
    o.h = wear * 0.4 + (chip < 1 ? -0.3 : 0)
    o.rough = chip < 1 ? 0.9 : 0.42 + wear * 0.2
  })

  /* Kerb paint: ridged across its width, glossy where it is fresh. */
  const kerb = surface(128, 2.4, (u, v, o) => {
    const ridge = Math.abs(((v * 8) % 1) - 0.5) * 2
    const wear = paintNoise(u * 2, v * 2)
    const shade = 0.82 + wear * 0.2
    o.r = o.g = o.b = shade
    o.h = ridge * 0.8 + wear * 0.2
    o.rough = 0.38 + wear * 0.3
  })

  /* Concrete: pale, mottled, stained from the top, with a seam. */
  const concrete = surface(256, 1.6, (u, v, o) => {
    const mottle = blotch(u, v)
    const pore = grit(u * 256, v * 256)
    const stain = clamp(1 - v * 1.6) * blotch(u * 3, 0.2) * 0.25
    const seam = Math.abs(u - 0.5) < 0.012 ? 0.6 : 1
    const base = (0.56 + mottle * 0.18 - stain + (pore - 0.5) * 0.06) * seam
    o.r = base * 1.03
    o.g = base
    o.b = base * 0.94
    o.h = mottle * 0.5 + pore * 0.4 - (seam < 1 ? 1 : 0)
    o.rough = 0.86 + (pore - 0.5) * 0.1
    o.ao = seam
  })

  /* Dry Texas grass: straw and olive in patches, bare earth showing. */
  const tuft = octaves(seed + 9, 24, 3)
  const grass = surface(256, 2, (u, v, o) => {
    const patch = blotch(u, v)
    const blade = tuft(u, v)
    const earth = patch < 0.36 ? (0.36 - patch) * 2.4 : 0
    const dry = clamp(patch * 1.5 - 0.2)
    o.r = (0.4 + dry * 0.24 + blade * 0.08) * (1 - earth) + 0.46 * earth
    o.g = (0.4 + dry * 0.12 + blade * 0.1) * (1 - earth) + 0.36 * earth
    o.b = (0.15 + dry * 0.06) * (1 - earth) + 0.24 * earth
    o.h = blade * 0.8 + patch * 0.3
    o.rough = 0.95
  })

  /* Carbon fibre: a two-by-two twill, each tow catching the light its own way. */
  const carbon = surface(128, 1.1, (u, v, o) => {
    const x = Math.floor(u * 16)
    const y = Math.floor(v * 16)
    const over = ((x + y) >> 1) % 2 === 0
    const fu = (u * 16) % 1
    const fv = (v * 16) % 1
    const bulge = over ? Math.sin(fu * Math.PI) : Math.sin(fv * Math.PI)
    const shade = 0.05 + bulge * (over ? 0.035 : 0.02)
    o.r = o.g = shade
    o.b = shade * 1.08
    o.h = bulge
    o.rough = 0.32 + (1 - bulge) * 0.2
    o.metal = 0.3
  })

  /* Paint under a clear coat: metallic flake, each flake tilted a little. */
  const flake = surface(128, 1.4, (u, v, o) => {
    const f = grit(u * 128 * 2, v * 128 * 2)
    o.r = o.g = o.b = 0.9 + f * 0.1
    o.h = f
    o.rough = 0.38 + f * 0.12
    o.metal = 0.55 + f * 0.25
  })

  /* Rubber: matt black, with the tread's grooves round the tyre. */
  const rubber = surface(64, 2, (u, v, o) => {
    const groove = Math.abs(((u * 4) % 1) - 0.5) < 0.06 ? 0 : 1
    const scuff = rand() * 0.03
    o.r = o.g = o.b = 0.035 + scuff + (1 - groove) * -0.02
    o.h = groove
    o.rough = 0.88
  })

  /* Catch fencing: wire mesh on a diagonal, see-through between the wires. */
  const fence = surface(128, 0, (u, v, o) => {
    const a = Math.abs((((u + v) * 16) % 1) - 0.5)
    const b = Math.abs((((u - v) * 16 + 16) % 1) - 0.5)
    const wire = a > 0.42 || b > 0.42
    const post = u < 0.03 || u > 0.97 || v < 0.03
    o.r = o.g = o.b = post ? 0.5 : 0.62
    o.a = wire || post ? 1 : 0
    o.rough = 0.5
    o.metal = 0.9
    o.h = 0
  }, { alpha: true })

  /* Where the track is still damp: puddles and drying patches, as one channel (1 is standing water). */
  const pool = octaves(seed + 10, 3, 5)
  const damp = surface(256, 0, (u, v, o) => {
    const w = pool(u, v)
    const wet = clamp((w - 0.54) * 7)
    o.r = o.g = o.b = wet
    o.rough = 1
    o.h = 0
  })

  return { asphalt, marks, runoff, kerb, concrete, grass, carbon, flake, rubber, fence, damp }
}

/** The memory the surfaces take on the graphics card, in bytes: three maps each (damp and marks have one), with their mipmaps. */
export function surfaceBytes(surfaces) {
  let bytes = 0
  for (const [name, s] of Object.entries(surfaces)) bytes += s.size * s.size * 4 * (name === "damp" || name === "marks" ? 1 : 3) * (4 / 3)
  return Math.round(bytes)
}
