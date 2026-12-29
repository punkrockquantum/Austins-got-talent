/**
 * The tables, before the verdict and at it (no browser, no server):
 * - nothing a team is shown before its third lock is worked out from the standard setup, proved by
 *   running the same code on a copy of the game whose standard setup is a different one;
 * - each team's own order of a dial's settings;
 * - one budget per team: the time penalty, the clawback from the other tables, its bounds, and
 *   that every table stays winnable whatever was overspent before it.
 */
import { test, before, after } from "node:test"
import assert from "node:assert/strict"
import { cp, mkdtemp, readFile, rm, writeFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { pathToFileURL } from "node:url"
import * as C from "../public/js/catalog.js"
import * as M from "../public/js/model.js"
import * as B from "../public/js/briefs.js"
import { carFor } from "../public/js/car.js"
import { buildGrid, timelineFor, teamsOnly } from "../public/js/race/raceday.js"
import { learnedFor, budgetLine, tableStory } from "../public/js/report.js"
import { GOOD, IDS, pick } from "./routes.js"
import { permuteBaseline } from "./helpers/baseline.js"

const LEVELS = C.BUDGET_LEVELS.map((b) => b.id)
const MONEY = ["capex", "opex"]
const money = (v) => (v >= 1e6 ? `$${(v / 1e6).toFixed(3).replace(/0+$/, "").replace(/\.$/, "")}M` : `$${Math.round(v / 1e3)}k`)
/** Finish times in the order given: the order a team's tables finished in. */
const finishedIn = (order) => Object.fromEntries(order.map((id, i) => [id, { at: 1_000 + i }]))
const team = (choices, order, extra = {}) => ({ name: "Budget", choices, finished: finishedIn(order), ...extra })
/** Every partial set of locks at a table: none, each one dial, each two dials (37). */
function partials(stationId) {
  let states = [{}]
  for (const d of C.decisionsFor(stationId)) states = states.flatMap((s) => [s, ...d.options.map((o) => ({ ...s, [d.id]: o.id }))])
  return states.filter((s) => Object.keys(s).length < 3)
}
const OEM_BLOWN = { vendor: "lenovo", payment: "buy", support: "4h" }

/* ------------------------------------------------------------ no current-state tells */

let copy
let other
before(async () => {
  /* The same game code with a different standard setup: every dial's `today` moved to another of its settings. */
  copy = await mkdtemp(join(tmpdir(), "podium-baseline-"))
  await cp(new URL("../public/js/", import.meta.url), copy, { recursive: true })
  await writeFile(join(copy, "catalog.js"), permuteBaseline(await readFile(join(copy, "catalog.js"), "utf8")))
  const load = (file) => import(pathToFileURL(join(copy, file)).href)
  other = { C: await load("catalog.js"), M: await load("model.js"), B: await load("briefs.js") }
})
after(async () => {
  if (copy) await rm(copy, { recursive: true, force: true })
})

test("before the verdict a table shows only what the locked choices decide: with a different standard setup, every outlook, every order and every brief is identical", () => {
  /* The copy really is a different game: every dial starts somewhere else, and finished boards, which may compare with today, differ. */
  for (const d of C.DECISIONS) assert.notEqual(other.C.BASELINE_CHOICES[d.id], C.BASELINE_CHOICES[d.id], `${d.id}: the copy's standard setting differs`)
  assert.equal(Object.keys(other.C.BASELINE_CHOICES).length, 12)
  for (const s of C.STATIONS) assert.notDeepEqual(other.M.boardFor(s.id, GOOD).targets.map((t) => t.todayDisplay), M.boardFor(s.id, GOOD).targets.map((t) => t.todayDisplay), `${s.id}: a finished board does depend on the standard setup`)

  let compared = 0
  const cuts = (s, level) => [undefined, { capex: M.clawbackRoom(s.id, level).room.capex, opex: M.clawbackRoom(s.id, level).room.opex }]
  for (const s of C.STATIONS) {
    for (const level of LEVELS) {
      for (const cut of cuts(s, level)) {
        for (const locked of partials(s.id)) {
          const here = M.outlook(s.id, locked, level, cut)
          assert.deepEqual(other.M.outlook(s.id, locked, level, cut), here, `${s.id}/${level} with ${JSON.stringify(locked)} locked`)
          assert.ok(!/today|baseline|standard|current/i.test(JSON.stringify(here).replace(/"budget":"standard"/, "")), `${s.id}: the outlook carries no field or word about the setup in use`)
          compared++
        }
      }
    }
    assert.equal(other.B.briefCore(s.id), B.briefCore(s.id), `${s.id}: the brief a team reads first is the same`)
    assert.equal(other.B.briefText(s.id), B.briefText(s.id))
  }
  assert.equal(compared, 4 * 3 * 2 * 37)
  for (const name of ["Red Kites", "Blue", "Team 7"]) for (const d of C.DECISIONS) assert.deepEqual(other.M.optionOrder({ name }, d.id).map((o) => o.id), M.optionOrder({ name }, d.id).map((o) => o.id), `${name}/${d.id}: the order of the settings is the same`)
  /* A team with a table part-way: what the hub, the strip and the ladder read is the same too. */
  const partWay = { name: "Part", choices: { link: "redundant", path: "public", vendor: "hpe" } }
  for (const s of C.STATIONS) assert.deepEqual(other.M.tableResult(partWay, s.id), M.tableResult(partWay, s.id), `${s.id}: an unfinished table's result does not depend on the standard setup`)
  assert.deepEqual(other.M.teamScore(partWay), M.teamScore(partWay))
})

test("the outlook: every target and cap as the band still possible, narrowing with each lock down to the board's own values; secured, open or out of reach", () => {
  for (const s of C.STATIONS) {
    const none = M.outlook(s.id, {})
    assert.deepEqual([none.lockedCount, none.of, none.combinations], [0, 3, 27])
    assert.deepEqual(none.targets.map((t) => t.id), s.targets.map((t) => t.id))
    /* With nothing locked every target can still be met: the table is winnable when it opens. */
    for (const t of none.targets) assert.equal(t.state, "open", `${s.id}/${t.id} is open before any lock`)
    for (const r of none.rules) assert.equal(r.state, "open", `${s.id}: FIA ${r.rule} is open before any lock`)
    assert.deepEqual(none.fia, [])
    for (const b of M.allBoards(s.id)) {
      const dials = C.decisionsFor(s.id)
      let previous = none
      for (let n = 1; n <= 3; n++) {
        const locked = Object.fromEntries(dials.slice(0, n).map((d) => [d.id, b.choices[d.id]]))
        const look = M.outlook(s.id, locked)
        assert.equal(look.combinations, 3 ** (3 - n))
        look.targets.forEach((t, i) => {
          if (t.kind === "pass") return
          assert.ok(t.min >= previous.targets[i].min && t.max <= previous.targets[i].max, `${s.id}/${t.id}: the band only narrows`)
          assert.ok(b.targets[i].value >= t.min && b.targets[i].value <= t.max, "and always holds the value the board ends on")
        })
        look.caps.forEach((c, i) => assert.ok(c.min >= previous.caps[i].min && c.max <= previous.caps[i].max && b.caps[i].used >= c.min && b.caps[i].used <= c.max, `${s.id}/${c.id}: the spend band only narrows`))
        previous = look
      }
      /* All three locked: single values, the board's own. */
      previous.targets.forEach((t, i) => {
        assert.equal(t.state, b.targets[i].ok ? "secured" : "missed")
        if (t.kind !== "pass") assert.deepEqual([t.min, t.max, t.display], [b.targets[i].value, b.targets[i].value, b.targets[i].display])
      })
      previous.caps.forEach((c, i) => assert.deepEqual([c.min, c.state], [b.caps[i].used, b.caps[i].over > 0 ? "over" : "inside"]))
      assert.deepEqual(previous.fia.map((f) => f.rule).sort(), b.breaches.filter((x) => x.kind === "fia").map((x) => x.rule).sort())
      assert.deepEqual(previous.rules.filter((r) => r.state === "broken").map((r) => r.rule), previous.fia.map((f) => f.rule).sort())
      assert.ok(previous.rules.every((r) => r.state !== "open"), "with three locks every rule is kept or broken")
    }
  }
  /* A lock that settles something says so; one that does not leaves it open. */
  const two = M.outlook("network", { link: "single" })
  assert.deepEqual(two.fia.map((f) => f.rule), ["5.3"], "a single tunnel breaks FIA 5.3 whatever comes next")
  assert.deepEqual(two.rules, [{ rule: "5.2", state: "open" }, { rule: "5.3", state: "broken" }])
  assert.equal(M.outlook("network", { link: "redundant" }).rules[1].state, "kept")
  assert.equal(M.outlook("oem", { vendor: "lenovo", payment: "buy" }).caps[0].state, "over", "Lenovo's systems bought outright are over the CapEx cap whatever the support")
  assert.match(M.outlook("oem", {}).targets[0].display, /^\d\.\d to \d\.\d×$/, "a range says its unit once")
  assert.deepEqual(M.outlook("oem", { junk: "x", vendor: "nonsense" }).locked, {}, "anything that is not a setting of this table is ignored")
})

/* ------------------------------------------------------------ each team's own order */

test("the shuffle: each team sees each dial's three settings in its own order, the same every time and on every device, different between teams", () => {
  for (const d of C.DECISIONS) {
    const order = M.optionOrder({ name: "Red Kites" }, d.id)
    assert.deepEqual(order.map((o) => o.id).sort(), d.options.map((o) => o.id).sort(), `${d.id}: the same three settings`)
    assert.ok(order.every((o) => d.options.includes(o)), "the catalog's own settings, not copies")
    for (let i = 0; i < 5; i++) assert.deepEqual(M.optionOrder({ name: "Red Kites" }, d.id), order, "the same on every call")
    /* The order follows the team's name: ids differ between linked computers and after a restart; capitals and stray spaces do not matter. */
    assert.deepEqual(M.optionOrder({ id: "t1", name: "Red Kites" }, d.id), M.optionOrder({ id: "xabc1234", name: "  red   KITES " }, d.id))
  }
  assert.deepEqual(M.optionOrder(null, "link"), C.decision("link").options, "no team: the catalog's order (the Solutions Architect's and the host's views)")
  /* Ten teams in a room: on every dial they see more than one order, and no two teams share all twelve. */
  const names = ["Red Kites", "Blue", "Green Flag", "Apex", "Slipstream", "Pit Crew", "DRS", "Undercut", "Box Box", "Team 10"]
  const all = (name) => C.DECISIONS.map((d) => M.optionOrder({ name }, d.id).map((o) => o.id).join(">")).join("|")
  assert.equal(new Set(names.map(all)).size, names.length, "every team has its own set of orders")
  for (const d of C.DECISIONS) assert.ok(new Set(names.map((name) => M.optionOrder({ name }, d.id).map((o) => o.id).join(">"))).size >= 3, `${d.id}: ten teams see at least three different orders`)
  /* One team does not see the same order on every dial either (positions are compared, since the settings differ). */
  const positions = (name) => C.DECISIONS.map((d) => M.optionOrder({ name }, d.id).map((o) => d.options.indexOf(o)).join(""))
  for (const name of names) assert.ok(new Set(positions(name)).size >= 3, `${name}: the dials are not all turned the same way`)
})

test("the shuffle is fair: over many teams the best answer and today's answer sit in each position about equally often, on every dial", () => {
  const TEAMS = 3000
  const names = Array.from({ length: TEAMS }, (_, i) => [`Team ${i + 1}`, `Crew ${i * 7}`, `R${i}`, `The ${i} Apexes`][i % 4])
  const best = Object.assign({}, ...C.STATIONS.map((s) => M.allBoards(s.id).filter((b) => b.inZone).sort((a, b) => b.fit - a.fit)[0].choices))
  const report = []
  for (const d of C.DECISIONS) {
    const seen = { best: [0, 0, 0], today: [0, 0, 0] }
    const orders = new Map()
    for (const name of names) {
      const order = M.optionOrder({ name }, d.id).map((o) => o.id)
      seen.best[order.indexOf(best[d.id])]++
      seen.today[order.indexOf(d.today)]++
      orders.set(order.join(">"), (orders.get(order.join(">")) || 0) + 1)
    }
    for (const [what, counts] of Object.entries(seen)) {
      for (const [i, n] of counts.entries()) assert.ok(n / TEAMS > 0.29 && n / TEAMS < 0.375, `${d.id}: ${what === "best" ? "the best answer" : "today's answer"} is in position ${i + 1} for ${((n / TEAMS) * 100).toFixed(1)}% of teams`)
    }
    assert.equal(orders.size, 6, `${d.id}: all six orders are used`)
    for (const n of orders.values()) assert.ok(n / TEAMS > 0.13 && n / TEAMS < 0.2, `${d.id}: each order about one time in six (${((n / TEAMS) * 100).toFixed(1)}%)`)
    report.push(`${d.id} best ${seen.best.map((n) => Math.round((n / TEAMS) * 100)).join("/")} today ${seen.today.map((n) => Math.round((n / TEAMS) * 100)).join("/")}`)
  }
  console.log(`[shuffle] share of ${TEAMS} teams with the answer in position 1/2/3 (%): ${report.join(" · ")}`)
})

/* ------------------------------------------------------------ one budget per team */

test("blowing the budget: a time penalty of 0.10 to 0.30 s by how far over, scaled and bounded; a power limit or an FIA rule is not a blown budget", () => {
  assert.deepEqual([M.PENALTY_MIN, M.PENALTY_MAX, M.PENALTY_FULL_AT, M.PENALTY_EXTRA, M.CLAWBACK_MAX_SHARE], [0.1, 0.3, 0.5, 0.1, 0.5])
  assert.deepEqual([0.0001, 0.05, 0.125, 0.25, 0.5, 0.9, 5].map(M.overspendPenalty), [0.1, 0.12, 0.15, 0.2, 0.3, 0.3, 0.3])
  for (const s of C.STATIONS) {
    for (const level of LEVELS) {
      for (const b of M.allBoards(s.id, level)) {
        const over = b.caps.filter((c) => c.unit === "$" && c.over > 0)
        assert.equal(b.overBudget, over.length > 0)
        if (!b.overBudget) {
          assert.ok(b.seconds >= 0, "inside the money caps nothing is taken away")
          continue
        }
        const worst = Math.max(...over.map((c) => c.over / c.full))
        assert.equal(b.seconds, -M.overspendPenalty(worst), `${s.id}/${level}: the penalty follows the worse of the two caps`)
        assert.deepEqual([b.allowed, b.inZone, b.status], [false, false, "over"])
        assert.ok(b.fit <= M.FIT_BREACH_MAX)
        assert.match(b.outcome, /^Over the (CapEx|OpEx) cap by \$[\d.]+[kM]( and the (CapEx|OpEx) cap by \$[\d.]+[kM])?: a time penalty of 0\.\d\d s per lap\.$/)
      }
    }
  }
  /* Further over costs more. */
  const small = M.boardFor("oem", { vendor: "hpe", payment: "buy", support: "4h" })
  const large = M.boardFor("oem", OEM_BLOWN)
  assert.ok(small.overBudget && large.overBudget && small.seconds > large.seconds, `${small.seconds} for a small overspend, ${large.seconds} for a large one`)
  /* Not the budget: the hall's power, and the FIA's rules. */
  const power = M.boardFor("compute", { size: "large", chips: "gpu", storage: "parallel" }, "generous")
  assert.ok(power.caps.find((c) => c.id === "power").over > 0)
  const fia = M.boardFor("network", { ...pick("network"), garage: "wifi" })
  for (const b of [fia]) assert.deepEqual([b.overBudget, b.allowed, b.seconds], [false, false, 0], "not allowed: no time found, and no penalty either")
  if (!power.overBudget) assert.deepEqual([power.allowed, power.seconds], [false, 0])
  const t = team({ ...GOOD, garage: "wifi" }, IDS)
  assert.deepEqual(M.budgetLedger(t).blown, [], "a broken rule takes nothing from the other tables")
  assert.ok(IDS.every((id) => M.tableResult(t, id).cut.capex === 0 && M.tableResult(t, id).cut.opex === 0))
})

test("the clawback: an overspend comes out of the caps of the team's unfinished tables, each in proportion to what it can spare; what cannot be recovered adds to the penalty", () => {
  /* The worked example of the README: Lenovo's systems bought outright at OEMs, first, on a Standard budget. */
  const first = team(OEM_BLOWN, ["oem"])
  const ledger = M.budgetLedger(first)
  assert.deepEqual(ledger.order, ["oem"])
  assert.deepEqual(ledger.blown, ["oem"])
  const oem = ledger.tables.oem
  assert.deepEqual(oem.over, { capex: 3_100_000, opex: 0 })
  assert.deepEqual(oem.clawed, { network: { capex: 300_000, opex: 0 }, dc: { capex: 500_000, opex: 0 }, compute: { capex: 600_000, opex: 0 } })
  assert.deepEqual(oem.lost, { capex: 1_700_000, opex: 0 })
  assert.deepEqual([oem.board.seconds, oem.extra, oem.penalty], [-0.3, 0.05, 0.35], "0.30 for 91% over, plus 0.10 × 1.7M ÷ 3.1M for what no table could give")
  assert.deepEqual(ledger.cuts.network, { capex: 300_000, opex: 0, from: [{ station: "oem", capex: 300_000, opex: 0 }] })
  assert.deepEqual(ledger.cuts.oem, { capex: 0, opex: 0, from: [] }, "the table that overspent is not cut itself")
  const result = M.tableResult(first, "oem")
  assert.deepEqual([result.seconds, result.state, result.inZone, result.blown.penalty, result.points], [-0.35, "over", false, 0.35, C.tablePoints(result.fit)])
  assert.equal(M.teamScore(first).seconds, -0.35)
  assert.equal(M.teamScore(first).blown, 1)
  /* The other tables open on reduced caps: the board, the outlook and the result all say so. */
  const dc = M.tableResult(first, "dc")
  assert.deepEqual([dc.finished, dc.cut.capex, dc.cut.from[0].station], [false, 500_000, "oem"])
  const look = M.outlook("dc", {}, "standard", dc.cut)
  assert.deepEqual([look.caps[0].cap, look.caps[0].full, look.caps[0].cut], [500_000, 1_000_000, 500_000])
  assert.equal(M.boardFor("dc", pick("dc"), "standard", dc.cut).caps[0].cap, 500_000)

  /* A small overspend is recovered in full, in proportion to each table's room, and costs nothing extra. */
  const small = team({ vendor: "hpe", payment: "buy", support: "4h" }, ["oem"])
  const s = M.budgetLedger(small).tables.oem
  const rooms = Object.fromEntries(["network", "dc", "compute"].map((id) => [id, M.clawbackRoom(id).room.capex]))
  const total = Object.values(rooms).reduce((a, b) => a + b, 0)
  assert.ok(s.over.capex > 0 && s.over.capex < total, "less than the other tables can spare")
  for (const [id, room] of Object.entries(rooms)) assert.ok(Math.abs(s.clawed[id].capex - (s.over.capex * room) / total) <= 1000, `${id} gives its share, to the thousand`)
  assert.ok(s.lost.capex >= 0 && s.lost.capex < 3000, "all of it is recovered, but for the rounding down")
  assert.deepEqual([s.extra, s.penalty], [0, -s.board.seconds])

  /* An OpEx overspend comes out of OpEx caps only. */
  const opex = M.allBoards("network").find((b) => b.caps[1].over > 0 && b.caps[0].over === 0)
  const o = M.budgetLedger(team(opex.choices, ["network"]))
  assert.ok(Object.values(o.tables.network.clawed).every((x) => x.capex === 0 && x.opex > 0))
  assert.ok(IDS.every((id) => o.cuts[id].capex === 0))

  /* Nothing is ever taken from a finished table, and never more than a table's room. */
  for (const level of LEVELS) {
    for (const order of [["oem", "network", "dc", "compute"], ["network", "oem", "dc", "compute"], ["dc", "compute", "oem", "network"]]) {
      const worst = { ...GOOD, ...OEM_BLOWN, link: "satellite", path: "darkfibre", location: "colo", cooling: "liquid", power: "boost", size: "large", chips: "gpu", storage: "cache" }
      const l = M.budgetLedger(team(worst, order), level)
      const at = (id) => order.indexOf(id)
      for (const id of IDS) {
        for (const k of MONEY) assert.ok(l.cuts[id][k] <= M.clawbackRoom(id, level).room[k], `${level}: ${id} ${k} is cut by ${l.cuts[id][k]}, within its room`)
        for (const f of l.cuts[id].from) assert.ok(at(f.station) < at(id), `${id} only pays for tables that finished before it`)
      }
    }
  }
})

test("the order the tables finished in decides who pays: the same choices in another order give other caps, and the last table has nobody to take from", () => {
  const choices = { ...GOOD, ...OEM_BLOWN }
  /* OEMs last: nothing is left to claw back, so it all becomes time: 0.30 + 0.10. The other tables were played on full caps. */
  const last = team(choices, ["network", "dc", "compute", "oem"])
  const l = M.budgetLedger(last)
  assert.deepEqual([l.tables.oem.clawed, l.tables.oem.lost, l.tables.oem.extra, l.tables.oem.penalty], [{}, { capex: 3_100_000, opex: 0 }, 0.1, 0.4], "the most one table can cost: 0.40 s")
  assert.ok(IDS.every((id) => l.cuts[id].capex === 0 && l.cuts[id].opex === 0))
  assert.deepEqual(["network", "dc", "compute"].map((id) => M.tableResult(last, id).inZone), [true, true, true])
  assert.equal(M.teamScore(last).seconds, Math.round((0.32 + 0.31 + 0.31 - 0.4) * 100) / 100)

  /* OEMs first: the three others are cut. The reference answer at Datacenter & Power no longer fits its cap: played anyway, it blows that budget too. */
  const first = team(choices, ["oem", "network", "dc", "compute"])
  const f = M.budgetLedger(first)
  assert.deepEqual(f.blown, ["oem", "dc"], "ignoring a reduced cap is a second overspend")
  assert.equal(f.tables.oem.penalty, 0.35)
  assert.ok(f.tables.dc.board.caps[0].cap === 500_000 && f.tables.dc.board.caps[0].over > 0)
  assert.deepEqual([f.tables.dc.over, f.tables.dc.clawed, f.tables.dc.extra, f.tables.dc.penalty], [{ capex: 250_000, opex: 0 }, {}, 0.1, 0.3], "and the one table still open has no room left to give: 0.20 for 25% over, plus 0.10")
  assert.deepEqual(f.cuts.compute, { capex: 600_000, opex: 0, from: [{ station: "oem", capex: 600_000, opex: 0 }] })
  assert.ok(M.teamScore(first).seconds < M.teamScore(last).seconds, "the order changes the result")

  /* OEMs second: only the two tables after it pay, and each gives more than when three shared it. */
  const second = M.budgetLedger(team(OEM_BLOWN, ["oem"], { choices: { ...pick("network"), ...OEM_BLOWN }, finished: finishedIn(["network", "oem"]) }))
  assert.deepEqual(Object.keys(second.tables.oem.clawed).sort(), ["compute", "dc"])
  assert.deepEqual(second.cuts.network, { capex: 0, opex: 0, from: [] }, "a table finished before the overspend keeps its result")
  assert.equal(second.tables.network.board.inZone, true)
  assert.ok(second.tables.oem.lost.capex > 1_700_000 && second.tables.oem.penalty > 0.35, "less can be recovered, so the penalty is a little higher")

  /* A tie in the finish time is settled by the tables' own order; a table with no finish time recorded counts from when it was last touched. */
  const tie = { name: "Tie", choices, finished: { oem: { at: 5 }, network: { at: 5 }, dc: { at: 5 }, compute: { at: 5 } } }
  assert.deepEqual(M.budgetLedger(tie).order, IDS)
  const touched = { name: "Old", choices, touched: { oem: 9, network: 3, dc: 4, compute: 5 } }
  assert.deepEqual(M.budgetLedger(touched).order, ["network", "dc", "compute", "oem"])
  /* A table that is not in play neither pays nor counts. */
  const two = M.budgetLedger(team(OEM_BLOWN, ["oem"]), "standard", ["oem", "dc"])
  assert.deepEqual(Object.keys(two.tables.oem.clawed), ["dc"])
  assert.deepEqual(Object.keys(two.cuts), ["oem", "dc"])
})

test("the budget level is part of the sum: the same choices are worked out again at Tight, Standard and Generous", () => {
  const t = team({ vendor: "hpe", payment: "buy", support: "4h" }, ["oem"])
  const [tight, standard, generous] = LEVELS.map((level) => M.budgetLedger(t, level))
  assert.deepEqual(generous.blown, [], "Generous puts buying HPE's servers within reach: no overspend")
  assert.equal(M.tableResult(t, "oem", "generous").inZone, true)
  assert.deepEqual([standard.blown, tight.blown], [["oem"], ["oem"]])
  assert.ok(tight.tables.oem.over.capex > standard.tables.oem.over.capex, "a tighter cap, a larger overspend")
  assert.ok(tight.tables.oem.penalty > standard.tables.oem.penalty)
  assert.ok(M.tableResult(t, "dc", "tight").cut.capex !== M.tableResult(t, "dc", "standard").cut.capex)
  assert.equal(M.tableResult(t, "dc", "generous").cut.capex, 0)
  /* The ledger keeps nothing between calls but a memo keyed by the level: asking again in any order gives the same figures. */
  assert.deepEqual(M.budgetLedger(t, "standard"), standard)
  assert.deepEqual(M.budgetLedger(structuredClone(t), "tight").tables.oem.penalty, tight.tables.oem.penalty)
})

test("fair and winnable: at every budget level, with the largest cut a table can ever take, it still has a combination inside its caps and in the zone", () => {
  const rows = []
  for (const level of LEVELS) {
    for (const s of C.STATIONS) {
      const { build, spend, room } = M.clawbackRoom(s.id, level)
      const full = Object.fromEntries(MONEY.map((k) => [k, s.caps[k] * C.budgetFor(level).mult]))
      for (const k of MONEY) {
        assert.ok(room[k] >= 0 && room[k] <= full[k] * M.CLAWBACK_MAX_SHARE, `${s.id}/${level}: never more than half of a cap`)
        assert.ok(full[k] - room[k] >= spend[k], `${s.id}/${level}: the cut ${k} cap still covers the table's best answer`)
        assert.equal(room[k] % 1000, 0, "whole thousands")
      }
      /* Enumerate all 27 combinations on the most reduced caps. */
      const cut = { capex: room.capex, opex: room.opex }
      const zone = M.allBoards(s.id, level, cut).filter((b) => b.inZone)
      assert.ok(zone.length >= 1, `${s.id}/${level}: ${zone.length} in-zone answers on the most reduced caps`)
      assert.ok(zone.some((b) => JSON.stringify(b.choices) === JSON.stringify(build)), "the protected answer is one of them")
      for (const b of zone) assert.ok(b.allowed && b.seconds >= 0.25 && b.caps.every((c) => c.over === 0) && b.breaches.length === 0)
      const bestSeconds = Math.max(...zone.map((b) => b.seconds))
      rows.push(`${level} ${s.id}: room ${money(room.capex)} / ${money(room.opex)}, ${zone.length} in zone (FIT ${Math.min(...zone.map((b) => b.fit))}–${Math.max(...zone.map((b) => b.fit))}, up to ${bestSeconds.toFixed(2)} s)`)
    }
  }
  console.log(`[budget] the most a table's caps can be cut (CapEx / OpEx), and what is still winnable there:\n  ${rows.join("\n  ")}`)
  /* The figures the README quotes. */
  const table = Object.fromEntries(LEVELS.map((level) => [level, IDS.map((id) => MONEY.map((k) => M.clawbackRoom(id, level).room[k] / 1000))]))
  assert.deepEqual(table, {
    tight: [[255, 75], [1445, 135], [425, 10], [60, 125]],
    standard: [[300, 180], [1700, 380], [500, 160], [600, 200]],
    generous: [[375, 355], [2125, 895], [625, 410], [1500, 312]],
  })

  /* And whatever a team actually did before: every order of the four tables, the three before playing the dearest settings there are. The table left is never cut past its room, so it is winnable. */
  const dearest = (id, level) => M.allBoards(id, level).sort((a, b) => b.caps[0].used + b.caps[1].used - a.caps[0].used - a.caps[1].used)[0].choices
  const orders = IDS.flatMap((a) => IDS.filter((b) => b !== a).flatMap((b) => IDS.filter((c) => c !== a && c !== b).map((c) => [a, b, c, IDS.find((d) => ![a, b, c].includes(d))])))
  assert.equal(orders.length, 24)
  let worstTotal = 0
  for (const level of LEVELS) {
    for (const order of orders) {
      const [last] = order.slice(-1)
      const spent = Object.assign({}, ...order.slice(0, 3).map((id) => dearest(id, level)))
      const t = team(spent, order.slice(0, 3))
      const ledger = M.budgetLedger(t, level)
      const cut = ledger.cuts[last]
      for (const k of MONEY) assert.ok(cut[k] <= M.clawbackRoom(last, level).room[k])
      const open = M.allBoards(last, level, cut).filter((b) => b.inZone)
      assert.ok(open.length >= 1, `${level}: after the worst at ${order.slice(0, 3).join(", ")}, ${last} still has an in-zone answer`)
      /* The outlook on those caps agrees: with nothing locked, every target is still open and no cap is out of reach. */
      const look = M.outlook(last, {}, level, cut)
      assert.ok(look.targets.every((x) => x.state === "open") && look.caps.every((c) => c.state !== "over"))
      for (const id of ledger.blown) assert.ok(ledger.tables[id].penalty >= 0.1 && ledger.tables[id].penalty <= 0.4, `one table costs 0.10 to 0.40 s (${ledger.tables[id].penalty})`)
      worstTotal = Math.min(worstTotal, M.teamScore(t, level).seconds)
    }
  }
  assert.ok(worstTotal >= -1.2 && worstTotal < -0.6, `three blown budgets in a row cost ${worstTotal} s at worst: a lot, and bounded`)
})

test("a team that blew one budget ends clearly behind its twin that did not, on the ladder and in the car, and can still win ground back", () => {
  const order = ["oem", "network", "dc", "compute"]
  const clean = { id: "t1", color: "#111111", ...team(GOOD, order), name: "Clean" }
  /* The twin blows OEMs first, then makes the best of its reduced caps at the three other tables. */
  const blownChoices = { ...OEM_BLOWN }
  for (const id of order.slice(1)) {
    const cut = M.tableResult(team(blownChoices, order.slice(0, order.indexOf(id))), id).cut
    assert.ok(cut.capex > 0, `${id} opens on a reduced CapEx cap`)
    Object.assign(blownChoices, M.allBoards(id, "standard", cut).filter((b) => b.inZone).sort((a, b) => b.fit - a.fit)[0].choices)
  }
  const blown = { id: "t2", color: "#222222", ...team(blownChoices, order), name: "Blown" }
  /* A twin that ignored the reduced caps and played the reference answers anyway. */
  const careless = { id: "t3", color: "#333333", ...team({ ...GOOD, ...OEM_BLOWN }, order), name: "Careless" }
  const idle = { id: "t4", color: "#444444", name: "Idle", choices: {} }
  const state = { settings: { budget: "standard", stations: IDS }, teams: [idle, careless, blown, clean] }
  const rows = Object.fromEntries(M.standings(state).map((r) => [r.team.name, r]))

  /* The ladder. */
  assert.deepEqual(["network", "dc", "compute"].map((id) => rows.Blown.tables[id].inZone), [true, true, true], "the three other tables can still be won on their reduced caps")
  assert.equal(rows.Blown.tables.oem.seconds, -0.35)
  assert.deepEqual([rows.Clean.position, rows.Blown.position, rows.Idle.position, rows.Careless.position], [1, 2, 3, 4])
  const gap = Math.round((rows.Clean.seconds - rows.Blown.seconds) * 100) / 100
  assert.ok(gap >= 0.6 && gap <= 0.8, `the blown budget costs ${gap} s per lap against the twin: what OEMs would have found, and the penalty`)
  assert.ok(rows.Blown.seconds >= 0.5, `and the team still has ${rows.Blown.seconds} s: three tables in the zone count for more than one budget blown`)
  assert.ok(rows.Careless.seconds < 0 && rows.Careless.blown === 2, "ignoring the reduced caps as well ends behind a team that did nothing")
  assert.equal(rows.Clean.blown, 0)

  /* The car: that table's attribute is down 3% and the car is held at the start, as for any table that is not allowed. */
  const car = carFor(blown)
  const consistency = car.attributes.find((a) => a.id === "consistency")
  assert.deepEqual([consistency.pct, consistency.breach, consistency.line], [-3, true, "Consistency −3.0%: OEMs budget blown"])
  assert.deepEqual([car.hold, car.breaches], [1.5, 1])
  assert.ok(car.attributes.filter((a) => a.id !== "consistency").every((a) => a.pct >= 3), "the three tables in the zone still build a better car")

  /* The race on autopilot: behind the twin by a few seconds over three laps, ahead of the standard car. */
  const grid = teamsOnly(buildGrid(state, 1_800_000_000_000))
  const run = Object.fromEntries(grid.map((g) => [g.name, timelineFor(g).finishT]))
  const behind = run.Blown - run.Clean
  assert.ok(behind > 2 && behind < 6, `the blown budget costs ${behind.toFixed(2)} s over the race: firm, and within reach of a good drive`)
  assert.ok(run.Blown < run.Idle, `and the car is still quicker than one that played nothing (${run.Blown.toFixed(1)} against ${run.Idle.toFixed(1)} s)`)
  assert.ok(run.Careless - run.Clean < 10, `two blown budgets: ${(run.Careless - run.Clean).toFixed(2)} s behind, still in the race`)
  console.log(`[budget] one blown budget: ladder ${rows.Clean.seconds.toFixed(2)} → ${rows.Blown.seconds.toFixed(2)} s; race on autopilot ${run.Clean.toFixed(2)} → ${run.Blown.toFixed(2)} s (idle car ${run.Idle.toFixed(2)} s, two blown ${run.Careless.toFixed(2)} s)`)
})

test("the readout and What we learned say it: the overspend, the reduced caps, and how many teams stayed inside every budget", () => {
  const order = ["oem", "network", "dc", "compute"]
  const blown = team({ ...OEM_BLOWN, ...pick("network") }, ["oem", "network"], { name: "Blown" })
  const clean = team(GOOD, order, { name: "Clean" })
  assert.equal(tableStory(blown, "oem").text, "Budget blown by $3.1M of CapEx: a 0.35 s time penalty, and less to spend at the other tables.")
  assert.equal(tableStory(blown, "network").text, "Finished in the zone. Played on caps reduced by $300k of CapEx.")
  assert.equal(tableStory(clean, "oem").text, "Finished in the zone.")
  const state = { settings: { budget: "standard", stations: IDS }, teams: [blown, clean, { name: "Idle", choices: {} }] }
  assert.equal(budgetLine(state), "1 of 2 teams stayed inside every budget; 1 blew one, took a time penalty and had less to spend at the other tables.")
  assert.equal(budgetLine({ ...state, teams: [clean] }), "1 of 1 team stayed inside every budget.")
  assert.equal(budgetLine({ ...state, teams: [{ name: "Idle", choices: {} }] }), "")
  const oem = learnedFor(state).find((l) => l.station === "oem")
  assert.deepEqual([oem.blown, oem.room], [1, "1 of 2 teams finished in the zone, 1 blew the budget (1 did not finish it)."])
})

test("the brief: short enough to read standing, the budget rule stated once, the caps left to the view, and nothing about the setup in use", () => {
  for (const s of C.STATIONS) {
    const core = B.briefCore(s.id)
    const words = B.briefCoreWordCount(s.id)
    assert.ok(words >= 250 && words <= 400, `${s.id}: ${words} words to read before choosing`)
    assert.equal(core.split(B.BUDGET_RULE).length - 1, 1, `${s.id}: the budget rule, once`)
    assert.ok(!/\b(today|currently|current|at the moment|at present|existing|incumbent|as it is now|in use)\b/i.test(core), `${s.id}: the brief does not describe the setup in use`)
    assert.ok(!/\$[\d.]+[kM]? (of )?(CapEx|OpEx) cap|cap of \$|caps?: \$/i.test(core), `${s.id}: the caps are not written into the brief: the view states them as they stand for the team`)
    /* Every setting's figures are there, and no line says which to pick. */
    for (const d of C.decisionsFor(s.id)) for (const o of d.options) assert.ok(core.includes(`${o.name}:`), `${s.id}: the brief gives ${o.name}`)
  }
  assert.match(B.BUDGET_RULE, /^One budget for your whole team\. Go over a cap at this table and you take a time penalty on the ladder, and the overspend comes out of the caps at the tables you have not finished yet\.$/)
  console.log(`[brief] words to read before choosing: ${C.STATIONS.map((s) => `${s.id} ${B.briefCoreWordCount(s.id)}`).join(", ")}`)
})
