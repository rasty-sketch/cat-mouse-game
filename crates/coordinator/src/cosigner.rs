use base64::{engine::general_purpose::STANDARD as BASE64, Engine as _};
use sha2::{Digest, Sha256};
use solana_keypair::Keypair;
use solana_pubkey::Pubkey;
use solana_signer::Signer;
use solana_transaction::Transaction;

pub const CAT_MOUSE_PROGRAM_ID_STR: &str = "BA3S3ed2x2nDiq2XHYg3BPqnmF2oKL6imUHah8zFvu9v";

/// Hard upper bounds on optional ComputeBudget instructions to protect the coordinator fee payer
/// against priority-fee drain attacks (`400k CU * 100k micro-lamports/CU = 0.00004 SOL max`).
pub const MAX_COMPUTE_UNIT_LIMIT: u32 = 400_000;
pub const MAX_COMPUTE_UNIT_PRICE_MICRO_LAMPORTS: u64 = 100_000;
/// Exact Solana rent-exempt minimum for a 617-byte `MatchAccount` PDA.
pub const MATCH_ACCOUNT_RENT_LAMPORTS: u64 = 1_918_375;

fn anchor_ix_discriminator(ix_name: &str) -> [u8; 8] {
    let mut hasher = Sha256::new();
    hasher.update(format!("global:{ix_name}").as_bytes());
    let digest = hasher.finalize();
    let mut out = [0u8; 8];
    out.copy_from_slice(&digest[..8]);
    out
}

fn validate_compute_budget_ix(data: &[u8]) -> Result<(), String> {
    match data.first().copied() {
        // ComputeBudgetInstruction::SetComputeUnitLimit(u32)
        Some(2) if data.len() == 5 => {
            let units = u32::from_le_bytes(data[1..5].try_into().unwrap());
            if units == 0 || units > MAX_COMPUTE_UNIT_LIMIT {
                return Err(format!(
                    "compute unit limit {units} exceeds cap {MAX_COMPUTE_UNIT_LIMIT}"
                ));
            }
            Ok(())
        }
        // ComputeBudgetInstruction::SetComputeUnitPrice(u64)
        Some(3) if data.len() == 9 => {
            let micro_lamports = u64::from_le_bytes(data[1..9].try_into().unwrap());
            if micro_lamports > MAX_COMPUTE_UNIT_PRICE_MICRO_LAMPORTS {
                return Err(format!(
                    "compute unit price {micro_lamports} exceeds cap {MAX_COMPUTE_UNIT_PRICE_MICRO_LAMPORTS}"
                ));
            }
            Ok(())
        }
        _ => Err("disallowed ComputeBudget instruction in batch transaction".to_owned()),
    }
}

