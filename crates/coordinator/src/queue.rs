use std::time::{SystemTime, UNIX_EPOCH};

use cat_mouse_engine::Ruleset;
use tokio::sync::mpsc;
use uuid::Uuid;

use crate::protocol::{LobbyQueueItem, ServerWsEvent};

#[derive(Debug, Clone)]
pub struct QueueEntrant {
    pub conn_id: Uuid,
    pub entry_id: String,
    pub wallet: String,
    pub display_name: String,
    pub wager_lamports: u64,
    pub ruleset: Ruleset,
    pub waiting_since_ms: u64,
    pub sender: mpsc::UnboundedSender<ServerWsEvent>,
}

pub fn now_unix_ms() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_millis() as u64)
        .unwrap_or(1_000_000)
}

pub fn short_wallet(wallet: &str) -> String {
    if wallet.len() <= 10 {
        wallet.to_owned()
    } else {
        format!("{}..{}", &wallet[..4], &wallet[wallet.len() - 4..])
    }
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
    waiting: Vec<QueueEntrant>,
    next_match_seed: u64,
}

impl MatchmakingQueue {
    fn prune_closed(&mut self) {
        self.waiting.retain(|e| !e.sender.is_closed());
    }

    fn make_pair_ids(&mut self) -> (String, u64) {
        self.next_match_seed = self.next_match_seed.wrapping_add(1);
        let room_id = format!(
            "Q-{}",
            &Uuid::new_v4().simple().to_string()[..8].to_uppercase()
        );
        let now_ms = now_unix_ms();
        // Timestamp-derived ID stays within JS safe integer precision (`< 2^53`) and avoids PDA collisions after restart.
        let suggested_id = (now_ms.saturating_mul(1000)).saturating_add(self.next_match_seed % 1000);
        (room_id, suggested_id)
    }

    pub fn enqueue_or_pair(
        &mut self,
        entrant: QueueEntrant,
    ) -> Option<(QueueEntrant, QueueEntrant, String, u64)> {
        self.prune_closed();
        // Ensure a player/connection can never be queued in two buckets simultaneously.
        self.waiting
            .retain(|e| e.conn_id != entrant.conn_id && e.wallet != entrant.wallet);

        let key = bucket_key(&entrant.ruleset, entrant.wager_lamports);
        if let Some(pos) = self.waiting.iter().position(|w| {
            bucket_key(&w.ruleset, w.wager_lamports) == key && w.wallet != entrant.wallet
        }) {
            let waiting = self.waiting.remove(pos);
            let (room_id, suggested_id) = self.make_pair_ids();
            return Some((waiting, entrant, room_id, suggested_id));
        }

        let _ = entrant.sender.send(ServerWsEvent::QueueWaiting {
            bucket_key: key,
            entry_id: entrant.entry_id.clone(),
        });
        self.waiting.push(entrant);
        None
    }

    /// Pairs a challenger directly against a specific waiting lobby entry (1-click Match Now!).
    pub fn accept_entry(
        &mut self,
        entry_id: &str,
        challenger_conn_id: Uuid,
        challenger_wallet: String,
        challenger_display_name: String,
        challenger_sender: mpsc::UnboundedSender<ServerWsEvent>,
    ) -> Result<(QueueEntrant, QueueEntrant, String, u64), String> {
        self.prune_closed();
        let Some(pos) = self.waiting.iter().position(|w| w.entry_id == entry_id) else {
            return Err("That lobby challenge was already matched or cancelled.".to_owned());
        };
        if self.waiting[pos].wallet == challenger_wallet {
            return Err("You cannot match against your own wallet.".to_owned());
        }

        let creator = self.waiting.remove(pos);
        // Remove challenger from any prior queue slot they held
        self.waiting
            .retain(|e| e.conn_id != challenger_conn_id && e.wallet != challenger_wallet);

        let opponent = QueueEntrant {
            conn_id: challenger_conn_id,
            entry_id: Uuid::new_v4().simple().to_string()[..10].to_owned(),
            wallet: challenger_wallet,
            display_name: challenger_display_name,
            wager_lamports: creator.wager_lamports,
            ruleset: creator.ruleset,
            waiting_since_ms: now_unix_ms(),
            sender: challenger_sender,
        };
        let (room_id, suggested_id) = self.make_pair_ids();
        Ok((creator, opponent, room_id, suggested_id))
    }

