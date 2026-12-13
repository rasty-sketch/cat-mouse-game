use crate::{
    board::{Board, Coord},
    error::EngineError,
    replay::{CatchReason, ProjectileKind, ReplayEvent},
    ruleset::Ruleset,
};

pub fn validate(
    target: Coord,
    ruleset: &Ruleset,
    board: &Board,
    projected_cat_end: Coord,
) -> Result<(), EngineError> {
    if !board.is_in_bounds(target) {
        return Err(EngineError::OutOfBounds);
    }
    let dist = projected_cat_end.manhattan_distance(target);
    if dist < ruleset.snipe_min_range || dist > ruleset.snipe_max_range {
        return Err(EngineError::InvalidSnipeRange);
    }
    Ok(())
}

pub fn execute(
    target: Coord,
    cat_pos: Coord,
    mouse_pos: Coord,
    events: &mut Vec<ReplayEvent>,
) -> Option<(Coord, CatchReason)> {
    let hit = mouse_pos == target;
    events.push(ReplayEvent::ProjectileThrown {
        projectile: ProjectileKind::BlueSlipper,
        from: cat_pos,
        target,
        hit,
    });

    if hit {
        events.push(ReplayEvent::Caught {
            at: target,
            reason: CatchReason::ShoeSnipe,
        });
        Some((target, CatchReason::ShoeSnipe))
    } else {
        None
    }
}
