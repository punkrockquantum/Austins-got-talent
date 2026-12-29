/**
 * Renders a table's brief (briefs.js): what a team reads first at a table and goes back to before
 * it locks a choice, and the SA's reference. For a team, each decision lists its settings in the
 * order that team's dial shows them, and the caps are the team's own, as they stand.
 */
import * as C from "./catalog.js"
import { briefFor, settingLines, BUDGET_RULE } from "./briefs.js"
import { optionOrder, millions } from "./model.js"
import { el } from "./ui.js"

const list = (items) => el("ul", {}, items.map((text) => el("li", {}, text)))
const section = (title, ...body) => el("section", { class: "brief-section" }, el("h3", {}, title), ...body)
const money = (v) => (v >= 1e6 ? millions(v) : `$${Math.round(v / 1e3)}k`)

const amounts = (x) => [x.capex > 0 ? `${money(x.capex)} of CapEx` : "", x.opex > 0 ? `${money(x.opex)} of yearly OpEx` : ""].filter(Boolean).join(" and ")
const listOf = (names) => (names.length > 1 ? `${names.slice(0, -1).join(", ")} and ${names.at(-1)}` : names[0] || "")
/** "Budget reduced by $300k of CapEx after the overspend at OEMs." for a table whose caps were cut, or "". */
export const cutWords = (cut) => (cut && (cut.capex > 0 || cut.opex > 0) ? `Budget reduced by ${amounts(cut)} after the overspend at ${listOf((cut.from || []).map((f) => C.byId(C.STATIONS, f.station).name))}.` : "")

/** "This table's caps: $600k of CapEx and $700k of yearly OpEx." as they stand for the team, saying so when an overspend elsewhere has reduced them. */
export function capsLine(stationId, budgetId = C.DEFAULT_BUDGET, cut = null) {
  const station = C.byId(C.STATIONS, stationId)
  const mult = C.budgetFor(budgetId).mult
  const left = (id) => Math.max(0, station.caps[id] * mult - (cut?.[id] || 0))
  return `This table's caps: ${money(left("capex"))} of CapEx and ${money(left("opex"))} of yearly OpEx.${cutWords(cut) ? ` ${cutWords(cut)}` : ""}`
}

/**
 * `team`: list each decision's settings in this team's order (omit for the catalog's order, on the
 * SA's and the host's screens). `budget` and `cut`: the caps as they stand for that team.
 * `reading`: how a provider helps and the words to know sit folded away, as further reading.
 */
export function briefView(stationId, { compact = false, team = null, budget = C.DEFAULT_BUDGET, cut = null, reading = false } = {}) {
  const station = C.byId(C.STATIONS, stationId)
  const b = briefFor(stationId)
  if (!station || !b) return el("div", { class: "brief" }, el("p", { class: "muted" }, "There is no brief for this table."))
  const provider = section("How a provider helps", b.provider.map((p) => el("p", {}, p)))
  const words = section("Words to know", el("dl", { class: "brief-words" }, b.words.flatMap((x) => [el("dt", {}, x.term), el("dd", {}, x.gloss)])))
  return el("article", { class: `brief${compact ? " compact" : ""}`, "data-station": stationId },
    el("header", { class: "brief-head" },
      el("span", { class: "problem-tag" }, `Brief · ${station.name}`),
      el("h2", {}, b.title),
      el("p", { class: "brief-problem" }, station.problem)),
    section("The situation", b.situation.map((p) => el("p", {}, p))),
    section("What the team wants", list(b.wants)),
    section("The rules", list([...b.rules, capsLine(stationId, budget, cut), BUDGET_RULE])),
    section("Your three decisions", b.decisions.map((d, i) => el("div", { class: "brief-decision", "data-decision": d.id, tabindex: "-1" },
      el("h4", {}, `${i + 1}. ${d.name}`),
      el("p", {}, d.what),
      list(settingLines(d, team ? optionOrder(team, d.id) : undefined)),
      el("p", { class: "brief-balance" }, el("b", {}, "The trade-off: "), d.tradeOff)))),
    reading ? el("details", { class: "brief-more" }, el("summary", {}, "Further reading: how a provider helps, and words to know"), provider, words) : [provider, words])
}
