/**
 * The 3D race view, drawn for real in a headless Chrome with software WebGL and read back from the
 * screen: the renderer by itself (a non-blank frame, each of the six techniques switched off and
 * on, the budgets of every level), the driver's page (practice and the race in 3D, the one-tap
 * switch to the flat view, a graphics context that is lost and comes back and is lost again) and
 * the projector's (the flyover, the caption, the timing tower and the map, the same losses), each
 * race carried on to its classification whatever became of the picture. Then a Chrome with no
 * WebGL at all: the flat view, and nothing of the 3D view downloaded.
 *
 * Software rendering is slow (a frame can take a second), so these tests draw few frames in small
 * windows and never wait on a frame rate. On a machine whose Chrome cannot make a WebGL2 context
 * even in software, the 3D assertions are skipped with a notice and the rest still run.
 */
import { test, before, after } from "node:test"
import assert from "node:assert/strict"
import { createServer } from "node:http"
import { mkdtemp, rm } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { createApp, DEFAULT_PINS } from "../server.mjs"
import { BUDGET, TECHNIQUES, QUALITY } from "../public/js/race/quality.js"
import { LIMITS } from "../public/js/race/world.js"
import { findChrome, launchChrome, PATIENCE } from "./helpers/chrome.js"

const skip = findChrome() ? false : "Chrome is not installed (set PODIUM_CHROME)"
const NO_WEBGL2_WORDS = "This browser cannot draw the 3D view (it has no WebGL2), so it shows the flat view. Try Chrome or Safari, with hardware acceleration on."
const NO_WEBGL = "this machine's Chrome has no WebGL2, even in software: the 3D view's drawing was NOT tested here (the flat view and the fallback were)"
/** Chrome's own software renderer: the same picture on any machine, with or without a graphics card. */
const SOFTWARE_GL = ["--use-gl=angle", "--use-angle=swiftshader", "--enable-unsafe-swiftshader", "--ignore-gpu-blocklist"]
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms))
const LONG = 20_000

let server
let base
let dir
let app
let chrome
let webgl = false

const post = async (path, body, pin) => (await fetch(base + path, { method: "POST", headers: { "content-type": "application/json", ...(pin ? { "x-pin": pin } : {}) }, body: JSON.stringify(body || {}) })).json()
const stateNow = () => app.getState()
/** A new game on the same server: every test starts from nothing. */
async function newGame(names) {
  await post("/api/host/reset", {}, DEFAULT_PINS.host)
  const ids = []
  for (const name of names) ids.push((await post("/api/teams", { name })).team.id)
  return ids
}
/** Move the race's clock: to `seconds` before the lights go out, or (`by`) that many seconds on. */
function clock({ lightsIn, by }) {
  const race = stateNow().race
  if (lightsIn !== undefined) race.startsAt = Date.now() + lightsIn * 1000
  else race.startsAt -= by * 1000
  stateNow().version += 1
}
/** The page's picture (picture.js). */
const PICTURE = { driver: "window.podiumPicture", projector: "window.podiumPicture" }
const picture = (page, view) => page.evaluate(`(() => { const p = ${PICTURE[view]}; if (!p) return null; const s = p.renderer?.stats; return { state: p.state, level: p.level, choice: p.choice, why: p.why, available: p.available, stats: s ? { ...s } : null } })()`)
/** Draw the frame again and read it back: how much of it is lit, its average colour, and how far apart its brightest and darkest parts are. */
const probe = (page, view) => page.evaluate(`(() => { const g = ${PICTURE[view]}.renderer.probe(16, 9); return { lit: g.lit, mean: g.mean, spread: Math.max(...g.grid) - Math.min(...g.grid), width: g.width, height: g.height } })()`)
const ready = (page, view, label) => page.waitFor(`${PICTURE[view]}?.state === "ready" && ${PICTURE[view]}.renderer.stats.frames > 0`, LONG, label)
/** The caption that names the car in shot: nothing while it is hidden. */
const CAPTION = `(document.getElementById("shotCaption")?.classList.contains("hidden") === false ? document.getElementById("shotCaption").textContent : "")`
const choose = (page, choice) => page.evaluate(`(() => { const menu = document.getElementById("pictureChoice"); menu.value = ${JSON.stringify(choice)}; menu.dispatchEvent(new Event("change")); return true })()`)

