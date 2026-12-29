//! Authenticated HTTPS/mTLS transport for the external share-DEK provider.
//!
//! This client authenticates the signer to the provider with mTLS and parses a
//! bounded response. The caller MUST still verify the provider Ed25519 signature
//! with a separately pinned key via load_validated_share_kek(s). Transport success
//! is not evidence that the remote service actually uses a non-exportable KMS/HSM.

use std::time::Duration;

use reqwest::{redirect::Policy, Certificate, Client, Identity};
use serde::{Deserialize, Serialize};
use zeroize::Zeroizing;

use super::{
    AuthenticatedShareKekResponse, ShareKek, ShareKekProvider, ShareKekPurpose, ShareKekRequest,
    ShareKekResponse,
};

const MAX_PROVIDER_RESPONSE_BYTES: usize = 16 * 1024;
const PROVIDER_TIMEOUT: Duration = Duration::from_secs(10);

#[derive(Serialize)]
struct ProviderRequest<'a> {
    peer_index: u8,
    key_id: &'a str,
    envelope_version: u32,
    purpose: &'static str,
    request_nonce_hex: String,
}

#[derive(Deserialize)]
struct ProviderResponseWire {
    peer_index: u8,
    key_id: String,
    envelope_version: u32,
    purpose: String,
    issued_at_unix: u64,
    request_nonce_hex: String,
    signature_hex: String,
    share_kek_hex: String,
}

/// HTTPS provider client with a private CA trust root and a client certificate.
/// The provider signing key is deliberately not accepted here: pin it separately
/// and pass it to load_validated_share_kek(s) for end-to-end response verification.
pub struct HttpsShareKekProvider {
    endpoint: String,
    client: Client,
}

impl std::fmt::Debug for HttpsShareKekProvider {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.debug_struct("HttpsShareKekProvider")
            .field("endpoint", &self.endpoint)
            .field("client", &"[REDACTED]")
            .finish()
    }
}

impl HttpsShareKekProvider {
    /// Build a provider client from PEM trust and client identity material.
    /// Callers should load these from a protected runtime secret facility.
    pub fn new(
        endpoint: &str,
        provider_ca_pem: &[u8],
        client_identity_pem: &[u8],
    ) -> Result<Self, String> {
        let endpoint = endpoint.trim();
        let parsed = reqwest::Url::parse(endpoint)
            .map_err(|_| "CUSTODY_SHARE_PROVIDER_ENDPOINT_INVALID".to_string())?;
        if parsed.scheme() != "https"
            || parsed.host_str().is_none()
            || parsed.username() != ""
            || parsed.password().is_some()
            || parsed.fragment().is_some()
        {
            return Err("CUSTODY_SHARE_PROVIDER_HTTPS_REQUIRED".to_string());
        }
        if provider_ca_pem.is_empty() || client_identity_pem.is_empty() {
            return Err("CUSTODY_SHARE_PROVIDER_MTLS_MATERIAL_REQUIRED".to_string());
        }

        let root = Certificate::from_pem(provider_ca_pem)
            .map_err(|_| "CUSTODY_SHARE_PROVIDER_CA_INVALID".to_string())?;
        let identity = Identity::from_pem(client_identity_pem)
            .map_err(|_| "CUSTODY_SHARE_PROVIDER_CLIENT_IDENTITY_INVALID".to_string())?;

        let client = Client::builder()
            .https_only(true)
            .redirect(Policy::none())
            .connect_timeout(Duration::from_secs(3))
            .timeout(PROVIDER_TIMEOUT)
            .no_proxy()
            .add_root_certificate(root)
            .identity(identity)
            .build()
            .map_err(|_| "CUSTODY_SHARE_PROVIDER_CLIENT_BUILD_FAILED".to_string())?;

        Ok(Self {
            endpoint: parsed.to_string(),
            client,
        })
    }
}

