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

#[derive(Debug, Clone)]
pub struct PendingGatewayQuarantine {
    pub incident_id: String,
    pub payload_json: String,
    pub pending_party_indices: Vec<u8>,
}

pub struct DurableState {
    conn: Mutex<Connection>,
}

impl DurableState {
    pub fn open(path: &Path) -> Result<Self, String> {
        if path.as_os_str().is_empty() || path.to_string_lossy() == ":memory:" {
            return Err("CUSTODY_STATE_FILE_PATH_REQUIRED".to_string());
        }
        if let Some(parent) = path.parent() {
            std::fs::create_dir_all(parent)
                .map_err(|e| format!("CUSTODY_STATE_CREATE_DIR_FAILED:{e}"))?;
        }
        let conn =
            Connection::open(path).map_err(|e| format!("CUSTODY_STATE_DB_OPEN_FAILED:{e}"))?;
        let state = Self::init_conn(conn)?;
        state.retire_interrupted_sessions_on_startup()?;
        Ok(state)
    }

    pub fn open_in_memory_test_only() -> Result<Self, String> {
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

            CREATE TABLE IF NOT EXISTS gateway_seen_attestations (
                attestation_id TEXT PRIMARY KEY,
                intent_digest TEXT NOT NULL,
                operation_id TEXT NOT NULL,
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

            CREATE TABLE IF NOT EXISTS peer_seen_nonces (
                nonce TEXT PRIMARY KEY,
                caller_role TEXT NOT NULL,
                ts_sec INTEGER NOT NULL
            );

            CREATE TABLE IF NOT EXISTS provider_broker_nonces (
                peer_index INTEGER NOT NULL CHECK (peer_index BETWEEN 1 AND 3),
                nonce_hex TEXT NOT NULL,
                expires_at_unix INTEGER NOT NULL,
                PRIMARY KEY (peer_index, nonce_hex)
            );
            CREATE INDEX IF NOT EXISTS idx_provider_broker_nonce_expiry
                ON provider_broker_nonces(expires_at_unix);

            CREATE TABLE IF NOT EXISTS peer_seen_attestations (
                attestation_id TEXT PRIMARY KEY,
                intent_digest TEXT NOT NULL,
                max_tasks INTEGER NOT NULL,
                signed_task_mask INTEGER NOT NULL DEFAULT 0,
                created_at TEXT NOT NULL
            );

            CREATE TABLE IF NOT EXISTS peer_seen_sessions (
                session_key TEXT PRIMARY KEY,
                party_index INTEGER NOT NULL,
                key_id TEXT NOT NULL,
                intent_digest TEXT NOT NULL,
                phase_completed INTEGER NOT NULL DEFAULT 0,
                created_at TEXT NOT NULL
            );

            CREATE TABLE IF NOT EXISTS peer_ceremony_sessions (
                session_key TEXT PRIMARY KEY,
                protocol TEXT NOT NULL,
                party_index INTEGER NOT NULL,
                key_id TEXT NOT NULL,
                phase_completed INTEGER NOT NULL DEFAULT 0,
                created_at TEXT NOT NULL
            );

            -- A quarantine incident is immutable and independently replayable.
            -- The key lock is separate so any incident permanently blocks all use.
            CREATE TABLE IF NOT EXISTS peer_quarantine_incidents (
                incident_id TEXT PRIMARY KEY,
                key_id TEXT NOT NULL,
                banned_party_index INTEGER NOT NULL,
                reporter_party_index INTEGER NOT NULL,
                phase TEXT NOT NULL,
                incident_digest TEXT NOT NULL,
                payload_json TEXT NOT NULL,
                created_at TEXT NOT NULL
            );
            CREATE INDEX IF NOT EXISTS idx_peer_quarantine_incidents_key
                ON peer_quarantine_incidents(key_id);

            CREATE TABLE IF NOT EXISTS peer_quarantined_keys (
                key_id TEXT PRIMARY KEY,
                first_incident_id TEXT NOT NULL,
                locked_at TEXT NOT NULL
            );

            CREATE TABLE IF NOT EXISTS gateway_quarantine_fanout (
                incident_id TEXT NOT NULL,
                party_index INTEGER NOT NULL,
                key_id TEXT NOT NULL,
                incident_digest TEXT NOT NULL,
                payload_json TEXT NOT NULL,
                status TEXT NOT NULL CHECK (status IN ('PENDING', 'ACKNOWLEDGED')),
                attempts INTEGER NOT NULL DEFAULT 0,
                last_error TEXT,
                created_at TEXT NOT NULL,
                updated_at TEXT NOT NULL,
                acknowledged_at TEXT,
                PRIMARY KEY (incident_id, party_index)
            );
            CREATE INDEX IF NOT EXISTS idx_gateway_quarantine_fanout_pending
                ON gateway_quarantine_fanout(status, incident_id);
            ",
        )
        .map_err(|e| format!("CUSTODY_STATE_SCHEMA_INIT_FAILED:{e}"))?;
        Ok(Self {
            conn: Mutex::new(conn),
        })
    }

    pub fn retire_interrupted_sessions_on_startup(&self) -> Result<usize, String> {
        let mut conn = self
            .conn
            .lock()
            .map_err(|_| "CUSTODY_STATE_MUTEX_POISONED".to_string())?;
        let tx = conn
            .transaction()
            .map_err(|e| format!("CUSTODY_STATE_TX_START_FAILED:{e}"))?;
        let n1 = tx
            .execute(
                "UPDATE peer_seen_sessions SET phase_completed = -1 WHERE phase_completed BETWEEN 1 AND 3",
                [],
            )
            .map_err(|e| format!("CUSTODY_STATE_RETIRE_SESSIONS_FAILED:{e}"))?;
        let n2 = tx
            .execute(
                "UPDATE peer_ceremony_sessions SET phase_completed = -1 WHERE phase_completed BETWEEN 1 AND 3",
                [],
            )
            .map_err(|e| format!("CUSTODY_STATE_RETIRE_CEREMONIES_FAILED:{e}"))?;
        let n3 = tx
            .execute(
                "UPDATE gateway_operations SET status = 'INTERRUPTED_RETIRED' WHERE status = 'RESERVED'",
                [],
            )
            .map_err(|e| format!("CUSTODY_STATE_RETIRE_GW_OPS_FAILED:{e}"))?;
        let n4 = tx
            .execute(
                "UPDATE gateway_idempotency SET status = 'INTERRUPTED_RETIRED' WHERE status = 'RESERVED'",
                [],
            )
            .map_err(|e| format!("CUSTODY_STATE_RETIRE_GW_IDEM_FAILED:{e}"))?;
        tx.commit()
            .map_err(|e| format!("CUSTODY_STATE_COMMIT_FAILED:{e}"))?;
        Ok(n1 + n2 + n3 + n4)
    }

    pub fn record_caller_nonce_once(
        &self,
        nonce: &str,
        caller_role: &str,
        ts_sec: i64,
    ) -> Result<(), String> {
        let clean = nonce.trim();
        if clean.len() < 8 || clean.len() > 128 {
            return Err("PEER_CALLER_NONCE_INVALID".to_string());
        }
        let mut conn = self
            .conn
            .lock()
            .map_err(|_| "CUSTODY_STATE_MUTEX_POISONED".to_string())?;
        let tx = conn
            .transaction()
            .map_err(|e| format!("CUSTODY_STATE_TX_START_FAILED:{e}"))?;
        let exists: Option<String> = tx
            .query_row(
                "SELECT nonce FROM peer_seen_nonces WHERE nonce = ?1",
                params![clean],
                |r| r.get(0),
            )
            .optional()
            .map_err(|e| format!("PEER_NONCE_QUERY_FAILED:{e}"))?;
        if exists.is_some() {
            return Err("CUSTODY_PEER_RPC_REPLAY_DETECTED".to_string());
        }
        tx.execute(
            "INSERT INTO peer_seen_nonces (nonce, caller_role, ts_sec) VALUES (?1, ?2, ?3)",
            params![clean, caller_role, ts_sec],
        )
        .map_err(|e| format!("PEER_NONCE_INSERT_FAILED:{e}"))?;
        tx.execute(
            "DELETE FROM peer_seen_nonces WHERE ts_sec < ?1",
            params![ts_sec - 300],
        )
        .map_err(|e| format!("PEER_NONCE_PRUNE_FAILED:{e}"))?;
        tx.commit()
            .map_err(|e| format!("CUSTODY_STATE_COMMIT_FAILED:{e}"))?;
        Ok(())
    }