function assertPicture(seen, label) {
  assert.ok(seen.lit > 0.85, `${label}: the frame is drawn, not black (${(seen.lit * 100).toFixed(0)}% lit)`)
  assert.ok(seen.spread > 25, `${label}: and it is a picture, not one flat colour (brightness differs by ${seen.spread.toFixed(0)} across it)`)
  assert.ok(seen.mean.every((c) => c > 20 && c < 235), `${label}: neither burnt out nor murk (average colour ${seen.mean.map(Math.round)})`)
}
function assertBudget(stats, level, label) {
  const budget = BUDGET[level]
  assert.ok(stats.calls > 10 && stats.calls <= budget.calls, `${label}: ${stats.calls} draw calls of at most ${budget.calls} on ${level}`)
  assert.ok(stats.triangles > 10_000 && stats.triangles <= budget.triangles, `${label}: ${stats.triangles} triangles of at most ${budget.triangles}`)
  assert.ok(stats.passes >= 1 && stats.passes <= budget.passes, `${label}: ${stats.passes} passes of at most ${budget.passes}`)
  assert.ok(stats.textureBytes / 1024 / 1024 <= budget.textureMB, `${label}: ${(stats.textureBytes / 1024 / 1024).toFixed(0)} MB of textures and targets of at most ${budget.textureMB}`)
}

before(async () => {
  if (skip) return
  dir = await mkdtemp(join(tmpdir(), "podium-picture-"))
  app = createApp({ dataDir: dir, env: {} })
  server = createServer(app.handle)
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve))
  base = `http://127.0.0.1:${server.address().port}`
  chrome = await launchChrome({ width: 800, height: 450, gpu: true, flags: SOFTWARE_GL })
  const page = await chrome.page({ width: 200, height: 120 })
  await page.goto(`${base}/instructions.html`)
  webgl = await page.evaluate(`(() => { try { return Boolean(document.createElement("canvas").getContext("webgl2")) } catch { return false } })()`)
  await page.close()
  if (!webgl) console.warn(`[podium] ${NO_WEBGL}`)
})

after(async () => {
  if (skip) return
  await chrome?.close()
  server.closeAllConnections()
  await new Promise((resolve) => server.close(resolve))
  await rm(dir, { recursive: true, force: true })
})

/** In the page: a field of ten on the grid, brake lights on, a second before the lights go out, seen from behind the grid with the low sun ahead. */
const BENCH = `(async () => {
  document.body.innerHTML = '<div id="bench" style="position:fixed;inset:0;background:#000"></div>'
  const style = document.createElement("style")
  style.textContent = "canvas.world3d{position:absolute;inset:0;width:100%;height:100%}"
  document.head.append(style)
  const mod = await import("/js/race/render3d.js")
  const world = await import("/js/race/world.js")
  mod.prepare()
  const at = (d, lat, up) => { const p = world.place(d, lat, {}); return [p.x, p.y + up, p.z] }
  const colors = ["#e11d48", "#2563eb", "#16a34a", "#f59e0b", "#7c3aed", "#0891b2", "#6b7280", "#737373", "#52525b", "#57534e"]
  const cars = colors.map((color, i) => ({ id: "t" + i, g: { id: "t" + i, color, npc: i >= 6, name: "Team " + i, slot: i + 1 }, me: false, mark: String(i + 1), d: -4 - 8 * i, lat: i % 2 ? 2.4 : -2.4, v: 0, f: null, mode: "driver", crashed: false, yaw: 0, steer: 0, braking: true, damaged: false }))
  const scene = { now: 1000, frameS: 0.016, t: -0.5, cars, focus: null, own: null, cue: null, spot: "", fx: null, calm: false, touch: false }
  const lost = []
  const renderer = mod.create(document.getElementById("bench"), { view: "projector", level: "high", lost: (again) => lost.push(again ? "again" : "lost"), restored: () => lost.push("restored") })
  renderer.look({ eye: at(-30, 1.5, 2.4), aim: at(10, 0, 5.5), fov: 44 })
  renderer.draw(scene)
  window.bench = { mod, renderer, scene, lost }
  return { kind: mod.kind, techniques: mod.TECHNIQUES, stats: { ...renderer.stats } }
})()`
const DIFF = `const diff = (a, b) => { let sum = 0, max = 0; for (let i = 0; i < a.length; i++) { const d = Math.abs(a[i] - b[i]); sum += d; if (d > max) max = d } return { mean: sum / a.length, max } }`

