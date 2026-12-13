import type { Board, Coord, Direction } from "./types";

const CARDINAL_DIRS: Array<[Direction, number, number]> = [
  ["up", -1, 0],
  ["down", 1, 0],
  ["left", 0, -1],
  ["right", 0, 1],
];

const ALL_EIGHT_DIRS: Array<[Direction, number, number]> = [
  ...CARDINAL_DIRS,
  ["up_left", -1, -1],
  ["up_right", -1, 1],
  ["down_left", 1, -1],
  ["down_right", 1, 1],
];

export function stepDelta(dir: Direction): [number, number] {
  switch (dir) {
    case "up":
      return [-1, 0];
    case "down":
      return [1, 0];
    case "left":
      return [0, -1];
    case "right":
      return [0, 1];
    case "up_left":
      return [-1, -1];
    case "up_right":
      return [-1, 1];
    case "down_left":
      return [1, -1];
    case "down_right":
      return [1, 1];
    default:
      return [0, 0];
  }
}

export function stepAngleRad(dir: Direction): number {
  switch (dir) {
    case "up":
      return 0;
    case "up_right":
      return Math.PI * 0.25;
    case "right":
      return Math.PI * 0.5;
    case "down_right":
      return Math.PI * 0.75;
    case "down":
      return Math.PI;
    case "down_left":
      return -Math.PI * 0.75;
    case "left":
      return -Math.PI * 0.5;
    case "up_left":
      return -Math.PI * 0.25;
    default:
      return 0;
  }
}

function keyOf(c: Coord): string {
  return `${c.row}:${c.col}`;
}

export interface ReachableMap {
  pathsByTile: Map<string, Direction[]>;
}

/**
 * Computes all reachable squares & shortest paths up to `maxSteps` (`4` dirs for Cat, `8` dirs for Mouse).
 * Prefers safe tiles over traps/butter on intermediate steps so 1-click multi-step paths never
 * accidentally route through a mousetrap when a clean route exists!
 */
export function computeReachablePaths(
  board: Board,
  origin: Coord,
  maxSteps: number,
  allowDiagonal: boolean,
  avoidCoord?: Coord | null,
): ReachableMap {
  const pathsByTile = new Map<string, Direction[]>();
  if (maxSteps <= 0) return { pathsByTile };

  const dirs = allowDiagonal ? ALL_EIGHT_DIRS : CARDINAL_DIRS;
  const queue: Array<{ coord: Coord; steps: Direction[] }> = [{ coord: origin, steps: [] }];
  const visitedDepth = new Map<string, number>([[keyOf(origin), 0]]);

  while (queue.length > 0) {
    const current = queue.shift()!;
    if (current.steps.length >= maxSteps) continue;

    for (const [dir, dr, dc] of dirs) {
      const next: Coord = {
        row: current.coord.row + dr,
        col: current.coord.col + dc,
      };
      if (next.row < 0 || next.row >= board.height || next.col < 0 || next.col >= board.width) {
        continue;
      }
      const cell = board.cells[next.row * board.width + next.col];
      if (cell && cell.kind === "blocked") {
        continue;
      }
      if (avoidCoord && next.row === avoidCoord.row && next.col === avoidCoord.col) {
        continue;
      }

      const nextSteps = [...current.steps, dir];
      const k = keyOf(next);
      const prevDepth = visitedDepth.get(k);
      if (prevDepth !== undefined && prevDepth <= nextSteps.length) {
        continue;
      }

      visitedDepth.set(k, nextSteps.length);
      pathsByTile.set(k, nextSteps);

      // Do not expand *past* a mousetrap or butter slick as an intermediate waypoint
      const isHazardStop = cell && (cell.kind === "mouse_trap" || cell.kind === "butter");
      if (!isHazardStop) {
        queue.push({ coord: next, steps: nextSteps });
      }
    }
  }

  return { pathsByTile };
}