    /// Atomically claims a broker nonce and prunes expired claims in the same transaction.
    pub fn claim_provider_broker_nonce(
        &self,
        peer_index: u8,
        nonce: &[u8; 32],
        expires_at_unix: u64,
    ) -> Result<bool, String> {
        if !(1..=3).contains(&peer_index) || nonce.iter().all(|byte| *byte == 0) {
            return Err("CUSTODY_BROKER_NONCE_CLAIM_INVALID".to_string());
        }
        let expires = i64::try_from(expires_at_unix)
            .map_err(|_| "CUSTODY_BROKER_NONCE_EXPIRY_INVALID".to_string())?;
        let now = chrono::Utc::now().timestamp();
        if expires <= now {
            return Err("CUSTODY_BROKER_NONCE_EXPIRY_INVALID".to_string());
        }
        let nonce_hex = hex::encode(nonce);
        let mut conn = self
            .conn
            .lock()
            .map_err(|_| "CUSTODY_STATE_MUTEX_POISONED".to_string())?;
        let tx = conn
            .transaction()
            .map_err(|e| format!("CUSTODY_STATE_TX_START_FAILED:{e}"))?;
        tx.execute(
            "DELETE FROM provider_broker_nonces WHERE expires_at_unix <= unixepoch()",
            [],
        )
        .map_err(|e| format!("CUSTODY_BROKER_NONCE_PRUNE_FAILED:{e}"))?;
        let inserted = tx.execute("INSERT OR IGNORE INTO provider_broker_nonces (peer_index, nonce_hex, expires_at_unix) VALUES (?1, ?2, ?3)", params![i64::from(peer_index), nonce_hex, expires]).map_err(|e| format!("CUSTODY_BROKER_NONCE_INSERT_FAILED:{e}"))?;
        tx.commit()
            .map_err(|e| format!("CUSTODY_STATE_COMMIT_FAILED:{e}"))?;
        Ok(inserted == 1)
    }

    // Explicit fields mirror the independently validated gateway intent columns.
    #[allow(clippy::too_many_arguments)]
    pub fn reserve_gateway_intent(
        &self,
        request_id: &str,
        key_id: &str,
        idempotency_key: Option<&str>,
        operation_id: &str,
        intent_digest: &str,
        attestation_id: Option<&str>,
        now_iso: &str,
    ) -> Result<ReservationCheck, String> {
        let mut conn = self
            .conn
            .lock()
            .map_err(|_| "CUSTODY_STATE_MUTEX_POISONED".to_string())?;
        let tx = conn
            .transaction()
            .map_err(|e| format!("CUSTODY_STATE_TX_START_FAILED:{e}"))?;

        // Serialize intent reservation against quarantine insertion using the
        // same SQLite transaction/connection lock. This also blocks idempotent
        // replay of a previously signed envelope after the key is quarantined.
        let quarantined: Option<String> = tx
            .query_row(
                "SELECT key_id FROM peer_quarantined_keys WHERE key_id = ?1",
                params![key_id.trim()],
                |row| row.get(0),
            )
            .optional()
            .map_err(|e| format!("CUSTODY_PEER_QUARANTINE_QUERY_FAILED:{e}"))?;
        if quarantined.is_some() {
            return Err("CUSTODY_GATEWAY_KEY_QUARANTINED".to_string());
        }

        // Request IDs are one-use authenticated transport nonces. A retry may
        // reuse an idempotency key/digest only with a fresh request ID.
        let request_seen: Option<String> = tx
            .query_row(
                "SELECT request_id FROM gateway_seen_requests WHERE request_id = ?1",
                params![request_id],
                |row| row.get(0),
            )
            .optional()
            .map_err(|e| format!("CUSTODY_STATE_QUERY_FAILED:{e}"))?;
        if request_seen.is_some() {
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
                        // A valid idempotent retry must use a fresh request ID;
                        // the one-use transport nonce was checked above. Return the
                        // exact previously persisted signed envelope and session.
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
                return Err("CUSTODY_GATEWAY_IDEMPOTENCY_IN_FLIGHT_OR_RETIRED".to_string());
            }
        }

        if let Some(att_id) = attestation_id {
            let att_exists: Option<String> = tx
                .query_row(
                    "SELECT attestation_id FROM gateway_seen_attestations WHERE attestation_id = ?1",
                    params![att_id],
                    |r| r.get(0),
                )
                .optional()
                .map_err(|e| format!("CUSTODY_STATE_ATTESTATION_QUERY_FAILED:{e}"))?;
            if att_exists.is_some() {
                return Err("CUSTODY_GATEWAY_ATTESTATION_REPLAY_DETECTED".to_string());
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

        if let Some(att_id) = attestation_id {
            tx.execute(
                "INSERT INTO gateway_seen_attestations (attestation_id, intent_digest, operation_id, created_at) VALUES (?1, ?2, ?3, ?4)",
                params![att_id, intent_digest, operation_id, now_iso],
            )
            .map_err(|e| format!("CUSTODY_STATE_ATT_INSERT_FAILED:{e}"))?;
        }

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

    pub fn reserve_peer_attestation_task(
        &self,
        attestation_id: &str,
        intent_digest: &str,
        max_tasks: usize,
        task_index: usize,
        now_iso: &str,
    ) -> Result<(), String> {
        if task_index >= max_tasks || max_tasks == 0 || max_tasks > 60 {
            return Err("PEER_ATTESTATION_TASK_INDEX_INVALID".to_string());
        }
        let bit = 1i64 << task_index;
        let mut conn = self
            .conn
            .lock()
            .map_err(|_| "CUSTODY_STATE_MUTEX_POISONED".to_string())?;
        let tx = conn
            .transaction()
            .map_err(|e| format!("CUSTODY_STATE_TX_START_FAILED:{e}"))?;

        let existing: Option<(String, i64, i64)> = tx
            .query_row(
                "SELECT intent_digest, max_tasks, signed_task_mask FROM peer_seen_attestations WHERE attestation_id = ?1",
                params![attestation_id],
                |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?)),
            )
            .optional()
            .map_err(|e| format!("PEER_ATT_QUERY_FAILED:{e}"))?;

        match existing {
            None => {
                tx.execute(
                    "INSERT INTO peer_seen_attestations (attestation_id, intent_digest, max_tasks, signed_task_mask, created_at) VALUES (?1, ?2, ?3, 0, ?4)",
                    params![attestation_id, intent_digest, max_tasks as i64, now_iso],
                )
                .map_err(|e| format!("PEER_ATT_INSERT_FAILED:{e}"))?;
            }
            Some((stored_digest, stored_max, mask)) => {
                if stored_digest != intent_digest || stored_max != max_tasks as i64 {
                    return Err("PEER_ATTESTATION_BINDING_MISMATCH".to_string());
                }
                if (mask & bit) != 0 {
                    return Err("PEER_ATTESTATION_REPLAY_DETECTED".to_string());
                }
            }
        }
        tx.commit()
            .map_err(|e| format!("CUSTODY_STATE_COMMIT_FAILED:{e}"))?;
        Ok(())
    }