test("the 3D renderer draws a lit picture; each of the six techniques, switched off, changes it and, switched on again, restores it; every level stays inside its budget", { skip }, async (t) => {
  if (!webgl) return t.skip(NO_WEBGL)
  const page = await chrome.page({ width: 400, height: 225 })
  try {
    await page.goto(`${base}/instructions.html`)
    const made = await page.evaluate(BENCH)
    assert.equal(made.kind, "world3d")
    assert.deepEqual(made.techniques, TECHNIQUES)
    assert.deepEqual([made.stats.width, made.stats.height], [400, 225], "the canvas fills its place")

    const seen = await page.evaluate(`(() => { const g = bench.renderer.probe(16, 9); return { lit: g.lit, mean: g.mean, spread: Math.max(...g.grid) - Math.min(...g.grid), again: bench.renderer.probe(16, 9).grid.every((v, i) => Math.abs(v - g.grid[i]) < 0.5) } })()`)
    assertPicture(seen, "high")
    assert.ok(seen.again, "the same scene drawn twice is the same picture: what differs below is the technique")

    /* Each technique off, then on: how far the picture moves (brightness, on a 16 by 9 grid, out of 255). */
    const moved = await page.evaluate(`(() => {
      ${DIFF}
      const r = bench.renderer
      const whole = r.probe(16, 9).grid
      const out = {}
      for (const name of bench.mod.TECHNIQUES) {
        r.set(name, false)
        const off = diff(whole, r.probe(16, 9).grid)
        const stats = { calls: r.stats.calls, passes: r.stats.passes }
        r.set(name, true)
        out[name] = { off, back: diff(whole, r.probe(16, 9).grid), stats }
      }
      out.whole = { calls: r.stats.calls, passes: r.stats.passes }
      return out
    })()`)
    for (const name of TECHNIQUES) {
      const { off, back } = moved[name]
      assert.ok(off.mean > 1 && off.max > 12, `${name} off changes the picture (by ${off.mean.toFixed(1)} on average, ${off.max.toFixed(0)} at most)`)
      assert.ok(back.mean < 0.3 && back.max < 6, `${name} on again restores it (${back.mean.toFixed(2)} on average, ${back.max.toFixed(1)} at most)`)
    }
    assert.ok(moved.instancing.stats.calls < moved.whole.calls - 8, `without instancing the crowd, trees, barriers and the rest are not drawn (${moved.instancing.stats.calls} draw calls, not ${moved.whole.calls})`)
    assert.equal(moved.reflections.stats.passes, moved.whole.passes - 1, "the planar reflection is one pass: the mirrored scene")
    assert.ok(moved.bloom.stats.passes <= moved.whole.passes - 6, `bloom is the bright pass and its chain down and up (${moved.whole.passes - moved.bloom.stats.passes} passes)`)
    assert.ok(moved.shafts.stats.passes < moved.whole.passes, "the light shafts are passes of their own")
    assert.match(await page.evaluate(`(() => { try { bench.renderer.set("raytracing", true); return "" } catch (err) { return String(err.message) } })()`), /No technique is called raytracing/)

    /* Every level, in the same frame: inside its budget, and lighter than the one above. */
    const levels = await page.evaluate(`(() => {
      const r = bench.renderer
      const out = {}
      for (const [level, scale] of [["high", 1], ["medium", 1], ["low", 0.85]]) {
        r.apply(level, scale)
        const g = r.probe(16, 9)
        out[level] = { stats: { ...r.stats }, lit: g.lit, mean: g.mean, spread: Math.max(...g.grid) - Math.min(...g.grid) }
      }
      return out
    })()`)
    for (const level of ["high", "medium", "low"]) {
      assertPicture(levels[level], level)
      assertBudget(levels[level].stats, level, level)
    }
    assert.ok(levels.high.stats.instances <= Object.values(LIMITS).reduce((a, b) => a + b, 0) + LIMITS.stands, `${levels.high.stats.instances} instances, inside the generators' limits`)
    assert.ok(levels.high.stats.instances > 8000 && levels.high.stats.calls < 200, `thousands of things in ${levels.high.stats.calls} draw calls: that is the instancing`)
    assert.ok(levels.medium.stats.triangles < levels.high.stats.triangles && levels.low.stats.triangles < levels.medium.stats.triangles, "each level draws less than the one above")
    assert.equal(levels.low.stats.passes, 1, "low is one pass: no mirror, no shadow map, no post-processing")
    assert.ok(levels.low.stats.width < 400 && levels.medium.stats.width === 400, "and a lower resolution")
    assert.equal(QUALITY.low.scales[0], 0.85)

    /* The graphics context goes and comes back: nothing is drawn while it is gone (the page shows the flat view), and the picture is whole again after. */
    const loss = await page.evaluate(`(async () => {
      const r = bench.renderer
      const wait = async (test) => { for (let i = 0; i < 400 && !test(); i++) await new Promise((resolve) => setTimeout(resolve, 25)) }
      r.apply("low", 1)
      r.draw(bench.scene)
      r.lose()
      await wait(() => bench.lost.length === 1)
      const while_ = r.draw(bench.scene)
      r.restore()
      await wait(() => bench.lost.length === 2)
      const drew = r.draw(bench.scene)
      const g = r.probe(16, 9)
      r.lose()
      await wait(() => bench.lost.length === 3)
      return { events: bench.lost, while_, drew, lit: g.lit, mean: g.mean, spread: Math.max(...g.grid) - Math.min(...g.grid), after: r.draw(bench.scene) }
    })()`)
    assert.deepEqual(loss.events, ["lost", "restored", "again"], "the page is told: lost, back, and lost a second time")
    assert.equal(loss.while_, false, "a lost context draws nothing, and says so")
    assert.equal(loss.drew, true)
    assertPicture(loss, "after the context came back")
    assert.equal(loss.after, false)
    assert.deepEqual(page.errors, [], "no JavaScript errors")
  } finally {
    await page.close()
  }
})