/// Strictly validates that an incoming transaction:
/// 1. Uses coordinator `fee_payer` strictly as `account_keys[0]`.
/// 2. Has valid Ed25519 signatures for every non-fee-payer required signer.
/// 3. Invokes ONLY:
///    - (3 signers) Single `batch_lock_turns` or `batch_reveal_turns` (`fee_payer` only at slot 0), OR
///    - (2 signers) Single free (`wager_lamports == 0`) `create_match` optionally preceded by ONE
///      `SystemProgram::Transfer(fee_payer -> creator, <= MATCH_ACCOUNT_RENT_LAMPORTS)`, OR
///    - (2 signers) Single `join_match`, `lock_turn`, `reveal_turn`, `cancel_match`, or `claim_timeout`
///      with NO `SystemProgram::Transfer` and `fee_payer` excluded from instruction accounts.
pub fn validate_and_cosign_batch_tx(
    tx_base64: &str,
    fee_payer: &Keypair,
    expected_program_id: &Pubkey,
) -> Result<String, String> {
    let raw = BASE64
        .decode(tx_base64)
        .map_err(|e| format!("invalid base64 transaction: {e}"))?;
    let mut tx: Transaction = bincode::deserialize(&raw)
        .map_err(|e| format!("failed to deserialize legacy Transaction: {e}"))?;

    let keys = &tx.message.account_keys;
    if keys.first() != Some(&fee_payer.pubkey()) {
        return Err("transaction account_keys[0] must be coordinator fee_payer".to_owned());
    }

    let req_sigs = usize::from(tx.message.header.num_required_signatures);
    if (req_sigs != 2 && req_sigs != 3) || tx.signatures.len() != req_sigs || keys.len() < req_sigs {
        return Err(
            "sponsored transaction must have 2 (single-player) or 3 (batch) required signers"
                .to_owned(),
        );
    }

    let message_bytes = tx.message_data();
    for sig_idx in 1..req_sigs {
        let sig = tx.signatures[sig_idx];
        if sig == Default::default() || !sig.verify(keys[sig_idx].as_ref(), &message_bytes) {
            return Err(format!(
                "missing or invalid Ed25519 signature for required signer index {sig_idx}"
            ));
        }
    }

    let batch_lock_disc = anchor_ix_discriminator("batch_lock_turns");
    let batch_reveal_disc = anchor_ix_discriminator("batch_reveal_turns");
    let create_match_disc = anchor_ix_discriminator("create_match");
    let join_match_disc = anchor_ix_discriminator("join_match");
    let lock_turn_disc = anchor_ix_discriminator("lock_turn");
    let reveal_turn_disc = anchor_ix_discriminator("reveal_turn");
    let cancel_match_disc = anchor_ix_discriminator("cancel_match");
    let claim_timeout_disc = anchor_ix_discriminator("claim_timeout");
    let compute_budget_id: Pubkey = "ComputeBudget111111111111111111111111111111"
        .parse()
        .expect("valid compute budget pubkey");
    let system_program_id = Pubkey::default();

    let mut game_ix_count = 0usize;
    let mut is_sponsored_create = false;
    let mut game_ix_order = 0usize;
    let mut rent_transfer_count = 0usize;
    let mut rent_transfer_order = 0usize;

    for (ix_idx, ix) in tx.message.instructions.iter().enumerate() {
        let prog_id = keys
            .get(usize::from(ix.program_id_index))
            .ok_or_else(|| "invalid program_id_index".to_owned())?;

        if prog_id == &compute_budget_id {
            if !ix.accounts.is_empty() {
                return Err("ComputeBudget instruction must not reference accounts".to_owned());
            }
            validate_compute_budget_ix(&ix.data)?;
            continue;
        }

        if prog_id == &system_program_id {
            if req_sigs != 2 {
                return Err("SystemProgram instructions are never allowed in 3-signer batch transactions".to_owned());
            }
            if rent_transfer_count > 0 {
                return Err("at most one rent sponsorship transfer is allowed per transaction".to_owned());
            }
            if ix.accounts.len() != 2 || ix.accounts[0] != 0 || ix.accounts[1] != 1 {
                return Err("rent sponsorship transfer must be strictly from fee_payer to creator signer".to_owned());
            }
            if ix.data.len() != 12 {
                return Err("invalid SystemProgram transfer instruction length".to_owned());
            }
            let ix_type = u32::from_le_bytes(ix.data[0..4].try_into().unwrap());
            if ix_type != 2 {
                return Err("only SystemProgram::Transfer is permitted for match rent sponsorship".to_owned());
            }
            let lamports = u64::from_le_bytes(ix.data[4..12].try_into().unwrap());
            if lamports == 0 || lamports > MATCH_ACCOUNT_RENT_LAMPORTS {
                return Err(format!(
                    "rent sponsorship transfer ({lamports}) exceeds exact MatchAccount rent cap ({MATCH_ACCOUNT_RENT_LAMPORTS})"
                ));
            }
            rent_transfer_count += 1;
            rent_transfer_order = ix_idx;
            continue;
        }

        if prog_id != expected_program_id {
            return Err(format!("disallowed program in sponsored transaction: {prog_id}"));
        }

        if ix.data.len() < 8 {
            return Err("instruction data shorter than 8-byte discriminator".to_owned());
        }
        let disc = &ix.data[..8];

        if req_sigs == 3 {
            if disc != batch_lock_disc && disc != batch_reveal_disc {
                return Err(
                    "3-signer co-signing only allows batch_lock_turns and batch_reveal_turns"
                        .to_owned(),
                );
            }
            if ix.accounts.first() != Some(&0) {
                return Err("batch instruction account[0] must be fee_payer".to_owned());
            }
            for acc_idx in ix.accounts.iter().skip(1) {
                if *acc_idx == 0 {
                    return Err("fee_payer cannot appear outside the fee_payer slot".to_owned());
                }
            }
        } else {
            if ix.accounts.contains(&0) {
                return Err(
                    "fee_payer cannot appear inside single-player cat_mouse instruction accounts"
                        .to_owned(),
                );
            }
            if ix.accounts.len() < 2 || ix.accounts[0] != 1 {
                return Err(
                    "single-player cat_mouse instruction account[0] must be signed player/session key"
                        .to_owned(),
                );
            }
            if disc == create_match_disc {
                if ix.accounts.len() != 6 || ix.data.len() < 24 {
                    return Err("invalid create_match layout".to_owned());
                }
                let wager_lamports = u64::from_le_bytes(ix.data[16..24].try_into().unwrap());
                if wager_lamports != 0 {
                    return Err(
                        "coordinator only sponsors free (0 SOL wager) create_match transactions"
                            .to_owned(),
                    );
                }
                is_sponsored_create = true;
            } else if disc != join_match_disc
                && disc != lock_turn_disc
                && disc != reveal_turn_disc
                && disc != cancel_match_disc
                && disc != claim_timeout_disc
            {
                return Err("disallowed cat_mouse instruction for coordinator sponsorship".to_owned());
            }
        }

        game_ix_count += 1;
        game_ix_order = ix_idx;
    }

    if game_ix_count != 1 {
        return Err("transaction must contain exactly one allowed cat_mouse instruction".to_owned());
    }
    if rent_transfer_count > 0 {
        if !is_sponsored_create {
            return Err("rent sponsorship transfer is ONLY allowed alongside free create_match".to_owned());
        }
        if rent_transfer_order > game_ix_order {
            return Err("rent sponsorship transfer must execute before create_match".to_owned());
        }
    }

    let sig = fee_payer.sign_message(&message_bytes);
    tx.signatures[0] = sig;

    let encoded = bincode::serialize(&tx)
        .map_err(|e| format!("failed to serialize co-signed transaction: {e}"))?;
    Ok(BASE64.encode(encoded))
}