    pub fn mark_peer_attestation_task_completed(
        &self,
        attestation_id: &str,
        task_index: usize,
    ) -> Result<(), String> {
        let bit = 1i64 << task_index;
        let conn = self
            .conn
            .lock()
            .map_err(|_| "CUSTODY_STATE_MUTEX_POISONED".to_string())?;
        conn.execute(
            "UPDATE peer_seen_attestations SET signed_task_mask = signed_task_mask | ?2 WHERE attestation_id = ?1",
            params![attestation_id, bit],
        )
        .map_err(|e| format!("PEER_ATT_COMPLETE_FAILED:{e}"))?;
        Ok(())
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

        // Never persist or return a signed envelope after quarantine has won
        // the SQLite serialization race against this completion transaction.
        let quarantined: Option<String> = tx
            .query_row(
                "SELECT key_id FROM peer_quarantined_keys WHERE key_id = ?1",
                params![envelope.key_id.trim()],
                |row| row.get(0),
            )
            .optional()
            .map_err(|e| format!("CUSTODY_PEER_QUARANTINE_QUERY_FAILED:{e}"))?;
        if quarantined.is_some() {
            return Err("CUSTODY_GATEWAY_KEY_QUARANTINED".to_string());
        }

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

    // Explicit fields preserve the audit trail's phase-transition contract.
    #[allow(clippy::too_many_arguments)]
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
        let quarantined: Option<String> = tx
            .query_row(
                "SELECT key_id FROM peer_quarantined_keys WHERE key_id = ?1",
                params![key_id],
                |row| row.get(0),
            )
            .optional()
            .map_err(|e| format!("CUSTODY_PEER_QUARANTINE_QUERY_FAILED:{e}"))?;
        if quarantined.is_some() {
            return Err("CUSTODY_PEER_KEY_QUARANTINED".to_string());
        }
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
                if prev_phase < 0 {
                    return Err("CUSTODY_PEER_SESSION_INTERRUPTED_RETIRED".to_string());
                }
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

    /// Atomically persist the incident lock and the complete peer fan-out outbox.
    /// This closes the crash window between locking the gateway key and creating retries.
    // Each parameter is a distinct immutable incident/outbox field in one transaction.
    #[allow(clippy::too_many_arguments)]
    pub fn record_gateway_quarantine_with_fanout(
        &self,
        incident_id: &str,
        key_id: &str,
        banned_party_index: u8,
        reporter_party_index: u8,
        phase: &str,
        incident_digest: &str,
        abort_json: &str,
        request_json: &str,
        peer_party_indices: &[u8],
        now_iso: &str,
    ) -> Result<(), String> {
        let incident_id = incident_id.trim();
        let key_id = key_id.trim();
        let phase = phase.trim();
        let digest = incident_digest.trim().to_ascii_lowercase();
        if incident_id.is_empty()
            || incident_id.len() > 128
            || key_id.is_empty()
            || key_id.len() > 128
            || phase.is_empty()
            || phase.len() > 64
            || banned_party_index == 0
            || reporter_party_index == 0
            || digest.len() != 64
            || !digest.bytes().all(|b| b.is_ascii_hexdigit())
            || peer_party_indices.is_empty()
            || peer_party_indices.contains(&0)
        {
            return Err("CUSTODY_GATEWAY_QUARANTINE_INPUT_INVALID".to_string());
        }
        serde_json::from_str::<serde_json::Value>(abort_json)
            .map_err(|_| "CUSTODY_GATEWAY_QUARANTINE_ABORT_INVALID".to_string())?;
        let outbox_value: serde_json::Value = serde_json::from_str(request_json)
            .map_err(|_| "CUSTODY_GATEWAY_QUARANTINE_REQUEST_INVALID".to_string())?;
        let request_value = outbox_value
            .get("request")
            .ok_or_else(|| "CUSTODY_GATEWAY_QUARANTINE_REQUEST_BINDING_INVALID".to_string())?;
        if request_value.get("incidentId").and_then(|v| v.as_str()) != Some(incident_id)
            || request_value.get("keyId").and_then(|v| v.as_str()) != Some(key_id)
            || request_value
                .get("incidentDigest")
                .and_then(|v| v.as_str())
                .map(|v| v.to_ascii_lowercase())
                != Some(digest.clone())
        {
            return Err("CUSTODY_GATEWAY_QUARANTINE_REQUEST_BINDING_INVALID".to_string());
        }
        let mut roster = peer_party_indices.to_vec();
        roster.sort_unstable();
        roster.dedup();
        if roster.len() != peer_party_indices.len() {
            return Err("CUSTODY_GATEWAY_QUARANTINE_DUPLICATE_PEER".to_string());
        }
        let snapshots = outbox_value
            .get("peerIdentitySnapshots")
            .and_then(|value| value.as_object())
            .ok_or_else(|| "CUSTODY_GATEWAY_QUARANTINE_IDENTITY_SNAPSHOT_INVALID".to_string())?;
        if snapshots.len() != roster.len() {
            return Err("CUSTODY_GATEWAY_QUARANTINE_IDENTITY_SNAPSHOT_ROSTER_MISMATCH".to_string());
        }
        for party in &roster {
            let snapshot = snapshots
                .get(&party.to_string())
                .and_then(|value| value.as_object())
                .ok_or_else(|| {
                    "CUSTODY_GATEWAY_QUARANTINE_IDENTITY_SNAPSHOT_MISSING".to_string()
                })?;
            let valid_fingerprint = |name: &str| {
                snapshot
                    .get(name)
                    .and_then(|value| value.as_str())
                    .is_some_and(|value| {
                        value.len() == 64 && value.bytes().all(|byte| byte.is_ascii_hexdigit())
                    })
            };
            if snapshot.get("version").and_then(|value| value.as_u64()) != Some(1)
                || snapshot.get("partyIndex").and_then(|value| value.as_u64())
                    != Some(u64::from(*party))
                || snapshot
                    .get("normalizedBaseUrl")
                    .and_then(|value| value.as_str())
                    .is_none_or(|value| value.trim().is_empty())
                || !valid_fingerprint("ed25519PublicKeySha256")
                || !valid_fingerprint("boxPublicKeySha256")
            {
                return Err("CUSTODY_GATEWAY_QUARANTINE_IDENTITY_SNAPSHOT_INVALID".to_string());
            }
        }

        let mut conn = self
            .conn
            .lock()
            .map_err(|_| "CUSTODY_STATE_MUTEX_POISONED".to_string())?;
        let tx = conn
            .transaction()
            .map_err(|e| format!("CUSTODY_STATE_TX_START_FAILED:{e}"))?;
        tx.execute(
            "INSERT INTO peer_quarantine_incidents
             (incident_id, key_id, banned_party_index, reporter_party_index, phase, incident_digest, payload_json, created_at)
             VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8) ON CONFLICT(incident_id) DO NOTHING",
            params![incident_id, key_id, banned_party_index as i64, reporter_party_index as i64,
                phase, digest, abort_json, now_iso],
        ).map_err(|e| format!("CUSTODY_GATEWAY_QUARANTINE_INCIDENT_INSERT_FAILED:{e}"))?;
        let stored: (String, i64, i64, String, String, String) = tx.query_row(
            "SELECT key_id, banned_party_index, reporter_party_index, phase, incident_digest, payload_json
             FROM peer_quarantine_incidents WHERE incident_id = ?1",
            params![incident_id],
            |row| Ok((row.get(0)?, row.get(1)?, row.get(2)?, row.get(3)?, row.get(4)?, row.get(5)?)),
        ).map_err(|e| format!("CUSTODY_GATEWAY_QUARANTINE_INCIDENT_QUERY_FAILED:{e}"))?;
        if stored.0 != key_id
            || stored.1 != banned_party_index as i64
            || stored.2 != reporter_party_index as i64
            || stored.3 != phase
            || stored.4 != digest
            || stored.5 != abort_json
        {
            return Err("CUSTODY_GATEWAY_QUARANTINE_INCIDENT_CONFLICT".to_string());
        }
        tx.execute(
            "INSERT INTO peer_quarantined_keys (key_id, first_incident_id, locked_at)
             VALUES (?1, ?2, ?3) ON CONFLICT(key_id) DO NOTHING",
            params![key_id, incident_id, now_iso],
        )
        .map_err(|e| format!("CUSTODY_GATEWAY_QUARANTINE_LOCK_FAILED:{e}"))?;

        let existing: Option<(String, String)> = tx
            .query_row(
                "SELECT key_id, incident_digest FROM gateway_quarantine_fanout
             WHERE incident_id = ?1 LIMIT 1",
                params![incident_id],
                |row| Ok((row.get(0)?, row.get(1)?)),
            )
            .optional()
            .map_err(|e| format!("CUSTODY_GATEWAY_QUARANTINE_FANOUT_QUERY_FAILED:{e}"))?;
        if let Some((stored_key, stored_digest)) = existing {
            if stored_key != key_id || stored_digest != digest {
                return Err("CUSTODY_GATEWAY_QUARANTINE_FANOUT_CONFLICT".to_string());
            }
            let stored_roster = {
                let mut stmt = tx
                    .prepare(
                        "SELECT party_index, payload_json FROM gateway_quarantine_fanout
                     WHERE incident_id = ?1 ORDER BY party_index",
                    )
                    .map_err(|e| {
                        format!("CUSTODY_GATEWAY_QUARANTINE_FANOUT_ROSTER_PREPARE_FAILED:{e}")
                    })?;
                let rows = stmt
                    .query_map(params![incident_id], |row| {
                        Ok((row.get::<_, i64>(0)?, row.get::<_, String>(1)?))
                    })
                    .map_err(|e| {
                        format!("CUSTODY_GATEWAY_QUARANTINE_FANOUT_ROSTER_QUERY_FAILED:{e}")
                    })?;
                let mut values = Vec::new();
                for row in rows {
                    values.push(row.map_err(|e| {
                        format!("CUSTODY_GATEWAY_QUARANTINE_FANOUT_ROSTER_ROW_FAILED:{e}")
                    })?);
                }
                values
            };
            let expected: Vec<(i64, String)> = roster
                .iter()
                .map(|party| (*party as i64, request_json.to_string()))
                .collect();
            if stored_roster != expected {
                return Err("CUSTODY_GATEWAY_QUARANTINE_FANOUT_ROSTER_CONFLICT".to_string());
            }
        } else {
            for party in &roster {
                tx.execute(
                    "INSERT INTO gateway_quarantine_fanout
                     (incident_id, party_index, key_id, incident_digest, payload_json,
                      status, attempts, created_at, updated_at)
                     VALUES (?1, ?2, ?3, ?4, ?5, 'PENDING', 0, ?6, ?6)",
                    params![
                        incident_id,
                        *party as i64,
                        key_id,
                        digest,
                        request_json,
                        now_iso
                    ],
                )
                .map_err(|e| format!("CUSTODY_GATEWAY_QUARANTINE_FANOUT_INSERT_FAILED:{e}"))?;
            }
        }
        tx.commit()
            .map_err(|e| format!("CUSTODY_STATE_COMMIT_FAILED:{e}"))?;
        Ok(())
    }

    /// Return persisted incidents with at least one peer still awaiting a durable ACK.
    pub fn pending_gateway_quarantine_incidents(
        &self,
    ) -> Result<Vec<PendingGatewayQuarantine>, String> {
        let conn = self
            .conn
            .lock()
            .map_err(|_| "CUSTODY_STATE_MUTEX_POISONED".to_string())?;
        let base = {
            let mut stmt = conn
                .prepare(
                    "SELECT DISTINCT incident_id, payload_json FROM gateway_quarantine_fanout
                 WHERE status = 'PENDING' ORDER BY incident_id",
                )
                .map_err(|e| format!("CUSTODY_GATEWAY_QUARANTINE_INCIDENTS_PREPARE_FAILED:{e}"))?;
            let rows = stmt
                .query_map([], |row| {
                    Ok((row.get::<_, String>(0)?, row.get::<_, String>(1)?))
                })
                .map_err(|e| format!("CUSTODY_GATEWAY_QUARANTINE_INCIDENTS_QUERY_FAILED:{e}"))?;
            let mut items = Vec::new();
            for row in rows {
                items.push(
                    row.map_err(|e| format!("CUSTODY_GATEWAY_QUARANTINE_INCIDENT_ROW_FAILED:{e}"))?,
                );
            }
            items
        };
        let mut pending = Vec::with_capacity(base.len());
        for (incident_id, payload_json) in base {
            let mut stmt = conn
                .prepare(
                    "SELECT party_index FROM gateway_quarantine_fanout
                 WHERE incident_id = ?1 AND status = 'PENDING' ORDER BY party_index",
                )
                .map_err(|e| format!("CUSTODY_GATEWAY_QUARANTINE_PEERS_PREPARE_FAILED:{e}"))?;
            let rows = stmt
                .query_map(params![incident_id], |row| row.get::<_, i64>(0))
                .map_err(|e| format!("CUSTODY_GATEWAY_QUARANTINE_PEERS_QUERY_FAILED:{e}"))?;
            let mut peers = Vec::new();
            for row in rows {
                let value =
                    row.map_err(|e| format!("CUSTODY_GATEWAY_QUARANTINE_PEER_ROW_FAILED:{e}"))?;
                peers.push(
                    u8::try_from(value).map_err(|_| {
                        "CUSTODY_GATEWAY_QUARANTINE_PARTY_INDEX_CORRUPT".to_string()
                    })?,
                );
            }
            pending.push(PendingGatewayQuarantine {
                incident_id,
                payload_json,
                pending_party_indices: peers,
            });
        }
        Ok(pending)
    }