test("the driver's page in 3D: practice and the race from behind the car, one tap to the flat view and back, a lost graphics context never stops the car, and the race is classified", { skip }, async (t) => {
  if (!webgl) return t.skip(NO_WEBGL)
  const [teamId] = await newGame(["Apex", "Comet"])
  const page = await chrome.page({ width: 800, height: 560, touch: true, window: true, device: true })
  const car = () => page.evaluate(`(() => { const d = document.getElementById("driveView").dataset; return { dist: Number(d.dist), speed: Number(d.speed) } })()`)
  const rolling = async (further, label) => {
    const from = (await car()).dist
    await page.waitFor(`Number(document.getElementById("driveView").dataset.dist) > ${from + further}`, LONG, label)
  }
  try {
    await page.goto(`${base}/instructions.html`)
    await page.evaluate(`localStorage.setItem("podium-picture", "low")`)
    await page.goto(`${base}/drive.html?team=${teamId}&take=1`)
    await page.waitFor(`document.getElementById("practise")`, 8000, "the waiting screen, with Practise on it")
    /* The view is made ready behind the waiting screen, so that practice opens straight into it. */
    await ready(page, "driver", "the 3D view ready behind the waiting screen")
    assert.equal(await page.evaluate(`document.getElementById("pictureChoice").value`), "low", "the menu shows the level chosen on this device")

    /* Practice: the same enhanced picture as the race. */
    await page.click("#practise")
    await page.waitFor(`document.getElementById("driveView").classList.contains("three") && ${PICTURE.driver}.renderer.stats.shot === "chase"`, LONG, "practice in the 3D view")
    const practice = await picture(page, "driver")
    assert.deepEqual([practice.state, practice.level, practice.stats.shot, practice.stats.subject], ["ready", "low", "chase", teamId], "the chase camera, behind the team's own car")
    assertPicture(await probe(page, "driver"), "practice")
    assertBudget(practice.stats, "low", "practice")
    assert.equal(await page.evaluate(`document.querySelectorAll("#driveView canvas.world3d").length`), 1)
    assert.match(await page.evaluate(`document.getElementById("driveNote").textContent`), /Practice: GO, BRAKE and steer/)
    const go = await page.evaluate(`(() => { const r = document.getElementById("padGo").getBoundingClientRect(); return { x: r.x + r.width / 2, y: r.y + r.height / 2, top: r.top } })()`)
    await page.touch("touchStart", [{ x: go.x, y: go.y, id: 1 }])
    await rolling(12, "the car pulling away in practice, in 3D")
    await page.touch("touchEnd", [])

    /* One tap: the flat view, remembered on this device; one more: 3D again. */
    assert.equal(await page.evaluate(`document.getElementById("viewSwitch").textContent`), "2D view")
    await page.click("#viewSwitch")
    await page.waitFor(`${PICTURE.driver}.state === "flat" && !document.getElementById("driveView").classList.contains("three")`, 8000, "the flat view")
    assert.deepEqual(await page.evaluate(`[document.getElementById("viewSwitch").textContent, localStorage.getItem("podium-picture"), document.getElementById("pictureChoice").value, document.querySelectorAll("#driveView canvas.world3d").length]`), ["3D view", "2d", "2d", 0])
    await page.click("#viewSwitch")
    await ready(page, "driver", "3D again")
    assert.deepEqual(await page.evaluate(`[document.getElementById("viewSwitch").textContent, localStorage.getItem("podium-picture")]`), ["2D view", "low"])

    /* The race takes over from practice, in the same view. */
    await post("/api/host/race", {}, DEFAULT_PINS.host)
    clock({ lightsIn: 2 })
    await page.waitFor(`document.getElementById("hudLap")?.textContent === "Lap 1/3" && document.body.classList.contains("driving") && document.getElementById("driveExit").classList.contains("hidden")`, LONG, "the race on the driver's page")
    await page.touch("touchStart", [{ x: go.x, y: go.y, id: 1 }])
    await page.waitFor(`Number(document.getElementById("driveView").dataset.dist) > 25 && ${PICTURE.driver}.state === "ready"`, LONG, "away from the grid, in 3D")
    const racing = await picture(page, "driver")
    assert.deepEqual([racing.stats.shot, racing.stats.subject], ["chase", teamId])
    assertPicture(await probe(page, "driver"), "the race")
    assertBudget(racing.stats, "low", "the race")

    /* The graphics context is lost: the flat view at once, and the car drives on. */
    await page.evaluate(`${PICTURE.driver}.renderer.lose()`)
    await page.waitFor(`${PICTURE.driver}.state === "lost" && !document.getElementById("driveView").classList.contains("three")`, 8000, "the flat view while the context is gone")
    await rolling(20, "the car driving on in the flat view")
    /* It comes back: 3D again, with a whole picture. */
    await page.evaluate(`${PICTURE.driver}.renderer.restore()`)
    await ready(page, "driver", "3D again once the context is back")
    await page.waitFor(`document.getElementById("driveView").classList.contains("three")`, 8000, "the 3D view on screen again")
    assertPicture(await probe(page, "driver"), "after the context came back")
    /* And is lost a second time: the flat view for the rest of the race. */
    await page.evaluate(`${PICTURE.driver}.renderer.lose()`)
    await page.waitFor(`${PICTURE.driver}.state === "flat" && ${PICTURE.driver}.renderer === null`, 8000, "the flat view for good")
    const flat = await picture(page, "driver")
    assert.deepEqual([flat.level, flat.stats], ["2d", null])
    assert.match(flat.why, /lost twice/)
    await rolling(20, "the car still driving")
    await page.touch("touchEnd", [])

    /* On to the flag. */
    clock({ by: 150 })
    await page.waitFor(`document.getElementById("resultPos")`, 60_000, "the result on the driver's page")
    const rows = stateNow().race.result.classification
    assert.equal(rows.length, 12, "every car is classified")
    assert.ok(rows.find((r) => r.id === teamId), "the team's car among them")
    assert.deepEqual(page.errors, [], "no JavaScript errors")
  } finally {
    await page.close()
  }
})

