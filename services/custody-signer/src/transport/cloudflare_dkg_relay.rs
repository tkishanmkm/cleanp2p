use std::collections::BTreeMap;
use std::time::Duration;

use dkls23_core::protocols::PartyIndex;
use dkls23_secp256k1::PublicKeyPackage;
use ed25519_dalek::{Signature as Ed25519Sig, VerifyingKey};
use k256::elliptic_curve::group::GroupEncoding;
use reqwest::{Client, Url};
use serde::Serialize;
use sha2::{Digest, Sha256};

use crate::state::{DkgRelayDispatchRecord, DurableState};
use crate::transport::dkg_relay::{
    validate_phase2_outbox, validate_phase3_outbox, verify_dkg_relay_receipt, DkgRelayReceipt,
    RelayDispatch, MAX_OUTBOX_RESPONSE_BYTES,
};
use crate::transport::{parse_ed25519_verifying_key, sign_caller_rpc_ed25519};

const MAX_RECEIPT_BYTES: usize = 16 * 1024;
const RELAY_TIMEOUT: Duration = Duration::from_secs(15);

#[derive(Debug, Clone)]
pub struct CloudflareWorkerEndpoint {
    pub party_index: u8,
    pub base_url: Url,
}

pub struct CloudflareDkgRelayTransport {
    client: Client,
    endpoints: BTreeMap<u8, Url>,
    peer_keys: BTreeMap<u8, VerifyingKey>,
    gateway_key: ed25519_dalek::SigningKey,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct OutboxGetRequest<'a> {
    session_key: &'a str,
    phase: u8,
}

impl CloudflareDkgRelayTransport {
    /// Worker endpoints are a separate directory from native peer URLs.
    /// All three party endpoints and all three peer identities are mandatory.
    pub fn new(
        endpoints: Vec<CloudflareWorkerEndpoint>,
        peer_public_keys_hex: &BTreeMap<u8, String>,
        gateway_seed_hex: &str,
    ) -> Result<Self, String> {
        if endpoints.len() != 3 || peer_public_keys_hex.len() != 3 {
            return Err("CLOUDFLARE_DKG_RELAY_REQUIRES_THREE_PARTIES".into());
        }
        let mut endpoint_map = BTreeMap::new();
        let mut origins = std::collections::BTreeSet::new();
        for endpoint in endpoints {
            if !(1..=3).contains(&endpoint.party_index)
                || endpoint.base_url.scheme() != "https"
                || endpoint.base_url.host_str().is_none()
                || !endpoint.base_url.username().is_empty()
                || endpoint.base_url.password().is_some()
                || endpoint.base_url.query().is_some()
                || endpoint.base_url.fragment().is_some()
            {
                return Err("CLOUDFLARE_DKG_RELAY_ENDPOINT_INVALID".into());
            }
            let mut normalized = endpoint.base_url.clone();
            normalized.set_path("/");
            let origin = normalized
                .as_str()
                .trim_end_matches('/')
                .to_ascii_lowercase();
            if !origins.insert(origin)
                || endpoint_map
                    .insert(endpoint.party_index, normalized)
                    .is_some()
            {
                return Err("CLOUDFLARE_DKG_RELAY_ENDPOINT_DUPLICATE".into());
            }
        }
        if !(1..=3).all(|party| {
            endpoint_map.contains_key(&party) && peer_public_keys_hex.contains_key(&party)
        }) {
            return Err("CLOUDFLARE_DKG_RELAY_PARTY_DIRECTORY_INCOMPLETE".into());
        }
        let mut peer_keys = BTreeMap::new();
        for (party, public_key) in peer_public_keys_hex {
            if !(1..=3).contains(party) {
                return Err("CLOUDFLARE_DKG_RELAY_PEER_INDEX_INVALID".into());
            }
            peer_keys.insert(*party, parse_ed25519_verifying_key(public_key)?);
        }
        let gateway_key = crate::transport::parse_ed25519_signing_key(gateway_seed_hex)?;
        let _ = rustls::crypto::aws_lc_rs::default_provider().install_default();
        let client = Client::builder()
            .timeout(RELAY_TIMEOUT)
            .redirect(reqwest::redirect::Policy::none())
            .https_only(true)
            .build()
            .map_err(|e| format!("CLOUDFLARE_DKG_RELAY_HTTP_CLIENT_FAILED:{e}"))?;
        Ok(Self {
            client,
            endpoints: endpoint_map,
            peer_keys,
            gateway_key,
        })
    }

