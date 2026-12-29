/**
 * What happens to the picture after the scene is drawn: the scene goes into a high dynamic range
 * target (so a brake light can be many times brighter than white paint), and then
 *
 *   bloom           what really emits light (and the sun) spills into what is around it: the
 *                   bright part is taken out, shrunk step by step and spread back up
 *   light shafts    the low sun's light dragged across the picture away from the sun, blocked by
 *                   whatever stands in front of the sky: hills, stands, the gantry, tyre smoke
 *   grading         filmic tone mapping, a warm broadcast grade, a light vignette
 *
 * Hand-written for this game on three.js's render targets: no add-ons. Every pass draws one
 * triangle. Nothing is made per frame.
 */
import * as THREE from "/vendor/three/three.module.min.js"

const VERTEX = `
varying vec2 vUv;
void main() {
  vUv = uv;
  gl_Position = vec4(position.xy, 0.0, 1.0);
}`

const BRIGHT = `
uniform sampler2D tScene;
uniform float uThreshold;
varying vec2 vUv;
void main() {
  vec3 c = min(texture2D(tScene, vUv).rgb, vec3(48.0));
  float l = max(c.r, max(c.g, c.b));
  /* A soft knee: nothing below the threshold, everything well above it. */
  float keep = smoothstep(uThreshold, uThreshold * 2.0, l);
  gl_FragColor = vec4(c * keep, 1.0);
}`

const DOWN = `
uniform sampler2D tFrom;
uniform vec2 uTexel;
varying vec2 vUv;
void main() {
  vec3 c = texture2D(tFrom, vUv).rgb * 4.0;
  c += texture2D(tFrom, vUv + uTexel * vec2(-1.0, -1.0)).rgb;
  c += texture2D(tFrom, vUv + uTexel * vec2(1.0, -1.0)).rgb;
  c += texture2D(tFrom, vUv + uTexel * vec2(-1.0, 1.0)).rgb;
  c += texture2D(tFrom, vUv + uTexel * vec2(1.0, 1.0)).rgb;
  gl_FragColor = vec4(c / 8.0, 1.0);
}`

const UP = `
uniform sampler2D tFrom;
uniform vec2 uTexel;
uniform float uSpread;
varying vec2 vUv;
void main() {
  vec2 o = uTexel * uSpread;
  vec3 c = texture2D(tFrom, vUv + vec2(-o.x * 2.0, 0.0)).rgb;
  c += texture2D(tFrom, vUv + vec2(o.x * 2.0, 0.0)).rgb;
  c += texture2D(tFrom, vUv + vec2(0.0, -o.y * 2.0)).rgb;
  c += texture2D(tFrom, vUv + vec2(0.0, o.y * 2.0)).rgb;
  c += texture2D(tFrom, vUv + vec2(-o.x, o.y)).rgb * 2.0;
  c += texture2D(tFrom, vUv + vec2(o.x, o.y)).rgb * 2.0;
  c += texture2D(tFrom, vUv + vec2(-o.x, -o.y)).rgb * 2.0;
  c += texture2D(tFrom, vUv + vec2(o.x, -o.y)).rgb * 2.0;
  gl_FragColor = vec4(c / 12.0, 1.0);
}`

/* What the shafts are made from: the bright sky, and nothing where anything stands in front of it (the scene's alpha says which is which). */
const RAY_SOURCE = `
uniform sampler2D tScene;
uniform vec2 uSun;
uniform float uAspect;
varying vec2 vUv;
void main() {
  vec4 s = texture2D(tScene, vUv);
  vec2 d = (vUv - uSun) * vec2(uAspect, 1.0);
  float near = exp(-dot(d, d) * 7.0);
  /* Only the bright sky round the sun throws shafts: the rest of the sky is left alone. */
  vec3 sky = max(min(s.rgb, vec3(8.0)) - 0.6, 0.0) * (1.0 - s.a);
  gl_FragColor = vec4(sky * near, 1.0);
}`

const RAYS = `
uniform sampler2D tFrom;
uniform vec2 uSun;
varying vec2 vUv;
void main() {
  vec2 stride = (vUv - uSun) * (0.92 / float(RAY_STEPS));
  vec2 at = vUv;
  vec3 sum = vec3(0.0);
  float weight = 1.0;
  float total = 0.0;
  for (int i = 0; i < RAY_STEPS; i++) {
    sum += texture2D(tFrom, at).rgb * weight;
    total += weight;
    weight *= RAY_DECAY;
    at -= stride;
  }
  gl_FragColor = vec4(sum / total, 1.0);
}`