test("the projector in 3D: the flyover, the cars from the broadcast's cameras with a caption, the timing tower and the map always there; a lost context and the flat view by hand never stop the race", { skip }, async (t) => {
  if (!webgl) return t.skip(NO_WEBGL)
  const teams = await newGame(["Apex", "Comet", "Cactus"])
  const page = await chrome.page({ width: 800, height: 450, window: true, device: true })
  const shown = () => page.evaluate(`(() => { const panel = document.getElementById("trackPanel"); const map = panel?.querySelector("svg.cota")?.getBoundingClientRect(); const canvas = panel?.querySelector("canvas.world3d")?.getBoundingClientRect(); return { three: Boolean(panel?.classList.contains("three")), map: map ? [Math.round(map.width), Math.round(map.height)] : null, canvas: canvas ? [Math.round(canvas.width), Math.round(canvas.height)] : null, panel: panel ? Math.round(panel.getBoundingClientRect().width) : 0, rows: document.querySelectorAll("#timingTower [data-team]").length, caption: ${CAPTION}, lap: document.getElementById("raceLap")?.textContent || "" } })()`)
  try {
    await page.goto(`${base}/instructions.html`)
    await page.evaluate(`localStorage.setItem("podium-picture", "low")`)
    await page.goto(`${base}/race.html`)
    await page.waitFor(`document.getElementById("raceLobby")`, 8000, "the lobby")
    /* Ready before the race: the view is made behind the lobby. */
    await ready(page, "projector", "the 3D view ready behind the lobby")

    await post("/api/host/race", {}, DEFAULT_PINS.host)
    await page.waitFor(`document.getElementById("trackPanel")?.classList.contains("three") && ${PICTURE.projector}.renderer.stats.shot === "flyover" && document.querySelectorAll("#timingTower [data-team]").length === 12`, LONG, "the flyover, with the timing tower")
    const fly = await shown()
    assert.ok(fly.canvas[0] > 300 && fly.canvas[1] > 150, `the 3D view fills the stage (${fly.canvas})`)
    assert.ok(fly.map && fly.map[0] > 60 && fly.map[0] < fly.panel / 2.5, `with the map of the circuit small in its corner (${fly.map} in a panel ${fly.panel} wide)`)
    assert.equal(fly.rows, 12, "and the timing tower beside it: every car")
    assert.equal(fly.caption, "", "no caption over the circuit")
    assertPicture(await probe(page, "projector"), "the flyover")
    assertBudget((await picture(page, "projector")).stats, "low", "the flyover")

    /* The lights, and the race: a car in shot, named. */
    clock({ lightsIn: 1.5 })
    await page.waitFor(`["trackside", "chase", "overview"].includes(${PICTURE.projector}.renderer?.stats.shot) && ${CAPTION} !== ""`, LONG, "a car in shot, with a caption")
    const live = await page.evaluate(`(() => { const s = ${PICTURE.projector}.renderer.stats; return { shot: s.shot, subject: s.subject, caption: ${CAPTION}, name: document.querySelector('#timingTower [data-team="' + s.subject + '"]')?.textContent || "" } })()`)
    assert.ok([...teams, ...Array.from({ length: 9 }, (_, i) => `n${i + 1}`)].includes(live.subject), `the shot is of a car in the race (${live.subject})`)
    assert.ok(live.caption.length > 2 && live.name.includes(live.caption.replace(/\s*P\d+( · computer car)?$/, "")), `the caption names it ("${live.caption}" for "${live.name}")`)
    assertPicture(await probe(page, "projector"), "the race")
    assertBudget((await picture(page, "projector")).stats, "low", "the race")
    assert.equal((await shown()).rows, 12)

    /* The context is lost: the full-size map at once; back: 3D; the flat view chosen by hand, and 3D again. */
    await page.evaluate(`${PICTURE.projector}.renderer.lose()`)
    await page.waitFor(`${PICTURE.projector}.state === "lost" && !document.getElementById("trackPanel").classList.contains("three") && ${CAPTION} === ""`, 8000, "the flat map while the context is gone")
    const lost = await shown()
    assert.ok(lost.map[0] > lost.panel / 2, `the map is the view again (${lost.map} in a panel ${lost.panel} wide)`)
    assert.equal(lost.caption, "")
    await page.evaluate(`${PICTURE.projector}.renderer.restore()`)
    await page.waitFor(`${PICTURE.projector}.state === "ready" && document.getElementById("trackPanel").classList.contains("three")`, LONG, "3D again once the context is back")
    assertPicture(await probe(page, "projector"), "after the context came back")
    await choose(page, "2d")
    await page.waitFor(`${PICTURE.projector}.state === "flat" && !document.getElementById("trackPanel").classList.contains("three")`, 8000, "the flat view, chosen by the host")
    assert.equal(await page.evaluate(`localStorage.getItem("podium-picture")`), "2d", "remembered on this device")
    assert.ok((await shown()).map[0] > lost.panel / 2)
    await choose(page, "low")
    await page.waitFor(`${PICTURE.projector}.state === "ready" && document.getElementById("trackPanel").classList.contains("three")`, LONG, "3D again, chosen by the host")

    /* On to the flag. */
    clock({ by: 150 })
    await page.waitFor(`document.getElementById("podium")`, 60_000, "the podium on the projector")
    assert.equal(stateNow().race.result.classification.length, 12, "every car is classified")
    assert.equal(await page.evaluate(`document.querySelectorAll("#classification tbody tr").length`), 12)
    assert.deepEqual(page.errors, [], "no JavaScript errors")
  } finally {
    await page.close()
  }
})