    /// Validate the complete outbox before making any delivery request.
    /// Only recipient-signed receipts can advance the durable four-ack gate.
    pub async fn relay_phase2(
        &self,
        db: &DurableState,
        session_id: &str,
        source_party: u8,
    ) -> Result<(), String> {
        if !(1..=3).contains(&source_party) || !(32..=128).contains(&session_id.len()) {
            return Err("CLOUDFLARE_DKG_RELAY_SESSION_INVALID".into());
        }
        let source_key = self
            .peer_keys
            .get(&source_party)
            .ok_or_else(|| "CLOUDFLARE_DKG_RELAY_SOURCE_IDENTITY_MISSING".to_string())?;
        let outbox_body = serde_json::to_string(&OutboxGetRequest {
            session_key: session_id,
            phase: 2,
        })
        .map_err(|e| format!("CLOUDFLARE_DKG_RELAY_OUTBOX_SERIALIZE_FAILED:{e}"))?;
        let outbox_response = self
            .post_gateway_rpc(
                source_party,
                session_id,
                "/rpc/dkg/outbox/get",
                &outbox_body,
                None,
            )
            .await?;
        if !outbox_response.status().is_success() {
            return Err(format!(
                "CLOUDFLARE_DKG_RELAY_OUTBOX_HTTP_{}",
                outbox_response.status().as_u16()
            ));
        }
        let raw_outbox = read_limited(outbox_response, MAX_OUTBOX_RESPONSE_BYTES).await?;
        let now_sec = chrono::Utc::now().timestamp();
        let dispatches =
            validate_phase2_outbox(&raw_outbox, session_id, source_party, source_key, now_sec)
                .map_err(|e| format!("CLOUDFLARE_DKG_RELAY_OUTBOX_REJECTED:{e}"))?;

        let records = dispatches
            .iter()
            .map(|dispatch| DkgRelayDispatchRecord {
                session_id: session_id.to_owned(),
                source_party,
                recipient_party: dispatch.recipient_party,
                path: dispatch.path.to_owned(),
                body_json: dispatch.body_json.clone(),
                peer_timestamp_sec: dispatch.peer_timestamp_sec,
                peer_nonce: dispatch.peer_nonce.clone(),
                peer_signature_hex: dispatch.peer_signature_hex.clone(),
            })
            .collect::<Vec<_>>();
        let reserved = db.reserve_dkg_relay_batch(
            session_id,
            source_party,
            &records,
            &chrono::Utc::now().to_rfc3339(),
        )?;

        for (dispatch, ledger_row) in dispatches.iter().zip(reserved.iter()) {
            if ledger_row.status == "ACKED" {
                continue;
            }
            self.deliver_one(
                db,
                session_id,
                source_party,
                dispatch,
                &ledger_row.dispatch_id,
            )
            .await?;
        }
        db.require_dkg_relay_batch_acknowledged(session_id, source_party)
    }

    /// Complete the transport handoff from phase 2 into phase 3 across the
    /// configured three-party roster. Phase 2 is fully relayed to every peer
    /// before any peer is asked to execute phase 3.
    pub async fn relay_phase2_then_phase3(
        &self,
        db: &DurableState,
        session_id: &str,
    ) -> Result<(), String> {
        for source_party in 1..=3 {
            self.relay_phase2(db, session_id, source_party).await?;
        }
        for source_party in 1..=3 {
            self.relay_phase3(db, session_id, source_party).await?;
        }
        // Phase 4 is only attempted after every phase-3 private/public dispatch
        // has an authenticated recipient receipt. Each peer commits its own
        // encrypted share and public metadata in its isolated Durable Object.
        let mut agreed_key: Option<(String, String)> = None;
        for party in 1..=3 {
            let completion = self.complete_phase4(db, session_id, party).await?;
            match &agreed_key {
                Some(expected) if expected != &completion => {
                    return Err("CLOUDFLARE_DKG_RELAY_PHASE4_CROSS_PEER_KEY_MISMATCH".into());
                }
                Some(_) => {}
                None => agreed_key = Some(completion),
            }
        }
        if agreed_key.is_none() {
            return Err("CLOUDFLARE_DKG_RELAY_PHASE4_NO_PEER_COMPLETION".into());
        }
        db.require_dkg_phase4_all_peers_completed(session_id)
            .map_err(|_| "CLOUDFLARE_DKG_RELAY_PHASE4_DURABLE_BARRIER_INCOMPLETE".to_string())?;
        Ok(())
    }

    /// Complete one peer's phase-4 transition. Execute is probed first because
    /// the Worker returns the committed response idempotently after a lost HTTP
    /// response/restarted gateway. Only a 409 (normally missing reservation)
    /// permits the create-only reservation path; ambiguous execution remains
    /// fail-closed at the Worker and cannot be repeated against consumed MPC state.
    pub async fn complete_phase4(
        &self,
        db: &DurableState,
        session_id: &str,
        party: u8,
    ) -> Result<(String, String), String> {
        if !(1..=3).contains(&party) || !(32..=128).contains(&session_id.len()) {
            return Err("CLOUDFLARE_DKG_RELAY_PHASE4_SESSION_INVALID".into());
        }
        let peer_vk = self
            .peer_keys
            .get(&party)
            .ok_or_else(|| "CLOUDFLARE_DKG_RELAY_PEER_IDENTITY_MISSING".to_string())?;
        // Phase 4 consumes the completed DKG state. Do not permit it to run
        // until every phase-3 private/public dispatch has a durable, verified
        // recipient acknowledgement in the local relay ledger.
        for phase3_source_party in 1..=3 {
            db.require_dkg_relay_batch_acknowledged(session_id, phase3_source_party)
                .map_err(|_| "CLOUDFLARE_DKG_RELAY_PHASE3_ACK_BARRIER_INCOMPLETE".to_string())?;
        }
        let request_body = serde_json::to_string(&OutboxGetRequest {
            session_key: session_id,
            phase: 4,
        })
        .map_err(|e| format!("CLOUDFLARE_DKG_RELAY_PHASE4_SERIALIZE_FAILED:{e}"))?;

        let first = self
            .post_gateway_rpc(
                party,
                session_id,
                "/rpc/dkg/phase4/execute",
                &request_body,
                None,
            )
            .await?;
        let first_status = first.status();
        if first_status.is_success() {
            let raw = read_limited(first, MAX_OUTBOX_RESPONSE_BYTES).await?;
            return Self::validate_and_record_phase4_completion(
                db, &raw, session_id, party, peer_vk,
            );
        }
        let _ = read_limited(first, 16 * 1024).await;
        if first_status.as_u16() != 409 {
            return Err(format!(
                "CLOUDFLARE_DKG_RELAY_PHASE4_EXECUTE_HTTP_{}",
                first_status.as_u16()
            ));
        }

        let reserve = self
            .post_gateway_rpc(
                party,
                session_id,
                "/rpc/dkg/phase4/reserve",
                &request_body,
                None,
            )
            .await?;
        if !reserve.status().is_success() {
            let status = reserve.status();
            let _ = read_limited(reserve, 16 * 1024).await;
            return Err(format!(
                "CLOUDFLARE_DKG_RELAY_PHASE4_RESERVE_HTTP_{}",
                status.as_u16()
            ));
        }
        let _ = read_limited(reserve, 16 * 1024).await?;

        let execute = self
            .post_gateway_rpc(
                party,
                session_id,
                "/rpc/dkg/phase4/execute",
                &request_body,
                None,
            )
            .await?;
        let status = execute.status();
        if !status.is_success() {
            let _ = read_limited(execute, 16 * 1024).await;
            return Err(format!(
                "CLOUDFLARE_DKG_RELAY_PHASE4_EXECUTE_HTTP_{}; completion not verified",
                status.as_u16()
            ));
        }
        let raw = read_limited(execute, MAX_OUTBOX_RESPONSE_BYTES).await?;
        Self::validate_and_record_phase4_completion(db, &raw, session_id, party, peer_vk)
    }

