/**
 * The four briefs: what a team reads first at each table, and goes back to before it locks a
 * choice. Plain English, round numbers, and every figure a careful reader needs, short enough to
 * read standing at a table. They state the problem, the rules and the facts of each setting,
 * never which setting to pick, and never what the customer has today: connecting a rule to a
 * setting is the team's job, and the verdict teaches the rest. Every figure is the game's own (see
 * catalog.js). The table's caps are not written here: the view states them, as they stand for the
 * team reading (the host's budget level, less anything an overspend elsewhere has taken).
 *
 * Shape per table: situation → what the team wants → the rules → the three decisions (one line per
 * setting, by the setting's id: the view lists them in the order that team's dial shows them) →
 * how a provider helps → words to know (the last two are further reading). Pure data;
 * briefview.js renders it.
 */
import { decision } from "./catalog.js"

/** One decision: its name and question come from the catalog, so the brief and the dial always agree. `settings` is one line per setting id. */
const d = (id, settings, tradeOff) => ({ id, name: decision(id).name, what: decision(id).what, settings, tradeOff })
const w = (term, gloss) => ({ term, gloss })

export const BRIEFS = {
  network: {
    title: "Connectivity brief",
    situation: [
      "Every lap, the car streams data to the garage, and the garage sends it on to the strategists at the factory. They decide when to pit and which tyres to fit. The link from the track to the factory is the pit wall's lifeline.",
    ],
    wants: [
      "Data at the factory in 120 ms or less (round trip).",
      "The link up 99.9% of the race weekend or better.",
      "Every choice legal under the FIA rules.",
    ],
    rules: [
      "The FIA wants two encrypted tunnels on separate paths between track and factory [FIA 5.3].",
      "Car data must leave the garage on the wired umbilical, never over Wi-Fi [FIA 5.2].",
    ],
    decisions: [
      d("link", {
        satellite: "Two paths + satellite: $300k CapEx, $380k a year, up 99.99% of the time.",
        redundant: "Two diverse paths: $150k CapEx, $220k a year, up 99.9% of the time.",
        single: "Single tunnel: $50k CapEx, $100k a year, up 99.0% of the time.",
      }, "More paths mean fewer dropped calls, but each path costs money every year."),
      d("path", {
        public: "Public internet: free to build, $30k a year, about 180 ms.",
        crossconnect: "Private cross-connect: $100k CapEx, $250k a year, about 95 ms.",
        darkfibre: "Dark fibre: $400k CapEx, $450k a year, about 70 ms.",
      }, "The faster the route, the more it costs. This sets most of the latency: add the garage figure below to get your total."),
      d("garage", {
        umbilical: "Wired umbilical: no CapEx, $50k a year, adds about 15 ms.",
        edge: "Umbilical + edge cache: $250k CapEx, $100k a year, saves about 20 ms.",
        wifi: "Garage Wi-Fi: no cost, saves about 15 ms.",
      }, "Each way out of the garage has its own speed and its own price."),
    ],
    provider: [
      "Carriers and connectivity partners sell two diverse fibre routes and satellite backup as one managed service, so the customer does not build or monitor the links.",
      "A carrier-neutral data centre offers a private cross-connect: steady low latency without laying fibre.",
    ],
    words: [
      w("Latency", "The time a message takes to go there and back, in milliseconds (ms). Lower is better."),
      w("Availability", "The share of time the link is working. 99.9% means about nine minutes down over a race weekend."),
      w("Encrypted tunnel", "A protected connection over a network, so nobody else can read the data."),
      w("Cross-connect", "A private cable inside a data centre between the customer and the network, bypassing the public internet."),
      w("Dark fibre", "A fibre line leased for the customer's exclusive use."),
      w("Edge cache", "A small store of data in the garage that keeps telemetry flowing if the link blips."),
      w("CapEx", "Money spent once, up front, on equipment. OpEx is what is paid every year to run things."),
    ],
  },

  oem: {
    title: "OEMs brief",
    situation: [
      "The factory's servers are due a refresh this season, but the FIA's cost cap limits what the team can spend, and the first race is only a few months away.",
    ],
    wants: [
      "At least twice (2.0×) the old servers' performance.",
      "A failed node fixed within 4 hours on a race weekend.",
      "Hardware delivered in 12 weeks or less, before the first race.",
    ],
    rules: [
      "Everything bought outright counts against the CapEx envelope; anything paid monthly or yearly counts as OpEx under the $215M cost cap.",
    ],
    decisions: [
      d("vendor", {
        dell: "Dell: servers held in stock. $2.4M, 1.4× the old servers' performance, delivered in 4 weeks.",
        hpe: "HPE: its latest servers, built to order. $4.0M, 2.2× performance, 10 weeks (4 weeks with GreenLake, because HPE holds the stock).",
        lenovo: "Lenovo: its newest GPU systems, built to order. $6.5M, 3.2× performance, 18 weeks.",
      }, "The three quotes differ in size: the bigger system is faster, dearer and slower to arrive."),
      d("payment", {
        buy: "Buy outright: the whole price this year, from CapEx.",
        lease: "Lease: no CapEx; about 32% of the price every year as OpEx, over three years.",
        aas: "HPE GreenLake: as-a-service. No CapEx; about 35% of the price every year, and HPE bundles support. Only HPE offers it: with Dell or Lenovo it is priced as a lease.",
      }, "Buying spends the envelope in one go; leasing and GreenLake move the cost into the yearly cap."),
      d("support", {
        basic: "Basic: parts by post, fixed in about 72 hours; adds 2% a year.",
        nbd: "Next business day: an engineer the next working day, fixed in about 24 hours; adds 4% a year.",
        "4h": "4-hour, 24/7: an engineer and parts on site within 4 hours; adds 6% a year (2% under GreenLake).",
      }, "Faster cover costs more every year."),
    ],
    provider: [
      "OEMs offer leasing and as-a-service so the customer refreshes now and pays monthly, inside the cost cap, with support included.",
      "With GreenLake, HPE holds the stock, which is why as-a-service hardware arrives in weeks rather than months.",
    ],
    words: [
      w("OEM", "The maker of the servers: here Dell, HPE or Lenovo."),
      w("CapEx envelope", "The FIA's four-year limit on money spent up front on equipment."),
      w("OpEx", "What is paid every year to run things, counted under the $215M cost cap."),
      w("Lease", "Paying for hardware yearly over a fixed term instead of buying it."),
      w("As-a-service", "Hardware supplied, supported and paid for monthly, like a subscription."),
      w("GreenLake", "HPE's as-a-service programme. Dell and Lenovo do not offer it."),
      w("Lead time", "The weeks between ordering hardware and having it on site."),
      w("Node", "One server in the cluster."),
    ],
  },

  dc: {
    title: "Datacenter & Power brief",
    situation: [
      "The team's 400 kW simulation cluster has to live somewhere with enough power and cooling. Hot chips on weak cooling slow down, and a single power failure in a race week would stop the strategists cold.",
    ],
    wants: [
      "Power and cooling for 100% of the cluster's need.",
      "A PUE of 1.30 or less, so power goes to chips, not fans.",
      "N+1 backup on power and cooling.",
    ],
    rules: [
      "Race-critical infrastructure needs N+1 power and cooling [FIA 4.1].",
      "The site's own power supply is a limit too: a cluster that needs more than the site supplies is not allowed.",
      "Your yearly power bill is roughly: cluster kW × PUE × the site's price per kW.",
    ],
    decisions: [
      d("location", {
        cheap: "Cheap-power region: no CapEx, $900 per kW a year, a 2,000 kW supply, PUE −0.05, one grid feed.",
        factory: "Factory server room: $300k to fit out, $1,500 per kW a year, a 300 kW supply, PUE +0.10, one power feed.",
        colo: "Colo near the factory: no CapEx, $1,900 per kW a year, a 1,500 kW supply, N+1 power and cooling.",
      }, "The site decides the power price, how much power there is and what backs it up."),
      d("cooling", {
        air: "Air: no CapEx, cools 280 kW, PUE 1.50.",
        reardoor: "Rear-door water: $400k, cools 450 kW, PUE 1.30.",
        liquid: "Direct-to-chip liquid: $750k, cools 800 kW, PUE 1.12.",
      }, "Better cooling costs more up front but cuts every year's power bill through a lower PUE."),
      d("power", {
        cap85: "Capped at 85%: the cluster needs 340 kW and runs about 4% slower.",
        rated: "Rated power: the cluster needs 400 kW.",
        boost: "Max boost: the cluster needs 440 kW and runs about 5% faster.",
      }, "Running harder needs more cooling and costs more every year; a cap trims the bill."),
    ],
    provider: [
      "A colo with liquid-ready halls gives the customer N+1 power and cooling as a monthly service, instead of a building project.",
      "Providers meter power per rack, so a power cap turns straight into a lower bill.",
    ],
    words: [
      w("kW", "Kilowatts: how much power the cluster draws. 400 kW is about 300 homes."),
      w("PUE", "Power usage effectiveness: total site power divided by chip power. 1.30 means 30% extra goes on cooling and losses."),
      w("N+1", "One spare of everything critical (power feed, chiller), so one failure changes nothing."),
      w("Colo", "A colocation data centre: the customer rents space, power and cooling in someone else's hall."),
      w("Direct-to-chip liquid", "Cold plates with liquid flowing through them, bolted onto each chip."),
      w("CapEx", "Money spent once, up front. OpEx is what is paid every year."),
    ],
  },

  compute: {
    title: "CFD Supercomputer brief",
    situation: [
      "Aero gains come from CFD: simulating airflow over the car thousands of times a season. The FIA caps how much computing each team may use, so the cluster must do the most work inside that cap, with every node kept busy.",
    ],
    wants: [
      "At least 10 design cycles a week.",
      "Compute at 100% of the FIA cap or less.",
      "Nodes kept fed with data 90% of the time or more.",
    ],
    rules: [
      "The FIA measures every team's CFD compute and caps it [FIA 2.4]. Going over the cap is a breach, however fast the cluster is.",
      "GPUs are billed at their peak FP64 rate whatever precision they run, so they use up the allowance faster [FIA 2.2].",
      "The hall supplies 400 kW: a cluster that needs more is not allowed.",
    ],
    decisions: [
      d("size", {
        small: "8 nodes: one rack.",
        medium: "16 nodes: two racks.",
        large: "28 nodes: four racks.",
      }, "Cycles a week, cost, power and the share of the FIA cap all scale with the node count."),
      d("chips", {
        cpu: "CPU only: $150k, $15k a year, 10 kW, about 0.75 cycles a week, 5.6% of the FIA cap.",
        mixed: "AMD CPU + GPU: $150k, $15k a year, 13 kW, about 0.9 cycles a week, 5.3% of the cap. AMD's CPUs and its GPU partition both run the solver in FP64.",
        gpu: "GPU heavy: $300k, $35k a year, 18 kW, 1 cycle a week, 6.5% of the cap.",
      }, "Multiply each figure by the node count to get the cluster's cycles, cost, power and share of the cap."),
      d("storage", {
        cache: "Parallel + flash cache: $900k, $90k a year; feeds 40 CPU nodes or 17 GPU nodes.",
        parallel: "Parallel file system: $600k, $60k a year; feeds 30 CPU nodes, 20 AMD CPU + GPU nodes or 13 GPU nodes.",
        basic: "Office NAS: $150k, $20k a year; feeds about 10 CPU nodes or 4 GPU nodes.",
      }, "Storage must keep up with the nodes you buy, or expensive nodes sit idle."),
    ],
    provider: [
      "Partners size the cluster to the FIA cap, so no paid-for node sits idle, and benchmark the customer's CFD code to pick the chips that do the most inside it.",
      "FP64 is the opening: chips that do more double-precision work for each unit of the allowance, such as AMD's CPUs with a GPU partition, give more cycles inside the same cap.",
      "A storage partner's parallel file system keeps every node fed at full speed.",
    ],
    words: [
      w("CFD", "Computational fluid dynamics: simulating airflow over the car on computers instead of in a wind tunnel."),
      w("Design cycle", "One round of simulating a design change and reading the result."),
      w("Compute cap", "The FIA's limit on how much computing power a team may use for CFD each period."),
      w("Node", "One server in the cluster."),
      w("GPU", "A graphics processor used for maths-heavy computing; fast, but billed at its peak rate by the FIA."),
      w("FP64", "Double-precision maths: what CFD needs, and the rate the FIA uses to measure every chip."),
      w("Parallel file system", "Storage spread across many servers so hundreds of nodes can read at once."),
      w("Flash cache", "Fast solid-state storage in front of the main store, for the hottest data."),
    ],
  },
}

