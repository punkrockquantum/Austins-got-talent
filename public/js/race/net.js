/**
 * The race over the network, for a page that shows it: the game's clock as this device reads it,
 * the live snapshot a few times a second and, from the browser that holds a car's seat, that car's
 * reports. One request at a time is enough: a report is answered with the live race. Plain HTTP,
 * nothing kept open.
 *
 * The page calls `exchange` on every frame; it sends only when a request is due, so the rate is the
 * same on a fast screen and a slow one, and a hidden page (which gets no frames) sends nothing.
 */
import { clockSync } from "/js/race/raceday.js"

/** How often the driver's browser reports (and reads the live race), and how often a spectator reads it. */
export const REPORT_MS = 250
export const WATCH_MS = 300
/** With no answer for this long, a driver is told the connection has gone. */
export const LOST_MS = 2500
/** After this many reports refused in a row the page stops reporting: the autopilot has the car. */
export const REFUSED_MAX = 5

/**
 * `onSeatLost` is called when the game says the seat is no longer this browser's, `onDone` when it
 * says the race is over (the page then reads the whole state again).
 */
export function raceFeed({ onSeatLost = () => {}, onDone = () => {} } = {}) {
  /** The game's clock on this device: every answer from the game corrects it, a late one never sets it back. */
  const sync = clockSync()
  let offset = 0
  let lastSend = 0
  /** The furthest this car has reported: backing out of a barrier never sends it backwards to the officials. */
  let reported = -Infinity

  async function ask(car, seat) {
    try {
      let res
      if (car) {
        reported = Math.max(reported, car.dist)
        const body = { team: seat.team, token: seat.token, d: Math.round(reported * 10) / 10, v: Math.round(Math.max(0, car.v) * 10) / 10, ft: car.finishT, l: Math.round(car.lat * 10) / 10, x: car.crash > 0 ? 1 : 0 }
        res = await fetch("/api/race/report", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) })
        /* The seat is no longer this browser's: watch instead. */
        if (res.status === 403) onSeatLost()
        feed.refused = res.status === 422 ? feed.refused + 1 : 0
      } else {
        res = await fetch("/api/race/live", { cache: "no-store" })
      }
      const data = await res.json()
      if (data && Number.isFinite(data.now)) {
        feed.lastAnswer = Date.now()
        offset = sync(data.now - Date.now())
        if (data.cars) feed.snap = { now: data.now, t: (data.now - data.startsAt) / 1000, cars: data.cars }
        if (data.done) onDone()
      }
    } catch {
      /* A dropped request is the next one's problem: the car keeps running here, and the server's autopilot covers a long gap. */
    }
  }

  const feed = {
    /** The last live snapshot: every car's distance and speed, and when it was taken (the game's time). */
    snap: null,
    /** When the game last answered this page: a driver whose connection drops is told so. */
    lastAnswer: Date.now(),
    /** Reports refused in a row. */
    refused: 0,
    /** The game's time, now. */
    now: () => Date.now() + offset,
    /** How far the game's clock is ahead of this device's, in milliseconds. */
    offset: () => offset,
    /** Every answer to the state poll carries the game's time too. */
    fromState(sample) {
      offset = sync(sample)
    },
    /** A new race, or the same one on a clock that has been moved: nothing reported yet, nobody refused, and the next frame asks at once, so the officials hear where this car now is before anyone reads it off the screen. */
    restart() {
      feed.refused = 0
      feed.snap = null
      reported = -Infinity
      lastSend = 0
    },
    /**
     * Once a frame. `driving` is true for the browser that holds a seat in this race (it asks a
     * little more often); `car` is its car once there is something to report (lights out, and the
     * reports are being taken), and `seat` is { team, token }. With no car the page only reads.
     */
    exchange(now, driving, car, seat) {
      if (now - lastSend < (driving ? REPORT_MS : WATCH_MS)) return
      lastSend = now
      ask(car && feed.refused < REFUSED_MAX ? car : null, seat)
    },
  }
  return feed
}
