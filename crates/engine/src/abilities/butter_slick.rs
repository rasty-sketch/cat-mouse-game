use crate::{
    board::{Board, CellState, Coord},
    error::EngineError,
    replay::ReplayEvent,
    ruleset::Ruleset,
};

pub fn validate(
    target: Coord,
    board: &Board,
    current_cat: Coord,
    current_mouse: Coord,
) -> Result<(), EngineError> {
    if !board.is_in_bounds(target) {
        return Err(EngineError::OutOfBounds);
    }
    if target == current_cat || target == current_mouse || !board.cell(target)?.is_empty() {
        return Err(EngineError::InvalidTilePlacementTarget);
    }
    Ok(())
}

pub fn execute(
    target: Coord,
    ruleset: &Ruleset,
    board: &mut Board,
    events: &mut Vec<ReplayEvent>,
) -> Result<(), EngineError> {
    board.set_cell(
        target,
        CellState::Butter {
            remaining_turns: ruleset.butter_ttl_turns,
        },
    )?;
    events.push(ReplayEvent::ButterSlickPlaced {
        target,
        ttl_turns: ruleset.butter_ttl_turns,
    });
    Ok(())
}
