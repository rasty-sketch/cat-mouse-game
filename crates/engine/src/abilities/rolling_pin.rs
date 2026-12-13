use crate::{
    board::{Board, CellState, Coord, Direction},
    error::EngineError,
    replay::{CatchReason, ReplayEvent},
};

pub fn validate(direction: Direction) -> Result<(), EngineError> {
    if !direction.is_cardinal() {
        return Err(EngineError::InvalidRollingPinDirection);
    }
    Ok(())
}

/// Bowls a heavy wooden Rolling Pin from `cat_pos` along `direction` until hitting the wooden
/// board frame or smashing through 1 Cheese Crate (which shields the Mouse behind it!).
pub fn execute(
    direction: Direction,
    board: &mut Board,
    cat_pos: Coord,
    mouse_pos: Coord,
    events: &mut Vec<ReplayEvent>,
) -> Option<(Coord, CatchReason)> {
    let mut cursor = cat_pos;
    let mut end_tile = cat_pos;
    let mut smashed_crate: Option<Coord> = None;
    let mut hit = false;

    while let Ok(next) = board.step_coord(cursor, direction) {
        end_tile = next;
        if let Ok(cell) = board.cell(next) {
            if cell.is_blocked() {
                let _ = board.set_cell(next, CellState::Empty);
                smashed_crate = Some(next);
                break;
            }
        }
        if next == mouse_pos {
            hit = true;
            break;
        }
        cursor = next;
    }

    events.push(ReplayEvent::RollingPinBowled {
        direction,
        from: cat_pos,
        to: end_tile,
        smashed_crate,
        hit,
    });

    if hit {
        events.push(ReplayEvent::Caught {
            at: mouse_pos,
            reason: CatchReason::RollingPin,
        });
        Some((mouse_pos, CatchReason::RollingPin))
    } else {
        None
    }
}
