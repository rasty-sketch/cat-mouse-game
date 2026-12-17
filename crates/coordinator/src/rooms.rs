use std::{collections::HashMap, time::Instant};

use cat_mouse_engine::TurnPlan;
use tokio::sync::broadcast;

use crate::protocol::ServerWsEvent;

#[derive(Debug, Clone)]
pub struct LockIntent {
    pub session_signer: String,
    pub commitment_hex: String,
}

#[derive(Debug, Clone)]
pub struct RevealIntent {
    pub session_signer: String,
    pub plan: TurnPlan,
    pub salt_hex: String,
}

pub struct RoomChannel {
    pub match_pubkey: Option<String>,
    pub creator_wallet: Option<String>,
    pub opponent_wallet: Option<String>,
    pub tx: broadcast::Sender<ServerWsEvent>,
    /// Keyed by `(round_number, turn_number)` -> `[Option<LockIntent>; 2]`
    pub locks: HashMap<(u8, u8), [Option<LockIntent>; 2]>,
    /// Keyed by `(round_number, turn_number)` -> `[Option<RevealIntent>; 2]`
    pub reveals: HashMap<(u8, u8), [Option<RevealIntent>; 2]>,
    /// Latest relayed partial batch tx keyed by `(phase, round_number, turn_number)`
    pub latest_partial_tx: HashMap<(String, u8, u8), String>,
    pub latest_turn: Option<(u8, u8)>,
    pub last_activity: Instant,
}

impl Default for RoomChannel {
    fn default() -> Self {
        Self::new()
    }
}

impl RoomChannel {
    pub fn new() -> Self {
        let (tx, _) = broadcast::channel(64);
        Self {
            match_pubkey: None,
            creator_wallet: None,
            opponent_wallet: None,
            tx,
            locks: HashMap::new(),
            reveals: HashMap::new(),
            latest_partial_tx: HashMap::new(),
            latest_turn: None,
            last_activity: Instant::now(),
        }
    }

    pub fn touch(&mut self) {
        self.last_activity = Instant::now();
    }
}