    fn validate_and_record_phase4_completion(
        db: &DurableState,
        raw: &[u8],
        session_id: &str,
        party: u8,
        peer_vk: &VerifyingKey,
    ) -> Result<(String, String), String> {
        let (key_id, public_key_hex) =
            Self::validate_phase4_completion(raw, session_id, party, peer_vk)?;
        let response_sha256 = hex::encode(Sha256::digest(raw));
        db.record_dkg_phase4_completion(
            session_id,
            party,
            &key_id,
            &public_key_hex,
            &response_sha256,
            &chrono::Utc::now().to_rfc3339(),
        )?;
        Ok((key_id, public_key_hex))
    }

    /// Advance and relay phase 3 only after every peer's phase-2 batch is
    /// durably acknowledged. The worker reservation is write-ahead and the
    /// execution endpoint is idempotent only through committed outbox replay.
    pub async fn relay_phase3(
        &self,
        db: &DurableState,
        session_id: &str,
        source_party: u8,
    ) -> Result<(), String> {
        if !(1..=3).contains(&source_party) || !(32..=128).contains(&session_id.len()) {
            return Err("CLOUDFLARE_DKG_RELAY_SESSION_INVALID".into());
        }
        // This method is public and may be invoked independently of the
        // phase2-then-phase3 wrapper. Enforce the global phase-2 delivery barrier
        // here too, so no caller can advance one peer while another peer still
        // has an unacknowledged phase-2 broadcast/private dispatch.
        for phase2_source_party in 1..=3 {
            db.require_dkg_relay_batch_acknowledged(session_id, phase2_source_party)
                .map_err(|_| "CLOUDFLARE_DKG_RELAY_PHASE2_ACK_BARRIER_INCOMPLETE".to_string())?;
        }
        let source_key = self
            .peer_keys
            .get(&source_party)
            .ok_or_else(|| "CLOUDFLARE_DKG_RELAY_SOURCE_IDENTITY_MISSING".to_string())?;
        let request_body = serde_json::to_string(&OutboxGetRequest {
            session_key: session_id,
            phase: 3,
        })
        .map_err(|e| format!("CLOUDFLARE_DKG_RELAY_PHASE3_SERIALIZE_FAILED:{e}"))?;

        // First inspect the committed outbox. This recovers safely when a prior
        // execute succeeded but its HTTP response was lost.
        let initial = self
            .post_gateway_rpc(
                source_party,
                session_id,
                "/rpc/dkg/outbox/get",
                &request_body,
                None,
            )
            .await?;
        let initial_status = initial.status();
        let mut raw = if initial_status.is_success() {
            Some(read_limited(initial, MAX_OUTBOX_RESPONSE_BYTES).await?)
        } else if initial_status.as_u16() == 404 {
            None
        } else {
            return Err(format!(
                "CLOUDFLARE_DKG_RELAY_PHASE3_INITIAL_OUTBOX_HTTP_{}",
                initial_status.as_u16()
            ));
        };

        if raw.is_none() {
            let reserve = self
                .post_gateway_rpc(
                    source_party,
                    session_id,
                    "/rpc/dkg/phase3/reserve",
                    &request_body,
                    None,
                )
                .await?;
            if !reserve.status().is_success() {
                return Err(format!(
                    "CLOUDFLARE_DKG_RELAY_PHASE3_RESERVE_HTTP_{}",
                    reserve.status().as_u16()
                ));
            }
            let _ = read_limited(reserve, 16 * 1024).await?;

            // Execution is one-shot. If its response is lost, only a committed
            // outbox read can establish success; never blindly execute twice.
            let execute = self
                .post_gateway_rpc(
                    source_party,
                    session_id,
                    "/rpc/dkg/phase3/execute",
                    &request_body,
                    None,
                )
                .await?;
            if execute.status().is_success() {
                let _ = read_limited(execute, MAX_OUTBOX_RESPONSE_BYTES).await?;
            } else {
                let status = execute.status();
                let _ = read_limited(execute, 16 * 1024).await;
                let recovery = self
                    .post_gateway_rpc(
                        source_party,
                        session_id,
                        "/rpc/dkg/outbox/get",
                        &request_body,
                        None,
                    )
                    .await?;
                if !recovery.status().is_success() {
                    return Err(format!(
                        "CLOUDFLARE_DKG_RELAY_PHASE3_EXECUTE_HTTP_{}; committed replay unavailable",
                        status.as_u16()
                    ));
                }
                raw = Some(read_limited(recovery, MAX_OUTBOX_RESPONSE_BYTES).await?);
            }

            if raw.is_none() {
                let committed = self
                    .post_gateway_rpc(
                        source_party,
                        session_id,
                        "/rpc/dkg/outbox/get",
                        &request_body,
                        None,
                    )
                    .await?;
                if !committed.status().is_success() {
                    return Err(format!(
                        "CLOUDFLARE_DKG_RELAY_PHASE3_COMMIT_NOT_AVAILABLE_HTTP_{}",
                        committed.status().as_u16()
                    ));
                }
                raw = Some(read_limited(committed, MAX_OUTBOX_RESPONSE_BYTES).await?);
            }
        }
        let raw =
            raw.ok_or_else(|| "CLOUDFLARE_DKG_RELAY_PHASE3_COMMITTED_OUTBOX_MISSING".to_string())?;
        let dispatches = validate_phase3_outbox(
            &raw,
            session_id,
            source_party,
            source_key,
            chrono::Utc::now().timestamp(),
        )
        .map_err(|e| format!("CLOUDFLARE_DKG_RELAY_PHASE3_OUTBOX_REJECTED:{e}"))?;
        let records = dispatches
            .iter()
            .map(|dispatch| DkgRelayDispatchRecord {
                session_id: session_id.to_owned(),
                source_party,
                recipient_party: dispatch.recipient_party,
                path: dispatch.path.to_owned(),
                body_json: dispatch.body_json.clone(),
                peer_timestamp_sec: dispatch.peer_timestamp_sec,
                peer_nonce: dispatch.peer_nonce.clone(),
                peer_signature_hex: dispatch.peer_signature_hex.clone(),
            })
            .collect::<Vec<_>>();
        let reserved = db.reserve_dkg_relay_batch(
            session_id,
            source_party,
            &records,
            &chrono::Utc::now().to_rfc3339(),
        )?;
        for (dispatch, ledger_row) in dispatches.iter().zip(reserved.iter()) {
            if ledger_row.status == "ACKED" {
                continue;
            }
            self.deliver_one(
                db,
                session_id,
                source_party,
                dispatch,
                &ledger_row.dispatch_id,
            )
            .await?;
        }
        db.require_dkg_relay_batch_acknowledged(session_id, source_party)
    }
    fn validate_phase4_completion(
        raw: &[u8],
        session_id: &str,
        party: u8,
        expected_peer_vk: &VerifyingKey,
    ) -> Result<(String, String), String> {
        let value: serde_json::Value = serde_json::from_slice(raw)
            .map_err(|_| "CLOUDFLARE_DKG_RELAY_PHASE4_RESPONSE_INVALID_JSON".to_string())?;
        let valid = value
            .get("schemaVersion")
            .and_then(serde_json::Value::as_u64)
            == Some(1)
            && value.get("sessionId").and_then(serde_json::Value::as_str) == Some(session_id)
            && value.get("partyIndex").and_then(serde_json::Value::as_u64) == Some(party as u64)
            && value.get("phase").and_then(serde_json::Value::as_u64) == Some(4)
            && value.get("threshold").and_then(serde_json::Value::as_u64) == Some(2)
            && value.get("shareCount").and_then(serde_json::Value::as_u64) == Some(3)
            && value.get("status").and_then(serde_json::Value::as_str) == Some("completed")
            && value
                .get("keyId")
                .and_then(serde_json::Value::as_str)
                .is_some_and(|v| !v.is_empty() && v.len() <= 128)
            && value
                .get("publicKeyHex")
                .and_then(serde_json::Value::as_str)
                .is_some_and(|v| v.len() == 66 && v.bytes().all(|b| b.is_ascii_hexdigit()))
            && value
                .get("chainCodeHex")
                .and_then(serde_json::Value::as_str)
                .is_some_and(|v| v.len() == 64 && v.bytes().all(|b| b.is_ascii_hexdigit()))
            && value
                .get("dklsSessionIdHex")
                .and_then(serde_json::Value::as_str)
                .is_some_and(|v| v.len() == 64 && v.bytes().all(|b| b.is_ascii_hexdigit()));
        if !valid {
            return Err("CLOUDFLARE_DKG_RELAY_PHASE4_COMPLETION_BINDING_INVALID".into());
        }
        let key_id = value
            .get("keyId")
            .and_then(serde_json::Value::as_str)
            .ok_or_else(|| "CLOUDFLARE_DKG_RELAY_PHASE4_KEY_ID_MISSING".to_string())?;
        let public_key = value
            .get("publicKeyHex")
            .and_then(serde_json::Value::as_str)
            .ok_or_else(|| "CLOUDFLARE_DKG_RELAY_PHASE4_PUBLIC_KEY_MISSING".to_string())?
            .to_ascii_lowercase();
        let chain_code_hex = value
            .get("chainCodeHex")
            .and_then(serde_json::Value::as_str)
            .ok_or_else(|| "CLOUDFLARE_DKG_RELAY_PHASE4_CHAIN_CODE_MISSING".to_string())?
            .to_ascii_lowercase();
        let dkls_session_id_hex = value
            .get("dklsSessionIdHex")
            .and_then(serde_json::Value::as_str)
            .ok_or_else(|| "CLOUDFLARE_DKG_RELAY_PHASE4_DKLS_SESSION_MISSING".to_string())?
            .to_ascii_lowercase();
        let public_package_hex = value
            .get("publicKeyPackageHex")
            .and_then(serde_json::Value::as_str)
            .ok_or_else(|| "CLOUDFLARE_DKG_RELAY_PHASE4_PUBLIC_PACKAGE_MISSING".to_string())?
            .to_ascii_lowercase();
        let pkg_bytes = hex::decode(&public_package_hex)
            .map_err(|_| "CLOUDFLARE_DKG_RELAY_PHASE4_PUBLIC_PACKAGE_HEX_INVALID".to_string())?;
        let pkg: PublicKeyPackage = postcard::from_bytes(&pkg_bytes)
            .map_err(|_| "CLOUDFLARE_DKG_RELAY_PHASE4_PUBLIC_PACKAGE_DECODE_FAILED".to_string())?;
        if pkg.threshold() != 2 || pkg.share_count() != 3 {
            return Err("CLOUDFLARE_DKG_RELAY_PHASE4_PUBLIC_PACKAGE_PARAMS_INVALID".into());
        }
        if hex::encode(pkg.verifying_key().to_bytes()) != public_key {
            return Err("CLOUDFLARE_DKG_RELAY_PHASE4_PUBLIC_PACKAGE_KEY_MISMATCH".into());
        }
        for idx in 1..=3u8 {
            let pi = PartyIndex::new(idx).map_err(|_| "CLOUDFLARE_DKG_RELAY_PARTY_INVALID")?;
            if pkg.verifying_share(pi).is_none() {
                return Err("CLOUDFLARE_DKG_RELAY_PHASE4_VERIFYING_SHARE_MISSING".into());
            }
        }
        let peer_pub_hex = value
            .get("peerPublicKeyHex")
            .and_then(serde_json::Value::as_str)
            .ok_or_else(|| "CLOUDFLARE_DKG_RELAY_PHASE4_PEER_PUBKEY_MISSING".to_string())?;
        if !peer_pub_hex.eq_ignore_ascii_case(&hex::encode(expected_peer_vk.to_bytes())) {
            return Err("CLOUDFLARE_DKG_RELAY_PHASE4_PEER_PUBKEY_MISMATCH".into());
        }
        let sig_hex = value
            .get("peerSignatureHex")
            .and_then(serde_json::Value::as_str)
            .ok_or_else(|| "CLOUDFLARE_DKG_RELAY_PHASE4_PEER_SIGNATURE_MISSING".to_string())?;
        let sig_bytes = hex::decode(sig_hex)
            .map_err(|_| "CLOUDFLARE_DKG_RELAY_PHASE4_PEER_SIGNATURE_HEX_INVALID".to_string())?;
        let sig = Ed25519Sig::from_slice(&sig_bytes)
            .map_err(|_| "CLOUDFLARE_DKG_RELAY_PHASE4_PEER_SIGNATURE_INVALID".to_string())?;
        let attestation_msg = format!(
            "wayones-cf-dkg-phase4-v1|{}|{}|{}|{}|{}|{}|{}",
            session_id,
            party,
            key_id,
            public_key,
            chain_code_hex,
            dkls_session_id_hex,
            public_package_hex
        );
        expected_peer_vk
            .verify_strict(attestation_msg.as_bytes(), &sig)
            .map_err(|_| "CLOUDFLARE_DKG_RELAY_PHASE4_PEER_SIGNATURE_VERIFY_FAILED".to_string())?;
        Ok((key_id.to_owned(), public_key.to_ascii_lowercase()))
    }