#[cfg(test)]
mod tests {
    use super::*;
    use solana_message::{Instruction, Message};

    fn make_valid_batch_lock_ix(
        program_id: Pubkey,
        fee_payer: Pubkey,
        seat0: Pubkey,
        seat1: Pubkey,
        match_pda: Pubkey,
    ) -> Instruction {
        let mut data = anchor_ix_discriminator("batch_lock_turns").to_vec();
        data.extend_from_slice(&[7u8; 64]);
        Instruction {
            program_id,
            accounts: vec![
                solana_message::AccountMeta::new(fee_payer, true),
                solana_message::AccountMeta::new_readonly(seat0, true),
                solana_message::AccountMeta::new_readonly(seat1, true),
                solana_message::AccountMeta::new(match_pda, false),
            ],
            data,
        }
    }

    fn sign_seats(tx: &mut Transaction, seat0: &Keypair, seat1: &Keypair) {
        let msg_bytes = tx.message_data();
        for kp in [seat0, seat1] {
            let idx = tx
                .message
                .account_keys
                .iter()
                .position(|k| *k == kp.pubkey())
                .expect("seat signer must be in account_keys");
            tx.signatures[idx] = kp.sign_message(&msg_bytes);
        }
    }

    #[test]
    fn cosigner_accepts_valid_batch_lock_and_rejects_system_transfer_drain() {
        let fee_payer = Keypair::new();
        let seat0 = Keypair::new();
        let seat1 = Keypair::new();
        let match_pda = Pubkey::new_unique();
        let program_id: Pubkey = CAT_MOUSE_PROGRAM_ID_STR.parse().unwrap();

        let valid_ix = make_valid_batch_lock_ix(
            program_id,
            fee_payer.pubkey(),
            seat0.pubkey(),
            seat1.pubkey(),
            match_pda,
        );

        let msg = Message::new(&[valid_ix], Some(&fee_payer.pubkey()));
        let mut tx = Transaction::new_unsigned(msg);
        sign_seats(&mut tx, &seat0, &seat1);

        let b64 = BASE64.encode(bincode::serialize(&tx).unwrap());
        let signed = validate_and_cosign_batch_tx(&b64, &fee_payer, &program_id).unwrap();
        let decoded: Transaction = bincode::deserialize(&BASE64.decode(signed).unwrap()).unwrap();
        assert_ne!(decoded.signatures[0], Default::default());

        // Malicious attempt to include a SystemProgram instruction must be rejected!
        let drain_ix = Instruction {
            program_id: Pubkey::default(),
            accounts: vec![
                solana_message::AccountMeta::new(fee_payer.pubkey(), true),
                solana_message::AccountMeta::new(seat0.pubkey(), false),
            ],
            data: vec![2, 0, 0, 0, 100, 0, 0, 0, 0, 0, 0, 0],
        };
        let bad_msg = Message::new(&[drain_ix], Some(&fee_payer.pubkey()));
        let bad_tx = Transaction::new_unsigned(bad_msg);
        let bad_b64 = BASE64.encode(bincode::serialize(&bad_tx).unwrap());
        assert!(validate_and_cosign_batch_tx(&bad_b64, &fee_payer, &program_id).is_err());
    }