test("a browser with no WebGL: the flat view on both pages, the menu says why, nothing of the 3D view is downloaded, and the race runs to its classification", { skip }, async () => {
  const [teamId] = await newGame(["Apex", "Comet"])
  const plain = await launchChrome({ width: 800, height: 450 })
  try {
    const projector = await plain.page({ width: 800, height: 450, window: true, device: true })
    const driver = await plain.page({ width: 800, height: 560, touch: true, window: true, device: true })
    await projector.goto(`${base}/race.html`)
    await projector.waitFor(`document.getElementById("raceLobby")`, 8000, "the lobby")
    await driver.goto(`${base}/drive.html?team=${teamId}&take=1`)
    await driver.waitFor(`document.getElementById("practise")`, 8000, "the waiting screen")
    for (const [page, view] of [[driver, "driver"], [projector, "projector"]]) {
      await page.waitFor(`${PICTURE[view]}?.state === "flat" && ${PICTURE[view]}.why !== ""`, 8000, `the flat view on the ${view}'s page`)
      const seen = await picture(page, view)
      assert.deepEqual([seen.available, seen.level, seen.stats], [false, "2d", null], `${view}: no WebGL2, so the flat view`)
      assert.match(seen.why, /no WebGL2/)
      assert.deepEqual(await page.evaluate(`(() => { const menu = document.getElementById("pictureChoice"); return [menu.value, menu.disabled, menu.title] })()`), ["2d", true, NO_WEBGL2_WORDS], `${view}: the menu shows it and says why`)
      const fetched = await page.evaluate(`performance.getEntriesByType("resource").map((r) => new URL(r.name).pathname)`)
      for (const url of fetched) assert.ok(!/vendor|render3d|scene3d|car3d|post3d|textures3d|world\.js/.test(url), `${view}: ${url} is not downloaded`)
    }
    await driver.click("#practise")
    await driver.waitFor(`document.body.classList.contains("driving") && Number.isFinite(Number(document.getElementById("driveView").dataset.dist))`, 8000, "practice in the flat view")
    /* A flat picture is never left unexplained: the button says 3D is off, and a tap says why, on the screen. */
    const NOTE = `document.querySelector("#driveView .picture-note")`
    assert.deepEqual(await driver.evaluate(`(() => { const b = document.getElementById("viewSwitch"); const r = b.getBoundingClientRect(); return [b.textContent, r.width > 40 && r.height > 20] })()`), ["3D is off: why?", true], "the button is there and says so")
    await driver.evaluate(`(${NOTE}.classList.add("hidden"), ${NOTE}.textContent = "")`)
    await driver.click("#viewSwitch")
    assert.deepEqual(await driver.evaluate(`[${NOTE}.classList.contains("hidden"), ${NOTE}.textContent]`), [false, NO_WEBGL2_WORDS], "a tap gives the reason in words")
    await post("/api/host/race", {}, DEFAULT_PINS.host)
    clock({ lightsIn: 1 })
    await projector.waitFor(`document.querySelectorAll("#timingTower [data-team]").length === 12 && !document.getElementById("trackPanel").classList.contains("three")`, LONG, "the race on the flat map")
    clock({ by: 150 })
    await projector.waitFor(`document.getElementById("podium")`, 60_000, "the podium on the projector")
    await driver.waitFor(`document.getElementById("resultPos")`, 60_000, "the result on the driver's page")
    assert.equal(stateNow().race.result.classification.length, 12)
    assert.deepEqual(projector.errors, [], "no JavaScript errors on the projector")
    assert.deepEqual(driver.errors, [], "no JavaScript errors on the driver's page")
  } finally {
    await plain.close()
  }
})
