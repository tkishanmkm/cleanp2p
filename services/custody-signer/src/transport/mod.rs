use std::collections::BTreeMap;
use std::future::Future;
use std::pin::Pin;
use std::sync::Arc;
use std::time::Duration;

use dkls23_core::protocols::signing::{Broadcast3to4, TransmitPhase1to2, TransmitPhase2to3};
use hmac::{Hmac, Mac};
use k256::{AffinePoint, Secp256k1};
use rand::RngExt;
use serde::{Deserialize, Serialize};
use sha2::Sha256;
use subtle::ConstantTimeEq;

use crate::config::PeerEndpointConfig;
use crate::policy::SigningIntentContract;

type HmacSha256 = Hmac<Sha256>;

pub const MAX_PEER_MESSAGE_BYTES: usize = 262_144;

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PeerRound1Request {
    pub session_key: String,
    pub sign_id_hex: String,
    pub key_id: String,
    pub intent_digest: String,
    pub intent: SigningIntentContract,
    pub counterparties: Vec<u8>,
    pub task_index: usize,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PeerRound1Response {
    pub party_index: u8,
    pub derived_pk_hex: String,
    pub transmit_1to2: Vec<TransmitPhase1to2>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PeerRound2Request {
    pub session_key: String,
    pub received_1to2: Vec<TransmitPhase1to2>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PeerRound2Response {
    pub party_index: u8,
    pub transmit_2to3: Vec<TransmitPhase2to3<Secp256k1>>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PeerRound3Request {
    pub session_key: String,
    pub received_2to3: Vec<TransmitPhase2to3<Secp256k1>>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PeerRound3Response {
    pub party_index: u8,
    pub x_coord_hex: String,
    pub broadcast_3to4: Broadcast3to4<Secp256k1>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PeerRound4Request {
    pub session_key: String,
    pub broadcasts: Vec<Broadcast3to4<Secp256k1>>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PeerRound4Response {
    pub party_index: u8,
    pub r_hex: String,
    pub s_hex: String,
    pub recovery_id: u8,
}

pub type BoxFuture<'a, T> = Pin<Box<dyn Future<Output = T> + Send + 'a>>;

pub trait PeerTransport: Send + Sync {
    fn round1<'a>(
        &'a self,
        party_index: u8,
        req: PeerRound1Request,
    ) -> BoxFuture<'a, Result<PeerRound1Response, String>>;

    fn round2<'a>(
        &'a self,
        party_index: u8,
        req: PeerRound2Request,
    ) -> BoxFuture<'a, Result<PeerRound2Response, String>>;

    fn round3<'a>(
        &'a self,
        party_index: u8,
        req: PeerRound3Request,
    ) -> BoxFuture<'a, Result<PeerRound3Response, String>>;

    fn round4<'a>(
        &'a self,
        party_index: u8,
        req: PeerRound4Request,
    ) -> BoxFuture<'a, Result<PeerRound4Response, String>>;
}

pub fn sign_peer_rpc_hmac(secret: &str, ts_sec: i64, session_key: &str, body: &str) -> String {
    let mut mac = <HmacSha256 as hmac::KeyInit>::new_from_slice(secret.as_bytes())
        .expect("HMAC accepts any key length");
    mac.update(format!("{ts_sec}.{session_key}.{body}").as_bytes());
    hex::encode(mac.finalize().into_bytes())
}

pub fn verify_peer_rpc_hmac(
    secret: &str,
    ts_sec: i64,
    session_key: &str,
    body: &str,
    provided_hex: &str,
    now_sec: i64,
) -> bool {
    if (now_sec - ts_sec).abs() > 30 {
        return false;
    }
    let expected = sign_peer_rpc_hmac(secret, ts_sec, session_key, body);
    let Ok(a) = hex::decode(expected) else {
        return false;
    };
    let Ok(b) = hex::decode(provided_hex.trim()) else {
        return false;
    };
    a.len() == b.len() && a.ct_eq(&b).unwrap_u8() == 1
}

pub struct HttpPeerTransport {
    client: reqwest::Client,
    peers: BTreeMap<u8, String>,
    peer_auth_secret: String,
}

impl HttpPeerTransport {
    pub fn new(
        peer_configs: &[PeerEndpointConfig],
        peer_auth_secret: String,
        ca_cert_pem: Option<&[u8]>,
        client_identity_pem: Option<&[u8]>,
    ) -> Result<Self, String> {
        let _ = rustls::crypto::ring::default_provider().install_default();
        let mut builder = reqwest::Client::builder()
            .timeout(Duration::from_secs(10))
            .redirect(reqwest::redirect::Policy::none());

        if let Some(ca_pem) = ca_cert_pem {
            let cert = reqwest::Certificate::from_pem(ca_pem)
                .map_err(|e| format!("PEER_TRANSPORT_CA_INVALID:{e}"))?;
            builder = builder.add_root_certificate(cert);
        }
        if let Some(id_pem) = client_identity_pem {
            let identity = reqwest::Identity::from_pem(id_pem)
                .map_err(|e| format!("PEER_TRANSPORT_IDENTITY_INVALID:{e}"))?;
            builder = builder.identity(identity);
        }

        let client = builder
            .build()
            .map_err(|e| format!("PEER_TRANSPORT_HTTP_BUILD_FAILED:{e}"))?;

        let mut peers = BTreeMap::new();
        for p in peer_configs {
            peers.insert(
                p.party_index,
                p.base_url.trim().trim_end_matches('/').to_string(),
            );
        }

        Ok(Self {
            client,
            peers,
            peer_auth_secret,
        })
    }

    async fn post_json<Req: Serialize, Resp: for<'de> Deserialize<'de>>(
        &self,
        party_index: u8,
        path: &str,
        session_key: &str,
        req: &Req,
    ) -> Result<Resp, String> {
        let base = self
            .peers
            .get(&party_index)
            .ok_or_else(|| format!("PEER_{party_index}_NOT_CONFIGURED"))?;
        let url = format!("{base}{path}");
        let body = serde_json::to_string(req)
            .map_err(|e| format!("PEER_RPC_SERIALIZE_FAILED:{e}"))?;
        if body.len() > MAX_PEER_MESSAGE_BYTES {
            return Err("PEER_RPC_PAYLOAD_TOO_LARGE".to_string());
        }
        let ts = chrono::Utc::now().timestamp();
        let sig = sign_peer_rpc_hmac(&self.peer_auth_secret, ts, session_key, &body);

        let resp = self
            .client
            .post(&url)
            .header("Content-Type", "application/json")
            .header("X-Wayones-Peer-Timestamp", ts.to_string())
            .header("X-Wayones-Peer-Session", session_key)
            .header("X-Wayones-Peer-Signature", sig)
            .body(body)
            .send()
            .await
            .map_err(|e| format!("PEER_{party_index}_HTTP_UNAVAILABLE:{e}"))?;

        let status = resp.status();
        let raw_resp = resp
            .bytes()
            .await
            .map_err(|e| format!("PEER_{party_index}_BODY_READ_FAILED:{e}"))?;
        if raw_resp.len() > MAX_PEER_MESSAGE_BYTES {
            return Err("PEER_RPC_RESPONSE_TOO_LARGE".to_string());
        }
        if !status.is_success() {
            return Err(format!("PEER_{party_index}_REJECTED_HTTP_{}", status.as_u16()));
        }
        serde_json::from_slice(&raw_resp)
            .map_err(|e| format!("PEER_{party_index}_RESPONSE_INVALID:{e}"))
    }
}

impl PeerTransport for HttpPeerTransport {
    fn round1<'a>(
        &'a self,
        party_index: u8,
        req: PeerRound1Request,
    ) -> BoxFuture<'a, Result<PeerRound1Response, String>> {
        Box::pin(async move {
            let sk = req.session_key.clone();
            self.post_json(party_index, "/peer/sign/round1", &sk, &req).await
        })
    }

    fn round2<'a>(
        &'a self,
        party_index: u8,
        req: PeerRound2Request,
    ) -> BoxFuture<'a, Result<PeerRound2Response, String>> {
        Box::pin(async move {
            let sk = req.session_key.clone();
            self.post_json(party_index, "/peer/sign/round2", &sk, &req).await
        })
    }

    fn round3<'a>(
        &'a self,
        party_index: u8,
        req: PeerRound3Request,
    ) -> BoxFuture<'a, Result<PeerRound3Response, String>> {
        Box::pin(async move {
            let sk = req.session_key.clone();
            self.post_json(party_index, "/peer/sign/round3", &sk, &req).await
        })
    }

    fn round4<'a>(
        &'a self,
        party_index: u8,
        req: PeerRound4Request,
    ) -> BoxFuture<'a, Result<PeerRound4Response, String>> {
        Box::pin(async move {
            let sk = req.session_key.clone();
            self.post_json(party_index, "/peer/sign/round4", &sk, &req).await
        })
    }
}