impl ShareKekProvider for HttpsShareKekProvider {
    fn load_share_kek<'a>(
        &'a self,
        request: ShareKekRequest,
        request_nonce: [u8; 32],
    ) -> std::pin::Pin<
        Box<
            dyn std::future::Future<Output = Result<AuthenticatedShareKekResponse, String>>
                + Send
                + 'a,
        >,
    > {
        Box::pin(async move {
            let purpose = match request.purpose {
                ShareKekPurpose::Dkls23ShareEnvelope => "dkls23_share_envelope",
            };
            let body = ProviderRequest {
                peer_index: request.peer_index,
                key_id: &request.key_id,
                envelope_version: request.envelope_version,
                purpose,
                request_nonce_hex: hex::encode(request_nonce),
            };

            let mut response = self
                .client
                .post(&self.endpoint)
                .header(reqwest::header::ACCEPT, "application/json")
                .json(&body)
                .send()
                .await
                .map_err(|_| "CUSTODY_SHARE_PROVIDER_TRANSPORT_FAILED".to_string())?
                .error_for_status()
                .map_err(|_| "CUSTODY_SHARE_PROVIDER_HTTP_STATUS_REJECTED".to_string())?;

            if response
                .headers()
                .get(reqwest::header::CONTENT_TYPE)
                .and_then(|value| value.to_str().ok())
                .is_none_or(|value| {
                    !value.split(';').next().is_some_and(|media_type| {
                        media_type.trim().eq_ignore_ascii_case("application/json")
                    })
                })
            {
                return Err("CUSTODY_SHARE_PROVIDER_CONTENT_TYPE_REJECTED".to_string());
            }
            if response
                .content_length()
                .is_some_and(|length| length > MAX_PROVIDER_RESPONSE_BYTES as u64)
            {
                return Err("CUSTODY_SHARE_PROVIDER_RESPONSE_TOO_LARGE".to_string());
            }

            // Bound streaming reads even when the peer omits Content-Length.
            let mut raw = Zeroizing::new(Vec::with_capacity(1024));
            while let Some(chunk) = response
                .chunk()
                .await
                .map_err(|_| "CUSTODY_SHARE_PROVIDER_BODY_READ_FAILED".to_string())?
            {
                if raw.len().saturating_add(chunk.len()) > MAX_PROVIDER_RESPONSE_BYTES {
                    return Err("CUSTODY_SHARE_PROVIDER_RESPONSE_TOO_LARGE".to_string());
                }
                raw.extend_from_slice(&chunk);
            }

            let wire: ProviderResponseWire = serde_json::from_slice(&raw)
                .map_err(|_| "CUSTODY_SHARE_PROVIDER_RESPONSE_INVALID".to_string())?;
            if wire.purpose != purpose || wire.key_id != request.key_id {
                return Err("CUSTODY_SHARE_PROVIDER_RESPONSE_SCOPE_REJECTED".to_string());
            }

            let nonce_bytes = Zeroizing::new(
                hex::decode(&wire.request_nonce_hex)
                    .map_err(|_| "CUSTODY_SHARE_PROVIDER_NONCE_INVALID".to_string())?,
            );
            let signature_bytes = Zeroizing::new(
                hex::decode(&wire.signature_hex)
                    .map_err(|_| "CUSTODY_SHARE_PROVIDER_SIGNATURE_INVALID".to_string())?,
            );
            if nonce_bytes.len() != 32 || signature_bytes.len() != 64 {
                return Err("CUSTODY_SHARE_PROVIDER_AUTH_FIELDS_INVALID".to_string());
            }
            let mut response_nonce = [0u8; 32];
            response_nonce.copy_from_slice(&nonce_bytes);
            let mut signature = [0u8; 64];
            signature.copy_from_slice(&signature_bytes);

            // The DEK is immediately moved into a zeroizing owner; the JSON buffer
            // containing its hex representation is also zeroized when this scope exits.
            let dek_hex = Zeroizing::new(wire.share_kek_hex);
            let share_kek = ShareKek::from_hex(&dek_hex)?;

            Ok(AuthenticatedShareKekResponse {
                response: ShareKekResponse {
                    peer_index: wire.peer_index,
                    key_id: wire.key_id,
                    envelope_version: wire.envelope_version,
                    purpose: request.purpose,
                    share_kek,
                },
                issued_at_unix: wire.issued_at_unix,
                request_nonce: response_nonce,
                signature,
            })
        })
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn rejects_non_https_provider_endpoints_before_network_use() {
        let result = HttpsShareKekProvider::new(
            "http://provider.invalid/dek",
            b"not-a-real-ca",
            b"not-a-real-identity",
        );
        assert_eq!(
            result.err().as_deref(),
            Some("CUSTODY_SHARE_PROVIDER_HTTPS_REQUIRED")
        );
    }

    #[test]
    fn rejects_missing_mtls_material() {
        let result = HttpsShareKekProvider::new("https://provider.invalid/dek", b"", b"");
        assert_eq!(
            result.err().as_deref(),
            Some("CUSTODY_SHARE_PROVIDER_MTLS_MATERIAL_REQUIRED")
        );
    }

    #[test]
    fn rejects_endpoint_userinfo_and_fragments() {
        for endpoint in [
            "https://user:password@provider.invalid/dek",
            "https://provider.invalid/dek#fragment",
        ] {
            let result = HttpsShareKekProvider::new(endpoint, b"ca", b"identity");
            assert!(result.is_err());
        }
    }
}
