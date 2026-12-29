pub mod api;
pub mod config;
pub mod mpc;
pub mod peer;
pub mod policy;
pub mod quarantine_ack;
pub mod share_store;
pub mod state;
pub mod transport;

#[cfg(test)]
mod provider_response_tests {
    use super::share_store::{ShareKek, ShareKekPurpose, ShareKekRequest, ShareKekResponse};

    fn request() -> ShareKekRequest {
        ShareKekRequest::new(2, "wallet-key-7").unwrap()
    }

    fn response() -> ShareKekResponse {
        ShareKekResponse {
            peer_index: 2,
            key_id: "wallet-key-7".to_string(),
            envelope_version: 1,
            purpose: ShareKekPurpose::Dkls23ShareEnvelope,
            share_kek: ShareKek::from_bytes([7u8; 32]).unwrap(),
        }
    }

    #[test]
    fn accepts_only_exact_peer_scoped_response() {
        assert!(response().validate_for(&request()).is_ok());
    }

    #[test]
    fn rejects_response_for_different_peer() {
        let mut value = response();
        value.peer_index = 1;
        assert_eq!(
            value.validate_for(&request()).unwrap_err(),
            "CUSTODY_SHARE_PROVIDER_PEER_MISMATCH"
        );
    }

    #[test]
    fn rejects_response_for_different_key() {
        let mut value = response();
        value.key_id = "other-key".to_string();
        assert_eq!(
            value.validate_for(&request()).unwrap_err(),
            "CUSTODY_SHARE_PROVIDER_KEY_ID_MISMATCH"
        );
    }

    #[test]
    fn rejects_unsupported_envelope_version() {
        let mut value = response();
        value.envelope_version = 2;
        assert_eq!(
            value.validate_for(&request()).unwrap_err(),
            "CUSTODY_SHARE_PROVIDER_ENVELOPE_VERSION_MISMATCH"
        );
    }
}