    /// Persist the complete peer fan-out plan before the first network request.
    /// Rows are monotonic: only PENDING -> ACKNOWLEDGED is permitted.
    pub fn begin_gateway_quarantine_fanout(
        &self,
        incident_id: &str,
        key_id: &str,
        incident_digest: &str,
        payload_json: &str,
        peer_party_indices: &[u8],
        now_iso: &str,
    ) -> Result<(), String> {
        let incident_id = incident_id.trim();
        let key_id = key_id.trim();
        let digest = incident_digest.trim().to_ascii_lowercase();
        if incident_id.is_empty()
            || incident_id.len() > 128
            || key_id.is_empty()
            || key_id.len() > 128
            || digest.len() != 64
            || !digest.bytes().all(|b| b.is_ascii_hexdigit())
            || peer_party_indices.is_empty()
            || peer_party_indices.contains(&0)
        {
            return Err("CUSTODY_GATEWAY_QUARANTINE_FANOUT_INPUT_INVALID".to_string());
        }
        serde_json::from_str::<serde_json::Value>(payload_json)
            .map_err(|_| "CUSTODY_GATEWAY_QUARANTINE_FANOUT_PAYLOAD_INVALID".to_string())?;
        let mut unique = peer_party_indices.to_vec();
        unique.sort_unstable();
        unique.dedup();
        if unique.len() != peer_party_indices.len() {
            return Err("CUSTODY_GATEWAY_QUARANTINE_FANOUT_DUPLICATE_PEER".to_string());
        }

        let mut conn = self
            .conn
            .lock()
            .map_err(|_| "CUSTODY_STATE_MUTEX_POISONED".to_string())?;
        let tx = conn
            .transaction()
            .map_err(|e| format!("CUSTODY_STATE_TX_START_FAILED:{e}"))?;

        let existing: Option<(String, String)> = tx
            .query_row(
                "SELECT key_id, incident_digest FROM gateway_quarantine_fanout
             WHERE incident_id = ?1 LIMIT 1",
                params![incident_id],
                |row| Ok((row.get(0)?, row.get(1)?)),
            )
            .optional()
            .map_err(|e| format!("CUSTODY_GATEWAY_QUARANTINE_FANOUT_QUERY_FAILED:{e}"))?;
        if let Some((stored_key, stored_digest)) = existing {
            if stored_key != key_id || stored_digest != digest {
                return Err("CUSTODY_GATEWAY_QUARANTINE_FANOUT_CONFLICT".to_string());
            }
            let count: i64 = tx
                .query_row(
                    "SELECT COUNT(*) FROM gateway_quarantine_fanout WHERE incident_id = ?1",
                    params![incident_id],
                    |row| row.get(0),
                )
                .map_err(|e| format!("CUSTODY_GATEWAY_QUARANTINE_FANOUT_COUNT_FAILED:{e}"))?;
            if count != unique.len() as i64 {
                return Err("CUSTODY_GATEWAY_QUARANTINE_FANOUT_ROSTER_CONFLICT".to_string());
            }
        } else {
            for party in &unique {
                tx.execute(
                    "INSERT INTO gateway_quarantine_fanout
                     (incident_id, party_index, key_id, incident_digest, payload_json,
                      status, attempts, created_at, updated_at)
                     VALUES (?1, ?2, ?3, ?4, ?5, 'PENDING', 0, ?6, ?6)",
                    params![
                        incident_id,
                        *party as i64,
                        key_id,
                        digest,
                        payload_json,
                        now_iso
                    ],
                )
                .map_err(|e| format!("CUSTODY_GATEWAY_QUARANTINE_FANOUT_INSERT_FAILED:{e}"))?;
            }
        }
        tx.commit()
            .map_err(|e| format!("CUSTODY_STATE_COMMIT_FAILED:{e}"))?;
        Ok(())
    }

    /// Return the immutable retry set. ACKNOWLEDGED peers are never contacted again.
    pub fn pending_gateway_quarantine_peers(&self, incident_id: &str) -> Result<Vec<u8>, String> {
        let conn = self
            .conn
            .lock()
            .map_err(|_| "CUSTODY_STATE_MUTEX_POISONED".to_string())?;
        let mut stmt = conn
            .prepare(
                "SELECT party_index FROM gateway_quarantine_fanout
             WHERE incident_id = ?1 AND status = 'PENDING' ORDER BY party_index",
            )
            .map_err(|e| format!("CUSTODY_GATEWAY_QUARANTINE_PENDING_PREPARE_FAILED:{e}"))?;
        let rows = stmt
            .query_map(params![incident_id.trim()], |row| row.get::<_, i64>(0))
            .map_err(|e| format!("CUSTODY_GATEWAY_QUARANTINE_PENDING_QUERY_FAILED:{e}"))?;
        let mut peers = Vec::new();
        for row in rows {
            let value =
                row.map_err(|e| format!("CUSTODY_GATEWAY_QUARANTINE_PENDING_ROW_FAILED:{e}"))?;
            let party = u8::try_from(value)
                .map_err(|_| "CUSTODY_GATEWAY_QUARANTINE_PARTY_INDEX_CORRUPT".to_string())?;
            peers.push(party);
        }
        Ok(peers)
    }

    pub fn acknowledge_gateway_quarantine_peer(
        &self,
        incident_id: &str,
        party_index: u8,
        key_id: &str,
        incident_digest: &str,
        now_iso: &str,
    ) -> Result<(), String> {
        let conn = self
            .conn
            .lock()
            .map_err(|_| "CUSTODY_STATE_MUTEX_POISONED".to_string())?;
        let changed = conn
            .execute(
                "UPDATE gateway_quarantine_fanout
             SET status = 'ACKNOWLEDGED', acknowledged_at = ?5, updated_at = ?5, last_error = NULL
             WHERE incident_id = ?1 AND party_index = ?2 AND key_id = ?3
               AND incident_digest = ?4 AND status = 'PENDING'",
                params![
                    incident_id.trim(),
                    party_index as i64,
                    key_id.trim(),
                    incident_digest.trim().to_ascii_lowercase(),
                    now_iso
                ],
            )
            .map_err(|e| format!("CUSTODY_GATEWAY_QUARANTINE_ACK_FAILED:{e}"))?;
        if changed == 0 {
            let already: Option<String> = conn.query_row(
                "SELECT status FROM gateway_quarantine_fanout
                 WHERE incident_id = ?1 AND party_index = ?2 AND key_id = ?3 AND incident_digest = ?4",
                params![incident_id.trim(), party_index as i64, key_id.trim(),
                    incident_digest.trim().to_ascii_lowercase()],
                |row| row.get(0),
            ).optional().map_err(|e| format!("CUSTODY_GATEWAY_QUARANTINE_ACK_QUERY_FAILED:{e}"))?;
            if already.as_deref() != Some("ACKNOWLEDGED") {
                return Err("CUSTODY_GATEWAY_QUARANTINE_ACK_NOT_IN_PLAN".to_string());
            }
        }
        Ok(())
    }

    pub fn record_gateway_quarantine_peer_failure(
        &self,
        incident_id: &str,
        party_index: u8,
        error: &str,
        now_iso: &str,
    ) -> Result<(), String> {
        let conn = self
            .conn
            .lock()
            .map_err(|_| "CUSTODY_STATE_MUTEX_POISONED".to_string())?;
        let changed = conn
            .execute(
                "UPDATE gateway_quarantine_fanout
             SET attempts = attempts + 1, last_error = ?3, updated_at = ?4
             WHERE incident_id = ?1 AND party_index = ?2 AND status = 'PENDING'",
                params![
                    incident_id.trim(),
                    party_index as i64,
                    error.chars().take(512).collect::<String>(),
                    now_iso
                ],
            )
            .map_err(|e| format!("CUSTODY_GATEWAY_QUARANTINE_FAILURE_UPDATE_FAILED:{e}"))?;
        if changed == 0 {
            return Err("CUSTODY_GATEWAY_QUARANTINE_PENDING_PEER_NOT_FOUND".to_string());
        }
        Ok(())
    }

