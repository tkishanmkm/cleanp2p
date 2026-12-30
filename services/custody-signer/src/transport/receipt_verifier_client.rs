use crate::transport::peer_signing_receipt::PeerSigningReceipt;
use serde::{Deserialize, Serialize};
use std::time::Duration;

#[derive(Clone)]
pub struct ReceiptVerifierClient {
    client: reqwest::Client,
    url: reqwest::Url,
    bearer_token: String,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct SignatureResult<'a> {
    r_hex: &'a str,
    s_hex: &'a str,
    recovery_id: u8,
}
#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct ReceiptEnvelope<'a> {
    receipt: &'a PeerSigningReceipt,
    signature_result: SignatureResult<'a>,
}
#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct VerifierResponse {
    verified: bool,
    lease_id: String,
    peer_id: u8,
}

impl ReceiptVerifierClient {
    pub fn from_env() -> Result<Option<Self>, String> {
        let url = std::env::var("CUSTODY_PEER_RECEIPT_VERIFIER_URL").ok();
        let token = std::env::var("CUSTODY_PEER_RECEIPT_VERIFIER_TOKEN").ok();
        match (url, token) {
            (None, None) => Ok(None),
            (Some(url), Some(token)) => Self::new(&url, token).map(Some),
            _ => Err("CUSTODY_RECEIPT_VERIFIER_CONFIGURATION_INCOMPLETE".into()),
        }
    }

    fn new(url: &str, bearer_token: String) -> Result<Self, String> {
        let _ = rustls::crypto::aws_lc_rs::default_provider().install_default();
        let parsed =
            reqwest::Url::parse(url).map_err(|_| "CUSTODY_RECEIPT_VERIFIER_URL_INVALID")?;
        if parsed.scheme() != "https"
            || parsed.host_str().is_none()
            || parsed.path() != "/receipt"
            || parsed.username() != ""
            || parsed.password().is_some()
            || parsed.query().is_some()
            || parsed.fragment().is_some()
            || bearer_token.len() < 32
            || bearer_token.len() > 512
        {
            return Err("CUSTODY_RECEIPT_VERIFIER_CONFIGURATION_INVALID".into());
        }
        let client = reqwest::Client::builder()
            .timeout(Duration::from_secs(8))
            .connect_timeout(Duration::from_secs(3))
            .redirect(reqwest::redirect::Policy::none())
            .build()
            .map_err(|_| "CUSTODY_RECEIPT_VERIFIER_CLIENT_BUILD_FAILED")?;
        Ok(Self {
            client,
            url: parsed,
            bearer_token,
        })
    }

    pub async fn persist(
        &self,
        receipt: &PeerSigningReceipt,
        r_hex: &str,
        s_hex: &str,
        recovery_id: u8,
        expected_lease_id: &str,
        expected_peer_id: u8,
    ) -> Result<(), String> {
        let envelope = ReceiptEnvelope {
            receipt,
            signature_result: SignatureResult {
                r_hex,
                s_hex,
                recovery_id,
            },
        };
        let response = self
            .client
            .post(self.url.clone())
            .bearer_auth(&self.bearer_token)
            .header(reqwest::header::CONTENT_TYPE, "application/json")
            .json(&envelope)
            .send()
            .await
            .map_err(|_| "CUSTODY_RECEIPT_VERIFIER_UNAVAILABLE")?;
        if response.status() != reqwest::StatusCode::OK {
            return Err("CUSTODY_RECEIPT_VERIFIER_PERSISTENCE_UNCONFIRMED".into());
        }
        let bytes = response
            .bytes()
            .await
            .map_err(|_| "CUSTODY_RECEIPT_VERIFIER_RESPONSE_INVALID")?;
        if bytes.len() > 1024 {
            return Err("CUSTODY_RECEIPT_VERIFIER_RESPONSE_TOO_LARGE".into());
        }
        let verified: VerifierResponse = serde_json::from_slice(&bytes)
            .map_err(|_| "CUSTODY_RECEIPT_VERIFIER_RESPONSE_INVALID")?;
        if !verified.verified
            || verified.lease_id != expected_lease_id
            || verified.peer_id != expected_peer_id
        {
            return Err("CUSTODY_RECEIPT_VERIFIER_ACK_BINDING_MISMATCH".into());
        }
        Ok(())
    }
}

#[cfg(test)]
mod tests {
    use super::ReceiptVerifierClient;
    #[test]
    fn verifier_config_requires_https_exact_path_and_strong_token() {
        assert!(
            ReceiptVerifierClient::new("http://verify.example/receipt", "x".repeat(40)).is_err()
        );
        assert!(
            ReceiptVerifierClient::new("https://verify.example/other", "x".repeat(40)).is_err()
        );
        assert!(
            ReceiptVerifierClient::new("https://verify.example/receipt?x=1", "x".repeat(40))
                .is_err()
        );
        assert!(
            ReceiptVerifierClient::new("https://verify.example/receipt", "short".into()).is_err()
        );
        assert!(
            ReceiptVerifierClient::new("https://verify.example/receipt", "x".repeat(40)).is_ok()
        );
    }
}