    async fn deliver_one(
        &self,
        db: &DurableState,
        session_id: &str,
        source_party: u8,
        dispatch: &RelayDispatch,
        dispatch_id: &str,
    ) -> Result<(), String> {
        let response = match self
            .post_gateway_rpc(
                dispatch.recipient_party,
                session_id,
                dispatch.path,
                &dispatch.body_json,
                Some((source_party, dispatch)),
            )
            .await
        {
            Ok(response) => response,
            Err(error) => {
                let _ = db.mark_dkg_relay_ambiguous(
                    dispatch_id,
                    "HTTP_DELIVERY_UNCERTAIN",
                    &chrono::Utc::now().to_rfc3339(),
                );
                return Err(error);
            }
        };
        let status = response.status();
        if !status.is_success() {
            let _ = db.mark_dkg_relay_ambiguous(
                dispatch_id,
                "RECIPIENT_HTTP_REJECTED",
                &chrono::Utc::now().to_rfc3339(),
            );
            return Err(format!(
                "CLOUDFLARE_DKG_RELAY_RECIPIENT_HTTP_{}",
                status.as_u16()
            ));
        }
        let raw_receipt = match read_limited(response, MAX_RECEIPT_BYTES).await {
            Ok(bytes) => bytes,
            Err(error) => {
                let _ = db.mark_dkg_relay_ambiguous(
                    dispatch_id,
                    "RECEIPT_READ_UNCERTAIN",
                    &chrono::Utc::now().to_rfc3339(),
                );
                return Err(error);
            }
        };
        let receipt: DkgRelayReceipt = match serde_json::from_slice(&raw_receipt) {
            Ok(value) => value,
            Err(_) => {
                let _ = db.mark_dkg_relay_ambiguous(
                    dispatch_id,
                    "RECEIPT_JSON_INVALID",
                    &chrono::Utc::now().to_rfc3339(),
                );
                return Err("CLOUDFLARE_DKG_RELAY_RECEIPT_JSON_INVALID".into());
            }
        };
        let recipient_key = self
            .peer_keys
            .get(&dispatch.recipient_party)
            .ok_or_else(|| "CLOUDFLARE_DKG_RELAY_RECIPIENT_IDENTITY_MISSING".to_string())?;
        let now_sec = chrono::Utc::now().timestamp();
        if let Err(error) = verify_dkg_relay_receipt(
            &receipt,
            dispatch,
            session_id,
            source_party,
            recipient_key,
            now_sec,
        ) {
            let _ = db.mark_dkg_relay_ambiguous(
                dispatch_id,
                "RECEIPT_SIGNATURE_INVALID",
                &chrono::Utc::now().to_rfc3339(),
            );
            return Err(format!("CLOUDFLARE_DKG_RELAY_RECEIPT_REJECTED:{error}"));
        }
        let response_hash = hex::encode(Sha256::digest(&raw_receipt));
        db.record_verified_dkg_relay_ack(
            dispatch_id,
            dispatch.recipient_party,
            status.as_u16(),
            &response_hash,
            &chrono::Utc::now().to_rfc3339(),
        )
    }

