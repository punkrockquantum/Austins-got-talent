/**
 * The board a team chooses on: the live scene, a gauge per target with its green target zone, a
 * bar per cap with its cap line, FIA chips, how many choices are locked, and three dials. SVG and
 * CSS only.
 *
 * Before the third choice locks it shows the table's outlook (model.js): for every target and cap,
 * the band that is still possible given the locked choices alone. The band narrows with each lock
 * and is a single value after the third, when the verdict takes over. Nothing on it is worked out
 * from the standard setup, so nothing says which setting that is: no starting mark, no score and
 * no seconds until the verdict. A dial shows each setting's name, what it is and its figures, in
 * this team's own order (model.js, optionOrder), and nothing else.
 *
 * createBoard() builds the DOM once and update() moves bands and bars in place, so every lock
 * animates instead of re-rendering.
 */
import * as C from "./catalog.js"
import { outlook, optionOrder } from "./model.js"
import { createScene, sceneThumb } from "./scene.js"
import { el, WORDS } from "./ui.js"

const SVG_NS = "http://www.w3.org/2000/svg"
const svg = (tag, attrs = {}) => {
  const node = document.createElementNS(SVG_NS, tag)
  for (const [k, v] of Object.entries(attrs)) node.setAttribute(k, v)
  return node
}
const clamp = (v, lo = 0, hi = 1) => Math.max(lo, Math.min(hi, v))
const money = (v) => (Math.abs(v) >= 1e6 ? `$${(v / 1e6).toFixed(1)}M` : `$${Math.round(v / 1e3)}k`)

/* ------------------------------------------------------------ FIT ring */

export const fitTone = (fit, status) => (status === "zone" ? "zone" : status === "over" || status === "fia" ? "bad" : fit >= 60 ? "close" : "far")
export const STATUS_WORD = { zone: WORDS.inZone, off: WORDS.offTarget, over: WORDS.overCap, fia: "FIA breach" }
/** The verdict in one word or two: in the zone, close, off target or not allowed. */
export const verdictWord = (board) => (board.inZone ? WORDS.inZone : !board.allowed ? WORDS.notAllowed : board.fit >= 60 ? WORDS.close : WORDS.offTarget)

function ringSvg(size, stroke) {
  const r = (size - stroke) / 2
  const c = 2 * Math.PI * r
  const root = svg("svg", { viewBox: `0 0 ${size} ${size}`, width: size, height: size, class: "fit-svg", "aria-hidden": "true" })
  root.append(svg("circle", { cx: size / 2, cy: size / 2, r, fill: "none", class: "fit-track", "stroke-width": stroke }))
  const arc = svg("circle", { cx: size / 2, cy: size / 2, r, fill: "none", class: "fit-arc", "stroke-width": stroke, "stroke-linecap": "round", "stroke-dasharray": `0 ${c}`, transform: `rotate(-90 ${size / 2} ${size / 2})` })
  const label = svg("text", { x: size / 2, y: size / 2 + size * 0.11, "text-anchor": "middle", class: "fit-num", "font-size": size * 0.3 })
  root.append(arc, label)
  return { root, set: (fit) => { arc.setAttribute("stroke-dasharray", `${(c * clamp(fit / 100))} ${c}`); label.textContent = String(Math.round(fit)) } }
}

/** A small FIT ring: grey when the table is not finished. */
export function miniFit(fit, { status = "off", grey = false, size = 34, title = "" } = {}) {
  const ring = ringSvg(size, size > 30 ? 5 : 4)
  ring.set(Number.isFinite(fit) ? fit : 0)
  if (!Number.isFinite(fit)) ring.root.querySelector("text").textContent = "–"
  return el("span", { class: `mini-fit tone-${grey ? "grey" : fitTone(fit, status)}`, title }, ring.root)
}

/* ------------------------------------------------------------ gauges */

const point = (f, cx = 60, cy = 62, r = 48) => [cx - r * Math.cos(Math.PI * f), cy - r * Math.sin(Math.PI * f)]
const arcPath = (f1, f2) => {
  const [x1, y1] = point(f1)
  const [x2, y2] = point(f2)
  return `M ${x1.toFixed(1)} ${y1.toFixed(1)} A 48 48 0 0 1 ${x2.toFixed(1)} ${y2.toFixed(1)}`
}
const fracOf = (t, v) => clamp((v - t.lo) / (t.hi - t.lo))
const STATE_WORD = { secured: "Secured", open: "Still open", missed: "Out of reach" }

