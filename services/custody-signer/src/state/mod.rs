use std::path::Path;
use std::sync::Mutex;

use rusqlite::{params, Connection, OptionalExtension};
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SignedTransactionEnvelope {
    pub signer_provider: String,
    pub key_id: String,
    pub intent_digest: String,
    pub raw_signed_tx_hex: String,
    pub tx_hash: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub signed_psbt_base64: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub tron_signatures_hex: Option<Vec<String>>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub tron_permission_id: Option<u32>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub signing_session_id: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub participating_peers: Option<Vec<u8>>,
    pub attested_at_iso: String,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum ReservationCheck {
    ProceedNew,
    IdempotentReplay(String),
}

pub struct DurableState {
    conn: Mutex<Connection>,
}

impl DurableState {
    pub fn open(path: &Path) -> Result<Self, String> {
        if let Some(parent) = path.parent() {
            std::fs::create_dir_all(parent)
                .map_err(|e| format!("CUSTODY_STATE_CREATE_DIR_FAILED:{e}"))?;
        }
        let conn = Connection::open(path)
            .map_err(|e| format!("CUSTODY_STATE_DB_OPEN_FAILED:{e}"))?;
        Self::init_conn(conn)
    }

    pub fn open_in_memory() -> Result<Self, String> {
        let conn = Connection::open_in_memory()
            .map_err(|e| format!("CUSTODY_STATE_MEM_OPEN_FAILED:{e}"))?;
        Self::init_conn(conn)
    }

    fn init_conn(conn: Connection) -> Result<Self, String> {
        conn.execute_batch(
            "
            PRAGMA journal_mode = WAL;
            PRAGMA synchronous = FULL;
            PRAGMA busy_timeout = 5000;

            CREATE TABLE IF NOT EXISTS gateway_seen_requests (
                request_id TEXT PRIMARY KEY,
                created_at TEXT NOT NULL
            );

            CREATE TABLE IF NOT EXISTS gateway_idempotency (
                idempotency_key TEXT PRIMARY KEY,
                intent_digest TEXT NOT NULL,
                envelope_json TEXT,
                status TEXT NOT NULL,
                created_at TEXT NOT NULL
            );

            CREATE TABLE IF NOT EXISTS gateway_operations (
                op_key TEXT PRIMARY KEY,
                request_id TEXT NOT NULL,
                status TEXT NOT NULL,
                tx_hash TEXT,
                created_at TEXT NOT NULL
            );

            CREATE TABLE IF NOT EXISTS gateway_audit_events (
                seq INTEGER PRIMARY KEY AUTOINCREMENT,
                event_id TEXT NOT NULL,
                timestamp_iso TEXT NOT NULL,
                request_id TEXT NOT NULL,
                idempotency_key TEXT,
                operation_id TEXT NOT NULL,
                key_id TEXT NOT NULL,
                intent_digest TEXT NOT NULL,
                signing_session_id TEXT,
                participating_peers TEXT,
                outcome TEXT NOT NULL,
                reason TEXT,
                tx_hash TEXT,
                prev_hash TEXT NOT NULL,
                entry_hash TEXT NOT NULL
            );

            CREATE TABLE IF NOT EXISTS peer_seen_sessions (
                session_key TEXT PRIMARY KEY,
                party_index INTEGER NOT NULL,
                key_id TEXT NOT NULL,
                intent_digest TEXT NOT NULL,
                phase_completed INTEGER NOT NULL DEFAULT 0,
                created_at TEXT NOT NULL
            );
            ",
        )
        .map_err(|e| format!("CUSTODY_STATE_SCHEMA_INIT_FAILED:{e}"))?;
        Ok(Self {
            conn: Mutex::new(conn),
        })
    }

    /// Atomically reserves `(request_id, idempotency_key, op_key)` inside a SQLite transaction.
    pub fn reserve_gateway_intent(
        &self,
        request_id: &str,
        idempotency_key: Option<&str>,
        operation_id: &str,
        intent_digest: &str,
        now_iso: &str,
    ) -> Result<ReservationCheck, String> {
        let mut conn = self
            .conn
            .lock()
            .map_err(|_| "CUSTODY_STATE_MUTEX_POISONED".to_string())?;
        let tx = conn
            .transaction()
            .map_err(|e| format!("CUSTODY_STATE_TX_START_FAILED:{e}"))?;

        let req_exists: Option<String> = tx
            .query_row(
                "SELECT request_id FROM gateway_seen_requests WHERE request_id = ?1",
                params![request_id],
                |row| row.get(0),
            )
            .optional()
            .map_err(|e| format!("CUSTODY_STATE_QUERY_FAILED:{e}"))?;
        if req_exists.is_some() {
            return Err("CUSTODY_GATEWAY_REQUEST_REPLAY_DETECTED".to_string());
        }

        if let Some(idem) = idempotency_key {
            let existing: Option<(String, Option<String>, String)> = tx
                .query_row(
                    "SELECT intent_digest, envelope_json, status FROM gateway_idempotency WHERE idempotency_key = ?1",
                    params![idem],
                    |row| Ok((row.get(0)?, row.get(1)?, row.get(2)?)),
                )
                .optional()
                .map_err(|e| format!("CUSTODY_STATE_QUERY_FAILED:{e}"))?;

            if let Some((stored_digest, env_json, status)) = existing {
                if stored_digest != intent_digest {
                    return Err("CUSTODY_GATEWAY_IDEMPOTENCY_DIGEST_CONFLICT".to_string());
                }
                if status == "SIGNED" {
                    if let Some(json_str) = env_json {
                        tx.execute(
                            "INSERT INTO gateway_seen_requests (request_id, created_at) VALUES (?1, ?2)",
                            params![request_id, now_iso],
                        )
                        .map_err(|e| format!("CUSTODY_STATE_INSERT_FAILED:{e}"))?;
                        tx.commit()
                            .map_err(|e| format!("CUSTODY_STATE_COMMIT_FAILED:{e}"))?;
                        return Ok(ReservationCheck::IdempotentReplay(json_str));
                    }
                }
                return Err("CUSTODY_GATEWAY_IDEMPOTENCY_IN_FLIGHT_OR_FAILED".to_string());
            }
        }

        let op_key = format!("{}:{}", operation_id.trim(), intent_digest);
        let op_exists: Option<String> = tx
            .query_row(
                "SELECT op_key FROM gateway_operations WHERE op_key = ?1",
                params![op_key],
                |row| row.get(0),
            )
            .optional()
            .map_err(|e| format!("CUSTODY_STATE_QUERY_FAILED:{e}"))?;
        if op_exists.is_some() {
            return Err("CUSTODY_GATEWAY_OPERATION_REPLAY_DETECTED".to_string());
        }

        tx.execute(
            "INSERT INTO gateway_seen_requests (request_id, created_at) VALUES (?1, ?2)",
            params![request_id, now_iso],
        )
        .map_err(|e| format!("CUSTODY_STATE_REQ_INSERT_FAILED:{e}"))?;

        if let Some(idem) = idempotency_key {
            tx.execute(
                "INSERT INTO gateway_idempotency (idempotency_key, intent_digest, envelope_json, status, created_at) VALUES (?1, ?2, NULL, 'RESERVED', ?3)",
                params![idem, intent_digest, now_iso],
            )
            .map_err(|e| format!("CUSTODY_STATE_IDEM_INSERT_FAILED:{e}"))?;
        }

        tx.execute(
            "INSERT INTO gateway_operations (op_key, request_id, status, tx_hash, created_at) VALUES (?1, ?2, 'RESERVED', NULL, ?3)",
            params![op_key, request_id, now_iso],
        )
        .map_err(|e| format!("CUSTODY_STATE_OP_INSERT_FAILED:{e}"))?;

        tx.commit()
            .map_err(|e| format!("CUSTODY_STATE_COMMIT_FAILED:{e}"))?;
        Ok(ReservationCheck::ProceedNew)
    }

    pub fn complete_gateway_intent(
        &self,
        idempotency_key: Option<&str>,
        operation_id: &str,
        intent_digest: &str,
        envelope: &SignedTransactionEnvelope,
    ) -> Result<(), String> {
        let envelope_json = serde_json::to_string(envelope)
            .map_err(|e| format!("CUSTODY_STATE_ENVELOPE_ENCODE_FAILED:{e}"))?;
        let op_key = format!("{}:{}", operation_id.trim(), intent_digest);
        let mut conn = self
            .conn
            .lock()
            .map_err(|_| "CUSTODY_STATE_MUTEX_POISONED".to_string())?;
        let tx = conn
            .transaction()
            .map_err(|e| format!("CUSTODY_STATE_TX_START_FAILED:{e}"))?;

        if let Some(idem) = idempotency_key {
            tx.execute(
                "UPDATE gateway_idempotency SET status = 'SIGNED', envelope_json = ?2 WHERE idempotency_key = ?1",
                params![idem, envelope_json],
            )
            .map_err(|e| format!("CUSTODY_STATE_IDEM_UPDATE_FAILED:{e}"))?;
        }

        tx.execute(
            "UPDATE gateway_operations SET status = 'SIGNED', tx_hash = ?2 WHERE op_key = ?1",
            params![op_key, envelope.tx_hash],
        )
        .map_err(|e| format!("CUSTODY_STATE_OP_UPDATE_FAILED:{e}"))?;

        tx.commit()
            .map_err(|e| format!("CUSTODY_STATE_COMMIT_FAILED:{e}"))?;
        Ok(())
    }

    pub fn fail_gateway_intent(
        &self,
        idempotency_key: Option<&str>,
        operation_id: &str,
        intent_digest: &str,
        status: &str,
    ) -> Result<(), String> {
        let op_key = format!("{}:{}", operation_id.trim(), intent_digest);
        let mut conn = self
            .conn
            .lock()
            .map_err(|_| "CUSTODY_STATE_MUTEX_POISONED".to_string())?;
        let tx = conn
            .transaction()
            .map_err(|e| format!("CUSTODY_STATE_TX_START_FAILED:{e}"))?;
        if let Some(idem) = idempotency_key {
            tx.execute(
                "UPDATE gateway_idempotency SET status = ?2 WHERE idempotency_key = ?1 AND status = 'RESERVED'",
                params![idem, status],
            )
            .map_err(|e| format!("CUSTODY_STATE_IDEM_FAIL_UPDATE_FAILED:{e}"))?;
        }
        tx.execute(
            "UPDATE gateway_operations SET status = ?2 WHERE op_key = ?1 AND status = 'RESERVED'",
            params![op_key, status],
        )
        .map_err(|e| format!("CUSTODY_STATE_OP_FAIL_UPDATE_FAILED:{e}"))?;
        tx.commit()
            .map_err(|e| format!("CUSTODY_STATE_COMMIT_FAILED:{e}"))?;
        Ok(())
    }

    #[allow(clippy::too_many_arguments)]
    pub fn append_audit_event(
        &self,
        event_id: &str,
        timestamp_iso: &str,
        request_id: &str,
        idempotency_key: Option<&str>,
        operation_id: &str,
        key_id: &str,
        intent_digest: &str,
        signing_session_id: Option<&str>,
        participating_peers: Option<&[u8]>,
        outcome: &str,
        reason: Option<&str>,
        tx_hash: Option<&str>,
    ) -> Result<(), String> {
        let peers_str = participating_peers.map(|p| {
            p.iter()
                .map(|x| x.to_string())
                .collect::<Vec<_>>()
                .join(",")
        });
        let mut conn = self
            .conn
            .lock()
            .map_err(|_| "CUSTODY_STATE_MUTEX_POISONED".to_string())?;
        let tx = conn
            .transaction()
            .map_err(|e| format!("CUSTODY_STATE_TX_START_FAILED:{e}"))?;

        let prev_hash: String = tx
            .query_row(
                "SELECT entry_hash FROM gateway_audit_events ORDER BY seq DESC LIMIT 1",
                [],
                |row| row.get(0),
            )
            .optional()
            .map_err(|e| format!("CUSTODY_STATE_AUDIT_READ_FAILED:{e}"))?
            .unwrap_or_else(|| "0".repeat(64));

        let preimage = format!(
            "{}|{}|{}|{}|{}|{}|{}|{}|{}|{}|{}|{}|{}",
            prev_hash,
            event_id,
            timestamp_iso,
            request_id,
            idempotency_key.unwrap_or(""),
            operation_id,
            key_id,
            intent_digest,
            signing_session_id.unwrap_or(""),
            peers_str.as_deref().unwrap_or(""),
            outcome,
            reason.unwrap_or(""),
            tx_hash.unwrap_or("")
        );
        let entry_hash = hex::encode(Sha256::digest(preimage.as_bytes()));

        tx.execute(
            "INSERT INTO gateway_audit_events (
                event_id, timestamp_iso, request_id, idempotency_key, operation_id,
                key_id, intent_digest, signing_session_id, participating_peers,
                outcome, reason, tx_hash, prev_hash, entry_hash
            ) VALUES (?1,?2,?3,?4,?5,?6,?7,?8,?9,?10,?11,?12,?13,?14)",
            params![
                event_id,
                timestamp_iso,
                request_id,
                idempotency_key,
                operation_id,
                key_id,
                intent_digest,
                signing_session_id,
                peers_str,
                outcome,
                reason,
                tx_hash,
                prev_hash,
                entry_hash,
            ],
        )
        .map_err(|e| format!("CUSTODY_STATE_AUDIT_INSERT_FAILED:{e}"))?;

        tx.commit()
            .map_err(|e| format!("CUSTODY_STATE_COMMIT_FAILED:{e}"))?;
        Ok(())
    }

    pub fn verify_audit_chain(&self) -> Result<usize, String> {
        let conn = self
            .conn
            .lock()
            .map_err(|_| "CUSTODY_STATE_MUTEX_POISONED".to_string())?;
        let mut stmt = conn
            .prepare(
                "SELECT event_id, timestamp_iso, request_id, idempotency_key, operation_id,
                        key_id, intent_digest, signing_session_id, participating_peers,
                        outcome, reason, tx_hash, prev_hash, entry_hash
                 FROM gateway_audit_events ORDER BY seq ASC",
            )
            .map_err(|e| format!("CUSTODY_STATE_AUDIT_PREPARE_FAILED:{e}"))?;

        let mut rows = stmt
            .query([])
            .map_err(|e| format!("CUSTODY_STATE_AUDIT_QUERY_FAILED:{e}"))?;
        let mut expected_prev = "0".repeat(64);
        let mut count = 0usize;
        while let Some(row) = rows
            .next()
            .map_err(|e| format!("CUSTODY_STATE_AUDIT_STEP_FAILED:{e}"))?
        {
            let event_id: String = row.get(0).map_err(|e| e.to_string())?;
            let timestamp_iso: String = row.get(1).map_err(|e| e.to_string())?;
            let request_id: String = row.get(2).map_err(|e| e.to_string())?;
            let idempotency_key: Option<String> = row.get(3).map_err(|e| e.to_string())?;
            let operation_id: String = row.get(4).map_err(|e| e.to_string())?;
            let key_id: String = row.get(5).map_err(|e| e.to_string())?;
            let intent_digest: String = row.get(6).map_err(|e| e.to_string())?;
            let signing_session_id: Option<String> = row.get(7).map_err(|e| e.to_string())?;
            let participating_peers: Option<String> = row.get(8).map_err(|e| e.to_string())?;
            let outcome: String = row.get(9).map_err(|e| e.to_string())?;
            let reason: Option<String> = row.get(10).map_err(|e| e.to_string())?;
            let tx_hash: Option<String> = row.get(11).map_err(|e| e.to_string())?;
            let prev_hash: String = row.get(12).map_err(|e| e.to_string())?;
            let entry_hash: String = row.get(13).map_err(|e| e.to_string())?;

            if prev_hash != expected_prev {
                return Err("CUSTODY_AUDIT_PREV_HASH_MISMATCH".to_string());
            }
            let preimage = format!(
                "{}|{}|{}|{}|{}|{}|{}|{}|{}|{}|{}|{}|{}",
                prev_hash,
                event_id,
                timestamp_iso,
                request_id,
                idempotency_key.as_deref().unwrap_or(""),
                operation_id,
                key_id,
                intent_digest,
                signing_session_id.as_deref().unwrap_or(""),
                participating_peers.as_deref().unwrap_or(""),
                outcome,
                reason.as_deref().unwrap_or(""),
                tx_hash.as_deref().unwrap_or("")
            );
            let recomputed = hex::encode(Sha256::digest(preimage.as_bytes()));
            if recomputed != entry_hash {
                return Err("CUSTODY_AUDIT_ENTRY_HASH_MISMATCH".to_string());
            }
            expected_prev = entry_hash;
            count += 1;
        }
        Ok(count)
    }

    pub fn record_peer_phase(
        &self,
        session_key: &str,
        party_index: u8,
        key_id: &str,
        intent_digest: &str,
        expected_prev_phase: i64,
        next_phase: i64,
        now_iso: &str,
    ) -> Result<(), String> {
        let mut conn = self
            .conn
            .lock()
            .map_err(|_| "CUSTODY_STATE_MUTEX_POISONED".to_string())?;
        let tx = conn
            .transaction()
            .map_err(|e| format!("CUSTODY_STATE_TX_START_FAILED:{e}"))?;
        let existing: Option<(String, String, i64)> = tx
            .query_row(
                "SELECT key_id, intent_digest, phase_completed FROM peer_seen_sessions WHERE session_key = ?1",
                params![session_key],
                |row| Ok((row.get(0)?, row.get(1)?, row.get(2)?)),
            )
            .optional()
            .map_err(|e| format!("CUSTODY_PEER_STATE_QUERY_FAILED:{e}"))?;

        match existing {
            None => {
                if expected_prev_phase != 0 {
                    return Err("CUSTODY_PEER_SESSION_UNKNOWN".to_string());
                }
                tx.execute(
                    "INSERT INTO peer_seen_sessions (session_key, party_index, key_id, intent_digest, phase_completed, created_at) VALUES (?1, ?2, ?3, ?4, ?5, ?6)",
                    params![session_key, party_index as i64, key_id, intent_digest, next_phase, now_iso],
                )
                .map_err(|e| format!("CUSTODY_PEER_SESSION_INSERT_FAILED:{e}"))?;
            }
            Some((stored_key, stored_digest, prev_phase)) => {
                if stored_key != key_id || stored_digest != intent_digest {
                    return Err("CUSTODY_PEER_SESSION_BINDING_MISMATCH".to_string());
                }
                if prev_phase != expected_prev_phase {
                    return Err(format!(
                        "CUSTODY_PEER_PHASE_OUT_OF_ORDER:expected_{expected_prev_phase}_got_{prev_phase}"
                    ));
                }
                tx.execute(
                    "UPDATE peer_seen_sessions SET phase_completed = ?2 WHERE session_key = ?1",
                    params![session_key, next_phase],
                )
                .map_err(|e| format!("CUSTODY_PEER_SESSION_UPDATE_FAILED:{e}"))?;
            }
        }
        tx.commit()
            .map_err(|e| format!("CUSTODY_STATE_COMMIT_FAILED:{e}"))?;
        Ok(())
    }
}
