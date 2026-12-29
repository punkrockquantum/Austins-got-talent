/**
 * The projector's view, in SVG: the circuit from above with every car on it in its team's colour,
 * a white ring under a car with a driver at the wheel, smoke over one that has crashed, and a name
 * plate for each that is kept clear of the others. A renderer (see renderer.js): it reads the scene
 * and draws. Cars and plates are moved through the SVG transform objects, not by writing attribute
 * text, so a frame makes no strings.
 */
import { TRACK, pointAt, LAP_M, ROAD_HALF_M } from "/js/race/track.js"
import { COTA_PATH_D, COTA_VIEWBOX, COTA_TURNS } from "/js/race/cota.js"
import { carGroup, carMark } from "/js/f1car.js"

export const kind = "map"

const SVG_NS = "http://www.w3.org/2000/svg"
function svgNode(tag, attrs = {}) {
  const node = document.createElementNS(SVG_NS, tag)
  for (const [k, v] of Object.entries(attrs)) node.setAttribute(k, v)
  return node
}

/** How large a car is drawn on the circuit (drawing units per metre of car), and how far across the drawn road a metre of lateral position moves it. */
const CAR_ON_MAP = 7
const LAT_ON_MAP = (13 / ROAD_HALF_M) * 0.8
const LABEL_H = 17
const SPOT = { x: 0, y: 0, heading: 0 }
const shortLabel = (name) => (name.length > 12 ? `${name.slice(0, 11)}…` : name)

/** The circuit from above: the COTA centreline as a road, the turn numbers and the start and finish line. */
function trackSvg() {
  const svg = svgNode("svg", { viewBox: COTA_VIEWBOX, class: "cota", role: "img", "aria-label": "Circuit of the Americas track map" })
  svg.append(svgNode("path", { d: COTA_PATH_D, fill: "none", stroke: "#3a404b", "stroke-width": 26, "stroke-linejoin": "round" }))
  svg.append(svgNode("path", { d: COTA_PATH_D, fill: "none", stroke: "#e6e9ef", "stroke-width": 2, "stroke-linejoin": "round", "stroke-dasharray": "2 10" }))
  for (const turn of COTA_TURNS) {
    const p = pointAt((turn.s * LAP_M))
    const label = svgNode("text", { x: p.x + 18, y: p.y - 14, fill: "#9aa3b2", "font-size": 18, "font-weight": 700 })
    label.textContent = turn.n
    svg.append(label)
  }
  const sf = pointAt(0)
  svg.append(svgNode("rect", { x: sf.x - 16, y: sf.y - 3, width: 32, height: 6, fill: "#fff" }))
  return svg
}