    /// Permanently lock a key after an authenticated DKLs23 BanCounterparty incident.
    /// Authentication, roster validation, and signature verification must happen before
    /// calling this method. The lock and immutable incident are committed atomically.
    // Each parameter is a separately validated immutable quarantine evidence field.
    #[allow(clippy::too_many_arguments)]
    pub fn record_peer_quarantine(
        &self,
        incident_id: &str,
        key_id: &str,
        banned_party_index: u8,
        reporter_party_index: u8,
        phase: &str,
        incident_digest: &str,
        payload_json: &str,
        now_iso: &str,
    ) -> Result<(), String> {
        let incident_id = incident_id.trim();
        let key_id = key_id.trim();
        let phase = phase.trim();
        let incident_digest = incident_digest.trim().to_ascii_lowercase();
        if incident_id.is_empty()
            || incident_id.len() > 128
            || key_id.is_empty()
            || key_id.len() > 128
            || phase.is_empty()
            || phase.len() > 64
            || banned_party_index == 0
            || reporter_party_index == 0
            || incident_digest.len() != 64
            || !incident_digest.bytes().all(|b| b.is_ascii_hexdigit())
        {
            return Err("CUSTODY_PEER_QUARANTINE_INPUT_INVALID".to_string());
        }
        serde_json::from_str::<serde_json::Value>(payload_json)
            .map_err(|_| "CUSTODY_PEER_QUARANTINE_PAYLOAD_INVALID".to_string())?;

        let mut conn = self
            .conn
            .lock()
            .map_err(|_| "CUSTODY_STATE_MUTEX_POISONED".to_string())?;
        let tx = conn
            .transaction()
            .map_err(|e| format!("CUSTODY_STATE_TX_START_FAILED:{e}"))?;

        tx.execute(
            "INSERT INTO peer_quarantine_incidents
             (incident_id, key_id, banned_party_index, reporter_party_index, phase, incident_digest, payload_json, created_at)
             VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8)
             ON CONFLICT(incident_id) DO NOTHING",
            params![incident_id, key_id, banned_party_index as i64, reporter_party_index as i64,
                phase, incident_digest, payload_json, now_iso],
        ).map_err(|e| format!("CUSTODY_PEER_QUARANTINE_INCIDENT_INSERT_FAILED:{e}"))?;

        let stored: (String, i64, i64, String, String, String) = tx.query_row(
            "SELECT key_id, banned_party_index, reporter_party_index, phase, incident_digest, payload_json
             FROM peer_quarantine_incidents WHERE incident_id = ?1",
            params![incident_id],
            |row| Ok((row.get(0)?, row.get(1)?, row.get(2)?, row.get(3)?, row.get(4)?, row.get(5)?)),
        ).map_err(|e| format!("CUSTODY_PEER_QUARANTINE_INCIDENT_QUERY_FAILED:{e}"))?;
        if stored.0 != key_id
            || stored.1 != banned_party_index as i64
            || stored.2 != reporter_party_index as i64
            || stored.3 != phase
            || stored.4 != incident_digest
            || stored.5 != payload_json
        {
            return Err("CUSTODY_PEER_QUARANTINE_INCIDENT_CONFLICT".to_string());
        }

        tx.execute(
            "INSERT INTO peer_quarantined_keys (key_id, first_incident_id, locked_at)
             VALUES (?1, ?2, ?3) ON CONFLICT(key_id) DO NOTHING",
            params![key_id, incident_id, now_iso],
        )
        .map_err(|e| format!("CUSTODY_PEER_QUARANTINE_LOCK_FAILED:{e}"))?;

        // A quarantined key must never resume an interrupted signing or
        // ceremony session. Retire every started session for this key in the
        // same transaction as the permanent lock and incident record.
        tx.execute(
            "UPDATE peer_seen_sessions SET phase_completed = -1
             WHERE key_id = ?1 AND phase_completed >= 1",
            params![key_id],
        )
        .map_err(|e| format!("CUSTODY_PEER_QUARANTINE_RETIRE_SIGNING_FAILED:{e}"))?;
        tx.execute(
            "UPDATE peer_ceremony_sessions SET phase_completed = -1
             WHERE key_id = ?1 AND phase_completed >= 1",
            params![key_id],
        )
        .map_err(|e| format!("CUSTODY_PEER_QUARANTINE_RETIRE_CEREMONIES_FAILED:{e}"))?;

        tx.commit()
            .map_err(|e| format!("CUSTODY_STATE_COMMIT_FAILED:{e}"))?;
        Ok(())
    }

    /// Returns true for any key with a durable quarantine lock. There is deliberately
    /// no expiry or automatic unlock path.
    pub fn is_key_quarantined(&self, key_id: &str) -> Result<bool, String> {
        let conn = self
            .conn
            .lock()
            .map_err(|_| "CUSTODY_STATE_MUTEX_POISONED".to_string())?;
        let found: Option<String> = conn
            .query_row(
                "SELECT key_id FROM peer_quarantined_keys WHERE key_id = ?1",
                params![key_id.trim()],
                |row| row.get(0),
            )
            .optional()
            .map_err(|e| format!("CUSTODY_PEER_QUARANTINE_QUERY_FAILED:{e}"))?;
        Ok(found.is_some())
    }

    // Explicit fields bind the durable phase transition to one ceremony and key.
    #[allow(clippy::too_many_arguments)]
    pub fn record_peer_ceremony_phase(
        &self,
        session_key: &str,
        protocol: &str,
        party_index: u8,
        key_id: &str,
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
        let quarantined: Option<String> = tx
            .query_row(
                "SELECT key_id FROM peer_quarantined_keys WHERE key_id = ?1",
                params![key_id],
                |row| row.get(0),
            )
            .optional()
            .map_err(|e| format!("CUSTODY_PEER_QUARANTINE_QUERY_FAILED:{e}"))?;
        if quarantined.is_some() {
            return Err("CUSTODY_PEER_KEY_QUARANTINED".to_string());
        }
        let existing: Option<(String, String, i64)> = tx
            .query_row(
                "SELECT protocol, key_id, phase_completed FROM peer_ceremony_sessions WHERE session_key = ?1",
                params![session_key],
                |row| Ok((row.get(0)?, row.get(1)?, row.get(2)?)),
            )
            .optional()
            .map_err(|e| format!("CUSTODY_PEER_CEREMONY_QUERY_FAILED:{e}"))?;

        match existing {
            None => {
                if expected_prev_phase != 0 {
                    return Err("CUSTODY_PEER_CEREMONY_UNKNOWN".to_string());
                }
                tx.execute(
                    "INSERT INTO peer_ceremony_sessions (session_key, protocol, party_index, key_id, phase_completed, created_at) VALUES (?1, ?2, ?3, ?4, ?5, ?6)",
                    params![session_key, protocol, party_index as i64, key_id, next_phase, now_iso],
                )
                .map_err(|e| format!("CUSTODY_PEER_CEREMONY_INSERT_FAILED:{e}"))?;
            }
            Some((stored_proto, stored_key, prev_phase)) => {
                if prev_phase < 0 {
                    return Err("CUSTODY_PEER_CEREMONY_INTERRUPTED_RETIRED".to_string());
                }
                if stored_proto != protocol || stored_key != key_id {
                    return Err("CUSTODY_PEER_CEREMONY_BINDING_MISMATCH".to_string());
                }
                if prev_phase != expected_prev_phase {
                    return Err(format!(
                        "CUSTODY_PEER_CEREMONY_PHASE_OUT_OF_ORDER:expected_{expected_prev_phase}_got_{prev_phase}"
                    ));
                }
                tx.execute(
                    "UPDATE peer_ceremony_sessions SET phase_completed = ?2 WHERE session_key = ?1",
                    params![session_key, next_phase],
                )
                .map_err(|e| format!("CUSTODY_PEER_CEREMONY_UPDATE_FAILED:{e}"))?;
            }
        }
        tx.commit()
            .map_err(|e| format!("CUSTODY_STATE_COMMIT_FAILED:{e}"))?;
        Ok(())
    }
}

#[cfg(test)]
mod quarantine_tests {
    use super::DurableState;

    #[test]
    fn peer_quarantine_is_durable_and_idempotent_for_same_incident() {
        let state = DurableState::open_in_memory_test_only().unwrap();
        let payload = r#"{"kind":"BanCounterparty","bannedPartyIndex":2}"#;
        state
            .record_peer_quarantine(
                "incident-001",
                "key-main",
                2,
                1,
                "SIGN_PHASE2",
                &"a".repeat(64),
                payload,
                "2026-12-26T00:00:00Z",
            )
            .unwrap();
        assert!(state.is_key_quarantined("key-main").unwrap());
        state
            .record_peer_quarantine(
                "incident-001",
                "key-main",
                2,
                1,
                "SIGN_PHASE2",
                &"a".repeat(64),
                payload,
                "2026-12-26T00:00:01Z",
            )
            .unwrap();
        assert!(!state.is_key_quarantined("another-key").unwrap());
    }

