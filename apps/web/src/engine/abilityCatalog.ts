import type { AbilityKind, CatAbilityState } from "./types";

export type AbilityToolMode =
  | "move"
  | "cheese_crate"
  | "shoe_snipe"
  | "rolling_pin"
  | "butter_slick"
  | "mouse_trap";

export interface AbilityDescriptor {
  kind: AbilityKind;
  index: number;
  label: string;
  spinTitle: string;
  shortHint: string;
  targetType: "place_empty" | "snipe_range" | "cardinal_lane" | "self_buff";
}

export const CAT_ABILITY_CATALOG: AbilityDescriptor[] = [
  {
    kind: "cheese_crate",
    index: 0,
    label: "Cheese Crate",
    spinTitle: "CHEESE CRATE!",
    shortHint: "Drops a wooden crate before movement (3 turns) — blocks lanes & bonks!",
    targetType: "place_empty",
  },
  {
    kind: "shoe_snipe",
    index: 1,
    label: "Slipper Snipe",
    spinTitle: "BLUE SLIPPER!",
    shortHint: "Hurls a slipper 2–4 tiles from where Cat finishes moving!",
    targetType: "snipe_range",
  },
  {
    kind: "rolling_pin",
    index: 2,
    label: "Rolling Pin",
    spinTitle: "ROLLING PIN!",
    shortHint: "Bowls straight down a full row/column after moving (crates block & smash)!",
    targetType: "cardinal_lane",
  },
  {
    kind: "butter_slick",
    index: 3,
    label: "Butter Slick",
    spinTitle: "MELTED BUTTER!",
    shortHint: "Splashes butter on an empty tile — sends the Mouse sliding!",
    targetType: "place_empty",
  },
  {
    kind: "mouse_trap",
    index: 4,
    label: "Snap Trap",
    spinTitle: "SNAP MOUSETRAP!",
    shortHint: "Places a visible mousetrap (4 turns) — stepping or sliding onto it catches!",
    targetType: "place_empty",
  },
  {
    kind: "espresso_dash",
    index: 5,
    label: "Espresso +2",
    spinTitle: "ESPRESSO ZOOMIES!",
    shortHint: "Instant +2 extra movement steps for this turn!",
    targetType: "self_buff",
  },
];

export function getAbilityCharges(state: CatAbilityState, kind: AbilityKind): number {
  const entry = CAT_ABILITY_CATALOG.find((a) => a.kind === kind);
  return entry ? state.charges[entry.index] ?? 0 : 0;
}

export function getNextSpinTurn(
  currentTurn: number,
  maxTurns: number,
  spinInterval: number,
  spinBeforeFinal: boolean,
): number | null {
  if (spinInterval <= 0) return null;
  for (let completed = currentTurn; completed < maxTurns; completed++) {
    const nextT = completed + 1;
    if (completed % spinInterval === 0 || (spinBeforeFinal && nextT === maxTurns)) {
      return nextT;
    }
  }
  return null;
}