    async fn post_gateway_rpc(
        &self,
        target_party: u8,
        session_id: &str,
        path: &str,
        raw_body: &str,
        peer_origin: Option<(u8, &RelayDispatch)>,
    ) -> Result<reqwest::Response, String> {
        if !(1..=3).contains(&target_party)
            || !matches!(
                path,
                "/rpc/dkg/outbox/get"
                    | "/rpc/dkg/phase3/reserve"
                    | "/rpc/dkg/phase3/execute"
                    | "/rpc/dkg/phase4/reserve"
                    | "/rpc/dkg/phase4/execute"
                    | "/rpc/dkg/broadcast"
                    | "/rpc/dkg/private"
            )
        {
            return Err("CLOUDFLARE_DKG_RELAY_ROUTE_INVALID".into());
        }
        let base = self
            .endpoints
            .get(&target_party)
            .ok_or_else(|| format!("CLOUDFLARE_DKG_RELAY_PARTY_{target_party}_ENDPOINT_MISSING"))?;
        let url = base
            .join(path.trim_start_matches('/'))
            .map_err(|_| "CLOUDFLARE_DKG_RELAY_URL_INVALID".to_string())?;
        let timestamp = chrono::Utc::now().timestamp();
        let nonce = uuid::Uuid::new_v4().to_string();
        let signature = sign_caller_rpc_ed25519(
            &self.gateway_key,
            "gateway",
            target_party,
            timestamp,
            &nonce,
            session_id,
            raw_body,
        );
        let mut request = self
            .client
            .post(url)
            .header("Content-Type", "application/json")
            .header("X-Wayones-Caller-Role", "gateway")
            .header("X-Wayones-Target-Party", target_party.to_string())
            .header("X-Wayones-Caller-Timestamp", timestamp.to_string())
            .header("X-Wayones-Caller-Nonce", &nonce)
            .header("X-Wayones-Peer-Session", session_id)
            .header("X-Wayones-Caller-Ed25519-Sig", signature)
            .body(raw_body.to_owned());
        if let Some((source, dispatch)) = peer_origin {
            request = request
                .header("X-Wayones-Source-Party", source.to_string())
                .header("X-Wayones-Peer-Ed25519-Sig", &dispatch.peer_signature_hex)
                .header(
                    "X-Wayones-Peer-Timestamp",
                    dispatch.peer_timestamp_sec.to_string(),
                )
                .header("X-Wayones-Peer-Nonce", &dispatch.peer_nonce);
        }
        request
            .send()
            .await
            .map_err(|e| format!("CLOUDFLARE_DKG_RELAY_HTTP_UNAVAILABLE:{e}"))
    }
}