/** One target: the band still possible (a needle once the locked choices fix it), and whether it is secured, still open or out of reach. */
function gauge(t) {
  const value = el("span", { class: "gauge-value" })
  const state = el("span", { class: "gauge-state" })
  const set = (node, x) => {
    node.dataset.state = x.state
    node.classList.toggle("ok", x.state === "secured")
    node.classList.toggle("missed", x.state === "missed")
    value.textContent = x.display
    state.textContent = STATE_WORD[x.state]
  }
  if (t.kind === "pass") {
    const mark = el("b", { class: "pass-mark" })
    const node = el("div", { class: "gauge pass", "data-target": t.id }, el("div", { class: "pass-box" }, mark), value, el("span", { class: "gauge-name" }, t.name), el("span", { class: "gauge-sub" }, `Target: ${t.zone}`), state)
    return { node, set: (x) => { set(node, x); mark.textContent = x.state === "secured" ? "✓" : x.state === "missed" ? "✗" : "?" } }
  }
  const zone = t.kind === "max" ? [0, fracOf(t, t.target)] : [fracOf(t, t.target), 1]
  const root = svg("svg", { viewBox: "0 0 120 72", class: "gauge-svg", "aria-hidden": "true" })
  root.append(svg("path", { d: arcPath(0, 1), class: "gauge-track", fill: "none", "stroke-width": 12 }))
  root.append(svg("path", { d: arcPath(zone[0], zone[1]), class: "gauge-zone", fill: "none", "stroke-width": 12 }))
  const band = svg("path", { d: arcPath(0, 1), class: "gauge-band", fill: "none", "stroke-width": 5 })
  const deg = (v) => -90 + fracOf(t, v) * 180
  const needle = svg("g", { class: "gauge-needle" })
  needle.append(svg("line", { x1: 60, y1: 62, x2: 60, y2: 18 }), svg("circle", { cx: 60, cy: 62, r: 5 }))
  root.append(band, needle)
  const node = el("div", { class: "gauge", "data-target": t.id }, root, value, el("span", { class: "gauge-name" }, t.name), el("span", { class: "gauge-sub" }, `Target: ${t.zone}`), state)
  return {
    node,
    set: (x) => {
      set(node, x)
      const exact = x.min === x.max
      band.setAttribute("d", arcPath(fracOf(t, x.min), Math.max(fracOf(t, x.max), fracOf(t, x.min) + 0.004)))
      node.classList.toggle("exact", exact)
      needle.style.transform = `rotate(${deg((x.min + x.max) / 2)}deg)`
    },
  }
}

/* ------------------------------------------------------------ cap bars */

/* Every state has its line, so the bar is the same height whatever is locked and nothing under it moves. */
const CAP_STATE = { inside: "Inside the cap whatever you choose next.", open: "Depends on what you choose next.", over: "Over the cap whatever you choose next." }
const RULE_STATE = { kept: "Kept", open: "Still open", broken: "Broken" }

/** One FIA rule of the table: kept, still open or broken by the locked choices. Always there, the same size, so a lock never adds a line above the dials. */
function ruleChip(r) {
  const word = el("span", { class: "chip-state" })
  const node = el("span", { class: "chip rule", "data-rule": r.rule }, el("b", {}, `FIA ${r.rule}`), word)
  return {
    node,
    set: (x) => {
      node.dataset.state = x.state
      node.classList.toggle("fia", x.state === "broken")
      node.classList.toggle("kept", x.state === "kept")
      word.textContent = RULE_STATE[x.state]
    },
  }
}
const CAP_NAME = { capex: "CapEx vs this table's cap", opex: "Yearly OpEx vs this table's cap" }
const CAP_REDUCED = { capex: "CapEx vs this table's reduced cap", opex: "Yearly OpEx vs this table's reduced cap" }

/**
 * One cap: the band of spend still possible against the cap line. A cap that an overspend at
 * another table has cut shows the cut as a hatched stretch after the line, and says so.
 */
function capBar(c) {
  const band = el("i", { class: "capbar-fill" })
  const line = el("b", { class: "capbar-line", title: "Cap" })
  const cut = el("s", { class: "capbar-cut", title: "Taken off this cap after an overspend at another table" })
  const text = el("b", {})
  const consequence = el("p", { class: "capbar-consequence" })
  const name = el("span", {}, CAP_NAME[c.id] || c.name)
  const node = el("div", { class: "capbar", "data-cap": c.id },
    el("div", { class: "capbar-label" }, name, text),
    el("div", { class: "capbar-track" }, band, cut, line),
    consequence)
  const pct = (v) => `${(clamp(v) * 100).toFixed(1)}%`
  return {
    node,
    set: (x) => {
      /* The bar's scale is the level's own cap (the widest cap the site can have, for power), so a cut shows as the line moving left. */
      const whole = x.unit === "kW" ? x.cap : x.full
      const scale = whole * 1.6
      node.dataset.state = x.state
      node.classList.toggle("over", x.state === "over")
      node.classList.toggle("inside", x.state === "inside")
      node.classList.toggle("reduced", x.cut > 0)
      name.textContent = (x.cut > 0 && CAP_REDUCED[x.id]) || CAP_NAME[x.id] || x.name
      band.style.left = pct(x.min / scale)
      band.style.width = pct(Math.max(x.max - x.min, scale * 0.012) / scale)
      /* A power cap that depends on a choice still open has no single line yet. */
      line.classList.toggle("hidden", x.cap !== x.capMin)
      line.style.left = pct(x.cap / scale)
      cut.style.left = pct(x.cap / scale)
      cut.style.width = pct(x.cut / scale)
      text.textContent = x.display
      consequence.textContent = CAP_STATE[x.state]
    },
  }
}

