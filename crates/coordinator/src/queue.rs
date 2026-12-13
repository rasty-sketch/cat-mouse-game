use std::{
    collections::HashMap,
    time::{SystemTime, UNIX_EPOCH},
};

use cat_mouse_engine::Ruleset;
use tokio::sync::mpsc;
use uuid::Uuid;

use crate::protocol::ServerWsEvent;

#[derive(Debug, Clone)]
pub struct QueueEntrant {
    pub wallet: String,
    pub display_name: String,
    pub wager_lamports: u64,
    pub ruleset: Ruleset,
    pub sender: mpsc::UnboundedSender<ServerWsEvent>,
}

/// Buckets matchmaking entrants by exact ruleset parameters + wager amount (`LOI-ready.md`).
pub fn bucket_key(ruleset: &Ruleset, wager_lamports: u64) -> String {
    format!(
        "{:?}:{}x{}:t{}:cross{}:diag{}:stam{}:spin{}:{}:ttl{}-{}-{}:snipe{}-{}:esp{}:lamports={}",
        ruleset.preset,
        ruleset.board_width,
        ruleset.board_height,
        ruleset.max_turns,
        ruleset.crossing_is_catch as u8,
        ruleset.mouse_diagonal_movement as u8,
        ruleset.mouse_stay_stamina as u8,
        ruleset.spin_interval_turns,
        ruleset.spin_before_final_turn as u8,
        ruleset.wall_ttl_turns,
        ruleset.butter_ttl_turns,
        ruleset.trap_ttl_turns,
        ruleset.snipe_min_range,
        ruleset.snipe_max_range,
        ruleset.espresso_bonus_steps,
        wager_lamports
    )
}

#[derive(Default)]
pub struct MatchmakingQueue {
    waiting_by_bucket: HashMap<String, QueueEntrant>,
    next_match_seed: u64,
}

impl MatchmakingQueue {
    pub fn enqueue_or_pair(
        &mut self,
        entrant: QueueEntrant,
    ) -> Option<(QueueEntrant, QueueEntrant, String, u64)> {
        let key = bucket_key(&entrant.ruleset, entrant.wager_lamports);

        if let Some(waiting) = self.waiting_by_bucket.remove(&key) {
            if waiting.wallet != entrant.wallet && !waiting.sender.is_closed() {
                self.next_match_seed = self.next_match_seed.wrapping_add(1);
                let room_id = format!(
                    "Q-{}",
                    &Uuid::new_v4().simple().to_string()[..8].to_uppercase()
                );
                let now_ms = SystemTime::now()
                    .duration_since(UNIX_EPOCH)
                    .map(|d| d.as_millis() as u64)
                    .unwrap_or(1_000_000);
                // Timestamp-derived ID stays within JS safe integer precision (`< 2^53`) and avoids PDA collisions after restart.
                let suggested_id =
                    (now_ms.saturating_mul(1000)).saturating_add(self.next_match_seed % 1000);
                return Some((waiting, entrant, room_id, suggested_id));
            }
        }

        let _ = entrant.sender.send(ServerWsEvent::QueueWaiting {
            bucket_key: key.clone(),
        });
        self.waiting_by_bucket.insert(key, entrant);
        None
    }

    pub fn remove_wallet(&mut self, wallet: &str) {
        self.waiting_by_bucket.retain(|_, v| v.wallet != wallet);
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn queue_pairs_matching_buckets_separates_wagers_and_prevents_self_match() {
        let mut q = MatchmakingQueue::default();
        let (tx1, _rx1) = mpsc::unbounded_channel();
        let (tx2, _rx2) = mpsc::unbounded_channel();
        let (tx3, _rx3) = mpsc::unbounded_channel();

        // First player waits
        assert!(q
            .enqueue_or_pair(QueueEntrant {
                wallet: "walletA".into(),
                display_name: "A".into(),
                wager_lamports: 100_000_000,
                ruleset: Ruleset::kitchen_chaos(),
                sender: tx1.clone(),
            })
            .is_none());

        // Different wager stays in separate bucket
        assert!(q
            .enqueue_or_pair(QueueEntrant {
                wallet: "walletB".into(),
                display_name: "B".into(),
                wager_lamports: 0,
                ruleset: Ruleset::kitchen_chaos(),
                sender: tx2,
            })
            .is_none());

        // Same wallet re-enqueuing does NOT match itself
        assert!(q
            .enqueue_or_pair(QueueEntrant {
                wallet: "walletA".into(),
                display_name: "A".into(),
                wager_lamports: 100_000_000,
                ruleset: Ruleset::kitchen_chaos(),
                sender: tx1,
            })
            .is_none());

        // Distinct wallet in matching bucket pairs cleanly with restart-safe match ID
        let paired = q
            .enqueue_or_pair(QueueEntrant {
                wallet: "walletC".into(),
                display_name: "C".into(),
                wager_lamports: 100_000_000,
                ruleset: Ruleset::kitchen_chaos(),
                sender: tx3,
            })
            .expect("must pair matching wallets");
        assert_eq!(paired.0.wallet, "walletA");
        assert_eq!(paired.1.wallet, "walletC");
        assert!(paired.2.starts_with("Q-"));
        assert!(paired.3 > 1_000_000_000_000);
    }
}
