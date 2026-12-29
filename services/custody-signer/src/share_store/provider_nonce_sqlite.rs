//! Durable SQLite nonce replay store for the share-DEK broker.
//!
//! Use one persistent database file shared by all broker instances. SQLite's
//! IMMEDIATE transaction and unique primary key make claims atomic across
//! independent processes; this store is not an in-memory per-worker cache.

use std::path::Path;
use std::sync::Mutex;
use std::time::{Duration, SystemTime, UNIX_EPOCH};

use rusqlite::{params, Connection, TransactionBehavior};

use super::provider_broker::DurableProviderNonceStore;

pub struct SqliteProviderNonceStore {
    connection: Mutex<Connection>,
}

impl SqliteProviderNonceStore {
    pub fn open(path: impl AsRef<Path>) -> Result<Self, String> {
        let connection = Connection::open(path)
            .map_err(|_| "CUSTODY_BROKER_NONCE_DATABASE_OPEN_FAILED".to_string())?;
        connection
            .busy_timeout(Duration::from_secs(3))
            .map_err(|_| "CUSTODY_BROKER_NONCE_DATABASE_CONFIG_FAILED".to_string())?;
        connection
            .execute_batch(
                "PRAGMA journal_mode=WAL;
                 PRAGMA synchronous=FULL;
                 PRAGMA trusted_schema=OFF;
                 CREATE TABLE IF NOT EXISTS custody_provider_nonce_claims (
                    peer_index INTEGER NOT NULL CHECK(peer_index BETWEEN 1 AND 3),
                    nonce BLOB NOT NULL CHECK(length(nonce) = 32),
                    expires_at_unix INTEGER NOT NULL,
                    PRIMARY KEY(peer_index, nonce)
                 ) WITHOUT ROWID;",
            )
            .map_err(|_| "CUSTODY_BROKER_NONCE_DATABASE_SCHEMA_FAILED".to_string())?;
        Ok(Self {
            connection: Mutex::new(connection),
        })
    }
}

impl DurableProviderNonceStore for SqliteProviderNonceStore {
    fn claim(
        &self,
        peer_index: u8,
        nonce: &[u8; 32],
        expires_at_unix: u64,
    ) -> Result<bool, String> {
        if !(1..=3).contains(&peer_index) {
            return Err("CUSTODY_BROKER_NONCE_CLAIM_INVALID".to_string());
        }
        let now_unix = SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .map_err(|_| "CUSTODY_BROKER_CLOCK_INVALID".to_string())?
            .as_secs();
        if expires_at_unix <= now_unix {
            return Err("CUSTODY_BROKER_NONCE_ALREADY_EXPIRED".to_string());
        }
        let now = i64::try_from(now_unix)
            .map_err(|_| "CUSTODY_BROKER_NONCE_TIMESTAMP_INVALID".to_string())?;
        let expires = i64::try_from(expires_at_unix)
            .map_err(|_| "CUSTODY_BROKER_NONCE_TIMESTAMP_INVALID".to_string())?;

        let mut connection = self
            .connection
            .lock()
            .map_err(|_| "CUSTODY_BROKER_NONCE_DATABASE_LOCK_FAILED".to_string())?;
        let transaction = connection
            .transaction_with_behavior(TransactionBehavior::Immediate)
            .map_err(|_| "CUSTODY_BROKER_NONCE_DATABASE_BEGIN_FAILED".to_string())?;
        transaction
            .execute(
                "DELETE FROM custody_provider_nonce_claims WHERE expires_at_unix <= ?1",
                params![now],
            )
            .map_err(|_| "CUSTODY_BROKER_NONCE_DATABASE_CLEANUP_FAILED".to_string())?;
        let inserted = transaction
            .execute(
                "INSERT OR IGNORE INTO custody_provider_nonce_claims
                 (peer_index, nonce, expires_at_unix) VALUES (?1, ?2, ?3)",
                params![peer_index, nonce.as_slice(), expires],
            )
            .map_err(|_| "CUSTODY_BROKER_NONCE_DATABASE_INSERT_FAILED".to_string())?;
        transaction
            .commit()
            .map_err(|_| "CUSTODY_BROKER_NONCE_DATABASE_COMMIT_FAILED".to_string())?;
        Ok(inserted == 1)
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use tempfile::TempDir;

    #[test]
    fn claims_are_persistent_and_idempotent_across_connections() {
        let dir = TempDir::new().unwrap();
        let path = dir.path().join("provider-nonces.sqlite");
        let first = SqliteProviderNonceStore::open(&path).unwrap();
        let second = SqliteProviderNonceStore::open(&path).unwrap();
        let nonce = [0x42u8; 32];
        let expires = SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .unwrap()
            .as_secs()
            + 120;

        assert!(first.claim(2, &nonce, expires).unwrap());
        assert!(!second.claim(2, &nonce, expires).unwrap());
        assert!(second.claim(1, &nonce, expires).unwrap());
    }

    #[test]
    fn rejects_invalid_peer_and_expired_claims() {
        let dir = TempDir::new().unwrap();
        let store =
            SqliteProviderNonceStore::open(dir.path().join("provider-nonces.sqlite")).unwrap();
        assert_eq!(
            store.claim(4, &[1u8; 32], u64::MAX).unwrap_err(),
            "CUSTODY_BROKER_NONCE_CLAIM_INVALID"
        );
        assert_eq!(
            store.claim(1, &[1u8; 32], 1).unwrap_err(),
            "CUSTODY_BROKER_NONCE_ALREADY_EXPIRED"
        );
    }
}