const FINAL = `
uniform sampler2D tScene;
uniform sampler2D tBloom;
uniform sampler2D tRays;
uniform float uBloom;
uniform float uRays;
uniform float uGrade;
uniform float uExposure;
uniform float uTime;
varying vec2 vUv;
/* The ACES filmic curve (Stephen Hill's fit): highlights roll off instead of clipping. */
vec3 rrtOdt(vec3 v) {
  vec3 a = v * (v + 0.0245786) - 0.000090537;
  vec3 b = v * (0.983729 * v + 0.4329510) + 0.238081;
  return a / b;
}
vec3 filmic(vec3 c) {
  const mat3 inM = mat3(0.59719, 0.07600, 0.02840, 0.35458, 0.90834, 0.13383, 0.04823, 0.01566, 0.83777);
  const mat3 outM = mat3(1.60475, -0.10208, -0.00327, -0.53108, 1.10813, -0.07276, -0.07367, -0.00605, 1.07602);
  return clamp(outM * rrtOdt(inM * c), 0.0, 1.0);
}
vec3 toScreen(vec3 c) { return mix(c * 12.92, 1.055 * pow(c, vec3(1.0 / 2.4)) - 0.055, step(0.0031308, c)); }
void main() {
  vec3 c = texture2D(tScene, vUv).rgb;
  c += texture2D(tBloom, vUv).rgb * uBloom;
  c += texture2D(tRays, vUv).rgb * uRays;
  c *= uExposure;
  if (uGrade > 0.5) {
    c = filmic(c * 1.05);
    /* A warm Texas evening as television shows it: gold in the highlights, a little teal in the shadows, colour a touch richer, a gentle S through the middle. */
    float l = dot(c, vec3(0.2126, 0.7152, 0.0722));
    c = mix(vec3(l), c, 1.14);
    c *= mix(vec3(0.94, 1.0, 1.07), vec3(1.07, 1.0, 0.9), smoothstep(0.08, 0.75, l));
    c = mix(c, c * c * (3.0 - 2.0 * c), 0.28);
    /* The vignette: the corners a little darker, so the eye stays on the race. */
    vec2 v = vUv - 0.5;
    c *= 1.0 - 0.34 * smoothstep(0.25, 0.95, dot(v, v) * 2.4);
  } else {
    c = clamp(c, 0.0, 1.0);
  }
  c = toScreen(clamp(c, 0.0, 1.0));
  /* A grain too fine to see, so the sky's slow gradient does not band. */
  float n = fract(sin(dot(gl_FragCoord.xy + uTime, vec2(12.9898, 78.233))) * 43758.5453);
  gl_FragColor = vec4(c + (n - 0.5) / 255.0, 1.0);
}`

const MAX_MIPS = 6

