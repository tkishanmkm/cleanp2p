use crate::share_store::{
    import_cloudflare_dkg_share_with_unwrapper, CloudflareDkgShareEnvelope,
    CloudflareShareUnwrapper, SealedShareEnvelope, ShareProtectionProvider,
};
use ed25519_dalek::{Signer, SigningKey};
use reqwest::{Client, Url};
use serde::Serialize;
use sha2::{Digest, Sha256};
use std::path::Path;
use std::time::Duration;

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct FetchBody<'a> {
    session_key: &'a str,
    key_id: &'a str,
    party_index: u8,
}

pub struct CloudflareDkgShareFetchClient {
    client: Client,
    endpoint: Url,
    party: u8,
    signing_key: SigningKey,
}

impl CloudflareDkgShareFetchClient {
    pub fn new(party: u8, mut base: Url, signing_key: SigningKey) -> Result<Self, String> {
        if !(1..=3).contains(&party)
            || base.scheme() != "https"
            || base.host_str().is_none()
            || !base.username().is_empty()
            || base.password().is_some()
            || base.query().is_some()
            || base.fragment().is_some()
        {
            return Err("CLOUDFLARE_DKG_SHARE_ENDPOINT_INVALID".into());
        }
        base.set_path("/");
        let endpoint = base
            .join("rpc/dkg/share/get")
            .map_err(|_| "CLOUDFLARE_DKG_SHARE_ENDPOINT_INVALID".to_string())?;
        let _ = rustls::crypto::aws_lc_rs::default_provider().install_default();
        let client = Client::builder()
            .timeout(Duration::from_secs(15))
            .redirect(reqwest::redirect::Policy::none())
            .https_only(true)
            .build()
            .map_err(|e| format!("CLOUDFLARE_DKG_SHARE_HTTP_CLIENT_FAILED:{e}"))?;
        Ok(Self {
            client,
            endpoint,
            party,
            signing_key,
        })
    }

    /// Returns only the encrypted envelope. Import is withheld until per-peer
    /// Cloudflare wrapping keys exist; the current Worker key is shared.
    pub async fn fetch_envelope(
        &self,
        session: &str,
        key_id: &str,
    ) -> Result<CloudflareDkgShareEnvelope, String> {
        self.fetch_envelope_with_bytes(session, key_id)
            .await
            .map(|(envelope, _canonical_bytes)| envelope)
    }

