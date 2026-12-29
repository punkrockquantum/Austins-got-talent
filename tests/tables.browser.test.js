/**
 * Two things a team must be able to trust at a table, in a real (headless) Chrome:
 * - before the verdict, nothing on its screen depends on the customer's setup as it stands: the same
 *   pages served with a different standard setup render exactly the same, attribute for attribute;
 * - a blown budget is said everywhere a result is shown: the verdict, the hub, the next table's
 *   mission card and cap bars, the Solutions Architect's phone, Host Controls and the projector.
 * Skipped when Chrome is not installed (set PODIUM_CHROME to point at one).
 */
import { test, before, after } from "node:test"
import assert from "node:assert/strict"
import { createServer } from "node:http"
import { mkdtemp, readFile, rm } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { createApp, DEFAULT_PINS } from "../server.mjs"
import * as C from "../public/js/catalog.js"
import { optionOrder } from "../public/js/model.js"
import { BUDGET_RULE } from "../public/js/briefs.js"
import { findChrome, launchChrome } from "./helpers/chrome.js"
import { toChoices, tapSetting, choose } from "./helpers/table.js"
import { permuteBaseline } from "./helpers/baseline.js"

const chromeBinary = findChrome()
const skip = chromeBinary ? false : "Chrome is not installed (set PODIUM_CHROME)"
const TIMEOUT = 600_000
const IPAD = { width: 820, height: 1180 }
const PHONE = { width: 390, height: 844 }
const PROJECTOR = { width: 1280, height: 800 }

let chrome
const games = []
/** A game of its own on its own port; `rewrite` may replace a static file's text on the way out (the server itself is untouched). */
async function game(rewrite = {}) {
  const dir = await mkdtemp(join(tmpdir(), "podium-tables-"))
  const app = createApp({ dataDir: dir, env: {} })
  const server = createServer((req, res) => {
    const path = new URL(req.url, "http://x").pathname
    if (!rewrite[path]) return app.handle(req, res)
    res.writeHead(200, { "content-type": "text/javascript; charset=utf-8", "cache-control": "no-store" })
    res.end(rewrite[path])
  })
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve))
  const one = { app, dir, server, base: `http://127.0.0.1:${server.address().port}` }
  games.push(one)
  return one
}

before(async () => {
  if (skip) return
  chrome = await launchChrome(IPAD)
})
after(async () => {
  if (skip) return
  await chrome?.close()
  for (const g of games) {
    g.app.close()
    await new Promise((resolve) => g.server.close(resolve))
    await rm(g.dir, { recursive: true, force: true })
  }
})

const text = (page, selector) => page.evaluate(`document.querySelector(${JSON.stringify(selector)})?.textContent || ""`)
const count = (page, selector) => page.evaluate(`document.querySelectorAll(${JSON.stringify(selector)}).length`)

/**
 * Everything a page shows or carries: its whole markup (every class, data attribute, title and
 * aria text included), its visible text, what is drawn on any canvas, and where things are.
 * Scripts and the address of the server are left out; nothing else is.
 */
const SNAPSHOT = `(() => {
  const copy = document.documentElement.cloneNode(true)
  copy.querySelectorAll("script").forEach((s) => s.remove())
  const boxes = [...document.querySelectorAll("#tableBoard .gauge, #tableBoard .capbar, #tableBoard .dial, #tableBoard .seg-btn, #missionCard, #briefFirst, #sureDialog .sure, #hub .hub-tile")].map((n) => {
    const r = n.getBoundingClientRect()
    return [Math.round(r.left), Math.round(r.top), Math.round(r.width), Math.round(r.height)].join(",")
  })
  return JSON.stringify({ html: copy.outerHTML, text: document.body.innerText, canvases: [...document.querySelectorAll("canvas")].map((c) => c.toDataURL()), boxes, styles: [...document.querySelectorAll("#tableBoard [style], #hub [style]")].map((n) => n.getAttribute("style")) })
})()`
/** The snapshot once the page has stopped changing (bars and gauges ease to their values). */
async function snapshot(page, base) {
  let last = ""
  for (let i = 0; i < 60; i++) {
    const now = (await page.evaluate(SNAPSHOT)).split(base).join("http://game")
    if (now === last) return JSON.parse(now)
    last = now
    await new Promise((resolve) => setTimeout(resolve, 120))
  }
  throw new Error("the page never came to rest")
}
/** Where two snapshots first differ, for a failure message a person can read. */
function difference(a, b) {
  for (const key of Object.keys(a)) {
    const [x, y] = [JSON.stringify(a[key]), JSON.stringify(b[key])]
    if (x === y) continue
    let i = 0
    while (x[i] === y[i]) i++
    return `${key} differs: …${x.slice(Math.max(0, i - 80), i + 80)}… against …${y.slice(Math.max(0, i - 80), i + 80)}…`
  }
  return ""
}
/** Words and markers that would say which setting is the one in use: none may be on a team's screen before its verdict. */
const TELLS = /\btoday|\bcurrent|\bbaseline|\bexisting\b|\bincumbent|\bin use\b|\bas it is\b|\bstatus quo\b|\bstandard setup\b|\bwhat you have\b|\bnow:\s|\bghost\b|data-today|is-today|aria-current/i