/** `host` is the element the circuit goes into; `grid` is the race's grid: one car and one plate for each entry, made once. */
export function create(host, { grid }) {
  const svg = trackSvg()
  const labels = svgNode("g", { class: "car-labels" })
  /** A transform on `node` that is set by numbers from then on. */
  const transformOn = (node) => {
    const tf = svg.createSVGTransform()
    node.transform.baseVal.appendItem(tf)
    return tf
  }
  const parts = new Map(grid.map((g) => {
    /* The car: a ring under it when a driver is at the wheel, smoke over it when it has crashed. */
    const node = svgNode("g", { class: g.npc ? "car npc" : "car", "data-team": g.id })
    const ring = svgNode("circle", { r: 23, fill: "none", stroke: "#fff", "stroke-width": 2.5, class: "car-ring hidden" })
    const body = carGroup({ color: g.color, mark: carMark(g) })
    const smoke = svgNode("circle", { r: 17, fill: "rgba(200,200,200,0.65)", class: "car-smoke hidden" })
    node.append(ring, body, smoke)
    svg.append(node)
    /* Its name, on a plate of its own that is kept clear of the other plates. */
    const text = shortLabel(g.name)
    const width = Math.round(text.length * 7.4 + 12)
    /* A computer car's plate is quieter than a team's. */
    const plate = svgNode("g", { class: g.npc ? "car-label npc" : "car-label", "data-team": g.id })
    const lead = svgNode("line", { stroke: g.color, "stroke-width": 1.5 })
    const back = svgNode("rect", { width, height: LABEL_H, rx: 4, fill: g.npc ? "rgba(8,10,14,0.7)" : "rgba(8,10,14,0.88)", stroke: g.color, "stroke-width": g.npc ? 1 : 1.5 })
    const name = svgNode("text", { x: width / 2, y: 12.5, fill: g.npc ? "#aab2c0" : "#fff", "font-size": 12, "font-weight": g.npc ? 600 : 800, "text-anchor": "middle" })
    name.textContent = text
    plate.append(lead, back, name)
    labels.append(plate)
    const turn = transformOn(body)
    transformOn(body).setScale(CAR_ON_MAP, CAR_ON_MAP)
    return [g.id, { ring, smoke, lead, plate, width, move: transformOn(node), turn, plateAt: transformOn(plate), x: 0, y: 0, lx: 0, ly: 0, ringOn: false, smokeOn: false }]
  }))
  /* The grid walk's spotlight: one ring, moved to the car the walk is at. */
  const spot = svgNode("circle", { r: 40, fill: "none", stroke: "#fde68a", "stroke-width": 5, class: "walk-spot hidden" })
  const spotAt = transformOn(spot)
  let spotId = ""
  svg.append(spot, labels)
  host.append(svg)
  /** The parts in the order the scene's cars come in, and the same list to sort for the plates: made again only when the field is. */
  let drawn = null
  let order = []
  let placed = []

  /**
   * Keep the name plates apart: each wants to sit just above and to the right of its car; taken in
   * order down the screen, a plate that would cover one already placed is moved below it. A plate
   * that has had to move is tied to its car by a short line.
   */
  function placeLabels(list) {
    list.sort((a, b) => a.y - b.y || a.x - b.x)
    for (let i = 0; i < list.length; i++) {
      const c = list[i]
      c.lx = Math.min(1000 - c.width - 2, Math.max(2, c.x + 14))
      c.ly = Math.max(2, c.y - 28)
      for (let pass = 0; pass < list.length; pass++) {
        let moved = false
        for (let j = 0; j < i; j++) {
          const o = list[j]
          if (c.lx < o.lx + o.width + 3 && o.lx < c.lx + c.width + 3 && c.ly < o.ly + LABEL_H + 2 && o.ly < c.ly + LABEL_H + 2) {
            c.ly = o.ly + LABEL_H + 2
            moved = true
          }
        }
        if (!moved) break
      }
      c.plateAt.setTranslate(c.lx, c.ly)
      /* The line runs from the plate's nearest edge back to the car, in the plate's own coordinates. */
      c.lead.x1.baseVal.value = c.x - c.lx
      c.lead.y1.baseVal.value = c.y - c.ly
      c.lead.x2.baseVal.value = Math.min(c.width, Math.max(0, c.x - c.lx))
      c.lead.y2.baseVal.value = c.ly + LABEL_H < c.y ? LABEL_H : 0
    }
  }

  function draw(scene) {
    const cars = scene.cars
    if (cars !== drawn) {
      drawn = cars
      order = cars.map((c) => parts.get(c.id) || null)
      placed = order.filter(Boolean)
    }
    for (let i = 0; i < cars.length; i++) {
      const c = cars[i]
      const part = order[i]
      if (!part) continue
      const p = pointAt(c.d, c.lat * LAT_ON_MAP * TRACK.scale, SPOT)
      part.x = p.x
      part.y = p.y
      part.move.setTranslate(p.x, p.y)
      /* A crashed car turns on the spot and smokes; otherwise it points along the road, and across it as it moves over. */
      part.turn.setRotate(c.crashed ? (scene.now / 4) % 360 : ((p.heading - c.yaw) * 180) / Math.PI, 0, 0)
      const ringOn = c.mode === "d" && !c.g.npc
      if (ringOn !== part.ringOn) {
        part.ringOn = ringOn
        part.ring.classList.toggle("hidden", !ringOn)
      }
      if (c.crashed !== part.smokeOn) {
        part.smokeOn = c.crashed
        part.smoke.classList.toggle("hidden", !c.crashed)
      }
    }
    placeLabels(placed)
    const lit = scene.spot || ""
    if (lit !== spotId) {
      spotId = lit
      spot.classList.toggle("hidden", !parts.has(lit))
      for (const [id, part] of parts) part.plate.classList.toggle("spot", id === lit)
    }
    const at = parts.get(spotId)
    if (at) spotAt.setTranslate(at.x, at.y)
  }

  return {
    kind,
    draw,
    dispose() {
      svg.remove()
    },
  }
}