    #[test]
    fn cosigner_caps_compute_budget_and_requires_valid_seat_signatures() {
        let fee_payer = Keypair::new();
        let seat0 = Keypair::new();
        let seat1 = Keypair::new();
        let match_pda = Pubkey::new_unique();
        let program_id: Pubkey = CAT_MOUSE_PROGRAM_ID_STR.parse().unwrap();
        let cb_id: Pubkey = "ComputeBudget111111111111111111111111111111".parse().unwrap();

        let batch_ix = make_valid_batch_lock_ix(
            program_id,
            fee_payer.pubkey(),
            seat0.pubkey(),
            seat1.pubkey(),
            match_pda,
        );

        // 1) Bounded priority fee succeeds
        let mut ok_price_data = vec![3u8];
        ok_price_data.extend_from_slice(&50_000u64.to_le_bytes());
        let ok_cb = Instruction {
            program_id: cb_id,
            accounts: vec![],
            data: ok_price_data,
        };
        let msg = Message::new(&[ok_cb, batch_ix.clone()], Some(&fee_payer.pubkey()));
        let mut tx = Transaction::new_unsigned(msg);
        sign_seats(&mut tx, &seat0, &seat1);
        let ok_b64 = BASE64.encode(bincode::serialize(&tx).unwrap());
        assert!(validate_and_cosign_batch_tx(&ok_b64, &fee_payer, &program_id).is_ok());

        // 2) Missing Seat 1 signature MUST be rejected
        tx.signatures[2] = Default::default();
        let missing_sig_b64 = BASE64.encode(bincode::serialize(&tx).unwrap());
        assert!(validate_and_cosign_batch_tx(&missing_sig_b64, &fee_payer, &program_id).is_err());

        // 3) Huge priority fee drain attack MUST be rejected
        let mut drain_price_data = vec![3u8];
        drain_price_data.extend_from_slice(&u64::MAX.to_le_bytes());
        let bad_cb = Instruction {
            program_id: cb_id,
            accounts: vec![],
            data: drain_price_data,
        };
        let bad_msg = Message::new(&[bad_cb, batch_ix], Some(&fee_payer.pubkey()));
        let mut bad_tx = Transaction::new_unsigned(bad_msg);
        sign_seats(&mut bad_tx, &seat0, &seat1);
        let drain_b64 = BASE64.encode(bincode::serialize(&bad_tx).unwrap());
        assert!(validate_and_cosign_batch_tx(&drain_b64, &fee_payer, &program_id).is_err());
    }
}
