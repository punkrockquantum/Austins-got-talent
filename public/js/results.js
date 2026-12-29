/**
 * The race's result in words and numbers, for the pages that show it after the flag (the readouts,
 * Host controls, the podium): the points, who counts as a team, how big the grid is. Nothing here
 * knows how a car drives, so a page that only reports the race loads none of the simulation.
 */

/** F1 points for the finishing order; a team's score is its table points plus four times these. */
export const POINTS = [25, 18, 15, 12, 10, 8, 6, 4, 2, 1]
export const RACE_POINT_MULT = 4

/** Computer cars fill the grid to this many cars, and there are never fewer than COMPUTER_MIN of them. */
export const GRID_SIZE = 12
export const COMPUTER_MIN = 2

/** How many computer cars a grid of `teams` teams gets. */
export const computerCount = (teams) => Math.max(COMPUTER_MIN, GRID_SIZE - teams)

/** The teams' own entries on a grid (or rows of a classification): everything but the computer cars. */
export const teamsOnly = (list) => (list || []).filter((x) => !x.npc)

/** "Beat 7 of 9 computer cars", or "" for a race that had none. */
export const beatLine = (row) => (row?.npcs ? `Beat ${row.beat} of ${row.npcs} computer car${row.npcs === 1 ? "" : "s"}` : "")