    /// Fetches and validates the envelope, returning its exact bounded HTTP
    /// response bytes for durable import-receipt binding. Callers must hash
    /// these bytes before any HSM unwrap; do not reserialize for the receipt.
    pub async fn fetch_envelope_with_bytes(
        &self,
        session: &str,
        key_id: &str,
    ) -> Result<(CloudflareDkgShareEnvelope, Vec<u8>), String> {
        validate_id(session)?;
        validate_id(key_id)?;
        let body = serde_json::to_vec(&FetchBody {
            session_key: session,
            key_id,
            party_index: self.party,
        })
        .map_err(|_| "CLOUDFLARE_DKG_SHARE_REQUEST_INVALID".to_string())?;
        let timestamp = chrono::Utc::now().timestamp();
        let nonce = uuid::Uuid::new_v4().to_string();
        let body_hash = hex::encode(Sha256::digest(&body));
        let message = format!(
            "wayones-dkg-share-fetch-v1|{}|{}|{}|{}|{}|{}",
            self.party, timestamp, nonce, session, key_id, body_hash
        );
        let signature = hex::encode(self.signing_key.sign(message.as_bytes()).to_bytes());
        let response = self
            .client
            .post(self.endpoint.clone())
            .header("Content-Type", "application/json")
            .header("X-Wayones-Source-Party", self.party.to_string())
            .header("X-Wayones-Peer-Timestamp", timestamp.to_string())
            .header("X-Wayones-Peer-Nonce", &nonce)
            .header("X-Wayones-Peer-Ed25519-Sig", signature)
            .header("X-Wayones-Peer-Session", session)
            .body(body)
            .send()
            .await
            .map_err(|e| format!("CLOUDFLARE_DKG_SHARE_HTTP_UNAVAILABLE:{e}"))?;
        if !response.status().is_success() {
            return Err(format!(
                "CLOUDFLARE_DKG_SHARE_HTTP_{}",
                response.status().as_u16()
            ));
        }
        if response
            .content_length()
            .is_some_and(|n| n > 2 * 1024 * 1024)
        {
            return Err("CLOUDFLARE_DKG_SHARE_RESPONSE_TOO_LARGE".into());
        }
        let mut response = response;
        let mut bytes = Vec::new();
        while let Some(chunk) = response
            .chunk()
            .await
            .map_err(|_| "CLOUDFLARE_DKG_SHARE_RESPONSE_READ_FAILED".to_string())?
        {
            if bytes.len().saturating_add(chunk.len()) > 2 * 1024 * 1024 {
                return Err("CLOUDFLARE_DKG_SHARE_RESPONSE_TOO_LARGE".into());
            }
            bytes.extend_from_slice(&chunk);
        }
        if bytes.is_empty() {
            return Err("CLOUDFLARE_DKG_SHARE_RESPONSE_SIZE_INVALID".into());
        }
        let envelope: CloudflareDkgShareEnvelope = serde_json::from_slice(&bytes)
            .map_err(|_| "CLOUDFLARE_DKG_SHARE_ENVELOPE_INVALID".to_string())?;
        if envelope.version != 1
            || envelope.cipher != "aes-256-gcm"
            || envelope.session_id != session
            || envelope.key_id != key_id
            || envelope.party_index != self.party
            || envelope.public_key_sha256.len() != 64
            || !envelope
                .public_key_sha256
                .bytes()
                .all(|b| b.is_ascii_hexdigit())
            || hex::decode(&envelope.nonce_hex).map_or(true, |v| v.len() != 12)
            || hex::decode(&envelope.ciphertext_hex)
                .map_or(true, |v| !(16..=1_048_592).contains(&v.len()))
        {
            return Err("CLOUDFLARE_DKG_SHARE_ENVELOPE_BINDING_INVALID".into());
        }
        Ok((envelope, bytes))
    }

    /// Fetches this peer's ciphertext and hands it to HSM/KMS unwrapping and
    /// local protected-share sealing. No raw transport key is accepted here.
    pub async fn fetch_and_import(
        &self,
        session: &str,
        key_id: &str,
        unwrapper: &dyn CloudflareShareUnwrapper,
        local_protection: &dyn ShareProtectionProvider,
        out_path: &Path,
    ) -> Result<SealedShareEnvelope, String> {
        let (_envelope, envelope_json) = self.fetch_envelope_with_bytes(session, key_id).await?;
        import_cloudflare_dkg_share_with_unwrapper(
            &envelope_json,
            session,
            key_id,
            self.party,
            unwrapper,
            local_protection,
            out_path,
        )
    }
}

fn validate_id(value: &str) -> Result<(), String> {
    if value.is_empty()
        || value.len() > 128
        || !value
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || b == b'-' || b == b'_')
    {
        return Err("CLOUDFLARE_DKG_SHARE_IDENTIFIER_INVALID".into());
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn rejects_invalid_party_and_http_endpoint() {
        let key = SigningKey::from_bytes(&[7u8; 32]);
        assert!(CloudflareDkgShareFetchClient::new(
            0,
            Url::parse("https://peer.example").unwrap(),
            key
        )
        .is_err());
        let key = SigningKey::from_bytes(&[7u8; 32]);
        assert!(CloudflareDkgShareFetchClient::new(
            1,
            Url::parse("http://peer.example").unwrap(),
            key
        )
        .is_err());
    }
}