export const briefFor = (stationId) => BRIEFS[stationId] || null

/**
 * The budget rule, as every brief and every mission card states it: once, plainly, before a team
 * chooses. It says what overspending costs, not which settings are dear (their costs are on them).
 */
export const BUDGET_RULE = "One budget for your whole team. Go over a cap at this table and you take a time penalty on the ladder, and the overspend comes out of the caps at the tables you have not finished yet."

/** A decision's settings in the order given (a team's own order of the dial), or the catalog's. */
export const settingLines = (dec, order = decision(dec.id).options) => order.map((o) => dec.settings[o.id])

/** What a team reads before it chooses, in reading order: the brief without its further reading (for word counts and tests). */
export function briefCore(stationId) {
  const b = briefFor(stationId)
  if (!b) return ""
  const parts = [b.title, ...b.situation, ...b.wants, ...b.rules, BUDGET_RULE]
  for (const dec of b.decisions) parts.push(dec.name, dec.what, ...settingLines(dec), dec.tradeOff)
  return parts.join(" ")
}

/** Every sentence of a brief, further reading included. */
export function briefText(stationId) {
  const b = briefFor(stationId)
  if (!b) return ""
  return [briefCore(stationId), ...b.provider, ...b.words.map((x) => `${x.term}: ${x.gloss}`)].join(" ")
}

const words = (text) => text.split(/\s+/).filter(Boolean).length
export const briefCoreWordCount = (stationId) => words(briefCore(stationId))
