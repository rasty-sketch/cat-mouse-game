export interface Coord {
  row: number;
  col: number;
}

export type Direction =
  | "up"
  | "down"
  | "left"
  | "right"
  | "up_left"
  | "up_right"
  | "down_left"
  | "down_right"
  | "stay";

export type Role = "cat" | "mouse";
export type GameModePreset = "classic" | "kitchen_chaos" | "custom";

export type CellState =
  | { kind: "empty" }
  | { kind: "blocked"; remaining_turns: number }
  | { kind: "butter"; remaining_turns: number }
  | { kind: "mouse_trap"; remaining_turns: number };

export interface Board {
  width: number;
  height: number;
  cells: CellState[];
}

export interface Ruleset {
  preset: GameModePreset;
  board_width: number;
  board_height: number;
  max_turns: number;
  crossing_is_catch: boolean;
  cat_spawn: Coord;
  mouse_spawn: Coord;
  mouse_diagonal_movement: boolean;
  mouse_stay_stamina: boolean;
  spin_interval_turns: number;
  spin_before_final_turn: boolean;
  wall_ttl_turns: number;
  butter_ttl_turns: number;
  trap_ttl_turns: number;
  snipe_min_range: number;
  snipe_max_range: number;
  espresso_bonus_steps: number;
}

export type AbilityKind =
  | "cheese_crate"
  | "shoe_snipe"
  | "rolling_pin"
  | "butter_slick"
  | "mouse_trap"
  | "espresso_dash";

export const ABILITY_KIND_ORDER: AbilityKind[] = [
  "cheese_crate",
  "shoe_snipe",
  "rolling_pin",
  "butter_slick",
  "mouse_trap",
  "espresso_dash",
];

export type AbilityAction =
  | { kind: "place_wall"; target: Coord }
  | { kind: "shoe_snipe"; target: Coord }
  | { kind: "rolling_pin"; direction: Direction }
  | { kind: "butter_slick"; target: Coord }
  | { kind: "place_trap"; target: Coord }
  | { kind: "espresso_dash" };

export interface TurnPlan {
  steps: Direction[];
  ability: AbilityAction | null;
}

export interface CatAbilityState {
  charges: [number, number, number, number, number, number];
}

export type CatchReason =
  | "direct_collision"
  | "crossed_paths"
  | "shoe_snipe"
  | "rolling_pin"
  | "mouse_trap";

export type RoundStatus =
  | { state: "active" }
  | { state: "cat_caught_mouse"; turn: number; reason: CatchReason }
  | { state: "mouse_escaped"; score: number };

export interface RoundState {
  turn_number: number;
  cat_speed: number;
  cat_pos: Coord;
  mouse_pos: Coord;
  mouse_bonus_moves: number;
  cat_abilities: CatAbilityState;
  board: Board;
  status: RoundStatus;
}

export type MatchOutcome =
  | { result: "in_progress" }
  | { result: "winner"; winning_seat: number }
  | { result: "draw" };

export interface EngineMatchState {
  round_number: number;
  cat_scores_by_seat: [number, number];
  round: RoundState;
  outcome: MatchOutcome;
}

export type ReplayEvent =
  | { event: "espresso_activated"; boosted_speed: number }
  | { event: "wall_placed"; target: Coord; ttl_turns: number }
  | { event: "butter_slick_placed"; target: Coord; ttl_turns: number }
  | { event: "mouse_trap_placed"; target: Coord; ttl_turns: number }
  | { event: "bonked_wall"; role: Role; from: Coord; blocked_tile: Coord }
  | { event: "step_moved"; step_index: number; cat: Coord; mouse: Coord }
  | { event: "slipped_on_butter"; from: Coord; to: Coord }
  | { event: "trap_snapped"; at: Coord }
  | {
      event: "projectile_thrown";
      projectile: "blue_slipper";
      from: Coord;
      target: Coord;
      hit: boolean;
    }
  | {
      event: "rolling_pin_bowled";
      direction: Direction;
      from: Coord;
      to: Coord;
      smashed_crate: Coord | null;
      hit: boolean;
    }
  | { event: "caught"; at: Coord; reason: CatchReason }
  | { event: "tile_hazard_expired"; target: Coord }
  | { event: "stamina_banked"; role: Role; bonus_moves: number }
  | { event: "kitchen_spin_awarded"; power: AbilityKind; new_charges: number }
  | { event: "mouse_escaped"; surviving_turn: number };

export interface LegalTargets {
  projected_pos: Coord;
  remaining_steps: number;
  can_stay: boolean;
  next_step_tiles: Array<[Direction, Coord]>;
  placeable_tiles: Coord[];
  snipe_tiles: Coord[];
  rolling_pin_dirs: Direction[];
}

export interface ValidationResult {
  ok: boolean;
  end_coord: Coord | null;
  error: string | null;
}

export type OutfitStyleId = 0 | 1 | 2 | 3;

export interface OutfitCatalogEntry {
  styleId: OutfitStyleId;
  name: string;
  tagline: string;
  badge: string;
}

export const OUTFIT_CATALOG: OutfitCatalogEntry[] = [
  {
    styleId: 0,
    name: "Classic Tabby & Biscuit",
    tagline: "Default tabletop look — always unlocked",
    badge: "Default",
  },
  {
    styleId: 1,
    name: "Chef Toque",
    tagline: "Pleated baker's hat fresh from the pantry",
    badge: "mpl-core NFT",
  },
  {
    styleId: 2,
    name: "Bandit Bandana",
    tagline: "Crimson polka-dot midnight cheese-heist wrap",
    badge: "mpl-core NFT",
  },
  {
    styleId: 3,
    name: "Cozy Nightcap",
    tagline: "Starry indigo knit cap with golden pom-pom",
    badge: "mpl-core NFT",
  },
];
