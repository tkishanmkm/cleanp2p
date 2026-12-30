use super::DurableState;
use rusqlite::{params, OptionalExtension, TransactionBehavior};
use sha2::{Digest, Sha256};
use std::collections::BTreeSet;

const MAX_BODY_BYTES: usize = 1_048_576;

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct DkgRelayDispatchRecord {
    pub session_id: String,
    pub source_party: u8,
    pub recipient_party: u8,
    pub path: String,
    pub body_json: String,
    pub peer_timestamp_sec: i64,
    pub peer_nonce: String,
    pub peer_signature_hex: String,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct DkgRelayDeliveryRecord {
    pub dispatch_id: String,
    pub status: String,
    pub body_sha256: String,
    pub recipient_party: u8,
}

impl DurableState {
    /// Atomically reserve all four phase-2 deliveries. Retries must match every
    /// immutable peer-signed field; a changed body or nonce is a hard conflict.
    pub fn reserve_dkg_relay_batch(
        &self,
        session_id: &str,
        source_party: u8,
        dispatches: &[DkgRelayDispatchRecord],
        now_iso: &str,
    ) -> Result<Vec<DkgRelayDeliveryRecord>, String> {
        validate_batch(session_id, source_party, dispatches)?;
        let mut conn = self
            .conn
            .lock()
            .map_err(|_| "CUSTODY_STATE_MUTEX_POISONED".to_string())?;
        // Serialize cross-process read/insert decisions before inspecting existing
        // dispatches; DEFERRED transactions can race on the read-to-write upgrade.
        let tx = conn
            .transaction_with_behavior(TransactionBehavior::Immediate)
            .map_err(|e| format!("CUSTODY_STATE_TX_START_FAILED:{e}"))?;
        let mut result = Vec::with_capacity(4);
        for item in dispatches {
            let body_sha256 = hex::encode(Sha256::digest(item.body_json.as_bytes()));
            let dispatch_id = hex::encode(Sha256::digest(
                format!(
                    "wayones-dkg-relay-v1|{}|{}|{}|{}|{}|{}",
                    item.session_id,
                    item.source_party,
                    item.recipient_party,
                    item.path,
                    item.peer_nonce,
                    body_sha256
                )
                .as_bytes(),
            ));
            let existing: Option<(String,String,String,i64,String,String)> = tx.query_row(
                "SELECT body_json,body_sha256,peer_signature_hex,peer_timestamp_sec,peer_nonce,status
                 FROM dkg_relay_deliveries WHERE dispatch_id=?1",
                params![dispatch_id],
                |r| Ok((r.get(0)?,r.get(1)?,r.get(2)?,r.get(3)?,r.get(4)?,r.get(5)?))
            ).optional().map_err(|e| format!("CUSTODY_DKG_RELAY_QUERY_FAILED:{e}"))?;
            match existing {
                Some((body, hash, sig, ts, nonce, status)) => {
                    if body != item.body_json
                        || hash != body_sha256
                        || sig != item.peer_signature_hex
                        || ts != item.peer_timestamp_sec
                        || nonce != item.peer_nonce
                    {
                        return Err("CUSTODY_DKG_RELAY_IMMUTABLE_DISPATCH_CONFLICT".into());
                    }
                    result.push(DkgRelayDeliveryRecord {
                        dispatch_id,
                        status,
                        body_sha256,
                        recipient_party: item.recipient_party,
                    });
                }
                None => {
                    tx.execute(
                        "INSERT INTO dkg_relay_deliveries (
                         dispatch_id,session_id,source_party,recipient_party,path,body_json,body_sha256,
                         peer_timestamp_sec,peer_nonce,peer_signature_hex,status,created_at,updated_at
                         ) VALUES (?1,?2,?3,?4,?5,?6,?7,?8,?9,?10,'PENDING',?11,?11)",
                        params![dispatch_id,item.session_id,item.source_party as i64,item.recipient_party as i64,
                            item.path,item.body_json,body_sha256,item.peer_timestamp_sec,item.peer_nonce,
                            item.peer_signature_hex,now_iso]
                    ).map_err(|e| format!("CUSTODY_DKG_RELAY_INSERT_FAILED:{e}"))?;
                    result.push(DkgRelayDeliveryRecord {
                        dispatch_id,
                        status: "PENDING".into(),
                        body_sha256,
                        recipient_party: item.recipient_party,
                    });
                }
            }
        }
        tx.commit()
            .map_err(|e| format!("CUSTODY_STATE_COMMIT_FAILED:{e}"))?;
        Ok(result)
    }

    /// Caller must authenticate the HTTP response and bind it to the exact recipient
    /// before invoking this method. Only 2xx authenticated acknowledgements count.
    pub fn record_verified_dkg_relay_ack(
        &self,
        dispatch_id: &str,
        verified_recipient_party: u8,
        http_status: u16,
        response_body_sha256: &str,
        now_iso: &str,
    ) -> Result<(), String> {
        if response_body_sha256.len() != 64
            || !response_body_sha256.bytes().all(|b| b.is_ascii_hexdigit())
            || !(200..300).contains(&http_status)
        {
            return Err("CUSTODY_DKG_RELAY_ACK_INVALID".into());
        }
        let conn = self
            .conn
            .lock()
            .map_err(|_| "CUSTODY_STATE_MUTEX_POISONED".to_string())?;
        let existing: Option<(i64, String, Option<String>, Option<i64>)> = conn
            .query_row(
                "SELECT recipient_party,status,ack_response_sha256,ack_http_status
             FROM dkg_relay_deliveries WHERE dispatch_id=?1",
                params![dispatch_id],
                |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?, r.get(3)?)),
            )
            .optional()
            .map_err(|e| format!("CUSTODY_DKG_RELAY_ACK_QUERY_FAILED:{e}"))?;
        let Some((recipient, status, prior_hash, prior_status)) = existing else {
            return Err("CUSTODY_DKG_RELAY_DISPATCH_UNKNOWN".into());
        };
        if recipient != i64::from(verified_recipient_party) {
            return Err("CUSTODY_DKG_RELAY_ACK_RECIPIENT_MISMATCH".into());
        }
        if status == "ACKED" {
            if prior_hash.as_deref() == Some(response_body_sha256)
                && prior_status == Some(i64::from(http_status))
            {
                return Ok(());
            }
            return Err("CUSTODY_DKG_RELAY_ACK_CONFLICT".into());
        }
        if !matches!(status.as_str(), "PENDING" | "AMBIGUOUS") {
            return Err("CUSTODY_DKG_RELAY_DISPATCH_NOT_ACKABLE".into());
        }
        let changed=conn.execute(
            "UPDATE dkg_relay_deliveries SET status='ACKED',ack_response_sha256=?2,ack_http_status=?3,
             acknowledged_at=?4,updated_at=?4 WHERE dispatch_id=?1 AND status IN ('PENDING','AMBIGUOUS')",
            params![dispatch_id,response_body_sha256,http_status as i64,now_iso]
        ).map_err(|e|format!("CUSTODY_DKG_RELAY_ACK_UPDATE_FAILED:{e}"))?;
        if changed != 1 {
            return Err("CUSTODY_DKG_RELAY_ACK_RACE".into());
        }
        Ok(())
    }

    /// A timeout or uncertain response remains retryable with the same body/nonce.
    pub fn mark_dkg_relay_ambiguous(
        &self,
        dispatch_id: &str,
        reason_code: &str,
        now_iso: &str,
    ) -> Result<(), String> {
        if reason_code.is_empty()
            || reason_code.len() > 96
            || !reason_code
                .bytes()
                .all(|b| b.is_ascii_uppercase() || b.is_ascii_digit() || b == b'_')
        {
            return Err("CUSTODY_DKG_RELAY_REASON_INVALID".into());
        }
        let conn = self
            .conn
            .lock()
            .map_err(|_| "CUSTODY_STATE_MUTEX_POISONED".to_string())?;
        let changed=conn.execute(
            "UPDATE dkg_relay_deliveries SET status='AMBIGUOUS',last_error_code=?2,updated_at=?3
             WHERE dispatch_id=?1 AND status IN ('PENDING','AMBIGUOUS')",
            params![dispatch_id,reason_code,now_iso]
        ).map_err(|e|format!("CUSTODY_DKG_RELAY_AMBIGUOUS_UPDATE_FAILED:{e}"))?;
        if changed != 1 {
            return Err("CUSTODY_DKG_RELAY_DISPATCH_NOT_RETRYABLE".into());
        }
        Ok(())
    }

    /// Persist a peer's completed phase-4 receipt. Replays are accepted only
    /// when every immutable field matches; all peers must agree on key identity.
    pub fn record_dkg_phase4_completion(
        &self,
        session_id: &str,
        party_index: u8,
        key_id: &str,
        public_key_hex: &str,
        response_sha256: &str,
        now_iso: &str,
    ) -> Result<(), String> {
        if !(1..=3).contains(&party_index)
            || !(32..=128).contains(&session_id.len())
            || key_id.is_empty()
            || key_id.len() > 128
            || public_key_hex.len() != 66
            || !public_key_hex.bytes().all(|b| b.is_ascii_hexdigit())
            || response_sha256.len() != 64
            || !response_sha256.bytes().all(|b| b.is_ascii_hexdigit())
            || now_iso.is_empty()
        {
            return Err("CUSTODY_DKG_PHASE4_RECEIPT_INVALID".into());
        }
        let public_key_hex = public_key_hex.to_ascii_lowercase();
        let response_sha256 = response_sha256.to_ascii_lowercase();
        let mut conn = self
            .conn
            .lock()
            .map_err(|_| "CUSTODY_STATE_MUTEX_POISONED".to_string())?;
        let tx = conn
            .transaction_with_behavior(TransactionBehavior::Immediate)
            .map_err(|e| format!("CUSTODY_STATE_TX_START_FAILED:{e}"))?;
        let existing: Option<(String, String, String)> = tx
            .query_row(
                "SELECT key_id,public_key_hex,response_sha256
             FROM dkg_phase4_completion_receipts WHERE session_id=?1 AND party_index=?2",
                params![session_id, party_index as i64],
                |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?)),
            )
            .optional()
            .map_err(|e| format!("CUSTODY_DKG_PHASE4_RECEIPT_QUERY_FAILED:{e}"))?;
        if let Some((old_key, old_public, old_response)) = existing {
            if old_key == key_id && old_public == public_key_hex && old_response == response_sha256
            {
                tx.commit()
                    .map_err(|e| format!("CUSTODY_STATE_COMMIT_FAILED:{e}"))?;
                return Ok(());
            }
            return Err("CUSTODY_DKG_PHASE4_RECEIPT_CONFLICT".into());
        }
        let mismatch: bool = tx
            .query_row(
                "SELECT EXISTS(SELECT 1 FROM dkg_phase4_completion_receipts
             WHERE session_id=?1 AND (key_id<>?2 OR public_key_hex<>?3))",
                params![session_id, key_id, public_key_hex],
                |r| r.get(0),
            )
            .map_err(|e| format!("CUSTODY_DKG_PHASE4_CROSS_PEER_QUERY_FAILED:{e}"))?;
        if mismatch {
            return Err("CUSTODY_DKG_PHASE4_CROSS_PEER_KEY_MISMATCH".into());
        }
        tx.execute(
            "INSERT INTO dkg_phase4_completion_receipts
             (session_id,party_index,key_id,public_key_hex,response_sha256,created_at)
             VALUES (?1,?2,?3,?4,?5,?6)",
            params![
                session_id,
                party_index as i64,
                key_id,
                public_key_hex,
                response_sha256,
                now_iso
            ],
        )
        .map_err(|e| format!("CUSTODY_DKG_PHASE4_RECEIPT_INSERT_FAILED:{e}"))?;
        tx.commit()
            .map_err(|e| format!("CUSTODY_STATE_COMMIT_FAILED:{e}"))?;
        Ok(())
    }

    /// Global completion is true only after durable receipts from all three peers.
    pub fn require_dkg_phase4_all_peers_completed(&self, session_id: &str) -> Result<(), String> {
        let conn = self
            .conn
            .lock()
            .map_err(|_| "CUSTODY_STATE_MUTEX_POISONED".to_string())?;
        let (count, parties, mismatches): (i64, i64, i64) = conn
            .query_row(
                "SELECT COUNT(*),COUNT(DISTINCT party_index),
             COUNT(DISTINCT key_id || ':' || public_key_hex)
             FROM dkg_phase4_completion_receipts WHERE session_id=?1",
                params![session_id],
                |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?)),
            )
            .map_err(|e| format!("CUSTODY_DKG_PHASE4_BARRIER_QUERY_FAILED:{e}"))?;
        if count != 3 || parties != 3 || mismatches != 1 {
            return Err("CUSTODY_DKG_PHASE4_ALL_PEERS_BARRIER_INCOMPLETE".into());
        }
        Ok(())
    }

    /// Require all four dispatches in a source-party phase batch to have
    /// durable, authenticated recipient acknowledgements before DKG advances.
    pub fn require_dkg_relay_batch_acknowledged(
        &self,
        session_id: &str,
        source_party: u8,
    ) -> Result<(), String> {
        let conn = self
            .conn
            .lock()
            .map_err(|_| "CUSTODY_STATE_MUTEX_POISONED".to_string())?;
        let (total, acked): (i64, i64) = conn
            .query_row(
                "SELECT COUNT(*),COALESCE(SUM(CASE WHEN status='ACKED' THEN 1 ELSE 0 END),0)
             FROM dkg_relay_deliveries WHERE session_id=?1 AND source_party=?2",
                params![session_id, source_party as i64],
                |r| Ok((r.get(0)?, r.get(1)?)),
            )
            .map_err(|e| format!("CUSTODY_DKG_RELAY_GATE_QUERY_FAILED:{e}"))?;
        if total != 4 || acked != 4 {
            return Err("CUSTODY_DKG_RELAY_ACK_QUORUM_INCOMPLETE".into());
        }
        Ok(())
    }
}