    #[test]
    fn peer_quarantine_rejects_conflicting_replay() {
        let state = DurableState::open_in_memory_test_only().unwrap();
        let digest = "b".repeat(64);
        state
            .record_peer_quarantine(
                "incident-002",
                "key-main",
                2,
                1,
                "SIGN_PHASE3",
                &digest,
                r#"{"incident":2}"#,
                "2026-12-26T00:00:00Z",
            )
            .unwrap();
        let conflict = state.record_peer_quarantine(
            "incident-002",
            "key-main",
            3,
            1,
            "SIGN_PHASE3",
            &digest,
            r#"{"incident":2}"#,
            "2026-12-26T00:00:01Z",
        );
        assert_eq!(
            conflict.unwrap_err(),
            "CUSTODY_PEER_QUARANTINE_INCIDENT_CONFLICT"
        );
        assert!(state.is_key_quarantined("key-main").unwrap());
    }

    #[test]
    fn peer_quarantine_atomically_retires_started_sessions_for_only_the_locked_key() {
        let state = DurableState::open_in_memory_test_only().unwrap();
        state
            .record_peer_phase(
                "signing-main",
                1,
                "key-main",
                &"a".repeat(64),
                0,
                1,
                "2026-12-27T00:00:00Z",
            )
            .unwrap();
        state
            .record_peer_ceremony_phase(
                "dkg-main",
                "DKG",
                1,
                "key-main",
                0,
                2,
                "2026-12-27T00:00:00Z",
            )
            .unwrap();
        state
            .record_peer_phase(
                "signing-other",
                1,
                "key-other",
                &"b".repeat(64),
                0,
                1,
                "2026-12-27T00:00:00Z",
            )
            .unwrap();

        state
            .record_peer_quarantine(
                "incident-retire",
                "key-main",
                2,
                1,
                "SIGN_PHASE2",
                &"c".repeat(64),
                r#"{"kind":"BanCounterparty"}"#,
                "2026-12-27T00:00:01Z",
            )
            .unwrap();

        let conn = state.conn.lock().unwrap();
        let signing_main: i64 = conn
            .query_row(
                "SELECT phase_completed FROM peer_seen_sessions WHERE session_key = 'signing-main'",
                [],
                |row| row.get(0),
            )
            .unwrap();
        let ceremony_main: i64 = conn
            .query_row(
                "SELECT phase_completed FROM peer_ceremony_sessions WHERE session_key = 'dkg-main'",
                [],
                |row| row.get(0),
            )
            .unwrap();
        let signing_other: i64 = conn.query_row(
            "SELECT phase_completed FROM peer_seen_sessions WHERE session_key = 'signing-other'",
            [], |row| row.get(0),
        ).unwrap();
        assert_eq!(signing_main, -1);
        assert_eq!(ceremony_main, -1);
        assert_eq!(signing_other, 1);
    }

    #[test]
    fn peer_quarantine_rejects_invalid_digest_and_payload() {
        let state = DurableState::open_in_memory_test_only().unwrap();
        assert!(state
            .record_peer_quarantine(
                "incident-003",
                "key-main",
                2,
                1,
                "SIGN_PHASE1",
                "not-a-digest",
                r#"{}"#,
                "2026-12-26T00:00:00Z",
            )
            .is_err());
        assert!(state
            .record_peer_quarantine(
                "incident-004",
                "key-main",
                2,
                1,
                "SIGN_PHASE1",
                &"c".repeat(64),
                "not-json",
                "2026-12-26T00:00:00Z",
            )
            .is_err());
        assert!(!state.is_key_quarantined("key-main").unwrap());
    }

    #[test]
    fn quarantined_key_cannot_advance_signing_or_ceremony_state() {
        let state = DurableState::open_in_memory_test_only().unwrap();
        state
            .record_peer_quarantine(
                "incident-005",
                "key-main",
                2,
                1,
                "SIGN_PHASE2",
                &"d".repeat(64),
                r#"{"kind":"BanCounterparty"}"#,
                "2026-12-26T00:00:00Z",
            )
            .unwrap();

        let signing = state.record_peer_phase(
            "sign-session",
            1,
            "key-main",
            &"e".repeat(64),
            0,
            1,
            "2026-12-26T00:00:01Z",
        );
        assert_eq!(signing.unwrap_err(), "CUSTODY_PEER_KEY_QUARANTINED");

        let ceremony = state.record_peer_ceremony_phase(
            "dkg-session",
            "DKG",
            1,
            "key-main",
            0,
            1,
            "2026-12-26T00:00:01Z",
        );
        assert_eq!(ceremony.unwrap_err(), "CUSTODY_PEER_KEY_QUARANTINED");
    }
}

#[cfg(test)]
mod gateway_quarantine_fanout_tests {
    use super::DurableState;
    use std::path::PathBuf;

    fn temp_db() -> PathBuf {
        std::env::temp_dir().join(format!(
            "wayones-quarantine-fanout-{}.sqlite",
            uuid::Uuid::new_v4()
        ))
    }

    #[test]
    fn fanout_plan_survives_restart_and_only_retries_unacknowledged_peers() {
        let path = temp_db();
        {
            let state = DurableState::open(&path).unwrap();
            state
                .begin_gateway_quarantine_fanout(
                    "incident-restart",
                    "key-main",
                    &"a".repeat(64),
                    r#"{"incident":"incident-restart"}"#,
                    &[1, 2, 3],
                    "2026-12-26T00:00:00Z",
                )
                .unwrap();
            state
                .acknowledge_gateway_quarantine_peer(
                    "incident-restart",
                    1,
                    "key-main",
                    &"a".repeat(64),
                    "2026-12-26T00:00:01Z",
                )
                .unwrap();
            state
                .record_gateway_quarantine_peer_failure(
                    "incident-restart",
                    2,
                    "temporary transport failure",
                    "2026-12-26T00:00:02Z",
                )
                .unwrap();
            assert_eq!(
                state
                    .pending_gateway_quarantine_peers("incident-restart")
                    .unwrap(),
                vec![2, 3]
            );
        }
        {
            let state = DurableState::open(&path).unwrap();
            assert_eq!(
                state
                    .pending_gateway_quarantine_peers("incident-restart")
                    .unwrap(),
                vec![2, 3]
            );
            state
                .acknowledge_gateway_quarantine_peer(
                    "incident-restart",
                    2,
                    "key-main",
                    &"a".repeat(64),
                    "2026-12-26T00:00:03Z",
                )
                .unwrap();
            state
                .acknowledge_gateway_quarantine_peer(
                    "incident-restart",
                    3,
                    "key-main",
                    &"a".repeat(64),
                    "2026-12-26T00:00:04Z",
                )
                .unwrap();
            assert!(state
                .pending_gateway_quarantine_peers("incident-restart")
                .unwrap()
                .is_empty());
        }
        let _ = std::fs::remove_file(&path);
        let _ = std::fs::remove_file(path.with_extension("sqlite-wal"));
        let _ = std::fs::remove_file(path.with_extension("sqlite-shm"));
    }

    #[test]
    fn fanout_plan_rejects_changed_digest_or_roster() {
        let state = DurableState::open_in_memory_test_only().unwrap();
        state
            .begin_gateway_quarantine_fanout(
                "incident-conflict",
                "key-main",
                &"b".repeat(64),
                r#"{"incident":"incident-conflict"}"#,
                &[1, 2, 3],
                "2026-12-26T00:00:00Z",
            )
            .unwrap();
        let digest_conflict = state.begin_gateway_quarantine_fanout(
            "incident-conflict",
            "key-main",
            &"c".repeat(64),
            r#"{"incident":"incident-conflict"}"#,
            &[1, 2, 3],
            "2026-12-26T00:00:01Z",
        );
        assert_eq!(
            digest_conflict.unwrap_err(),
            "CUSTODY_GATEWAY_QUARANTINE_FANOUT_CONFLICT"
        );
        let roster_conflict = state.begin_gateway_quarantine_fanout(
            "incident-conflict",
            "key-main",
            &"b".repeat(64),
            r#"{"incident":"incident-conflict"}"#,
            &[1, 2],
            "2026-12-26T00:00:02Z",
        );
        assert_eq!(
            roster_conflict.unwrap_err(),
            "CUSTODY_GATEWAY_QUARANTINE_FANOUT_ROSTER_CONFLICT"
        );
    }

    #[test]
    fn fanout_plan_rejects_duplicate_or_zero_party_indices() {
        let state = DurableState::open_in_memory_test_only().unwrap();
        let duplicate = state.begin_gateway_quarantine_fanout(
            "incident-invalid",
            "key-main",
            &"d".repeat(64),
            r#"{}"#,
            &[1, 1],
            "2026-12-26T00:00:00Z",
        );
        assert_eq!(
            duplicate.unwrap_err(),
            "CUSTODY_GATEWAY_QUARANTINE_FANOUT_DUPLICATE_PEER"
        );
        let zero = state.begin_gateway_quarantine_fanout(
            "incident-invalid-2",
            "key-main",
            &"d".repeat(64),
            r#"{}"#,
            &[0, 1],
            "2026-12-26T00:00:00Z",
        );
        assert_eq!(
            zero.unwrap_err(),
            "CUSTODY_GATEWAY_QUARANTINE_FANOUT_INPUT_INVALID"
        );
    }
}

#[cfg(test)]
mod gateway_quarantine_replay_fence_tests {
    use super::{DurableState, ReservationCheck, SignedTransactionEnvelope};