async fn read_limited(
    mut response: reqwest::Response,
    max_bytes: usize,
) -> Result<Vec<u8>, String> {
    if response
        .content_length()
        .is_some_and(|length| length > max_bytes as u64)
    {
        return Err("CLOUDFLARE_DKG_RELAY_RESPONSE_TOO_LARGE".into());
    }
    let mut bytes = Vec::new();
    while let Some(chunk) = response
        .chunk()
        .await
        .map_err(|e| format!("CLOUDFLARE_DKG_RELAY_RESPONSE_READ_FAILED:{e}"))?
    {
        if bytes.len().saturating_add(chunk.len()) > max_bytes {
            return Err("CLOUDFLARE_DKG_RELAY_RESPONSE_TOO_LARGE".into());
        }
        bytes.extend_from_slice(&chunk);
    }
    if bytes.is_empty() {
        return Err("CLOUDFLARE_DKG_RELAY_RESPONSE_EMPTY".into());
    }
    Ok(bytes)
}

#[cfg(test)]
mod tests {
    use super::*;
    use ed25519_dalek::SigningKey;

    fn keys() -> BTreeMap<u8, String> {
        (1u8..=3)
            .map(|party| {
                let key = SigningKey::from_bytes(&[party; 32]);
                (party, hex::encode(key.verifying_key().to_bytes()))
            })
            .collect()
    }

    fn endpoints() -> Vec<CloudflareWorkerEndpoint> {
        (1u8..=3)
            .map(|party| CloudflareWorkerEndpoint {
                party_index: party,
                base_url: Url::parse(&format!("https://party-{party}.workers.dev")).unwrap(),
            })
            .collect()
    }

    #[test]
    fn phase4_completion_requires_exact_session_party_phase_and_public_key() {
        use dkls23_core::protocols::{Parameters, PartyIndex};
        use ed25519_dalek::{Signer as _, SigningKey};
        use k256::{AffinePoint, ProjectivePoint, Scalar};

        let signing_key = SigningKey::from_bytes(&[0x22; 32]);
        let verifying_key = signing_key.verifying_key();
        let pk = (ProjectivePoint::GENERATOR * Scalar::from(7u64)).to_affine();
        let pk_hex = hex::encode(pk.to_bytes());
        let mut shares = BTreeMap::new();
        for idx in 1..=3u8 {
            let pt: AffinePoint =
                (ProjectivePoint::GENERATOR * Scalar::from(u64::from(idx) + 10)).to_affine();
            shares.insert(PartyIndex::new(idx).unwrap(), pt);
        }
        let pkg = PublicKeyPackage::new(pk, shares, Parameters::new(2, 3).unwrap());
        let pkg_hex = hex::encode(postcard::to_allocvec(&pkg).unwrap());
        let session_id = "session_0123456789abcdef0123456789";
        let key_id = "wayones-mainnet-01";
        let cc_hex = "aa".repeat(32);
        let dkls_sid_hex = "bb".repeat(32);
        let msg = format!(
            "wayones-cf-dkg-phase4-v1|{session_id}|2|{key_id}|{pk_hex}|{cc_hex}|{dkls_sid_hex}|{pkg_hex}"
        );
        let sig_hex = hex::encode(signing_key.sign(msg.as_bytes()).to_bytes());

        let valid = serde_json::json!({
            "schemaVersion": 1,
            "status": "completed",
            "phase": 4,
            "keyId": key_id,
            "sessionId": session_id,
            "partyIndex": 2,
            "threshold": 2,
            "shareCount": 3,
            "publicKeyHex": pk_hex,
            "chainCodeHex": cc_hex,
            "dklsSessionIdHex": dkls_sid_hex,
            "publicKeyPackageHex": pkg_hex,
            "peerPublicKeyHex": hex::encode(verifying_key.to_bytes()),
            "peerSignatureHex": sig_hex,
        });
        let encoded = serde_json::to_vec(&valid).unwrap();
        assert!(CloudflareDkgRelayTransport::validate_phase4_completion(
            &encoded,
            session_id,
            2,
            &verifying_key,
        )
        .is_ok());

        let mut wrong_party = valid.clone();
        wrong_party["partyIndex"] = serde_json::json!(3);
        assert_eq!(
            CloudflareDkgRelayTransport::validate_phase4_completion(
                &serde_json::to_vec(&wrong_party).unwrap(),
                session_id,
                2,
                &verifying_key,
            )
            .unwrap_err(),
            "CLOUDFLARE_DKG_RELAY_PHASE4_COMPLETION_BINDING_INVALID"
        );

        let mut wrong_session = valid.clone();
        wrong_session["sessionId"] = serde_json::json!("session_other_0123456789abcdef0123");
        assert!(CloudflareDkgRelayTransport::validate_phase4_completion(
            &serde_json::to_vec(&wrong_session).unwrap(),
            session_id,
            2,
            &verifying_key,
        )
        .is_err());

        let mut malformed_key = valid.clone();
        malformed_key["publicKeyHex"] = serde_json::json!("not-a-public-key");
        assert!(CloudflareDkgRelayTransport::validate_phase4_completion(
            &serde_json::to_vec(&malformed_key).unwrap(),
            session_id,
            2,
            &verifying_key,
        )
        .is_err());

        let mut tampered_sig = valid.clone();
        tampered_sig["peerSignatureHex"] = serde_json::json!("ff".repeat(64));
        assert_eq!(
            CloudflareDkgRelayTransport::validate_phase4_completion(
                &serde_json::to_vec(&tampered_sig).unwrap(),
                session_id,
                2,
                &verifying_key,
            )
            .unwrap_err(),
            "CLOUDFLARE_DKG_RELAY_PHASE4_PEER_SIGNATURE_VERIFY_FAILED"
        );
    }