/* ------------------------------------------------------------ dials */

/**
 * One dial: three settings side by side, in this team's order, each with its name, one plain
 * sentence and its figures. A tap asks onDial (the table asks "Are you sure?" before anything
 * locks). A locked dial shows a padlock on the chosen setting and the others go quiet. The buttons
 * keep their size and their words when a dial locks, so nothing moves under the finger.
 */
function dial(d, options, { onDial }) {
  const setting = el("span", { class: "dial-setting" })
  const buttons = options.map((o) => el("button", { class: "seg-btn", "data-option": o.id, role: "radio", type: "button", onclick: (e) => !e.currentTarget.disabled && onDial?.(d.id, o.id, e.currentTarget) },
    el("b", { class: "opt-name" }, o.name), el("span", { class: "opt-text" }, o.text), el("small", { class: "opt-fact" }, o.fact),
    el("small", { class: "seg-lock", "aria-label": WORDS.locked }, "🔒")))
  const node = el("div", { class: "dial", "data-dial": d.id },
    el("div", { class: "dial-head" }, el("b", {}, d.name), el("span", { class: "dial-what" }, d.what), setting),
    el("div", { class: "seg", role: "radiogroup", "aria-label": d.name }, buttons))
  return {
    node,
    /** `value`: the setting the team locked, or undefined while the dial is open. `closed`: play is over, nothing can be tapped. */
    set: (value, closed) => {
      const o = options.find((x) => x.id === value)
      const open = !closed && !o
      node.classList.toggle("chosen", Boolean(o))
      node.classList.toggle("open", open)
      setting.textContent = o ? `🔒 ${WORDS.locked}: ${o.name}` : open ? WORDS.tapToChoose : ""
      for (const btn of buttons) {
        const on = Boolean(o) && btn.dataset.option === value
        btn.classList.toggle("on", on)
        btn.classList.toggle("muted", Boolean(o) && !on)
        btn.setAttribute("aria-checked", String(on))
        btn.disabled = !open
      }
    },
  }
}

/* ------------------------------------------------------------ the sticky scene */

const COMPACT_AT = 220
const EXPAND_AT = 40

/**
 * The scene on a table shrinks to a strip on scroll. It sits in a sticky dock whose height is fixed
 * at the expanded scene's height once measured (the scene then floats inside it), so compacting
 * changes what the strip looks like but never the height of the document: the page cannot jump or
 * clamp under the reader's finger. The dock sticks for the whole board; its empty part lets taps through.
 */
function dockScene(sceneNode) {
  const dock = el("div", { class: "scene-dock" }, sceneNode)
  let measured = 0
  const measure = () => {
    if (!dock.isConnected) return
    const wasCompact = sceneNode.classList.contains("compact")
    sceneNode.classList.remove("compact")
    dock.classList.remove("docked")
    dock.style.height = ""
    measured = dock.offsetHeight
    if (measured) {
      dock.style.height = `${measured}px`
      dock.classList.add("docked")
    }
    if (wasCompact) sceneNode.classList.add("compact")
  }
  const sync = () => {
    if (!dock.isConnected) return
    if (!measured) measure()
    const compact = sceneNode.classList.contains("compact")
    const next = compact ? window.scrollY > EXPAND_AT : window.scrollY > COMPACT_AT
    if (next !== compact) sceneNode.classList.toggle("compact", next)
  }
  const onResize = () => {
    measured = 0
    sync()
  }
  window.addEventListener("scroll", sync, { passive: true })
  window.addEventListener("resize", onResize)
  /* Measure once the dock is in the document; a board built while scrolled down compacts at once. */
  requestAnimationFrame(sync)
  /* Stop listening once the board leaves the page (a rebuilt view or a new team). */
  const gone = setInterval(() => {
    if (dock.isConnected) return
    clearInterval(gone)
    window.removeEventListener("scroll", sync)
    window.removeEventListener("resize", onResize)
  }, 2000)
  return dock
}

/* ------------------------------------------------------------ the board */

/**
 * Build the board one team chooses on at one table. `team` decides the order of each dial's
 * settings; `cut` is what the team's overspending elsewhere has taken off this table's caps;
 * onDial(decisionId, optionId, button) is called on a tap.
 */