/// Runs an authenticated interactive DKLs23 threshold signature session across `quorum_peers`
/// (e.g. `[1, 2]` or `[1, 3]` or `[2, 3]`) using `transport`. Coordinator NEVER sees key shares!
pub async fn coordinate_distributed_signature(
    transport: &Arc<dyn PeerTransport>,
    quorum_peers: &[u8],
    key_id: &str,
    intent_digest: &str,
    intent: &SigningIntentContract,
    task_index: usize,
    base_session_id: &str,
) -> Result<(AffinePoint, ([u8; 32], [u8; 32], u8)), String> {
    if quorum_peers.len() < 2 {
        return Err("COORDINATOR_QUORUM_BELOW_THRESHOLD".to_string());
    }

    let mut sign_id_bytes = [0u8; 32];
    rand::rng().fill(&mut sign_id_bytes);
    let sign_id_hex = hex::encode(sign_id_bytes);

    let mut round1_outputs = BTreeMap::new();
    let mut expected_pk_hex: Option<String> = None;

    for &party_idx in quorum_peers {
        let counterparties: Vec<u8> = quorum_peers
            .iter()
            .copied()
            .filter(|&p| p != party_idx)
            .collect();
        let session_key = format!("{base_session_id}:t{task_index}:p{party_idx}");
        let resp = transport
            .round1(
                party_idx,
                PeerRound1Request {
                    session_key,
                    sign_id_hex: sign_id_hex.clone(),
                    key_id: key_id.to_string(),
                    intent_digest: intent_digest.to_string(),
                    intent: intent.clone(),
                    counterparties,
                    task_index,
                },
            )
            .await?;

        if resp.party_index != party_idx {
            return Err("COORDINATOR_PEER_INDEX_MISMATCH".to_string());
        }
        if let Some(ref existing_pk) = expected_pk_hex {
            if existing_pk != &resp.derived_pk_hex {
                return Err("COORDINATOR_PEER_PUBKEY_DISAGREEMENT".to_string());
            }
        } else {
            expected_pk_hex = Some(resp.derived_pk_hex.clone());
        }
        round1_outputs.insert(party_idx, resp.transmit_1to2);
    }

    let pk_hex = expected_pk_hex.ok_or_else(|| "COORDINATOR_NO_PUBKEY".to_string())?;
    let pk_bytes = hex::decode(&pk_hex).map_err(|_| "COORDINATOR_PK_HEX_INVALID")?;
    let derived_pk = *k256::PublicKey::from_sec1_bytes(&pk_bytes)
        .map_err(|_| "COORDINATOR_PK_DECODE_FAILED")?
        .as_affine();

    let all_tx1: Vec<TransmitPhase1to2> = round1_outputs.into_values().flatten().collect();
    let mut all_tx2: Vec<TransmitPhase2to3<Secp256k1>> = Vec::new();

    for &party_idx in quorum_peers {
        let dest_msgs: Vec<TransmitPhase1to2> = all_tx1
            .iter()
            .filter(|m| m.parties.receiver.as_u8() == party_idx)
            .cloned()
            .collect();
        let session_key = format!("{base_session_id}:t{task_index}:p{party_idx}");
        let resp2 = transport
            .round2(
                party_idx,
                PeerRound2Request {
                    session_key,
                    received_1to2: dest_msgs,
                },
            )
            .await?;
        all_tx2.extend(resp2.transmit_2to3);
    }

    let mut broadcasts: Vec<Broadcast3to4<Secp256k1>> = Vec::with_capacity(quorum_peers.len());
    for &party_idx in quorum_peers {
        let dest_msgs: Vec<TransmitPhase2to3<Secp256k1>> = all_tx2
            .iter()
            .filter(|m| m.parties.receiver.as_u8() == party_idx)
            .cloned()
            .collect();
        let session_key = format!("{base_session_id}:t{task_index}:p{party_idx}");
        let resp3 = transport
            .round3(
                party_idx,
                PeerRound3Request {
                    session_key,
                    received_2to3: dest_msgs,
                },
            )
            .await?;
        broadcasts.push(resp3.broadcast_3to4);
    }

    let leader = quorum_peers[0];
    let leader_session = format!("{base_session_id}:t{task_index}:p{leader}");
    let resp4 = transport
        .round4(
            leader,
            PeerRound4Request {
                session_key: leader_session,
                broadcasts,
            },
        )
        .await?;

    let r_vec = hex::decode(&resp4.r_hex).map_err(|_| "COORDINATOR_R_HEX_INVALID")?;
    let s_vec = hex::decode(&resp4.s_hex).map_err(|_| "COORDINATOR_S_HEX_INVALID")?;
    if r_vec.len() != 32 || s_vec.len() != 32 {
        return Err("COORDINATOR_SIG_LEN_INVALID".to_string());
    }
    let mut r = [0u8; 32];
    let mut s = [0u8; 32];
    r.copy_from_slice(&r_vec);
    s.copy_from_slice(&s_vec);

    Ok((derived_pk, (r, s, resp4.recovery_id)))
}