fn validate_batch(
    session_id: &str,
    source_party: u8,
    dispatches: &[DkgRelayDispatchRecord],
) -> Result<(), String> {
    if !(1..=3).contains(&source_party)
        || !(32..=128).contains(&session_id.len())
        || !session_id
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || b == b'-' || b == b'_')
        || dispatches.len() != 4
    {
        return Err("CUSTODY_DKG_RELAY_BATCH_INVALID".into());
    }
    let mut broadcasts = BTreeSet::new();
    let mut privates = BTreeSet::new();
    for item in dispatches {
        if item.session_id != session_id
            || item.source_party != source_party
            || !(1..=3).contains(&item.recipient_party)
            || item.recipient_party == source_party
            || item.body_json.is_empty()
            || item.body_json.len() > MAX_BODY_BYTES
            || item.peer_nonce.len() < 8
            || item.peer_nonce.len() > 128
            || !item
                .peer_nonce
                .bytes()
                .all(|b| b.is_ascii_alphanumeric() || b == b'-' || b == b'_')
            || hex::decode(&item.peer_signature_hex)
                .map(|v| v.len())
                .unwrap_or(0)
                != 64
        {
            return Err("CUSTODY_DKG_RELAY_DISPATCH_INVALID".into());
        }
        match item.path.as_str() {
            "/rpc/dkg/broadcast" => {
                if !broadcasts.insert(item.recipient_party) {
                    return Err("CUSTODY_DKG_RELAY_BROADCAST_DUPLICATE".into());
                }
            }
            "/rpc/dkg/private" => {
                if !privates.insert(item.recipient_party) {
                    return Err("CUSTODY_DKG_RELAY_PRIVATE_DUPLICATE".into());
                }
            }
            _ => return Err("CUSTODY_DKG_RELAY_PATH_INVALID".into()),
        }
    }
    let expected: BTreeSet<u8> = (1..=3).filter(|p| *p != source_party).collect();
    if broadcasts != expected || privates != expected {
        return Err("CUSTODY_DKG_RELAY_ROSTER_INCOMPLETE".into());
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    fn fixture() -> Vec<DkgRelayDispatchRecord> {
        let session = "session_0123456789abcdef0123456789";
        let mut out = Vec::new();
        for party in [2u8, 3u8] {
            for path in ["/rpc/dkg/broadcast", "/rpc/dkg/private"] {
                out.push(DkgRelayDispatchRecord {
                    session_id: session.into(),
                    source_party: 1,
                    recipient_party: party,
                    path: path.into(),
                    body_json: format!(
                        r#"{{"sessionKey":"{session}","party":{party},"path":"{path}"}}"#
                    ),
                    peer_timestamp_sec: 1_800_000_000,
                    peer_nonce: format!(
                        "nonce_{party}_{}",
                        if path.ends_with("private") { "p" } else { "b" }
                    ),
                    peer_signature_hex: "11".repeat(64),
                });
            }
        }
        out
    }
    #[test]
    fn concurrent_connections_reserve_the_same_relay_batch_idempotently() {
        use std::sync::{Arc, Barrier};
        use std::thread;

        let dir = std::env::temp_dir().join(format!(
            "wayones-dkg-relay-concurrent-{}-{}",
            std::process::id(),
            std::time::SystemTime::now()
                .duration_since(std::time::UNIX_EPOCH)
                .unwrap()
                .as_nanos()
        ));
        std::fs::create_dir_all(&dir).unwrap();
        let db_path = dir.join("peer-state.sqlite");
        let first = DurableState::open(&db_path).unwrap();
        let second = DurableState::open(&db_path).unwrap();
        let items = fixture();
        let session_id = items[0].session_id.clone();
        let barrier = Arc::new(Barrier::new(2));

        let workers = [first, second].map(|db| {
            let barrier = Arc::clone(&barrier);
            let dispatches = items.clone();
            let session_id = session_id.clone();
            thread::spawn(move || {
                barrier.wait();
                db.reserve_dkg_relay_batch(&session_id, 1, &dispatches, "concurrent")
            })
        });
        let results: Vec<_> = workers
            .into_iter()
            .map(|worker| worker.join().unwrap().unwrap())
            .collect();
        assert_eq!(results[0], results[1]);
        assert_eq!(results[0].len(), 4);
        assert!(results[0].iter().all(|record| record.status == "PENDING"));

        drop(results);
        let _ = std::fs::remove_file(&db_path);
        let _ = std::fs::remove_file(db_path.with_extension("sqlite-wal"));
        let _ = std::fs::remove_file(db_path.with_extension("sqlite-shm"));
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn exact_batch_is_idempotent_and_gate_fails_closed() {
        let db = DurableState::open_in_memory_test_only().unwrap();
        let items = fixture();
        let first = db
            .reserve_dkg_relay_batch(&items[0].session_id, 1, &items, "now")
            .unwrap();
        assert_eq!(first.len(), 4);
        assert!(first.iter().all(|x| x.status == "PENDING"));
        assert_eq!(
            first,
            db.reserve_dkg_relay_batch(&items[0].session_id, 1, &items, "later")
                .unwrap()
        );
        assert_eq!(
            db.require_dkg_relay_batch_acknowledged(&items[0].session_id, 1),
            Err("CUSTODY_DKG_RELAY_ACK_QUORUM_INCOMPLETE".into())
        );
    }
    #[test]
    fn rejects_incomplete_and_duplicate_rosters() {
        let db = DurableState::open_in_memory_test_only().unwrap();
        let mut items = fixture();
        items.pop();
        assert!(db
            .reserve_dkg_relay_batch("session_0123456789abcdef0123456789", 1, &items, "now")
            .is_err());
        let mut items = fixture();
        items[3].recipient_party = 2;
        assert!(db
            .reserve_dkg_relay_batch("session_0123456789abcdef0123456789", 1, &items, "now")
            .is_err());
    }
    #[test]
    fn verified_recipient_acks_are_required() {
        let db = DurableState::open_in_memory_test_only().unwrap();
        let items = fixture();
        let rows = db
            .reserve_dkg_relay_batch(&items[0].session_id, 1, &items, "now")
            .unwrap();
        assert_eq!(
            db.record_verified_dkg_relay_ack(&rows[0].dispatch_id, 3, 200, &"ab".repeat(32), "now"),
            Err("CUSTODY_DKG_RELAY_ACK_RECIPIENT_MISMATCH".into())
        );
        for row in &rows {
            db.record_verified_dkg_relay_ack(
                &row.dispatch_id,
                row.recipient_party,
                200,
                &"ab".repeat(32),
                "now",
            )
            .unwrap();
        }
        db.require_dkg_relay_batch_acknowledged(&items[0].session_id, 1)
            .unwrap();
        assert_eq!(
            db.record_verified_dkg_relay_ack(
                &rows[0].dispatch_id,
                rows[0].recipient_party,
                200,
                &"cd".repeat(32),
                "now"
            ),
            Err("CUSTODY_DKG_RELAY_ACK_CONFLICT".into())
        );
    }
    #[test]
    fn ambiguous_delivery_retries_same_immutable_dispatch() {
        let db = DurableState::open_in_memory_test_only().unwrap();
        let items = fixture();
        let rows = db
            .reserve_dkg_relay_batch(&items[0].session_id, 1, &items, "now")
            .unwrap();
        db.mark_dkg_relay_ambiguous(&rows[0].dispatch_id, "HTTP_TIMEOUT", "later")
            .unwrap();
        assert_eq!(
            db.require_dkg_relay_batch_acknowledged(&items[0].session_id, 1),
            Err("CUSTODY_DKG_RELAY_ACK_QUORUM_INCOMPLETE".into())
        );
        let retry = db
            .reserve_dkg_relay_batch(&items[0].session_id, 1, &items, "retry")
            .unwrap();
        assert_eq!(retry[0].dispatch_id, rows[0].dispatch_id);
        assert_eq!(retry[0].body_sha256, rows[0].body_sha256);
        assert_eq!(retry[0].status, "AMBIGUOUS");
    }

    #[test]
    fn relay_reservations_and_verified_acks_survive_database_reopen() {
        let db_path = std::env::temp_dir().join(format!(
            "wayones-dkg-relay-reopen-{}-{}.sqlite",
            std::process::id(),
            std::time::SystemTime::now()
                .duration_since(std::time::UNIX_EPOCH)
                .unwrap()
                .as_nanos()
        ));
        let items = fixture();
        let session_id = items[0].session_id.clone();
        let rows = {
            let db = DurableState::open(&db_path).unwrap();
            let rows = db
                .reserve_dkg_relay_batch(&session_id, 1, &items, "before-restart")
                .unwrap();
            for row in &rows {
                db.record_verified_dkg_relay_ack(
                    &row.dispatch_id,
                    row.recipient_party,
                    200,
                    &"ef".repeat(32),
                    "before-restart",
                )
                .unwrap();
            }
            db.require_dkg_relay_batch_acknowledged(&session_id, 1)
                .unwrap();
            rows
        };

        {
            let reopened = DurableState::open(&db_path).unwrap();
            reopened
                .require_dkg_relay_batch_acknowledged(&session_id, 1)
                .expect("all four authenticated acknowledgements must persist");
            let retried = reopened
                .reserve_dkg_relay_batch(&session_id, 1, &items, "after-restart")
                .unwrap();
            assert_eq!(retried.len(), rows.len());
            for (actual, expected) in retried.iter().zip(rows.iter()) {
                assert_eq!(actual.dispatch_id, expected.dispatch_id);
                assert_eq!(actual.body_sha256, expected.body_sha256);
                assert_eq!(actual.recipient_party, expected.recipient_party);
                assert_eq!(actual.status, "ACKED");
            }
        }

        let _ = std::fs::remove_file(&db_path);
        let _ = std::fs::remove_file(db_path.with_extension("sqlite-wal"));
        let _ = std::fs::remove_file(db_path.with_extension("sqlite-shm"));
    }
}