    pub fn remove_conn(&mut self, conn_id: Uuid) -> bool {
        let before = self.waiting.len();
        self.waiting.retain(|v| v.conn_id != conn_id);
        self.waiting.len() != before
    }

    pub fn remove_wallet(&mut self, wallet: &str) -> bool {
        let before = self.waiting.len();
        self.waiting.retain(|v| v.wallet != wallet);
        self.waiting.len() != before
    }

    pub fn waiting_count(&mut self) -> usize {
        self.prune_closed();
        self.waiting.len()
    }

    pub fn snapshot_items(&mut self) -> Vec<LobbyQueueItem> {
        self.prune_closed();
        self.waiting
            .iter()
            .map(|e| LobbyQueueItem {
                entry_id: e.entry_id.clone(),
                wallet_short: short_wallet(&e.wallet),
                display_name: e.display_name.clone(),
                wager_lamports: e.wager_lamports,
                ruleset: e.ruleset,
                waiting_since_ms: e.waiting_since_ms,
            })
            .collect()
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn mk_entrant(
        wallet: &str,
        wager_lamports: u64,
        ruleset: Ruleset,
        sender: mpsc::UnboundedSender<ServerWsEvent>,
    ) -> QueueEntrant {
        QueueEntrant {
            conn_id: Uuid::new_v4(),
            entry_id: Uuid::new_v4().simple().to_string()[..10].to_owned(),
            wallet: wallet.into(),
            display_name: wallet.into(),
            wager_lamports,
            ruleset,
            waiting_since_ms: now_unix_ms(),
            sender,
        }
    }

    #[test]
    fn queue_pairs_matching_buckets_replaces_stale_bucket_and_supports_direct_accept() {
        let mut q = MatchmakingQueue::default();
        let (tx1, _rx1) = mpsc::unbounded_channel();
        let (tx2, _rx2) = mpsc::unbounded_channel();
        let (tx3, _rx3) = mpsc::unbounded_channel();

        // Wallet A waits in 0.1 SOL bucket
        assert!(q
            .enqueue_or_pair(mk_entrant("walletA", 100_000_000, Ruleset::kitchen_chaos(), tx1.clone()))
            .is_none());

        // Wallet A switches to 0 SOL bucket — old 0.1 SOL entry MUST be replaced, not duplicated!
        assert!(q
            .enqueue_or_pair(mk_entrant("walletA", 0, Ruleset::kitchen_chaos(), tx1.clone()))
            .is_none());
        assert_eq!(q.waiting_count(), 1);

        // Wallet B joins 0.1 SOL bucket — stays waiting (doesn't match stale Wallet A!)
        assert!(q
            .enqueue_or_pair(mk_entrant("walletB", 100_000_000, Ruleset::kitchen_chaos(), tx2))
            .is_none());
        assert_eq!(q.waiting_count(), 2);

        // Wallet C directly accepts Wallet B's lobby entry
        let entry_b = q
            .snapshot_items()
            .into_iter()
            .find(|i| i.wager_lamports == 100_000_000)
            .expect("entry B present");
        let paired = q
            .accept_entry(&entry_b.entry_id, Uuid::new_v4(), "walletC".into(), "C".into(), tx3)
            .expect("must pair directly with entry B");
        assert_eq!(paired.0.wallet, "walletB");
        assert_eq!(paired.1.wallet, "walletC");
        assert!(paired.2.starts_with("Q-"));
        assert!(paired.3 > 1_000_000_000_000);
        assert_eq!(q.waiting_count(), 1);
    }
}