test("before the verdict the table does not depend on the customer's setup as it stands: served with a different one, the brief, the dials, the board, the scene, Are you sure? and the hub render identically at none, one and two locks; the comparison arrives with the verdict", { skip, timeout: TIMEOUT }, async () => {
  const source = await readFile(new URL("../public/js/catalog.js", import.meta.url), "utf8")
  const real = await game()
  const moved = await game({ "/js/catalog.js": permuteBaseline(source) })
  const pages = [await chrome.page(), await chrome.page()]
  const bases = [real.base, moved.base]
  const dials = C.decisionsFor("network")
  /* The first dial is locked on the setting in use in the real game, the second on the one in use in the other game: each game has one dial locked on "its" setting and one not. */
  const nextOf = (d) => d.options[(d.options.findIndex((o) => o.id === d.today) + 1) % 3].id
  const locks = [[dials[0].id, dials[0].today], [dials[1].id, nextOf(dials[1])], [dials[2].id, dials[2].options.find((o) => o.id !== dials[2].today && o.id !== nextOf(dials[2])).id]]
  const seen = []
  /** Take the same step on both pages, then compare everything they show. */
  async function same(label, step) {
    const shots = []
    for (const [i, page] of pages.entries()) {
      /* A page in the background does not draw: each is brought to the front for its step and its picture. */
      await page.front()
      if (step) await step(page, bases[i])
      shots.push(await snapshot(page, bases[i]))
    }
    assert.equal(difference(shots[0], shots[1]), "", `${label}: the two games show the same`)
    assert.ok(shots[0].html.length > 2000 && shots[0].text.length > 100, `${label}: there is a page to compare`)
    const tell = `${shots[0].html}\n${shots[0].text}`.match(TELLS)
    assert.equal(tell, null, `${label}: nothing says or marks what is in use${tell ? ` (found “${tell[0]}” in …${`${shots[0].html}\n${shots[0].text}`.slice(Math.max(0, tell.index - 90), tell.index + 60)}…)` : ""}`)
    seen.push(label)
    return shots[0]
  }
  try {
    /* The other game really is a different one: its catalog has every dial's setting in use moved. */
    await pages[1].goto(`${moved.base}/station.html?station=network`)
    const theirs = await pages[1].evaluate(`import("/js/catalog.js").then((c) => JSON.stringify(c.BASELINE_CHOICES))`)
    assert.notDeepEqual(JSON.parse(theirs), C.BASELINE_CHOICES)
    for (const d of C.DECISIONS) assert.notEqual(JSON.parse(theirs)[d.id], d.today)

    const first = await same("the brief, first", async (page, base) => {
      await page.goto(`${base}/station.html?station=network`)
      await page.waitFor(`document.getElementById("teamName")`, 8000, "the Add your team box")
      await page.type("#teamName", "Red Kites")
      await page.click("#addTeam")
      await page.waitFor(`document.getElementById("briefFirst")`, 8000, "the brief, first")
    })
    assert.ok(first.text.includes(BUDGET_RULE))
    const none = await same("the choices, nothing locked", async (page) => {
      await page.click("#briefGo")
      await page.waitFor(`document.querySelectorAll("#tableBoard .dial").length === 3`, 8000, "three dials")
    })
    assert.equal(none.boxes.length > 15, true, "gauges, bars, dials and settings were measured")
    /* Each dial is in the team's own order, the same in both games. */
    const order = await pages[0].evaluate(`JSON.stringify([...document.querySelectorAll("#tableBoard .dial")].map((d) => [...d.querySelectorAll(".seg-btn")].map((b) => b.dataset.option)))`)
    assert.deepEqual(JSON.parse(order), dials.map((d) => optionOrder({ name: "Red Kites" }, d.id).map((o) => o.id)))
    await same("the brief, one tap away", async (page) => {
      await page.click("#briefBtn")
      await page.waitFor(`document.getElementById("briefDrawer")`, 5000, "the brief drawer")
    })
    await same("back at the choices", async (page) => {
      await page.click("#briefClose")
      await page.waitFor(`!document.getElementById("briefDrawer")`, 5000, "the drawer to close")
    })
    /* Are you sure? for each setting of a dial: the same in both games, and the same words whichever setting was tapped. */
    const sheets = []
    for (const o of dials[0].options) {
      const sheet = await same(`Are you sure? for ${o.id}`, (page) => tapSetting(page, dials[0].id, o.id))
      sheets.push(await pages[0].evaluate(`document.querySelector("#sureDialog .sure").innerText`))
      assert.ok(sheet.text.includes("Are you sure?"))
      await same(`closed without locking (${o.id})`, async (page) => {
        await page.keyDown("Escape")
        await page.keyUp("Escape")
        await page.waitFor(`!document.getElementById("sureDialog")`, 5000, "the sheet to close")
      })
    }
    assert.equal(new Set(sheets.map((s, i) => s.replace(dials[0].options[i].name, "…"))).size, 1, "the sheet's words are the same for all three settings, but for the name tapped")

    await same("one lock", (page) => choose(page, ...locks[0]))
    await same("two locks", (page) => choose(page, ...locks[1]))
    await same("Are you sure? for the third", (page) => tapSetting(page, ...locks[2]))
    await same("the third not locked", async (page) => {
      await page.click("#sureClose")
      await page.waitFor(`!document.getElementById("sureDialog")`, 5000, "the sheet to close")
    })
    await same("after a reload with two locks", async (page, base) => {
      await page.goto(`${base}/station.html?station=network`)
      await page.waitFor(`document.querySelectorAll("#tableBoard .seg-btn.on").length === 2`, 8000, "the two locks after a reload")
    })
    const hub = await same("the hub, with a table part-way", async (page, base) => {
      await page.goto(`${base}/station.html`)
      await page.waitFor(`document.querySelectorAll("#hub .hub-tile").length === 4`, 8000, "the hub")
    })
    assert.ok(hub.text.includes("2 of 3"), "the hub says how far the table is")
    await same("another table, nothing locked", async (page, base) => {
      await page.goto(`${base}/station.html?station=dc`)
      await toChoices(page)
      await page.waitFor(`document.querySelectorAll("#tableBoard .dial").length === 3`, 8000, "three dials")
    })
    assert.equal(seen.length, 17)

    /* The third lock: the verdict, and with it the comparison with the setup in use, which is where the two games differ. */
    const verdicts = []
    for (const [i, page] of pages.entries()) {
      await page.front()
      await page.goto(`${bases[i]}/station.html?station=network`)
      await page.waitFor(`document.querySelectorAll("#tableBoard .seg-btn.on").length === 2`, 8000, "the two locks")
      await choose(page, ...locks[2])
      await page.waitFor(`document.getElementById("todayCard")`, 8000, "the verdict, with the comparison")
      verdicts.push(await text(page, "#todayCard"))
    }
    assert.match(verdicts[0], /today/, "after the verdict the comparison with today is there")
    assert.notEqual(verdicts[0], verdicts[1], "and it is the one thing that depends on the setup in use")
    assert.match(verdicts[0], new RegExp(`You kept one of the customer's settings: ${dials[0].name}`))
    assert.match(verdicts[1], new RegExp(`You kept one of the customer's settings: ${dials[1].name}`))
    for (const page of pages) assert.deepEqual(page.errors, [], "no JavaScript errors")
  } finally {
    for (const page of pages) await page.close()
  }
})