    fn envelope(key_id: &str, digest: &str) -> SignedTransactionEnvelope {
        SignedTransactionEnvelope {
            signer_provider: "wayones_dkls23_test_gateway".to_string(),
            key_id: key_id.to_string(),
            intent_digest: digest.to_string(),
            raw_signed_tx_hex: "deadbeef".to_string(),
            tx_hash: "test-tx-hash".to_string(),
            signed_psbt_base64: None,
            tron_signatures_hex: None,
            tron_permission_id: None,
            signing_session_id: Some("session-1".to_string()),
            participating_peers: Some(vec![1, 2]),
            attested_at_iso: "2026-12-26T00:00:00Z".to_string(),
        }
    }

    fn quarantine(state: &DurableState, incident: &str, key: &str, digest: &str) {
        let request = serde_json::json!({
            "request": {
                "incidentId": incident,
                "keyId": key,
                "phase": "SIGN_PHASE2",
                "sessionKey": incident,
                "incidentDigest": digest,
                "abort": {"kind":"BanCounterparty","index":1}
            },
            "peerIdentitySnapshots": {
                "1": {"version":1,"partyIndex":1,"normalizedBaseUrl":"https://peer-one.example","ed25519PublicKeySha256":"11".repeat(32),"boxPublicKeySha256":"21".repeat(32),"expectedTlsSan":"peer-one.example"},
                "2": {"version":1,"partyIndex":2,"normalizedBaseUrl":"https://peer-two.example","ed25519PublicKeySha256":"12".repeat(32),"boxPublicKeySha256":"22".repeat(32),"expectedTlsSan":"peer-two.example"},
                "3": {"version":1,"partyIndex":3,"normalizedBaseUrl":"https://peer-three.example","ed25519PublicKeySha256":"13".repeat(32),"boxPublicKeySha256":"23".repeat(32),"expectedTlsSan":"peer-three.example"}
            }
        })
        .to_string();
        state
            .record_gateway_quarantine_with_fanout(
                incident,
                key,
                2,
                1,
                "SIGN_PHASE2",
                digest,
                r#"{"kind":"BanCounterparty"}"#,
                &request,
                &[1, 2, 3],
                "2026-12-26T00:00:01Z",
            )
            .unwrap();
    }

    #[test]
    fn quarantined_key_cannot_replay_previously_signed_idempotent_envelope() {
        let state = DurableState::open_in_memory_test_only().unwrap();
        let digest = "a".repeat(64);
        assert_eq!(
            state
                .reserve_gateway_intent(
                    "request-original",
                    "key-replay",
                    Some("idem-replay"),
                    "operation-replay",
                    &digest,
                    Some("attestation-original"),
                    "2026-12-26T00:00:00Z",
                )
                .unwrap(),
            ReservationCheck::ProceedNew
        );
        state
            .complete_gateway_intent(
                Some("idem-replay"),
                "operation-replay",
                &digest,
                &envelope("key-replay", &digest),
            )
            .unwrap();

        quarantine(&state, "incident-replay", "key-replay", &"b".repeat(64));

        let replay = state.reserve_gateway_intent(
            "request-replay",
            "key-replay",
            Some("idem-replay"),
            "operation-replay",
            &digest,
            Some("attestation-replay"),
            "2026-12-26T00:00:02Z",
        );
        assert_eq!(
            replay.unwrap_err(),
            "CUSTODY_GATEWAY_KEY_QUARANTINED",
            "quarantine must be checked before returning any stored signed envelope"
        );
    }

    #[test]
    fn quarantine_winning_before_completion_prevents_signed_envelope_persistence() {
        let state = DurableState::open_in_memory_test_only().unwrap();
        let digest = "c".repeat(64);
        assert_eq!(
            state
                .reserve_gateway_intent(
                    "request-pending",
                    "key-complete",
                    Some("idem-pending"),
                    "operation-pending",
                    &digest,
                    Some("attestation-pending"),
                    "2026-12-26T00:00:00Z",
                )
                .unwrap(),
            ReservationCheck::ProceedNew
        );

        quarantine(&state, "incident-complete", "key-complete", &"d".repeat(64));

        let completion = state.complete_gateway_intent(
            Some("idem-pending"),
            "operation-pending",
            &digest,
            &envelope("key-complete", &digest),
        );
        assert_eq!(
            completion.unwrap_err(),
            "CUSTODY_GATEWAY_KEY_QUARANTINED",
            "a completion racing after durable quarantine must not persist a signature"
        );
        let replay = state.reserve_gateway_intent(
            "request-after-quarantine",
            "key-complete",
            Some("idem-pending"),
            "operation-pending",
            &digest,
            Some("attestation-after-quarantine"),
            "2026-12-26T00:00:03Z",
        );
        assert_eq!(replay.unwrap_err(), "CUSTODY_GATEWAY_KEY_QUARANTINED");
    }
}

#[cfg(test)]
mod gateway_quarantine_atomic_recovery_tests {
    use super::DurableState;
    use std::path::PathBuf;

    fn db_path() -> PathBuf {
        std::env::temp_dir().join(format!(
            "wayones-quarantine-atomic-{}.sqlite",
            uuid::Uuid::new_v4()
        ))
    }

    fn request(incident: &str, key: &str, digest: &str) -> String {
        serde_json::json!({
            "request": {
                "incidentId": incident,
                "keyId": key,
                "phase": "SIGN_PHASE2",
                "sessionKey": incident,
                "incidentDigest": digest,
                "abort": {"kind":"BanCounterparty","index":1}
            },
            "peerIdentitySnapshots": {
                "1": {"version":1,"partyIndex":1,"normalizedBaseUrl":"https://peer-one.example","ed25519PublicKeySha256":"11".repeat(32),"boxPublicKeySha256":"21".repeat(32),"expectedTlsSan":"peer-one.example"},
                "2": {"version":1,"partyIndex":2,"normalizedBaseUrl":"https://peer-two.example","ed25519PublicKeySha256":"12".repeat(32),"boxPublicKeySha256":"22".repeat(32),"expectedTlsSan":"peer-two.example"},
                "3": {"version":1,"partyIndex":3,"normalizedBaseUrl":"https://peer-three.example","ed25519PublicKeySha256":"13".repeat(32),"boxPublicKeySha256":"23".repeat(32),"expectedTlsSan":"peer-three.example"}
            }
        })
        .to_string()
    }

    #[test]
    fn incident_lock_and_outbox_are_atomic_and_restart_discoverable() {
        let path = db_path();
        let digest = "e".repeat(64);
        {
            let state = DurableState::open(&path).unwrap();
            state
                .record_gateway_quarantine_with_fanout(
                    "incident-atomic",
                    "key-atomic",
                    2,
                    1,
                    "SIGN_PHASE2",
                    &digest,
                    r#"{"kind":"BanCounterparty"}"#,
                    &request("incident-atomic", "key-atomic", &digest),
                    &[1, 2, 3],
                    "2026-12-26T00:00:00Z",
                )
                .unwrap();
            assert!(state.is_key_quarantined("key-atomic").unwrap());
            let pending = state.pending_gateway_quarantine_incidents().unwrap();
            assert_eq!(pending.len(), 1);
            assert_eq!(pending[0].incident_id, "incident-atomic");
            assert_eq!(pending[0].pending_party_indices, vec![1, 2, 3]);
        }
        {
            let state = DurableState::open(&path).unwrap();
            let pending = state.pending_gateway_quarantine_incidents().unwrap();
            assert_eq!(pending.len(), 1);
            assert_eq!(pending[0].pending_party_indices, vec![1, 2, 3]);
            state
                .acknowledge_gateway_quarantine_peer(
                    "incident-atomic",
                    1,
                    "key-atomic",
                    &digest,
                    "2026-12-26T00:00:01Z",
                )
                .unwrap();
            assert_eq!(
                state.pending_gateway_quarantine_incidents().unwrap()[0].pending_party_indices,
                vec![2, 3]
            );
        }
        let _ = std::fs::remove_file(&path);
        let _ = std::fs::remove_file(path.with_extension("sqlite-wal"));
        let _ = std::fs::remove_file(path.with_extension("sqlite-shm"));
    }

    #[test]
    fn atomic_quarantine_rejects_mismatched_persisted_request_binding() {
        let state = DurableState::open_in_memory_test_only().unwrap();
        let digest = "f".repeat(64);
        let err = state.record_gateway_quarantine_with_fanout(
            "incident-atomic",
            "key-atomic",
            2,
            1,
            "SIGN_PHASE2",
            &digest,
            r#"{"kind":"BanCounterparty"}"#,
            &request("different-incident", "key-atomic", &digest),
            &[1, 2, 3],
            "2026-12-26T00:00:00Z",
        );
        assert_eq!(
            err.unwrap_err(),
            "CUSTODY_GATEWAY_QUARANTINE_REQUEST_BINDING_INVALID"
        );
        assert!(!state.is_key_quarantined("key-atomic").unwrap());
        assert!(state
            .pending_gateway_quarantine_incidents()
            .unwrap()
            .is_empty());
    }
}

#[cfg(test)]
mod gateway_quarantine_identity_snapshot_tests {
    use super::DurableState;

    fn snapshot(party: u8, ed_seed: &str) -> serde_json::Value {
        serde_json::json!({
            "version": 1,
            "partyIndex": party,
            "normalizedBaseUrl": format!("https://peer-{party}.example"),
            "ed25519PublicKeySha256": ed_seed.repeat(64 / ed_seed.len()),
            "boxPublicKeySha256": format!("{:064x}", u64::from(party) + 32),
            "expectedTlsSan": format!("peer-{party}.example")
        })
    }