/** The passes for `renderer`. Returns what render3d.js calls: resize, the scene's target, and `finish` which puts the picture on the canvas. */
export function createPost(renderer) {
  const camera = new THREE.OrthographicCamera(-1, 1, 1, -1, 0, 1)
  /* One triangle that covers the screen. */
  const triangle = new THREE.BufferGeometry()
  triangle.setAttribute("position", new THREE.BufferAttribute(new Float32Array([-1, -1, 0, 3, -1, 0, -1, 3, 0]), 3))
  triangle.setAttribute("uv", new THREE.BufferAttribute(new Float32Array([0, 0, 2, 0, 0, 2]), 2))
  const quad = new THREE.Mesh(triangle, null)
  quad.frustumCulled = false
  const stage = new THREE.Scene()
  stage.add(quad)
  const pass = (fragmentShader, uniforms, extra = {}) => new THREE.ShaderMaterial({ vertexShader: VERTEX, fragmentShader, uniforms, depthTest: false, depthWrite: false, toneMapped: false, fog: false, ...extra })
  const texel = () => ({ value: new THREE.Vector2() })
  const sun = new THREE.Vector2(0.5, 0.5)
  const bright = pass(BRIGHT, { tScene: { value: null }, uThreshold: { value: 1.15 } })
  const down = pass(DOWN, { tFrom: { value: null }, uTexel: texel() })
  const up = pass(UP, { tFrom: { value: null }, uTexel: texel(), uSpread: { value: 1 } }, { blending: THREE.AdditiveBlending, transparent: true })
  const raySource = pass(RAY_SOURCE, { tScene: { value: null }, uSun: { value: sun }, uAspect: { value: 1 } })
  const rayPass = (steps) => pass(RAYS, { tFrom: { value: null }, uSun: { value: sun } }, { defines: { RAY_STEPS: steps, RAY_DECAY: (0.05 ** (1 / steps)).toFixed(4) } })
  const rays = { 32: rayPass(32), 12: rayPass(12) }
  const final = pass(FINAL, { tScene: { value: null }, tBloom: { value: null }, tRays: { value: null }, uBloom: { value: 0 }, uRays: { value: 0 }, uGrade: { value: 1 }, uExposure: { value: 1 }, uTime: { value: 0 } })

  const target = (w, h, extra = {}) => new THREE.WebGLRenderTarget(Math.max(1, w), Math.max(1, h), { type: THREE.HalfFloatType, format: THREE.RGBAFormat, minFilter: THREE.LinearFilter, magFilter: THREE.LinearFilter, depthBuffer: false, stencilBuffer: false, ...extra })
  let scene = null
  let rayA = null
  let rayB = null
  const mips = []
  const black = new THREE.DataTexture(new Uint8Array([0, 0, 0, 255]), 1, 1)
  black.needsUpdate = true
  const size = { w: 0, h: 0, samples: -1, mips: 0, bytes: 0 }
  let passes = 0

  const draw = (material, to) => {
    quad.material = material
    renderer.setRenderTarget(to)
    renderer.render(stage, camera)
    passes += 1
  }

  return {
    /** The target the scene is drawn into. */
    get scene() {
      return scene
    },
    get passes() {
      return passes
    },
    get bytes() {
      return size.bytes
    },
    /** Make the targets for a picture `w` by `h` with `samples` of anti-aliasing and `levels` of bloom; does nothing when nothing has changed. */
    resize(w, h, samples, levels) {
      levels = Math.min(MAX_MIPS, levels)
      if (w === size.w && h === size.h && samples === size.samples && levels === size.mips) return
      for (const t of [scene, rayA, rayB, ...mips]) t?.dispose()
      mips.length = 0
      scene = target(w, h, { depthBuffer: true, samples })
      let bytes = w * h * 8 * (samples ? samples + 1 : 1) + w * h * 4 * Math.max(1, samples)
      for (let i = 0; i < levels; i++) {
        const mw = Math.max(2, w >> (i + 1))
        const mh = Math.max(2, h >> (i + 1))
        mips.push(target(mw, mh))
        bytes += mw * mh * 8
      }
      rayA = target(w >> 2, h >> 2)
      rayB = target(w >> 2, h >> 2)
      bytes += (w >> 2) * (h >> 2) * 16
      Object.assign(size, { w, h, samples, mips: levels, bytes })
    },
    /**
     * From the drawn scene to the canvas. `bloom` and `shafts` are strengths (0 leaves the pass
     * out), `steps` how many samples a shaft is made of, `sunAt` where the sun is on the screen
     * (0 to 1 each way), `grade` whether the picture is graded.
     */
    finish({ bloom, shafts, steps, sunAt, grade, time }) {
      passes = 0
      if (bloom > 0 && mips.length) {
        bright.uniforms.tScene.value = scene.texture
        draw(bright, mips[0])
        for (let i = 1; i < mips.length; i++) {
          down.uniforms.tFrom.value = mips[i - 1].texture
          down.uniforms.uTexel.value.set(1 / mips[i - 1].width, 1 / mips[i - 1].height)
          draw(down, mips[i])
        }
        for (let i = mips.length - 1; i > 0; i--) {
          up.uniforms.tFrom.value = mips[i].texture
          up.uniforms.uTexel.value.set(1 / mips[i].width, 1 / mips[i].height)
          draw(up, mips[i - 1])
        }
      }
      if (shafts > 0) {
        sun.copy(sunAt)
        raySource.uniforms.tScene.value = scene.texture
        raySource.uniforms.uAspect.value = size.w / Math.max(1, size.h)
        draw(raySource, rayA)
        const blur = rays[steps] || rays[12]
        blur.uniforms.tFrom.value = rayA.texture
        draw(blur, rayB)
      }
      final.uniforms.tScene.value = scene.texture
      final.uniforms.tBloom.value = bloom > 0 && mips.length ? mips[0].texture : black
      final.uniforms.tRays.value = shafts > 0 ? rayB.texture : black
      final.uniforms.uBloom.value = bloom
      final.uniforms.uRays.value = shafts
      final.uniforms.uGrade.value = grade ? 1 : 0
      final.uniforms.uTime.value = time % 7
      draw(final, null)
    },
    dispose() {
      for (const t of [scene, rayA, rayB, ...mips]) t?.dispose()
      for (const m of [bright, down, up, raySource, rays[32], rays[12], final]) m.dispose()
      triangle.dispose()
      black.dispose()
    },
  }
}
