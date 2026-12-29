/**
 * How a team gets through a table in the browser tests: past the brief that comes first, and
 * through "Are you sure?" for every choice. Each step waits for what it needs, never for a time.
 */

/** Wait for the table a team has just opened, going on from the brief if it is shown first. Returns true when the brief was shown. */
export async function toChoices(page, ms = 8000) {
  await page.waitFor(`document.getElementById("briefGo") || document.getElementById("tableBoard") || document.getElementById("verdict")`, ms, "the brief, the table or the verdict")
  const brief = await page.evaluate(`Boolean(document.getElementById("briefGo"))`)
  if (brief) {
    await page.click("#briefGo")
    await page.waitFor(`document.getElementById("tableBoard")`, ms, "the choices after the brief")
  }
  return brief
}

export const optionSelector = (dial, option) => `.dial[data-dial="${dial}"] .seg-btn[data-option="${option}"]`

/** Tap a setting: "Are you sure?" opens, and is ready to be answered (it ignores taps for a moment, so that a double tap cannot lock). */
export async function tapSetting(page, dial, option, ms = 8000) {
  await page.click(optionSelector(dial, option))
  await page.waitFor(`document.querySelector("#sureDialog .sure:not(.fresh)")`, ms, `"Are you sure?" for ${dial}, ready to be answered`)
}

/** Choose a setting the way a team does: tap it, then Lock it in. Waits until the lock shows (or the verdict, on the third). */
export async function choose(page, dial, option, ms = 8000) {
  await tapSetting(page, dial, option, ms)
  await page.click("#sureLock")
  await page.waitFor(`!document.getElementById("sureDialog") && (document.querySelector(${JSON.stringify(`${optionSelector(dial, option)}.on`)}) || document.getElementById("verdict"))`, ms, `${dial} to lock on ${option}`)
}