    #[test]
    fn phase4_completion_rejects_invalid_json_and_incomplete_metadata() {
        let vk = ed25519_dalek::SigningKey::from_bytes(&[0x33; 32]).verifying_key();
        assert_eq!(
            CloudflareDkgRelayTransport::validate_phase4_completion(
                b"not-json",
                "session_0123456789abcdef0123456789",
                1,
                &vk,
            )
            .unwrap_err(),
            "CLOUDFLARE_DKG_RELAY_PHASE4_RESPONSE_INVALID_JSON"
        );
        let incomplete = serde_json::json!({
            "status": "completed",
            "phase": 4,
            "sessionId": "session_0123456789abcdef0123456789",
            "partyIndex": 1,
            "keyId": "wayones-mainnet-01",
        });
        assert!(CloudflareDkgRelayTransport::validate_phase4_completion(
            &serde_json::to_vec(&incomplete).unwrap(),
            "session_0123456789abcdef0123456789",
            1,
            &vk,
        )
        .is_err());
    }

    #[test]
    fn worker_directory_requires_three_unique_https_endpoints_and_peer_keys() {
        let gateway_seed = hex::encode([9u8; 32]);
        assert!(CloudflareDkgRelayTransport::new(endpoints(), &keys(), &gateway_seed).is_ok());

        let mut incomplete = endpoints();
        incomplete.pop();
        assert_eq!(
            CloudflareDkgRelayTransport::new(incomplete, &keys(), &gateway_seed)
                .err()
                .as_deref(),
            Some("CLOUDFLARE_DKG_RELAY_REQUIRES_THREE_PARTIES")
        );

        let mut insecure = endpoints();
        insecure[1].base_url = Url::parse("http://party-2.example.test").unwrap();
        assert_eq!(
            CloudflareDkgRelayTransport::new(insecure, &keys(), &gateway_seed)
                .err()
                .as_deref(),
            Some("CLOUDFLARE_DKG_RELAY_ENDPOINT_INVALID")
        );

        let mut duplicate = endpoints();
        duplicate[2].base_url = duplicate[1].base_url.clone();
        assert_eq!(
            CloudflareDkgRelayTransport::new(duplicate, &keys(), &gateway_seed)
                .err()
                .as_deref(),
            Some("CLOUDFLARE_DKG_RELAY_ENDPOINT_DUPLICATE")
        );
    }
}

#[cfg(test)]
mod three_party_relay_harness_tests {
    use super::*;
    use ed25519_dalek::{Signer, SigningKey};
    use sha2::{Digest, Sha256};

    const SESSION: &str = "session_0123456789abcdef0123456789";

    fn dispatches() -> Vec<RelayDispatch> {
        let mut result = Vec::new();
        for recipient in [2u8, 3u8] {
            for path in ["/rpc/dkg/broadcast", "/rpc/dkg/private"] {
                result.push(RelayDispatch {
                    recipient_party: recipient,
                    path,
                    body_json: format!(
                        r#"{{"sessionKey":"{SESSION}","recipient":{recipient},"path":"{path}","phase":2}}"#
                    ),
                    peer_timestamp_sec: 1_800_000_000,
                    peer_nonce: format!("nonce_{recipient}_{}", if path.ends_with("private") { "p" } else { "b" }),
                    peer_signature_hex: "ab".repeat(64),
                });
            }
        }
        result
    }

    fn signed_receipt(dispatch: &RelayDispatch, recipient_key: &SigningKey) -> DkgRelayReceipt {
        let body_sha256 = hex::encode(Sha256::digest(dispatch.body_json.as_bytes()));
        let accepted_at_sec = 1_800_000_010;
        let message = format!(
            "wayones-dkg-relay-receipt-v1|{SESSION}|1|{}|{}|{}|{}|{}|{accepted_at_sec}",
            dispatch.recipient_party,
            dispatch.path,
            dispatch.peer_timestamp_sec,
            dispatch.peer_nonce,
            body_sha256
        );
        DkgRelayReceipt {
            session_id: SESSION.to_owned(),
            source_party: 1,
            recipient_party: dispatch.recipient_party,
            path: dispatch.path.to_owned(),
            peer_timestamp_sec: dispatch.peer_timestamp_sec,
            peer_nonce: dispatch.peer_nonce.clone(),
            body_sha256,
            accepted_at_sec,
            receipt_signature_hex: hex::encode(recipient_key.sign(message.as_bytes()).to_bytes()),
        }
    }

