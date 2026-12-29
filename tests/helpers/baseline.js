/**
 * A copy of the game data with a different standard setup, for the tests that prove a screen does
 * not depend on it: every dial's `today` is moved to the next of its three settings. Takes and
 * returns the source of public/js/catalog.js.
 */
import { DECISIONS } from "../../public/js/catalog.js"

export function permuteBaseline(source) {
  let moved = 0
  const out = source.replace(/(id: "(\w+)", station: "\w+", name: "[^"]+", today: ")(\w+)(")/g, (all, head, id, today, tail) => {
    const d = DECISIONS.find((x) => x.id === id)
    if (!d || d.today !== today) throw new Error(`catalog.js: ${id} is not a dial whose standard setting is ${today}`)
    moved++
    const next = d.options[(d.options.findIndex((o) => o.id === today) + 1) % d.options.length].id
    return `${head}${next}${tail}`
  })
  if (moved !== DECISIONS.length) throw new Error(`catalog.js: found ${moved} of ${DECISIONS.length} dials`)
  return out
}
