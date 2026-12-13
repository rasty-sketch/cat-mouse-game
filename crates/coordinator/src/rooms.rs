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
    pub tx: broadcast::Sender<ServerWsEvent>,
    /// Keyed by `(round_number, turn_number)` -> `[Option<LockIntent>; 2]`
    pub locks: HashMap<(u8, u8), [Option<LockIntent>; 2]>,
    /// Keyed by `(round_number, turn_number)` -> `[Option<RevealIntent>; 2]`
    pub reveals: HashMap<(u8, u8), [Option<RevealIntent>; 2]>,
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
            tx,
            locks: HashMap::new(),
            reveals: HashMap::new(),
            last_activity: Instant::now(),
        }
    }

    pub fn touch(&mut self) {
        self.last_activity = Instant::now();
    }
}
