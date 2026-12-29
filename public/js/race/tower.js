/**
 * The timing tower beside the race: every car in running order with its lap and its gap to the
 * leader. One row per car, made once; from then on rows are moved, and their words written, only
 * when the order or a word has changed, and that a few times a second: a tower nobody could read
 * any faster is not rebuilt sixty times a second.
 */
import { el } from "/js/ui.js"
import { miniBars } from "/js/carview.js"
import { raceTime } from "/js/report.js"

/** How often the tower is brought up to date. */
export const TOWER_MS = 200

/** `node` is the tower's element; `grid` the race's grid. */
export function createTower(node, grid) {
  const rows = new Map(grid.map((g) => {
    const pos = el("span", {})
    const status = el("small", {}, g.npc ? `computer car ${g.number}` : "autopilot")
    const lap = el("span", { class: "tlap" })
    const gap = el("span", { class: "tgap" })
    const row = el("div", { "data-team": g.id, "data-mode": g.npc ? "n" : "a", class: g.npc ? "npc" : "" }, pos, el("i", { style: `background:${g.color}` }), el("span", { class: "tname" }, el("b", {}, g.name), status), miniBars(g.car), lap, gap)
    return [g.id, { g, row, pos, status, lap, gap, was: { pos: "", status: status.textContent, lap: "", gap: "", mode: g.npc ? "n" : "a", crashed: false } }]
  }))
  let orderKey = ""
  const write = (r, key, target, text) => {
    if (r.was[key] === text) return
    r.was[key] = text
    target.textContent = text
  }

  /** `order` is the running order (raceday.js, runningOrder) of the field's cars. */
  function update(order) {
    const leader = order[0]
    const key = order.map((c) => c.id).join("|")
    if (key !== orderKey) {
      orderKey = key
      node.replaceChildren(...order.map((c) => rows.get(c.id)?.row).filter(Boolean))
    }
    for (let i = 0; i < order.length; i++) {
      const c = order[i]
      const r = rows.get(c.id)
      if (!r) continue
      const npc = Boolean(c.g.npc)
      const mode = npc ? "n" : c.mode
      if (mode !== r.was.mode) {
        r.was.mode = mode
        r.row.dataset.mode = mode
      }
      if (c.crashed !== r.was.crashed) {
        r.was.crashed = c.crashed
        r.row.classList.toggle("crashed", c.crashed)
      }
      write(r, "pos", r.pos, String(i + 1))
      write(r, "status", r.status, npc ? `computer car ${c.g.number}` : c.crashed ? "CRASH: back on the track in a moment" : c.mode === "d" ? "driver" : "autopilot")
      write(r, "lap", r.lap, c.f !== null ? "🏁" : `L${c.lap}`)
      write(r, "gap", r.gap, c.f !== null ? raceTime(c.f) : i === 0 ? "Leader" : `+${((leader.d - c.d) / Math.max(25, leader.v || c.v)).toFixed(1)} s`)
    }
  }

  return { update }
}