test("a blown budget is said where a team will see it: the verdict, the hub, the next table's brief, mission card and cap bars; and to the Solutions Architect, the host and the room", { skip, timeout: TIMEOUT }, async () => {
  const { base } = await game()
  const page = await chrome.page()
  const post = async (path, body) => (await fetch(base + path, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) })).json()
  try {
    /* A second team that stays inside its budget, for the ladder. */
    const clean = (await post("/api/teams", { name: "Clean" })).team
    for (const [key, value] of Object.entries({ vendor: "tier1", payment: "aas", support: "4h" })) await post(`/api/teams/${clean.id}/choices`, { station: "oem", choices: { [key]: value } })

    await page.goto(`${base}/station.html?station=oem`)
    await page.waitFor(`document.getElementById("teamName")`, 8000, "the Add your team box")
    await page.type("#teamName", "Spender")
    await page.click("#addTeam")
    await page.waitFor(`document.getElementById("briefFirst")`, 8000, "the brief, first")
    assert.ok((await text(page, "#briefFirst")).includes(BUDGET_RULE), "the rule is in the brief a team reads before choosing")
    await toChoices(page)
    assert.equal(await text(page, "#missionBudget"), BUDGET_RULE, "and on the mission card")
    assert.equal(await count(page, "#missionCut"), 0, "full caps: nothing to say yet")
    await choose(page, "vendor", "dgx")
    await choose(page, "payment", "buy")
    /* Two locks already settle it: the bar says so before the third, in the same place and height as any other state. */
    assert.equal(await text(page, '#tableBoard .capbar[data-cap="capex"] .capbar-consequence'), "Over the cap whatever you choose next.")
    await choose(page, "support", "4h")
    await page.waitFor(`document.getElementById("budgetCard")`, 8000, "the verdict, with the budget card")

    /* The verdict: what it cost here, and what it costs elsewhere. */
    assert.equal(await text(page, "#verdictStatus"), "Budget blown")
    assert.deepEqual([await text(page, "#verdictSeconds"), await text(page, "#verdictSecondsLabel")], ["−0.35 s", "time penalty per lap"])
    assert.equal(await text(page, "#verdictHeadline"), "Over by $3.1M of CapEx: a time penalty of 0.35 s per lap, and less to spend at your other tables.")
    assert.equal(await text(page, "#budgetCard h3"), "Budget blown")
    assert.equal(await text(page, "#verdictPenalty"), "Here: 0.35 s time penalty per lap. You went over by $3.1M of CapEx (91% of the CapEx cap). The penalty runs from 0.10 s for any overspend to 0.30 s at half the cap or more.")
    assert.equal(await text(page, "#verdictClawback"), "At your other tables: the overspend comes out of their caps: $300k of CapEx at Connectivity, $500k of CapEx at Datacenter & Power and $600k of CapEx at CFD Supercomputer.")
    assert.equal(await text(page, "#verdictLost"), "$1.7M of CapEx could not be taken from any table, which adds 0.05 s to the penalty.")
    assert.equal(await count(page, "#makeYourCase"), 0, "no upgrade to argue for")
    assert.ok(await count(page, "#foundMore"), "and what would have found more time is shown")

    /* The hub, before the team walks on. */
    await page.click("#nextTable")
    await page.waitFor(`document.getElementById("hubBudgetNote")`, 8000, "the hub's budget note")
    assert.equal(await text(page, "#hubBudgetNote"), "Budget blown at OEMs: 0.35 s time penalty per lap.Less to spend at Connectivity ($300k of CapEx less), Datacenter & Power ($500k of CapEx less) and CFD Supercomputer ($600k of CapEx less).")
    assert.deepEqual([await text(page, "#hubSeconds"), await text(page, "#hubPosition")], ["−0.35 s", "P2"])
    assert.equal(await text(page, '.hub-tile[data-station="dc"] .budget-tag'), "Budget reduced by $500k of CapEx after the overspend at OEMs.")
    assert.equal(await count(page, "#hub .budget-tag"), 3, "each table still to play says so")
    assert.ok((await text(page, '.hub-tile[data-station="oem"] .hub-tile-status')).includes("budget blown"))

    /* The next table: its brief and its mission card state the caps as they now stand, and the bars are drawn against them. */
    await page.click('.hub-tile[data-station="dc"]')
    await page.waitFor(`document.getElementById("briefFirst")`, 8000, "the next table's brief")
    assert.match(await text(page, "#briefFirst"), /This table's caps: \$500k of CapEx and \$1\.0M of yearly OpEx\. Budget reduced by \$500k of CapEx after the overspend at OEMs\./)
    await page.click("#briefGo")
    await page.waitFor(`document.getElementById("missionCut")`, 8000, "the mission card's budget line")
    assert.equal(await text(page, "#missionCut"), "Budget reduced by $500k of CapEx after the overspend at OEMs.")
    assert.match(await text(page, "#missionCaps"), /CapEx \$500k · OpEx \$1\.0M a year/)
    const bar = await text(page, '#tableBoard .capbar[data-cap="capex"]')
    assert.match(bar, /^CapEx vs this table's reduced cap\$0 to \$[\d.]+[kM] of \$500k/, `the CapEx bar is drawn against the reduced cap, and says so (${bar})`)
    assert.deepEqual(await page.evaluate(`[...document.querySelectorAll("#tableBoard .capbar.reduced")].map((b) => b.dataset.cap)`), ["capex"], "the OpEx and power bars are untouched")
    const hatch = await page.evaluate(`(() => { const r = document.querySelector('#tableBoard .capbar[data-cap="capex"] .capbar-cut').getBoundingClientRect(); const t = document.querySelector('#tableBoard .capbar[data-cap="capex"] .capbar-track').getBoundingClientRect(); return r.width / t.width })()`)
    assert.ok(hatch > 0.25 && hatch < 0.4, `the stretch taken off is drawn on the bar (${hatch.toFixed(2)} of its width: $500k on a scale of $1.6M)`)
    assert.match(await text(page, '#tableBoard .capbar[data-cap="opex"]'), /^Yearly OpEx vs this table's cap\$/)
    assert.ok(await page.evaluate(`document.documentElement.scrollWidth <= innerWidth + 1`), "nothing overflows")
    /* Playing the dearest site anyway is over the reduced cap; a cheaper answer that fits is in the zone. */
    await choose(page, "location", "colo")
    await choose(page, "cooling", "reardoor")
    await choose(page, "power", "cap85")
    await page.waitFor(`document.getElementById("verdict")`, 8000, "the verdict on reduced caps")
    assert.equal(await text(page, "#verdictStatus"), "In the zone", "a table on reduced caps can still be won")
    assert.equal(await text(page, "#verdictCut"), "You played this table on reduced caps. Budget reduced by $500k of CapEx after the overspend at OEMs.")
    assert.deepEqual(page.errors, [], "no JavaScript errors on the team's iPad")

    /* The projector: the ladder and the ticker. */
    const projector = await chrome.page(PROJECTOR)
    try {
      await projector.goto(`${base}/race.html`)
      await projector.waitFor(`document.querySelector('.lane.blown')`, 8000, "the ladder to mark the team")
      assert.ok((await text(projector, "#resultsTicker")).includes("Spender blew the budget at OEMs: 0.35 s time penalty, and less to spend at its other tables"), await text(projector, "#resultsTicker"))
      assert.equal(await count(projector, ".lane.blown"), 1)
      assert.equal(await text(projector, ".lane:not(.blown) .lane-pos"), "1", "the team that stayed inside its budget leads")
      assert.deepEqual(projector.errors, [])
    } finally {
      await projector.close()
    }

    /* Host Controls: the grid says what happened and which tables carry reduced caps. */
    const host = await chrome.page(PROJECTOR)
    try {
      await host.goto(`${base}/host.html`)
      await host.waitFor(`document.getElementById("pinInput")`, 8000, "the PIN field")
      await host.type("#pinInput", DEFAULT_PINS.host)
      await host.click("#loginGo")
      await host.waitFor(`document.querySelector("#hostControls .budget-tag")`, 8000, "the grid's budget notes")
      const grid = await text(host, "#hostControls")
      assert.ok(grid.includes("−0.35 s · budget blown"), "the cell of the blown table")
      assert.equal(await text(host, '.budget-tag[data-cut$="-compute"]'), "Caps reduced: $600k CapEx (overspend at OEMs)")
      assert.equal(await count(host, ".budget-tag[data-cut]"), 3, "the two tables still to play, and the one that was played on reduced caps")
      assert.deepEqual(host.errors, [])
    } finally {
      await host.close()
    }

    /* The Solutions Architect at OEMs sees the blown budget by name; at the next table, who is coming on reduced caps. */
    const sa = await chrome.page(PHONE)
    try {
      await sa.goto(`${base}/host.html`)
      await sa.waitFor(`document.getElementById("pinInput")`, 8000, "the PIN field")
      await sa.type("#pinInput", DEFAULT_PINS.leader)
      await sa.type("#architectTable", "oem")
      await sa.click("#saLoginGo")
      await sa.waitFor(`document.querySelectorAll("#saCards .sa-card").length === 2`, 8000, "the two teams that finished OEMs")
      const card = await sa.evaluate(`[...document.querySelectorAll("#saCards .sa-card")].find((c) => c.textContent.includes("Spender")).innerText`)
      assert.match(card, /Budget blown/)
      assert.match(card, /−0\.35 s/)
      for (const name of ["NVIDIA DGX, newest", "Buy outright", "4-hour, 24/7"]) assert.ok(card.includes(name), `the SA sees the choice by name: ${name}`)
      assert.ok(card.includes("Not in the zone, so no upgrade: Budget blown: over the CapEx cap by $3.1M · 0.35 s time penalty · $300k CapEx at Connectivity, $500k CapEx at Datacenter, $600k CapEx at CFD taken from its other tables"), card)
      assert.equal(await count(sa, "[data-upgrade-for]") , 1, "only the team in the zone can be given an upgrade")
      assert.ok(await sa.evaluate(`document.documentElement.scrollWidth <= innerWidth + 1`), "the SA view fits a phone")
      assert.deepEqual(sa.errors, [])
    } finally {
      await sa.close()
    }
  } finally {
    await page.close()
  }
})