    fn outbox(incident: &str, key: &str, digest: &str) -> serde_json::Value {
        serde_json::json!({
            "request": {
                "incidentId": incident,
                "keyId": key,
                "phase": "SIGN_PHASE2",
                "sessionKey": incident,
                "incidentDigest": digest,
                "abort": {"kind":"BanCounterparty","index":1}
            },
            "peerIdentitySnapshots": {
                "1": snapshot(1, "a"),
                "2": snapshot(2, "b"),
                "3": snapshot(3, "c")
            }
        })
    }

    fn record(
        state: &DurableState,
        payload: &serde_json::Value,
        digest: &str,
    ) -> Result<(), String> {
        state.record_gateway_quarantine_with_fanout(
            "incident-snapshot",
            "key-snapshot",
            2,
            1,
            "SIGN_PHASE2",
            digest,
            r#"{"kind":"BanCounterparty"}"#,
            &payload.to_string(),
            &[1, 2, 3],
            "2026-12-29T00:00:00Z",
        )
    }

    #[test]
    fn legacy_bare_request_is_rejected_without_locking_key() {
        let state = DurableState::open_in_memory_test_only().unwrap();
        let legacy = serde_json::json!({
            "incidentId":"incident-snapshot",
            "keyId":"key-snapshot",
            "phase":"SIGN_PHASE2",
            "sessionKey":"incident-snapshot",
            "incidentDigest":"d".repeat(64),
            "abort":{"kind":"BanCounterparty","index":1}
        });
        assert_eq!(
            record(&state, &legacy, &"d".repeat(64)).unwrap_err(),
            "CUSTODY_GATEWAY_QUARANTINE_REQUEST_BINDING_INVALID"
        );
        assert!(!state.is_key_quarantined("key-snapshot").unwrap());
    }

    #[test]
    fn outbox_rejects_missing_or_malformed_identity_snapshots() {
        let state = DurableState::open_in_memory_test_only().unwrap();
        let digest = "e".repeat(64);
        let mut missing = outbox("incident-snapshot", "key-snapshot", &digest);
        missing["peerIdentitySnapshots"]
            .as_object_mut()
            .unwrap()
            .remove("3");
        assert_eq!(
            record(&state, &missing, &digest).unwrap_err(),
            "CUSTODY_GATEWAY_QUARANTINE_IDENTITY_SNAPSHOT_ROSTER_MISMATCH"
        );

        let mut malformed = outbox("incident-snapshot", "key-snapshot", &digest);
        malformed["peerIdentitySnapshots"]["2"]["ed25519PublicKeySha256"] =
            serde_json::json!("not-a-fingerprint");
        assert_eq!(
            record(&state, &malformed, &digest).unwrap_err(),
            "CUSTODY_GATEWAY_QUARANTINE_IDENTITY_SNAPSHOT_INVALID"
        );
        assert!(!state.is_key_quarantined("key-snapshot").unwrap());
    }

    #[test]
    fn identity_snapshot_is_immutable_after_outbox_creation() {
        let state = DurableState::open_in_memory_test_only().unwrap();
        let digest = "f".repeat(64);
        let original = outbox("incident-snapshot", "key-snapshot", &digest);
        record(&state, &original, &digest).unwrap();
        let mut drifted = original;
        drifted["peerIdentitySnapshots"]["2"]["ed25519PublicKeySha256"] =
            serde_json::json!("99".repeat(32));
        assert_eq!(
            record(&state, &drifted, &digest).unwrap_err(),
            "CUSTODY_GATEWAY_QUARANTINE_FANOUT_ROSTER_CONFLICT"
        );
        let pending = state.pending_gateway_quarantine_incidents().unwrap();
        assert_eq!(pending.len(), 1);
        assert!(pending[0].payload_json.contains("peerIdentitySnapshots"));
        assert!(pending[0].payload_json.contains(&"a".repeat(64)));
    }
}

#[cfg(test)]
mod gateway_quarantine_sqlite_concurrency_tests {
    use super::DurableState;
    use std::sync::{Arc, Barrier};

    fn snapshot(party: u8, byte: u8) -> serde_json::Value {
        serde_json::json!({
            "version": 1,
            "partyIndex": party,
            "normalizedBaseUrl": format!("https://peer-{party}.example"),
            "ed25519PublicKeySha256": format!("{:064x}", u64::from(byte)),
            "boxPublicKeySha256": format!("{:064x}", u64::from(byte) + 100),
            "expectedTlsSan": format!("peer-{party}.example")
        })
    }

    fn payload() -> serde_json::Value {
        serde_json::json!({
            "request": {
                "incidentId": "incident-sqlite-race",
                "keyId": "key-sqlite-race",
                "phase": "SIGN_PHASE2",
                "sessionKey": "incident-sqlite-race",
                "incidentDigest": "a".repeat(64),
                "abort": {"kind":"BanCounterparty","index":1}
            },
            "peerIdentitySnapshots": {
                "1": snapshot(1, 11),
                "2": snapshot(2, 12),
                "3": snapshot(3, 13)
            }
        })
    }

    fn record(state: &DurableState, payload: &serde_json::Value) -> Result<(), String> {
        state.record_gateway_quarantine_with_fanout(
            "incident-sqlite-race",
            "key-sqlite-race",
            2,
            1,
            "SIGN_PHASE2",
            &"a".repeat(64),
            r#"{"kind":"BanCounterparty","index":1}"#,
            &payload.to_string(),
            &[1, 2, 3],
            "2026-12-29T00:00:00Z",
        )
    }

    #[test]
    fn independent_sqlite_connections_concurrently_replay_same_quarantine_atomically() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("quarantine-race.sqlite");
        let state_a = Arc::new(DurableState::open(&path).unwrap());
        let state_b = Arc::new(DurableState::open(&path).unwrap());
        let payload = Arc::new(payload());
        let barrier = Arc::new(Barrier::new(3));

        let a = {
            let state = state_a.clone();
            let payload = payload.clone();
            let barrier = barrier.clone();
            std::thread::spawn(move || {
                barrier.wait();
                record(&state, &payload)
            })
        };
        let b = {
            let state = state_b.clone();
            let payload = payload.clone();
            let barrier = barrier.clone();
            std::thread::spawn(move || {
                barrier.wait();
                record(&state, &payload)
            })
        };

        barrier.wait();
        a.join().unwrap().unwrap();
        b.join().unwrap().unwrap();

        let pending = state_a.pending_gateway_quarantine_incidents().unwrap();
        assert_eq!(pending.len(), 1);
        assert_eq!(pending[0].incident_id, "incident-sqlite-race");
        assert_eq!(pending[0].pending_party_indices, vec![1, 2, 3]);
        assert!(state_b.is_key_quarantined("key-sqlite-race").unwrap());
    }
}

#[cfg(test)]
mod provider_broker_nonce_durability_tests {
    use super::DurableState;
    use std::time::{SystemTime, UNIX_EPOCH};

    fn future_expiry() -> u64 {
        SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .unwrap()
            .as_secs()
            + 120
    }

    #[test]
    fn provider_broker_nonce_is_peer_scoped_and_survives_state_reopen() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("provider-broker-nonces.sqlite");
        let nonce = [0x5a; 32];
        let expiry = future_expiry();

        {
            let state = DurableState::open(&path).unwrap();
            assert!(state
                .claim_provider_broker_nonce(1, &nonce, expiry)
                .unwrap());
            assert!(!state
                .claim_provider_broker_nonce(1, &nonce, expiry)
                .unwrap());
            assert!(state
                .claim_provider_broker_nonce(2, &nonce, expiry)
                .unwrap());
        }

        let reopened = DurableState::open(&path).unwrap();
        assert!(!reopened
            .claim_provider_broker_nonce(1, &nonce, expiry)
            .unwrap());
        assert!(!reopened
            .claim_provider_broker_nonce(2, &nonce, expiry)
            .unwrap());
        assert!(reopened
            .claim_provider_broker_nonce(3, &nonce, expiry)
            .unwrap());
    }

    #[test]
    fn expired_provider_broker_nonce_can_be_claimed_again() {
        let state = DurableState::open_in_memory_test_only().unwrap();
        let nonce = [0x44; 32];
        assert!(state
            .claim_provider_broker_nonce(1, &nonce, future_expiry())
            .unwrap());
        {
            let conn = state.conn.lock().unwrap();
            conn.execute(
                "UPDATE provider_broker_nonces SET expires_at_unix = 0 WHERE peer_index = 1",
                [],
            )
            .unwrap();
        }
        assert!(state
            .claim_provider_broker_nonce(1, &nonce, future_expiry())
            .unwrap());
    }

    #[test]
    fn provider_broker_nonce_rejects_invalid_peer_nonce_and_expiry() {
        let state = DurableState::open_in_memory_test_only().unwrap();
        let nonce = [0x33; 32];
        assert!(state
            .claim_provider_broker_nonce(0, &nonce, future_expiry())
            .is_err());
        assert!(state
            .claim_provider_broker_nonce(4, &nonce, future_expiry())
            .is_err());
        assert!(state
            .claim_provider_broker_nonce(1, &[0; 32], future_expiry())
            .is_err());
        assert!(state.claim_provider_broker_nonce(1, &nonce, 1).is_err());
        assert!(state
            .claim_provider_broker_nonce(1, &nonce, u64::MAX)
            .is_err());
    }
}
