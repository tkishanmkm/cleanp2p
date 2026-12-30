mod dkg_relay;
pub use dkg_relay::{DkgRelayDeliveryRecord, DkgRelayDispatchRecord};

use std::path::Path;
use std::sync::Mutex;

use rusqlite::{params, Connection, OptionalExtension, TransactionBehavior};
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

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum DkgShareImportReceipt {
    Reserved,
    Committed {
        output_path: String,
        sealed_share_sha256: String,
    },
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum PublicPackageInstallReservation {
    ProceedNew {
        expected_prior_file_sha256: Option<String>,
    },
    IdempotentReplay {
        file_sha256: String,
    },
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct CommittedPublicPackageReceipt {
    pub key_id: String,
    pub epoch: u64,
    pub ceremony_id: String,
    pub session_id_hex: String,
    pub pk_hex: String,
    pub chain_code_hex: String,
    pub package_sha256: String,
    pub file_sha256: String,
    pub file_path: String,
}
type PeerSigningLeaseRow = (String, String, i64, i64, i64, String, String, String);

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
        state.verify_durable_database()?;
        state.retire_interrupted_sessions_on_startup()?;
        Ok(state)
    }

    /// Refuse to start a durable signer state store unless SQLite actually
    /// accepted the durability settings. WAL and FULL synchronous are required;
    /// silently falling back to MEMORY/DELETE or NORMAL is not acceptable here.
    fn verify_durable_database(&self) -> Result<(), String> {
        let conn = self
            .conn
            .lock()
            .map_err(|_| "CUSTODY_STATE_MUTEX_POISONED".to_string())?;
        let journal_mode: String = conn
            .query_row("PRAGMA journal_mode", [], |row| row.get(0))
            .map_err(|_| "CUSTODY_STATE_JOURNAL_MODE_READ_FAILED".to_string())?;
        let synchronous: i64 = conn
            .query_row("PRAGMA synchronous", [], |row| row.get(0))
            .map_err(|_| "CUSTODY_STATE_SYNCHRONOUS_READ_FAILED".to_string())?;
        let busy_timeout: i64 = conn
            .query_row("PRAGMA busy_timeout", [], |row| row.get(0))
            .map_err(|_| "CUSTODY_STATE_BUSY_TIMEOUT_READ_FAILED".to_string())?;
        let integrity: String = conn
            .query_row("PRAGMA quick_check(1)", [], |row| row.get(0))
            .map_err(|_| "CUSTODY_STATE_INTEGRITY_CHECK_FAILED".to_string())?;

        if !journal_mode.eq_ignore_ascii_case("wal") {
            return Err("CUSTODY_STATE_WAL_MODE_REQUIRED".into());
        }
        if synchronous != 2 {
            return Err("CUSTODY_STATE_SYNCHRONOUS_FULL_REQUIRED".into());
        }
        if busy_timeout < 5000 {
            return Err("CUSTODY_STATE_BUSY_TIMEOUT_TOO_LOW".into());
        }
        if integrity != "ok" {
            return Err("CUSTODY_STATE_INTEGRITY_CHECK_FAILED".into());
        }
        Ok(())
    }

    pub fn open_in_memory_test_only() -> Result<Self, String> {
        let conn = Connection::open_in_memory()
            .map_err(|e| format!("CUSTODY_STATE_MEM_OPEN_FAILED:{e}"))?;
        Self::init_conn(conn)
    }

    #[cfg(test)]
    pub(crate) fn inject_peer_retirement_failure_for_test(
        &self,
        enabled: bool,
    ) -> Result<(), String> {
        let conn = self
            .conn
            .lock()
            .map_err(|_| "CUSTODY_STATE_MUTEX_POISONED".to_string())?;
        let sql = if enabled {
            "CREATE TRIGGER IF NOT EXISTS test_fail_peer_retirement
             BEFORE UPDATE ON peer_seen_sessions
             WHEN NEW.phase_completed = -1
             BEGIN
                 SELECT RAISE(FAIL, 'injected peer retirement failure');
             END;"
        } else {
            "DROP TRIGGER IF EXISTS test_fail_peer_retirement;"
        };
        conn.execute_batch(sql)
            .map_err(|e| format!("CUSTODY_TEST_TRIGGER_FAILED:{e}"))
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

            CREATE TABLE IF NOT EXISTS policy_hsm_bridge_seen_requests (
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

            CREATE TABLE IF NOT EXISTS peer_seen_attestations (
                attestation_id TEXT PRIMARY KEY,
                intent_digest TEXT NOT NULL,
                max_tasks INTEGER NOT NULL,
                signed_task_mask INTEGER NOT NULL DEFAULT 0,
                created_at TEXT NOT NULL
            );

            CREATE TABLE IF NOT EXISTS peer_signing_leases (
                lease_id TEXT PRIMARY KEY,
                operation_row_id TEXT NOT NULL,
                signing_session_id TEXT NOT NULL,
                peer_id INTEGER NOT NULL CHECK(peer_id BETWEEN 1 AND 3),
                task_index INTEGER NOT NULL CHECK(task_index >= 0),
                policy_epoch INTEGER NOT NULL CHECK(policy_epoch > 0),
                intent_digest TEXT NOT NULL CHECK(length(intent_digest) = 64),
                expires_at TEXT NOT NULL,
                status TEXT NOT NULL CHECK(status IN ('RESERVED','CONSUMED','RETIRED')),
                created_at TEXT NOT NULL,
                updated_at TEXT NOT NULL,
                UNIQUE(operation_row_id, signing_session_id, peer_id, task_index)
            );
            CREATE INDEX IF NOT EXISTS idx_peer_signing_leases_session
                ON peer_signing_leases(signing_session_id, peer_id, status);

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

            -- A DKG key ID is a one-time slot. Never permit overlapping or
            -- interrupted ceremonies to create competing shares for the same ID.
            CREATE TABLE IF NOT EXISTS dkg_share_import_receipts (
                session_id TEXT NOT NULL, key_id TEXT NOT NULL,
                party_index INTEGER NOT NULL CHECK(party_index BETWEEN 1 AND 3),
                envelope_sha256 TEXT NOT NULL, output_path TEXT NOT NULL,
                status TEXT NOT NULL CHECK(status IN ('RESERVED','COMMITTED')),
                sealed_share_sha256 TEXT, created_at TEXT NOT NULL, committed_at TEXT,
                PRIMARY KEY(session_id, key_id, party_index),
                CHECK((status = 'RESERVED' AND sealed_share_sha256 IS NULL AND committed_at IS NULL)
                   OR (status = 'COMMITTED' AND sealed_share_sha256 IS NOT NULL AND committed_at IS NOT NULL))
            );
            CREATE TABLE IF NOT EXISTS peer_dkg_key_reservations (
                key_id TEXT PRIMARY KEY,
                ceremony_id TEXT NOT NULL UNIQUE,
                party_index INTEGER NOT NULL CHECK(party_index BETWEEN 1 AND 3),
                created_at TEXT NOT NULL
            );
            CREATE TABLE IF NOT EXISTS dkg_phase4_completion_receipts (
                session_id TEXT NOT NULL,
                party_index INTEGER NOT NULL CHECK(party_index BETWEEN 1 AND 3),
                key_id TEXT NOT NULL,
                public_key_hex TEXT NOT NULL,
                response_sha256 TEXT NOT NULL,
                created_at TEXT NOT NULL,
                PRIMARY KEY(session_id, party_index)
            );
            CREATE TABLE IF NOT EXISTS peer_public_packages (
                key_id TEXT NOT NULL,
                epoch INTEGER NOT NULL CHECK(epoch >= 0),
                ceremony_id TEXT NOT NULL,
                session_id_hex TEXT NOT NULL,
                pk_hex TEXT NOT NULL,
                chain_code_hex TEXT NOT NULL,
                package_sha256 TEXT NOT NULL,
                file_sha256 TEXT,
                file_path TEXT NOT NULL,
                status TEXT NOT NULL CHECK(status IN ('RESERVED','COMMITTED')),
                created_at TEXT NOT NULL,
                updated_at TEXT NOT NULL,
                PRIMARY KEY(key_id, epoch),
                CHECK((status = 'RESERVED' AND file_sha256 IS NULL)
                   OR (status = 'COMMITTED' AND file_sha256 IS NOT NULL))
            );
            ",
        )
        .map_err(|e| format!("CUSTODY_STATE_SCHEMA_INIT_FAILED:{e}"))?;
        conn.execute_batch(
            "CREATE TABLE IF NOT EXISTS dkg_relay_deliveries (
                dispatch_id TEXT PRIMARY KEY, session_id TEXT NOT NULL,
                source_party INTEGER NOT NULL, recipient_party INTEGER NOT NULL,
                path TEXT NOT NULL, body_json TEXT NOT NULL, body_sha256 TEXT NOT NULL,
                peer_timestamp_sec INTEGER NOT NULL, peer_nonce TEXT NOT NULL,
                peer_signature_hex TEXT NOT NULL,
                status TEXT NOT NULL CHECK(status IN ('PENDING','AMBIGUOUS','ACKED')),
                ack_response_sha256 TEXT, ack_http_status INTEGER, acknowledged_at TEXT,
                last_error_code TEXT, created_at TEXT NOT NULL, updated_at TEXT NOT NULL,
                UNIQUE(session_id, source_party, recipient_party, path)
            );
            CREATE INDEX IF NOT EXISTS idx_dkg_relay_session_status
                ON dkg_relay_deliveries(session_id, source_party, status);",
        )
        .map_err(|e| format!("CUSTODY_DKG_RELAY_SCHEMA_INIT_FAILED:{e}"))?;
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
                "UPDATE peer_seen_sessions SET phase_completed = -1 WHERE phase_completed >= 1",
                [],
            )
            .map_err(|e| format!("CUSTODY_STATE_RETIRE_SESSIONS_FAILED:{e}"))?;
        let n2 = tx
            .execute(
                "UPDATE peer_ceremony_sessions SET phase_completed = -1 WHERE phase_completed >= 1",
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
        let n5 = tx
            .execute(
                "UPDATE peer_signing_leases SET status = 'RETIRED', updated_at = datetime('now') WHERE status = 'RESERVED'",
                [],
            )
            .map_err(|e| format!("CUSTODY_STATE_RETIRE_SIGNING_LEASES_FAILED:{e}"))?;
        tx.commit()
            .map_err(|e| format!("CUSTODY_STATE_COMMIT_FAILED:{e}"))?;
        Ok(n1 + n2 + n3 + n4 + n5)
    }

    /// Atomically and durably consumes a Policy Attestor bridge request ID.
    /// IDs are never pruned: accepting an old ID again after retention expiry would
    /// make a captured request replayable.
    pub fn reserve_policy_hsm_request_id(
        &self,
        request_id: &str,
        created_at: &str,
    ) -> Result<(), String> {
        let canonical_request_id = uuid::Uuid::parse_str(request_id)
            .map_err(|_| "POLICY_HSM_BRIDGE_REQUEST_ID_INVALID".to_string())?
            .to_string();
        let conn = self
            .conn
            .lock()
            .map_err(|_| "CUSTODY_STATE_MUTEX_POISONED".to_string())?;
        conn.execute(
            "INSERT INTO policy_hsm_bridge_seen_requests (request_id, created_at) VALUES (?1, ?2)",
            params![canonical_request_id, created_at],
        )
        .map_err(|error| {
            if error.sqlite_error_code() == Some(rusqlite::ErrorCode::ConstraintViolation) {
                "POLICY_HSM_BRIDGE_REQUEST_REPLAYED".to_string()
            } else {
                "POLICY_HSM_BRIDGE_REPLAY_STORE_FAILED".to_string()
            }
        })?;
        Ok(())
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

    pub fn reserve_gateway_intent(
        &self,
        request_id: &str,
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

        // Consume the task index at reservation time, before any cryptographic work.
        // This deliberately favors at-most-once signing over retry after a crash.
        tx.execute(
            "UPDATE peer_seen_attestations SET signed_task_mask = signed_task_mask | ?2 WHERE attestation_id = ?1",
            params![attestation_id, bit],
        )
        .map_err(|e| format!("PEER_ATT_RESERVE_MASK_FAILED:{e}"))?;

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

    /// Persistently reserve one DB-issued peer/task lease. A lease ID is one-shot
    /// and is never deleted; an interrupted reservation is retired on process restart.
    #[allow(clippy::too_many_arguments)]
    pub fn reserve_peer_signing_lease(
        &self,
        lease_id: &str,
        operation_row_id: &str,
        signing_session_id: &str,
        peer_id: u8,
        task_index: usize,
        policy_epoch: u64,
        intent_digest: &str,
        expires_at: &str,
        now_iso: &str,
        now_ms: i64,
    ) -> Result<(), String> {
        let lease = uuid::Uuid::parse_str(lease_id)
            .map_err(|_| "PEER_SIGNING_LEASE_ID_INVALID".to_string())?
            .to_string();
        let operation = uuid::Uuid::parse_str(operation_row_id)
            .map_err(|_| "PEER_SIGNING_LEASE_OPERATION_ID_INVALID".to_string())?
            .to_string();
        let session = uuid::Uuid::parse_str(signing_session_id)
            .map_err(|_| "PEER_SIGNING_LEASE_SESSION_ID_INVALID".to_string())?
            .to_string();
        if !(1..=3).contains(&peer_id)
            || task_index > 59
            || policy_epoch == 0
            || intent_digest.len() != 64
            || !intent_digest.bytes().all(|b| b.is_ascii_hexdigit())
        {
            return Err("PEER_SIGNING_LEASE_BINDING_INVALID".to_string());
        }
        let expiry = chrono::DateTime::parse_from_rfc3339(expires_at)
            .map_err(|_| "PEER_SIGNING_LEASE_EXPIRY_INVALID".to_string())?;
        if expiry.timestamp_millis() <= now_ms {
            return Err("PEER_SIGNING_LEASE_EXPIRED".to_string());
        }
        let conn = self
            .conn
            .lock()
            .map_err(|_| "CUSTODY_STATE_MUTEX_POISONED".to_string())?;
        conn.execute(
            "INSERT INTO peer_signing_leases (lease_id, operation_row_id, signing_session_id, peer_id, task_index, policy_epoch, intent_digest, expires_at, status, created_at, updated_at) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, 'RESERVED', ?9, ?9)",
            params![lease, operation, session, peer_id, task_index as i64, policy_epoch as i64, intent_digest.to_ascii_lowercase(), expiry.to_rfc3339(), now_iso],
        ).map_err(|error| {
            if error.sqlite_error_code() == Some(rusqlite::ErrorCode::ConstraintViolation) {
                "PEER_SIGNING_LEASE_REPLAY_OR_BINDING_CONFLICT".to_string()
            } else { "PEER_SIGNING_LEASE_RESERVE_FAILED".to_string() }
        })?;
        Ok(())
    }

    #[allow(clippy::too_many_arguments)]
    pub fn assert_peer_signing_lease_active(
        &self,
        lease_id: &str,
        operation_row_id: &str,
        signing_session_id: &str,
        peer_id: u8,
        task_index: usize,
        policy_epoch: u64,
        intent_digest: &str,
        now_ms: i64,
    ) -> Result<(), String> {
        let lease = uuid::Uuid::parse_str(lease_id)
            .map_err(|_| "PEER_SIGNING_LEASE_ID_INVALID".to_string())?
            .to_string();
        let operation = uuid::Uuid::parse_str(operation_row_id)
            .map_err(|_| "PEER_SIGNING_LEASE_OPERATION_ID_INVALID".to_string())?
            .to_string();
        let session = uuid::Uuid::parse_str(signing_session_id)
            .map_err(|_| "PEER_SIGNING_LEASE_SESSION_ID_INVALID".to_string())?
            .to_string();
        let conn = self
            .conn
            .lock()
            .map_err(|_| "CUSTODY_STATE_MUTEX_POISONED".to_string())?;
        let stored: Option<PeerSigningLeaseRow> = conn.query_row(
            "SELECT operation_row_id, signing_session_id, peer_id, task_index, policy_epoch, intent_digest, expires_at, status FROM peer_signing_leases WHERE lease_id = ?1",
            params![lease], |r| Ok((r.get(0)?,r.get(1)?,r.get(2)?,r.get(3)?,r.get(4)?,r.get(5)?,r.get(6)?,r.get(7)?))
        ).optional().map_err(|_| "PEER_SIGNING_LEASE_LOOKUP_FAILED".to_string())?;
        let Some((op, sid, pid, task, epoch, digest, expiry, status)) = stored else {
            return Err("PEER_SIGNING_LEASE_NOT_RESERVED".to_string());
        };
        let expiry = chrono::DateTime::parse_from_rfc3339(&expiry)
            .map_err(|_| "PEER_SIGNING_LEASE_EXPIRY_INVALID".to_string())?;
        if status != "RESERVED"
            || op != operation
            || sid != session
            || pid != i64::from(peer_id)
            || task != task_index as i64
            || epoch != policy_epoch as i64
            || digest != intent_digest.to_ascii_lowercase()
        {
            return Err("PEER_SIGNING_LEASE_BINDING_OR_STATE_MISMATCH".to_string());
        }
        if expiry.timestamp_millis() <= now_ms {
            return Err("PEER_SIGNING_LEASE_EXPIRED".to_string());
        }
        Ok(())
    }

    #[allow(clippy::too_many_arguments)]
    pub fn consume_peer_signing_lease(
        &self,
        lease_id: &str,
        operation_row_id: &str,
        signing_session_id: &str,
        peer_id: u8,
        task_index: usize,
        policy_epoch: u64,
        intent_digest: &str,
        now_iso: &str,
        now_ms: i64,
    ) -> Result<(), String> {
        self.assert_peer_signing_lease_active(
            lease_id,
            operation_row_id,
            signing_session_id,
            peer_id,
            task_index,
            policy_epoch,
            intent_digest,
            now_ms,
        )?;
        let lease = uuid::Uuid::parse_str(lease_id)
            .map_err(|_| "PEER_SIGNING_LEASE_ID_INVALID".to_string())?
            .to_string();
        let conn = self
            .conn
            .lock()
            .map_err(|_| "CUSTODY_STATE_MUTEX_POISONED".to_string())?;
        let changed = conn.execute(
            "UPDATE peer_signing_leases SET status = 'CONSUMED', updated_at = ?2 WHERE lease_id = ?1 AND status = 'RESERVED'",
            params![lease, now_iso],
        ).map_err(|_| "PEER_SIGNING_LEASE_CONSUME_FAILED".to_string())?;
        if changed != 1 {
            return Err("PEER_SIGNING_LEASE_REPLAY_OR_ALREADY_CONSUMED".to_string());
        }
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

        if let Some(idem) = idempotency_key {
            let updated_idempotency = tx
                .execute(
                    "UPDATE gateway_idempotency SET status = 'SIGNED', envelope_json = ?2 WHERE idempotency_key = ?1 AND intent_digest = ?3 AND status = 'RESERVED'",
                    params![idem, envelope_json, intent_digest],
                )
                .map_err(|e| format!("CUSTODY_STATE_IDEM_UPDATE_FAILED:{e}"))?;
            if updated_idempotency != 1 {
                return Err("CUSTODY_GATEWAY_IDEMPOTENCY_NOT_RESERVED".to_string());
            }
        }

        let updated_operation = tx
            .execute(
                "UPDATE gateway_operations SET status = 'SIGNED', tx_hash = ?2 WHERE op_key = ?1 AND status = 'RESERVED'",
                params![op_key, envelope.tx_hash],
            )
            .map_err(|e| format!("CUSTODY_STATE_OP_UPDATE_FAILED:{e}"))?;
        if updated_operation != 1 {
            return Err("CUSTODY_GATEWAY_OPERATION_NOT_RESERVED".to_string());
        }

        tx.commit()
            .map_err(|e| format!("CUSTODY_STATE_COMMIT_FAILED:{e}"))?;
        Ok(())
    }

    #[allow(clippy::too_many_arguments)]
    pub fn complete_gateway_intent_with_audit(
        &self,
        idempotency_key: Option<&str>,
        operation_id: &str,
        intent_digest: &str,
        envelope: &SignedTransactionEnvelope,
        event_id: &str,
        timestamp_iso: &str,
        request_id: &str,
        key_id: &str,
        signing_session_id: Option<&str>,
        participating_peers: Option<&[u8]>,
    ) -> Result<(), String> {
        let envelope_json = serde_json::to_string(envelope)
            .map_err(|e| format!("CUSTODY_STATE_ENVELOPE_ENCODE_FAILED:{e}"))?;
        let op_key = format!("{}:{}", operation_id.trim(), intent_digest);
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

        if let Some(idem) = idempotency_key {
            let updated = tx.execute(
                "UPDATE gateway_idempotency SET status = 'SIGNED', envelope_json = ?2 WHERE idempotency_key = ?1 AND intent_digest = ?3 AND status = 'RESERVED'",
                params![idem, envelope_json, intent_digest],
            ).map_err(|e| format!("CUSTODY_STATE_IDEM_UPDATE_FAILED:{e}"))?;
            if updated != 1 {
                return Err("CUSTODY_GATEWAY_IDEMPOTENCY_NOT_RESERVED".to_string());
            }
        }
        let updated = tx.execute(
            "UPDATE gateway_operations SET status = 'SIGNED', tx_hash = ?2 WHERE op_key = ?1 AND status = 'RESERVED'",
            params![op_key, envelope.tx_hash],
        ).map_err(|e| format!("CUSTODY_STATE_OP_UPDATE_FAILED:{e}"))?;
        if updated != 1 {
            return Err("CUSTODY_GATEWAY_OPERATION_NOT_RESERVED".to_string());
        }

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
            "SIGNED",
            "",
            envelope.tx_hash
        );
        let entry_hash = hex::encode(Sha256::digest(preimage.as_bytes()));
        tx.execute(
            "INSERT INTO gateway_audit_events (event_id,timestamp_iso,request_id,idempotency_key,operation_id,key_id,intent_digest,signing_session_id,participating_peers,outcome,reason,tx_hash,prev_hash,entry_hash) VALUES (?1,?2,?3,?4,?5,?6,?7,?8,?9,'SIGNED',NULL,?10,?11,?12)",
            params![event_id,timestamp_iso,request_id,idempotency_key,operation_id,key_id,intent_digest,signing_session_id,peers_str,envelope.tx_hash,prev_hash,entry_hash],
        ).map_err(|e| format!("CUSTODY_STATE_AUDIT_INSERT_FAILED:{e}"))?;
        tx.commit()
            .map_err(|e| format!("CUSTODY_STATE_COMMIT_FAILED:{e}"))?;
        Ok(())
    }

    #[allow(clippy::too_many_arguments)]
    pub fn fail_gateway_intent_with_audit(
        &self,
        idempotency_key: Option<&str>,
        operation_id: &str,
        intent_digest: &str,
        status: &str,
        event_id: &str,
        timestamp_iso: &str,
        request_id: &str,
        key_id: &str,
        signing_session_id: Option<&str>,
        participating_peers: Option<&[u8]>,
        reason: &str,
    ) -> Result<(), String> {
        if !matches!(status, "FAILED" | "REJECTED") {
            return Err("CUSTODY_STATE_INVALID_TERMINAL_STATUS".to_string());
        }
        let op_key = format!("{}:{}", operation_id.trim(), intent_digest);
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
        if let Some(idem) = idempotency_key {
            let changed = tx.execute(
                "UPDATE gateway_idempotency SET status = ?2 WHERE idempotency_key = ?1 AND intent_digest = ?3 AND status = 'RESERVED'",
                params![idem, status, intent_digest],
            ).map_err(|e| format!("CUSTODY_STATE_IDEM_FAIL_UPDATE_FAILED:{e}"))?;
            if changed != 1 {
                return Err("CUSTODY_GATEWAY_IDEMPOTENCY_NOT_RESERVED".to_string());
            }
        }
        let changed = tx.execute(
            "UPDATE gateway_operations SET status = ?2 WHERE op_key = ?1 AND status = 'RESERVED'",
            params![op_key, status],
        ).map_err(|e| format!("CUSTODY_STATE_OP_FAIL_UPDATE_FAILED:{e}"))?;
        if changed != 1 {
            return Err("CUSTODY_GATEWAY_OPERATION_NOT_RESERVED".to_string());
        }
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
            status,
            reason,
            ""
        );
        let entry_hash = hex::encode(Sha256::digest(preimage.as_bytes()));
        tx.execute(
            "INSERT INTO gateway_audit_events (event_id,timestamp_iso,request_id,idempotency_key,operation_id,key_id,intent_digest,signing_session_id,participating_peers,outcome,reason,tx_hash,prev_hash,entry_hash) VALUES (?1,?2,?3,?4,?5,?6,?7,?8,?9,?10,?11,NULL,?12,?13)",
            params![event_id,timestamp_iso,request_id,idempotency_key,operation_id,key_id,intent_digest,signing_session_id,peers_str,status,reason,prev_hash,entry_hash],
        ).map_err(|e| format!("CUSTODY_STATE_AUDIT_INSERT_FAILED:{e}"))?;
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

    // The parameters intentionally mirror the persisted peer phase binding fields.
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
        let existing: Option<(i64, String, String, i64)> = tx
            .query_row(
                "SELECT party_index, key_id, intent_digest, phase_completed FROM peer_seen_sessions WHERE session_key = ?1",
                params![session_key],
                |row| Ok((row.get(0)?, row.get(1)?, row.get(2)?, row.get(3)?)),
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
            Some((stored_party, stored_key, stored_digest, prev_phase)) => {
                if prev_phase < 0 {
                    return Err("CUSTODY_PEER_SESSION_INTERRUPTED_RETIRED".to_string());
                }
                if stored_party != i64::from(party_index) {
                    return Err("CUSTODY_PEER_SESSION_PARTY_MISMATCH".to_string());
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

    /// Atomically reserves a key ID for exactly one DKG ceremony on this peer.
    /// Reservations are intentionally permanent: an interrupted DKG must not be
    /// silently retried under the same key ID with potentially divergent shares.
    pub fn reserve_peer_dkg_key(
        &self,
        ceremony_id: &str,
        party_index: u8,
        key_id: &str,
        now_iso: &str,
    ) -> Result<(), String> {
        let ceremony_id = ceremony_id.trim();
        let key_id = key_id.trim();
        if ceremony_id.is_empty()
            || ceremony_id.len() > 128
            || key_id.is_empty()
            || key_id.len() > 128
            || !(1..=3).contains(&party_index)
        {
            return Err("CUSTODY_PEER_DKG_RESERVATION_INVALID".to_string());
        }

        let mut conn = self
            .conn
            .lock()
            .map_err(|_| "CUSTODY_STATE_MUTEX_POISONED".to_string())?;
        let tx = conn
            .transaction()
            .map_err(|e| format!("CUSTODY_STATE_TX_START_FAILED:{e}"))?;
        tx.execute(
            "INSERT INTO peer_dkg_key_reservations (key_id, ceremony_id, party_index, created_at) VALUES (?1, ?2, ?3, ?4)",
            params![key_id, ceremony_id, party_index as i64, now_iso],
        )
        .map_err(|error| match error {
            rusqlite::Error::SqliteFailure(ref code, _)
                if code.code == rusqlite::ErrorCode::ConstraintViolation =>
            {
                "CUSTODY_PEER_DKG_KEY_ALREADY_RESERVED".to_string()
            }
            other => format!("CUSTODY_PEER_DKG_RESERVATION_INSERT_FAILED:{other}"),
        })?;
        tx.execute(
            "INSERT INTO peer_ceremony_sessions (session_key, protocol, party_index, key_id, phase_completed, created_at) VALUES (?1, 'DKG', ?2, ?3, 1, ?4)",
            params![ceremony_id, party_index as i64, key_id, now_iso],
        )
        .map_err(|e| format!("CUSTODY_PEER_DKG_CEREMONY_INSERT_FAILED:{e}"))?;
        tx.commit()
            .map_err(|e| format!("CUSTODY_STATE_COMMIT_FAILED:{e}"))?;
        Ok(())
    }

    // The parameters intentionally mirror the persisted ceremony phase binding fields.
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
        let existing: Option<(i64, String, String, i64)> = tx
            .query_row(
                "SELECT party_index, protocol, key_id, phase_completed FROM peer_ceremony_sessions WHERE session_key = ?1",
                params![session_key],
                |row| Ok((row.get(0)?, row.get(1)?, row.get(2)?, row.get(3)?)),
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
            Some((stored_party, stored_proto, stored_key, prev_phase)) => {
                if prev_phase < 0 {
                    return Err("CUSTODY_PEER_CEREMONY_INTERRUPTED_RETIRED".to_string());
                }
                if stored_party != i64::from(party_index) {
                    return Err("CUSTODY_PEER_CEREMONY_PARTY_MISMATCH".to_string());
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
    /// Reads an existing receipt without creating a reservation. This lets the
    /// caller reject an occupied destination before it permanently reserves a
    /// new import, while preserving committed replay verification.
    pub fn get_dkg_share_import_receipt(
        &self,
        session_id: &str,
        key_id: &str,
        party_index: u8,
    ) -> Result<Option<DkgShareImportReceipt>, String> {
        if session_id.is_empty()
            || session_id.len() > 128
            || key_id.is_empty()
            || key_id.len() > 128
            || !(1..=3).contains(&party_index)
        {
            return Err("CUSTODY_DKG_IMPORT_RECEIPT_BINDING_INVALID".into());
        }
        let conn = self
            .conn
            .lock()
            .map_err(|_| "CUSTODY_STATE_MUTEX_POISONED".to_string())?;
        let existing: Option<(String, String, Option<String>)> = conn.query_row(
            "SELECT output_path, status, sealed_share_sha256 FROM dkg_share_import_receipts WHERE session_id=?1 AND key_id=?2 AND party_index=?3",
            params![session_id, key_id, party_index as i64],
            |row| Ok((row.get(0)?, row.get(1)?, row.get(2)?)),
        ).optional().map_err(|e| format!("CUSTODY_DKG_IMPORT_RECEIPT_QUERY_FAILED:{e}"))?;
        match existing {
            None => Ok(None),
            Some((output_path, status, digest)) => match (status.as_str(), digest) {
                ("RESERVED", None) => Ok(Some(DkgShareImportReceipt::Reserved)),
                ("COMMITTED", Some(d))
                    if d.len() == 64 && d.bytes().all(|b| b.is_ascii_hexdigit()) =>
                {
                    Ok(Some(DkgShareImportReceipt::Committed {
                        output_path,
                        sealed_share_sha256: d,
                    }))
                }
                _ => Err("CUSTODY_DKG_IMPORT_RECEIPT_CORRUPT".into()),
            },
        }
    }

    /// Permanently reserves one peer's import of one DKG share envelope.
    /// RESERVED receipts are never resumed automatically after a crash.
    pub fn reserve_dkg_share_import(
        &self,
        session_id: &str,
        key_id: &str,
        party_index: u8,
        envelope_sha256: &str,
        output_path: &str,
        now_iso: &str,
    ) -> Result<DkgShareImportReceipt, String> {
        let valid_digest = |v: &str| v.len() == 64 && v.bytes().all(|b| b.is_ascii_hexdigit());
        if session_id.is_empty()
            || session_id.len() > 128
            || key_id.is_empty()
            || key_id.len() > 128
            || !(1..=3).contains(&party_index)
            || !valid_digest(envelope_sha256)
            || output_path.is_empty()
            || output_path.len() > 4096
            || now_iso.is_empty()
        {
            return Err("CUSTODY_DKG_IMPORT_RECEIPT_BINDING_INVALID".into());
        }
        let mut conn = self
            .conn
            .lock()
            .map_err(|_| "CUSTODY_STATE_MUTEX_POISONED".to_string())?;
        // Acquire SQLite's write reservation before the read. With the default
        // DEFERRED mode, two processes can both read "no receipt" and then one
        // can fail its read-to-write upgrade with SQLITE_BUSY instead of observing
        // the winner's committed reservation. IMMEDIATE serializes that decision.
        let tx = conn
            .transaction_with_behavior(TransactionBehavior::Immediate)
            .map_err(|e| format!("CUSTODY_STATE_TX_START_FAILED:{e}"))?;
        let existing: Option<(String,String,String,Option<String>)> = tx.query_row(
            "SELECT envelope_sha256, output_path, status, sealed_share_sha256 FROM dkg_share_import_receipts WHERE session_id=?1 AND key_id=?2 AND party_index=?3",
            params![session_id,key_id,party_index as i64],
            |row| Ok((row.get(0)?,row.get(1)?,row.get(2)?,row.get(3)?))
        ).optional().map_err(|e| format!("CUSTODY_DKG_IMPORT_RECEIPT_QUERY_FAILED:{e}"))?;
        if let Some((stored_envelope, stored_path, status, sealed_digest)) = existing {
            if stored_envelope != envelope_sha256 || stored_path != output_path {
                return Err("CUSTODY_DKG_IMPORT_RECEIPT_BINDING_CONFLICT".into());
            }
            return match (status.as_str(), sealed_digest) {
                ("COMMITTED", Some(d)) if valid_digest(&d) => {
                    Ok(DkgShareImportReceipt::Committed {
                        output_path: stored_path,
                        sealed_share_sha256: d,
                    })
                }
                ("RESERVED", None) => Err("CUSTODY_DKG_IMPORT_RECOVERY_REQUIRED".into()),
                _ => Err("CUSTODY_DKG_IMPORT_RECEIPT_CORRUPT".into()),
            };
        }
        tx.execute("INSERT INTO dkg_share_import_receipts (session_id,key_id,party_index,envelope_sha256,output_path,status,created_at) VALUES (?1,?2,?3,?4,?5,'RESERVED',?6)",
            params![session_id,key_id,party_index as i64,envelope_sha256,output_path,now_iso])
            .map_err(|e| format!("CUSTODY_DKG_IMPORT_RECEIPT_INSERT_FAILED:{e}"))?;
        tx.commit()
            .map_err(|e| format!("CUSTODY_STATE_COMMIT_FAILED:{e}"))?;
        Ok(DkgShareImportReceipt::Reserved)
    }

    /// Commits a receipt only after the sealed share file has been durably written.
    // Parameters mirror the immutable receipt binding tuple and terminal commit evidence.
    #[allow(clippy::too_many_arguments)]
    pub fn commit_dkg_share_import(
        &self,
        session_id: &str,
        key_id: &str,
        party_index: u8,
        envelope_sha256: &str,
        output_path: &str,
        sealed_share_sha256: &str,
        committed_at: &str,
    ) -> Result<(), String> {
        let valid_digest = |v: &str| v.len() == 64 && v.bytes().all(|b| b.is_ascii_hexdigit());
        if !valid_digest(envelope_sha256) || !valid_digest(sealed_share_sha256) {
            return Err("CUSTODY_DKG_IMPORT_RECEIPT_DIGEST_INVALID".into());
        }
        let mut conn = self
            .conn
            .lock()
            .map_err(|_| "CUSTODY_STATE_MUTEX_POISONED".to_string())?;
        let tx = conn
            .transaction()
            .map_err(|e| format!("CUSTODY_STATE_TX_START_FAILED:{e}"))?;
        let changed = tx.execute("UPDATE dkg_share_import_receipts SET status='COMMITTED',sealed_share_sha256=?6,committed_at=?7 WHERE session_id=?1 AND key_id=?2 AND party_index=?3 AND envelope_sha256=?4 AND output_path=?5 AND status='RESERVED'",
            params![session_id,key_id,party_index as i64,envelope_sha256,output_path,sealed_share_sha256,committed_at])
            .map_err(|e| format!("CUSTODY_DKG_IMPORT_RECEIPT_COMMIT_FAILED:{e}"))?;
        if changed != 1 {
            return Err("CUSTODY_DKG_IMPORT_RECEIPT_NOT_RESERVED".into());
        }
        tx.commit()
            .map_err(|e| format!("CUSTODY_STATE_COMMIT_FAILED:{e}"))?;
        Ok(())
    }

    #[allow(clippy::too_many_arguments)]
    pub fn reserve_public_package_install(
        &self,
        key_id: &str,
        epoch: u64,
        ceremony_id: &str,
        session_id_hex: &str,
        pk_hex: &str,
        chain_code_hex: &str,
        package_sha256: &str,
        file_path: &str,
        now_iso: &str,
    ) -> Result<PublicPackageInstallReservation, String> {
        let valid_64 = |v: &str| v.len() == 64 && v.bytes().all(|b| b.is_ascii_hexdigit());
        if key_id.trim().is_empty()
            || ceremony_id.trim().is_empty()
            || !valid_64(session_id_hex)
            || !valid_64(chain_code_hex)
            || !valid_64(package_sha256)
            || pk_hex.len() != 66
            || !pk_hex.bytes().all(|b| b.is_ascii_hexdigit())
        {
            return Err("CUSTODY_PUBLIC_PKG_RECEIPT_ARGS_INVALID".to_string());
        }
        let mut conn = self
            .conn
            .lock()
            .map_err(|_| "CUSTODY_STATE_MUTEX_POISONED".to_string())?;
        let tx = conn
            .transaction_with_behavior(TransactionBehavior::Immediate)
            .map_err(|e| format!("CUSTODY_STATE_TX_START_FAILED:{e}"))?;

        let has_reserved: bool = tx
            .query_row(
                "SELECT EXISTS(SELECT 1 FROM peer_public_packages WHERE key_id=?1 AND status='RESERVED')",
                params![key_id],
                |r| r.get(0),
            )
            .map_err(|e| format!("CUSTODY_PUBLIC_PKG_RESERVED_QUERY_FAILED:{e}"))?;
        if has_reserved {
            return Err("CUSTODY_PUBLIC_PKG_INSTALL_RESERVED_CONFLICT".to_string());
        }

        struct ExistingPkgRow {
            ceremony_id: String,
            session_id_hex: String,
            pk_hex: String,
            chain_code_hex: String,
            package_sha256: String,
            file_path: String,
            file_sha256: Option<String>,
        }
        let existing: Option<ExistingPkgRow> = tx
            .query_row(
                "SELECT ceremony_id, session_id_hex, pk_hex, chain_code_hex, package_sha256, file_path, file_sha256
                 FROM peer_public_packages WHERE key_id=?1 AND epoch=?2",
                params![key_id, epoch as i64],
                |r| {
                    Ok(ExistingPkgRow {
                        ceremony_id: r.get(0)?,
                        session_id_hex: r.get(1)?,
                        pk_hex: r.get(2)?,
                        chain_code_hex: r.get(3)?,
                        package_sha256: r.get(4)?,
                        file_path: r.get(5)?,
                        file_sha256: r.get(6)?,
                    })
                },
            )
            .optional()
            .map_err(|e| format!("CUSTODY_PUBLIC_PKG_QUERY_FAILED:{e}"))?;

        if let Some(old) = existing {
            if old.ceremony_id == ceremony_id
                && old.session_id_hex == session_id_hex
                && old.pk_hex == pk_hex
                && old.chain_code_hex == chain_code_hex
                && old.package_sha256 == package_sha256
                && old.file_path == file_path
            {
                if let Some(file_sha256) = old.file_sha256 {
                    tx.commit()
                        .map_err(|e| format!("CUSTODY_STATE_COMMIT_FAILED:{e}"))?;
                    return Ok(PublicPackageInstallReservation::IdempotentReplay { file_sha256 });
                }
            }
            return Err("CUSTODY_PUBLIC_PKG_EPOCH_CONFLICT".to_string());
        }

        let expected_prior_file_sha256 = if epoch > 0 {
            let any_committed: bool = tx
                .query_row(
                    "SELECT EXISTS(SELECT 1 FROM peer_public_packages WHERE key_id=?1 AND status='COMMITTED')",
                    params![key_id],
                    |r| r.get(0),
                )
                .map_err(|e| format!("CUSTODY_PUBLIC_PKG_ANY_QUERY_FAILED:{e}"))?;
            if !any_committed {
                // Freshly repaired replacement peer has no prior public-package receipt yet.
                None
            } else {
                let prior: Option<(String, String, String, String)> = tx
                    .query_row(
                        "SELECT pk_hex, chain_code_hex, file_path, file_sha256
                         FROM peer_public_packages
                         WHERE key_id=?1 AND epoch=?2 AND status='COMMITTED'",
                        params![key_id, (epoch - 1) as i64],
                        |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?, r.get(3)?)),
                    )
                    .optional()
                    .map_err(|e| format!("CUSTODY_PUBLIC_PKG_PRIOR_QUERY_FAILED:{e}"))?;
                let Some((prior_pk, prior_cc, prior_path, prior_file_sha)) = prior else {
                    return Err("CUSTODY_PUBLIC_PKG_PRIOR_EPOCH_MISSING".to_string());
                };
                if prior_pk != pk_hex || prior_cc != chain_code_hex || prior_path != file_path {
                    return Err("CUSTODY_PUBLIC_PKG_PRIOR_BINDING_MISMATCH".to_string());
                }
                Some(prior_file_sha)
            }
        } else {
            None
        };

        tx.execute(
            "INSERT INTO peer_public_packages (
                key_id, epoch, ceremony_id, session_id_hex, pk_hex, chain_code_hex,
                package_sha256, file_sha256, file_path, status, created_at, updated_at
             ) VALUES (?1,?2,?3,?4,?5,?6,?7,NULL,?8,'RESERVED',?9,?9)",
            params![
                key_id,
                epoch as i64,
                ceremony_id,
                session_id_hex,
                pk_hex,
                chain_code_hex,
                package_sha256,
                file_path,
                now_iso
            ],
        )
        .map_err(|e| format!("CUSTODY_PUBLIC_PKG_RESERVE_FAILED:{e}"))?;
        tx.commit()
            .map_err(|e| format!("CUSTODY_STATE_COMMIT_FAILED:{e}"))?;
        Ok(PublicPackageInstallReservation::ProceedNew {
            expected_prior_file_sha256,
        })
    }

    #[allow(clippy::too_many_arguments)]
    pub fn commit_public_package_install(
        &self,
        key_id: &str,
        epoch: u64,
        ceremony_id: &str,
        session_id_hex: &str,
        package_sha256: &str,
        file_sha256: &str,
        file_path: &str,
        now_iso: &str,
    ) -> Result<(), String> {
        if file_sha256.len() != 64 || !file_sha256.bytes().all(|b| b.is_ascii_hexdigit()) {
            return Err("CUSTODY_PUBLIC_PKG_FILE_SHA_INVALID".to_string());
        }
        let mut conn = self
            .conn
            .lock()
            .map_err(|_| "CUSTODY_STATE_MUTEX_POISONED".to_string())?;
        let tx = conn
            .transaction_with_behavior(TransactionBehavior::Immediate)
            .map_err(|e| format!("CUSTODY_STATE_TX_START_FAILED:{e}"))?;
        let changed = tx
            .execute(
                "UPDATE peer_public_packages
                 SET status='COMMITTED', file_sha256=?6, updated_at=?8
                 WHERE key_id=?1 AND epoch=?2 AND ceremony_id=?3 AND session_id_hex=?4
                   AND package_sha256=?5 AND file_path=?7 AND status='RESERVED'",
                params![
                    key_id,
                    epoch as i64,
                    ceremony_id,
                    session_id_hex,
                    package_sha256,
                    file_sha256,
                    file_path,
                    now_iso
                ],
            )
            .map_err(|e| format!("CUSTODY_PUBLIC_PKG_COMMIT_FAILED:{e}"))?;
        if changed != 1 {
            return Err("CUSTODY_PUBLIC_PKG_NOT_RESERVED".to_string());
        }
        tx.commit()
            .map_err(|e| format!("CUSTODY_STATE_COMMIT_FAILED:{e}"))?;
        Ok(())
    }

    pub fn get_latest_committed_public_package(
        &self,
        key_id: &str,
    ) -> Result<Option<CommittedPublicPackageReceipt>, String> {
        let conn = self
            .conn
            .lock()
            .map_err(|_| "CUSTODY_STATE_MUTEX_POISONED".to_string())?;
        let has_reserved: bool = conn
            .query_row(
                "SELECT EXISTS(SELECT 1 FROM peer_public_packages WHERE key_id=?1 AND status='RESERVED')",
                params![key_id],
                |r| r.get(0),
            )
            .map_err(|e| format!("CUSTODY_PUBLIC_PKG_RESERVED_QUERY_FAILED:{e}"))?;
        if has_reserved {
            return Err("CUSTODY_PUBLIC_PKG_AMBIGUOUS_RESERVED".to_string());
        }
        conn.query_row(
            "SELECT key_id, epoch, ceremony_id, session_id_hex, pk_hex, chain_code_hex,
                    package_sha256, file_sha256, file_path
             FROM peer_public_packages
             WHERE key_id=?1 AND status='COMMITTED'
             ORDER BY epoch DESC
             LIMIT 1",
            params![key_id],
            |r| {
                let epoch_i64: i64 = r.get(1)?;
                Ok(CommittedPublicPackageReceipt {
                    key_id: r.get(0)?,
                    epoch: u64::try_from(epoch_i64).unwrap_or(0),
                    ceremony_id: r.get(2)?,
                    session_id_hex: r.get(3)?,
                    pk_hex: r.get(4)?,
                    chain_code_hex: r.get(5)?,
                    package_sha256: r.get(6)?,
                    file_sha256: r.get(7)?,
                    file_path: r.get(8)?,
                })
            },
        )
        .optional()
        .map_err(|e| format!("CUSTODY_PUBLIC_PKG_LATEST_QUERY_FAILED:{e}"))
    }
}

#[cfg(test)]
mod policy_hsm_bridge_replay_tests {
    use super::DurableState;
    use tempfile::tempdir;

    const REQUEST_ID: &str = "8f2b6a71-1f45-4c9d-9f80-43b9d4d3a7b1";

    #[test]
    fn policy_hsm_bridge_request_replay_survives_database_reopen() {
        let dir = tempdir().unwrap();
        let db_path = dir.path().join("bridge-state.sqlite");
        {
            let db = DurableState::open(&db_path).unwrap();
            db.reserve_policy_hsm_request_id(REQUEST_ID, "2026-12-28T00:00:00Z")
                .unwrap();
        }
        let reopened = DurableState::open(&db_path).unwrap();
        assert_eq!(
            reopened
                .reserve_policy_hsm_request_id(REQUEST_ID, "2026-12-28T00:01:00Z")
                .unwrap_err(),
            "POLICY_HSM_BRIDGE_REQUEST_REPLAYED"
        );
    }

    #[test]
    fn policy_hsm_bridge_replay_store_normalizes_uuid_case() {
        let db = DurableState::open_in_memory_test_only().unwrap();
        db.reserve_policy_hsm_request_id(REQUEST_ID, "2026-12-28T00:03:00Z")
            .unwrap();
        assert_eq!(
            db.reserve_policy_hsm_request_id(&REQUEST_ID.to_uppercase(), "2026-12-28T00:04:00Z")
                .unwrap_err(),
            "POLICY_HSM_BRIDGE_REQUEST_REPLAYED"
        );
    }
    #[test]
    fn expired_peer_signing_session_is_durably_retired_and_cannot_resume() {
        let db = DurableState::open_in_memory_test_only().unwrap();
        db.record_peer_phase(
            "sign-session-expired",
            1,
            "mainnet-key",
            "a".repeat(64).as_str(),
            0,
            1,
            "2026-12-28T00:00:00Z",
        )
        .unwrap();
        db.record_peer_phase(
            "sign-session-expired",
            1,
            "mainnet-key",
            "a".repeat(64).as_str(),
            1,
            -1,
            "2026-12-28T00:02:00Z",
        )
        .unwrap();
        assert_eq!(
            db.record_peer_phase(
                "sign-session-expired",
                1,
                "mainnet-key",
                "a".repeat(64).as_str(),
                1,
                2,
                "2026-12-28T00:02:01Z",
            )
            .unwrap_err(),
            "CUSTODY_PEER_SESSION_INTERRUPTED_RETIRED"
        );
    }

    #[test]
    fn policy_hsm_bridge_replay_store_rejects_invalid_request_ids() {
        let db = DurableState::open_in_memory_test_only().unwrap();
        assert_eq!(
            db.reserve_policy_hsm_request_id("not-a-uuid", "2026-12-28T00:00:00Z")
                .unwrap_err(),
            "POLICY_HSM_BRIDGE_REQUEST_ID_INVALID"
        );
    }
}

#[cfg(test)]
mod dkg_share_import_receipt_tests {
    use super::{DkgShareImportReceipt, DurableState};
    use tempfile::tempdir;

    const ENVELOPE: &str = "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa";
    const SEALED: &str = "bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb";

    #[test]
    fn durable_open_verifies_wal_full_sync_timeout_and_integrity() {
        let dir = tempdir().unwrap();
        let path = dir.path().join("verified-durable-state.sqlite");
        let db = DurableState::open(&path).unwrap();
        db.verify_durable_database().unwrap();
        let conn = db.conn.lock().unwrap();
        let journal: String = conn
            .query_row("PRAGMA journal_mode", [], |row| row.get(0))
            .unwrap();
        let synchronous: i64 = conn
            .query_row("PRAGMA synchronous", [], |row| row.get(0))
            .unwrap();
        let timeout: i64 = conn
            .query_row("PRAGMA busy_timeout", [], |row| row.get(0))
            .unwrap();
        assert_eq!(journal.to_ascii_lowercase(), "wal");
        assert_eq!(synchronous, 2);
        assert!(timeout >= 5000);
    }

    #[test]
    fn concurrent_process_connections_serialize_first_import_reservation() {
        use std::sync::{Arc, Barrier};
        use std::thread;

        let dir = tempdir().unwrap();
        let path = dir.path().join("concurrent-peer-state.sqlite");
        let first = DurableState::open(&path).unwrap();
        let second = DurableState::open(&path).unwrap();
        let barrier = Arc::new(Barrier::new(2));

        let workers = [first, second].map(|db| {
            let barrier = Arc::clone(&barrier);
            thread::spawn(move || {
                barrier.wait();
                db.reserve_dkg_share_import(
                    "concurrent-session",
                    "concurrent-key",
                    1,
                    ENVELOPE,
                    "/secure/concurrent-share.sealed",
                    "2026-12-28T00:00:00Z",
                )
            })
        });
        let results: Vec<_> = workers
            .into_iter()
            .map(|worker| worker.join().unwrap())
            .collect();

        assert_eq!(
            results
                .iter()
                .filter(|result| matches!(result, Ok(DkgShareImportReceipt::Reserved)))
                .count(),
            1
        );
        assert_eq!(
            results
                .iter()
                .filter(|result| {
                    matches!(
                        result,
                        Err(error) if error == "CUSTODY_DKG_IMPORT_RECOVERY_REQUIRED"
                    )
                })
                .count(),
            1
        );

        let reopened = DurableState::open(&path).unwrap();
        assert_eq!(
            reopened
                .get_dkg_share_import_receipt("concurrent-session", "concurrent-key", 1)
                .unwrap(),
            Some(DkgShareImportReceipt::Reserved)
        );
    }

    #[test]
    fn reservation_survives_restart_and_blocks_automatic_replay() {
        let dir = tempdir().unwrap();
        let path = dir.path().join("peer-state.sqlite");
        {
            let db = DurableState::open(&path).unwrap();
            assert_eq!(
                db.reserve_dkg_share_import(
                    "session-1",
                    "key-1",
                    1,
                    ENVELOPE,
                    "/secure/share.sealed",
                    "2026-12-28T00:00:00Z"
                )
                .unwrap(),
                DkgShareImportReceipt::Reserved
            );
        }
        let db = DurableState::open(&path).unwrap();
        assert_eq!(
            db.reserve_dkg_share_import(
                "session-1",
                "key-1",
                1,
                ENVELOPE,
                "/secure/share.sealed",
                "2026-12-28T00:01:00Z"
            )
            .unwrap_err(),
            "CUSTODY_DKG_IMPORT_RECOVERY_REQUIRED"
        );
    }

    #[test]
    fn committed_receipt_is_idempotent_but_bound_to_envelope_and_path() {
        let db = DurableState::open_in_memory_test_only().unwrap();
        db.reserve_dkg_share_import(
            "session-2",
            "key-2",
            2,
            ENVELOPE,
            "/secure/share-2.sealed",
            "2026-12-28T00:00:00Z",
        )
        .unwrap();
        db.commit_dkg_share_import(
            "session-2",
            "key-2",
            2,
            ENVELOPE,
            "/secure/share-2.sealed",
            SEALED,
            "2026-12-28T00:00:01Z",
        )
        .unwrap();
        assert_eq!(
            db.reserve_dkg_share_import(
                "session-2",
                "key-2",
                2,
                ENVELOPE,
                "/secure/share-2.sealed",
                "2026-12-28T00:00:02Z"
            )
            .unwrap(),
            DkgShareImportReceipt::Committed {
                output_path: "/secure/share-2.sealed".into(),
                sealed_share_sha256: SEALED.into()
            }
        );
        assert_eq!(
            db.reserve_dkg_share_import(
                "session-2",
                "key-2",
                2,
                "cccccccccccccccccccccccccccccccccccccccccccccccccccccccccccccccc",
                "/secure/share-2.sealed",
                "2026-12-28T00:00:03Z"
            )
            .unwrap_err(),
            "CUSTODY_DKG_IMPORT_RECEIPT_BINDING_CONFLICT"
        );
    }

    #[test]
    fn receipt_lookup_is_read_only_and_returns_committed_evidence() {
        let db = DurableState::open_in_memory_test_only().unwrap();
        assert_eq!(db.get_dkg_share_import_receipt("s", "k", 1).unwrap(), None);
        db.reserve_dkg_share_import(
            "s",
            "k",
            1,
            ENVELOPE,
            "/secure/share",
            "2026-12-28T00:00:00Z",
        )
        .unwrap();
        assert_eq!(
            db.get_dkg_share_import_receipt("s", "k", 1).unwrap(),
            Some(DkgShareImportReceipt::Reserved)
        );
        db.commit_dkg_share_import(
            "s",
            "k",
            1,
            ENVELOPE,
            "/secure/share",
            SEALED,
            "2026-12-28T00:00:01Z",
        )
        .unwrap();
        assert_eq!(
            db.get_dkg_share_import_receipt("s", "k", 1).unwrap(),
            Some(DkgShareImportReceipt::Committed {
                output_path: "/secure/share".into(),
                sealed_share_sha256: SEALED.into()
            })
        );
    }

    #[test]
    fn cannot_commit_without_exact_reservation_or_valid_digest() {
        let db = DurableState::open_in_memory_test_only().unwrap();
        assert_eq!(
            db.commit_dkg_share_import(
                "missing",
                "key-3",
                3,
                ENVELOPE,
                "/secure/share-3.sealed",
                SEALED,
                "2026-12-28T00:00:01Z"
            )
            .unwrap_err(),
            "CUSTODY_DKG_IMPORT_RECEIPT_NOT_RESERVED"
        );
        assert_eq!(
            db.reserve_dkg_share_import(
                "session-3",
                "key-3",
                3,
                "bad",
                "/secure/share-3.sealed",
                "2026-12-28T00:00:00Z"
            )
            .unwrap_err(),
            "CUSTODY_DKG_IMPORT_RECEIPT_BINDING_INVALID"
        );
    }
}

#[cfg(test)]
mod peer_signing_lease_store_tests {
    use super::DurableState;
    use tempfile::tempdir;

    const LEASE: &str = "11111111-1111-4111-8111-111111111111";
    const OP: &str = "22222222-2222-4222-8222-222222222222";
    const SESSION: &str = "33333333-3333-4333-8333-333333333333";
    const DIGEST: &str = "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa";
    const EXPIRY: &str = "2030-01-01T00:00:00Z";
    const NOW: &str = "2027-01-01T00:00:00Z";
    const NOW_MS: i64 = 1_798_761_600_000;

    fn reserve(db: &DurableState) {
        db.reserve_peer_signing_lease(LEASE, OP, SESSION, 2, 1, 7, DIGEST, EXPIRY, NOW, NOW_MS)
            .unwrap();
    }

    #[test]
    fn lease_is_durably_bound_and_consumed_once() {
        let db = DurableState::open_in_memory_test_only().unwrap();
        reserve(&db);
        db.assert_peer_signing_lease_active(LEASE, OP, SESSION, 2, 1, 7, DIGEST, NOW_MS)
            .unwrap();
        assert_eq!(
            db.assert_peer_signing_lease_active(LEASE, OP, SESSION, 3, 1, 7, DIGEST, NOW_MS)
                .unwrap_err(),
            "PEER_SIGNING_LEASE_BINDING_OR_STATE_MISMATCH"
        );
        db.consume_peer_signing_lease(LEASE, OP, SESSION, 2, 1, 7, DIGEST, NOW, NOW_MS)
            .unwrap();
        assert_eq!(
            db.assert_peer_signing_lease_active(LEASE, OP, SESSION, 2, 1, 7, DIGEST, NOW_MS)
                .unwrap_err(),
            "PEER_SIGNING_LEASE_BINDING_OR_STATE_MISMATCH"
        );
        assert_eq!(
            db.consume_peer_signing_lease(LEASE, OP, SESSION, 2, 1, 7, DIGEST, NOW, NOW_MS)
                .unwrap_err(),
            "PEER_SIGNING_LEASE_BINDING_OR_STATE_MISMATCH"
        );
    }

    #[test]
    fn interrupted_reserved_lease_is_retired_on_database_restart() {
        let dir = tempdir().unwrap();
        let path = dir.path().join("peer-state.sqlite");
        {
            let db = DurableState::open(&path).unwrap();
            reserve(&db);
        }
        let reopened = DurableState::open(&path).unwrap();
        assert_eq!(
            reopened
                .assert_peer_signing_lease_active(LEASE, OP, SESSION, 2, 1, 7, DIGEST, NOW_MS)
                .unwrap_err(),
            "PEER_SIGNING_LEASE_BINDING_OR_STATE_MISMATCH"
        );
        assert_eq!(
            reopened
                .consume_peer_signing_lease(LEASE, OP, SESSION, 2, 1, 7, DIGEST, NOW, NOW_MS)
                .unwrap_err(),
            "PEER_SIGNING_LEASE_BINDING_OR_STATE_MISMATCH"
        );
    }

    #[test]
    fn lease_reservation_rejects_expired_and_duplicate_ids() {
        let db = DurableState::open_in_memory_test_only().unwrap();
        assert_eq!(
            db.reserve_peer_signing_lease(
                LEASE,
                OP,
                SESSION,
                2,
                1,
                7,
                DIGEST,
                "2026-01-01T00:00:00Z",
                NOW,
                NOW_MS
            )
            .unwrap_err(),
            "PEER_SIGNING_LEASE_EXPIRED"
        );
        reserve(&db);
        assert_eq!(
            db.reserve_peer_signing_lease(LEASE, OP, SESSION, 2, 1, 7, DIGEST, EXPIRY, NOW, NOW_MS)
                .unwrap_err(),
            "PEER_SIGNING_LEASE_REPLAY_OR_BINDING_CONFLICT"
        );
    }
}