export function createBoard({ stationId, team = null, budget = C.DEFAULT_BUDGET, cut = null, onDial = null, id = null, sticky = false }) {
  const station = C.byId(C.STATIONS, stationId)
  const first = outlook(stationId, {}, budget, cut || undefined)
  const sceneView = createScene(stationId)
  const sceneNode = sticky ? dockScene(sceneView.el) : sceneView.el
  const ring = ringSvg(112, 12)
  const progress = el("div", { class: "fit-box progress-box" })
  const status = el("b", { class: "fit-status" })
  const sentence = el("p", { class: "fit-sentence" })
  const hint = el("p", { class: "fit-hint" })
  progress.append(el("div", { class: "fit-ring" }, ring.root, el("span", { class: "fit-label" }, WORDS.locked.toUpperCase())), el("div", { class: "fit-words" }, status, sentence, hint))
  const gauges = first.targets.map(gauge)
  const bars = first.caps.map(capBar)
  const rules = first.rules.map(ruleChip)
  const chips = el("div", { class: "chips" }, rules.map((r) => r.node))
  const dials = C.decisionsFor(stationId).map((d) => dial(d, optionOrder(team, d.id), { onDial }))
  const lockCount = el("b", { class: "lock-count", role: "status", "aria-live": "polite" })
  const node = el("div", { class: "board", id, "data-station": stationId, style: `--table:${station.color}` },
    sceneNode,
    el("div", { class: "board-grid" },
      el("div", { class: "board-readings" },
        progress,
        el("div", { class: "gauges" }, gauges.map((g) => g.node)),
        el("div", { class: "caps" }, bars.map((b) => b.node)),
        chips,
        el("p", { class: "legend small" }, el("i", { class: "lg-zone" }), " target zone ", el("i", { class: "lg-band" }), " still possible with the choices you have locked ", el("i", { class: "lg-cap" }), " cap line")),
      el("div", { class: "board-dials" }, el("div", { class: "lock-row" }, lockCount, el("span", { class: "one-shot" }, WORDS.oneShot)), dials.map((d) => d.node))))
  let current = first
  /** `locked`: the settings the team has locked at this table (dial → setting). `closed`: play is over. */
  const update = (locked, { closed = false } = {}) => {
    current = outlook(stationId, locked, budget, cut || undefined)
    sceneView.update(null, { look: current })
    const n = current.lockedCount
    const count = (state) => current.targets.filter((t) => t.state === state).length
    ring.set((n / current.of) * 100)
    ring.root.querySelector("text").textContent = `${n}/${current.of}`
    const certain = current.fia.length > 0 || current.caps.some((c) => c.state === "over")
    progress.className = `fit-box progress-box tone-${certain ? "bad" : count("secured") === current.targets.length ? "zone" : "open"}`
    status.textContent = WORDS.lockedCount(n, current.of)
    /* Always the same words, so the line never wraps differently from one lock to the next. */
    sentence.textContent = `Targets: ${count("secured")} secured · ${count("open")} still open · ${count("missed")} out of reach`
    hint.textContent = n < current.of ? WORDS.hintWaits : ""
    current.targets.forEach((t, i) => gauges[i].set(t))
    current.caps.forEach((c, i) => bars[i].set(c))
    current.rules.forEach((r, i) => rules[i].set(r))
    for (const d of dials) d.set(current.locked[d.node.dataset.dial], closed)
    lockCount.textContent = n >= current.of ? `🔒 ${WORDS.allLocked}` : WORDS.lockedCount(n, current.of)
    lockCount.classList.toggle("all", n >= current.of)
    return current
  }
  return { el: node, update, look: () => current }
}

/** A readout thumbnail: the final scene with its seconds, the table's FIT and three target ticks. A table that was not played is just its name and that it stayed on the standard setup. */
export function boardThumb(rb) {
  if (!rb.finished) return el("div", { class: "thumb standard", style: `--table:${rb.color}`, "data-station": rb.station },
    el("div", { class: "thumb-head" }, miniFit(NaN, { grey: true, size: 44 }), el("div", {}, el("b", {}, rb.name), el("span", { class: "small muted" }, rb.story))))
  return el("div", { class: "thumb", style: `--table:${rb.color}`, "data-station": rb.station },
    sceneThumb(rb.board),
    el("div", { class: "thumb-head" }, miniFit(rb.fit, { status: rb.status, size: 44 }), el("div", {}, el("b", {}, rb.name), el("span", { class: "small muted" }, rb.story))),
    el("ul", {}, rb.targets.map((t) => el("li", { class: t.ok ? "ok" : "bad" }, `${t.ok ? "✓" : "✗"} ${t.name}: ${t.display}`))))
}