    fn reserve(
        db: &DurableState,
        dispatches: &[RelayDispatch],
    ) -> Vec<crate::state::DkgRelayDeliveryRecord> {
        let rows = dispatches
            .iter()
            .map(|dispatch| DkgRelayDispatchRecord {
                session_id: SESSION.to_owned(),
                source_party: 1,
                recipient_party: dispatch.recipient_party,
                path: dispatch.path.to_owned(),
                body_json: dispatch.body_json.clone(),
                peer_timestamp_sec: dispatch.peer_timestamp_sec,
                peer_nonce: dispatch.peer_nonce.clone(),
                peer_signature_hex: dispatch.peer_signature_hex.clone(),
            })
            .collect::<Vec<_>>();
        db.reserve_dkg_relay_batch(SESSION, 1, &rows, "harness-reserve")
            .unwrap()
    }

    #[test]
    fn three_party_harness_requires_all_four_verified_receipts_and_replays_identically() {
        let db = DurableState::open_in_memory_test_only().unwrap();
        let dispatches = dispatches();
        assert_eq!(dispatches.len(), 4);
        let rows = reserve(&db, &dispatches);
        let recipient_keys = [
            SigningKey::from_bytes(&[2u8; 32]),
            SigningKey::from_bytes(&[3u8; 32]),
        ];

        // Model the recipient's durable receipt cache after inbox acceptance.
        // A lost HTTP response is retried with the same dispatch and same receipt.
        let mut cached_receipts = BTreeMap::<String, Vec<u8>>::new();
        for (index, (dispatch, row)) in dispatches.iter().zip(rows.iter()).enumerate() {
            if index == 3 {
                assert_eq!(
                    db.require_dkg_relay_batch_acknowledged(SESSION, 1),
                    Err("CUSTODY_DKG_RELAY_ACK_QUORUM_INCOMPLETE".into())
                );
            }
            let key = &recipient_keys[(dispatch.recipient_party - 2) as usize];
            let receipt = signed_receipt(dispatch, key);
            let encoded = serde_json::to_vec(&receipt).unwrap();
            cached_receipts.insert(row.dispatch_id.clone(), encoded.clone());

            // Simulate response loss: retry returns byte-identical cached proof.
            let retried = cached_receipts.get(&row.dispatch_id).unwrap();
            assert_eq!(retried, &encoded);
            let decoded: DkgRelayReceipt = serde_json::from_slice(retried).unwrap();
            let body_hash = verify_dkg_relay_receipt(
                &decoded,
                dispatch,
                SESSION,
                1,
                &key.verifying_key(),
                1_800_000_010,
            )
            .unwrap();
            db.record_verified_dkg_relay_ack(
                &row.dispatch_id,
                dispatch.recipient_party,
                200,
                &hex::encode(Sha256::digest(retried)),
                "harness-ack",
            )
            .unwrap();
            assert_eq!(body_hash, row.body_sha256);
        }
        db.require_dkg_relay_batch_acknowledged(SESSION, 1).unwrap();
    }

    #[test]
    fn three_party_harness_partial_or_wrong_recipient_receipt_never_satisfies_gate() {
        let db = DurableState::open_in_memory_test_only().unwrap();
        let dispatches = dispatches();
        let rows = reserve(&db, &dispatches);
        let recipient_keys = [
            SigningKey::from_bytes(&[2u8; 32]),
            SigningKey::from_bytes(&[3u8; 32]),
        ];

        for (index, (dispatch, row)) in dispatches.iter().zip(rows.iter()).enumerate() {
            if index == 3 {
                break; // Simulate recipient timeout / lost response with no receipt.
            }
            let key = &recipient_keys[(dispatch.recipient_party - 2) as usize];
            let mut receipt = signed_receipt(dispatch, key);
            if index == 1 {
                receipt.recipient_party = 3; // signed payload no longer matches dispatch.
                assert!(verify_dkg_relay_receipt(
                    &receipt,
                    dispatch,
                    SESSION,
                    1,
                    &key.verifying_key(),
                    1_800_000_010,
                )
                .is_err());
                continue;
            }
            let encoded = serde_json::to_vec(&receipt).unwrap();
            verify_dkg_relay_receipt(
                &receipt,
                dispatch,
                SESSION,
                1,
                &key.verifying_key(),
                1_800_000_010,
            )
            .unwrap();
            db.record_verified_dkg_relay_ack(
                &row.dispatch_id,
                dispatch.recipient_party,
                200,
                &hex::encode(Sha256::digest(encoded)),
                "harness-ack",
            )
            .unwrap();
        }
        assert_eq!(
            db.require_dkg_relay_batch_acknowledged(SESSION, 1),
            Err("CUSTODY_DKG_RELAY_ACK_QUORUM_INCOMPLETE".into())
        );
    }

    #[test]
    fn three_party_harness_rejects_stale_receipt_even_when_signature_is_valid() {
        let dispatch = dispatches().remove(0);
        let key = SigningKey::from_bytes(&[2u8; 32]);
        let receipt = signed_receipt(&dispatch, &key);
        assert_eq!(
            verify_dkg_relay_receipt(
                &receipt,
                &dispatch,
                SESSION,
                1,
                &key.verifying_key(),
                1_800_000_100,
            ),
            Err("DKG_RELAY_RECEIPT_BINDING_INVALID")
        );
    }
}
