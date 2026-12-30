//! Authenticated Supabase signing-plan transport. This module is intentionally
//! not wired into the signing route until the caller can supply a DB-owned
//! operation row ID and the peer protocol consumes every lease.
use chrono::{DateTime, Utc};
use reqwest::{header, Client, Url};
use serde::{Deserialize, Serialize};
use std::time::Duration;
use uuid::Uuid;
use zeroize::Zeroizing;

const SIGNING_PLAN_RPC_PATH: &str = "/rest/v1/rpc/custody_begin_and_prepare_operation_signing_plan";
const BEGIN_FINALIZATION_RPC_PATH: &str = "/rest/v1/rpc/custody_begin_signing_finalization";
const COMPLETE_FINALIZATION_RPC_PATH: &str = "/rest/v1/rpc/custody_complete_signing_finalization";

#[derive(Clone, Debug)]
pub struct PlanRequest {
    pub operation_row_id: Uuid,
    pub request_id: Uuid,
    pub trusted_peer_ids: Vec<u8>,
    pub expected_task_count: u8,
    pub expires_in_seconds: u8,
}

#[derive(Clone, Debug, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SigningPlanLease {
    pub peer_id: u8,
    pub task_index: u8,
    pub lease_id: Uuid,
    pub policy_epoch: u64,
    pub expires_at: String,
    pub state: String,
}

#[derive(Clone, Debug, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SigningPlan {
    pub operation_row_id: Uuid,
    pub operation_id: String,
    pub request_id: Uuid,
    pub signing_session_id: Uuid,
    pub intent_digest: String,
    pub key_id: String,
    pub attestation_id: String,
    pub threshold_required: u8,
    pub peer_ids: Vec<u8>,
    pub expected_task_count: u8,
    pub policy_epoch: u64,
    pub leases: Vec<SigningPlanLease>,
}

#[derive(Serialize)]
struct RpcRequest<'a> {
    p_operation_row_id: Uuid,
    p_request_id: Uuid,
    p_peer_ids: &'a [u8],
    p_expected_task_count: u8,
    p_expires_in_seconds: u8,
}

impl SigningPlan {
    /// Return only the DB-issued lease for this exact peer/task assignment.
    /// Missing or duplicate assignments fail closed; no peer substitution is allowed.
    pub fn lease_for(&self, peer_id: u8, task_index: usize) -> Result<&SigningPlanLease, String> {
        if !self.peer_ids.contains(&peer_id) || task_index >= usize::from(self.expected_task_count)
        {
            return Err("CUSTODY_SIGNING_PLAN_ASSIGNMENT_NOT_AUTHORIZED".to_string());
        }
        let mut matches = self.leases.iter().filter(|lease| {
            lease.peer_id == peer_id && usize::from(lease.task_index) == task_index
        });
        let lease = matches
            .next()
            .ok_or_else(|| "CUSTODY_SIGNING_PLAN_LEASE_MISSING".to_string())?;
        if matches.next().is_some() {
            return Err("CUSTODY_SIGNING_PLAN_LEASE_DUPLICATE".to_string());
        }
        Ok(lease)
    }
}

pub struct SupabaseSigningPlanProvider {
    client: Client,
    rpc_url: Url,
    service_role_key: Zeroizing<String>,
}

impl std::fmt::Debug for SupabaseSigningPlanProvider {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.debug_struct("SupabaseSigningPlanProvider")
            .field("rpc_url", &self.rpc_url)
            .field("service_role_key", &"[REDACTED]")
            .finish()
    }
}

impl SupabaseSigningPlanProvider {
    pub fn new(base_url: &str, service_role_key: String) -> Result<Self, String> {
        let mut base =
            Url::parse(base_url.trim()).map_err(|_| "CUSTODY_SUPABASE_URL_INVALID".to_string())?;
        if base.scheme() != "https"
            || base.host_str().is_none()
            || !base.username().is_empty()
            || base.password().is_some()
            || base.query().is_some()
            || base.fragment().is_some()
            || service_role_key.trim().is_empty()
        {
            return Err("CUSTODY_SUPABASE_PRODUCTION_CONFIG_INVALID".to_string());
        }
        let prefix = base.path().trim_end_matches('/');
        base.set_path(&format!("{prefix}{SIGNING_PLAN_RPC_PATH}"));
        let client = Client::builder()
            .https_only(true)
            .redirect(reqwest::redirect::Policy::none())
            .connect_timeout(Duration::from_secs(3))
            .timeout(Duration::from_secs(8))
            .build()
            .map_err(|_| "CUSTODY_SUPABASE_HTTP_CLIENT_INIT_FAILED".to_string())?;
        Ok(Self {
            client,
            rpc_url: base,
            service_role_key: Zeroizing::new(service_role_key),
        })
    }

    pub fn from_env() -> Result<Self, String> {
        let url = std::env::var("CUSTODY_SUPABASE_URL")
            .map_err(|_| "CUSTODY_SUPABASE_URL_MISSING".to_string())?;
        let key = std::env::var("CUSTODY_SUPABASE_SERVICE_ROLE_KEY")
            .map_err(|_| "CUSTODY_SUPABASE_SERVICE_ROLE_KEY_MISSING".to_string())?;
        Self::new(&url, key)
    }

    async fn lease_transition_rpc<T: for<'de> Deserialize<'de>>(
        &self,
        path: &str,
        lease_id: Uuid,
        peer_id: u8,
    ) -> Result<T, String> {
        if lease_id.is_nil() || !(1..=3).contains(&peer_id) {
            return Err("CUSTODY_SIGNING_LEASE_TRANSITION_INPUT_INVALID".into());
        }
        let mut url = self.rpc_url.clone();
        let prefix = url
            .path()
            .split("/rest/v1/rpc/")
            .next()
            .unwrap_or("")
            .trim_end_matches('/');
        url.set_path(&format!("{prefix}{path}"));
        let response = self
            .client
            .post(url)
            .header(header::CONTENT_TYPE, "application/json")
            .header("apikey", self.service_role_key.as_str())
            .bearer_auth(self.service_role_key.as_str())
            .json(&serde_json::json!({"p_lease_id": lease_id, "p_peer_id": peer_id}))
            .send()
            .await
            .map_err(|_| "CUSTODY_SIGNING_LEASE_TRANSITION_UNAVAILABLE")?;
        if !response.status().is_success() {
            return Err("CUSTODY_SIGNING_LEASE_TRANSITION_REJECTED".into());
        }
        response
            .json::<T>()
            .await
            .map_err(|_| "CUSTODY_SIGNING_LEASE_TRANSITION_RESPONSE_INVALID".into())
    }

    /// Transition every exact DB-issued peer/task lease before MPC begins.
    /// This deliberately does not retry an ambiguous response: the caller must
    /// reconcile the DB state instead of risking a duplicate state transition.
    pub async fn begin_all_finalizations(&self, plan: &SigningPlan) -> Result<(), String> {
        for lease in &plan.leases {
            if lease.state != "ISSUED" {
                return Err("CUSTODY_SIGNING_PLAN_LEASE_NOT_ISSUED".into());
            }
            let rows: Vec<BeginFinalizationRow> = self
                .lease_transition_rpc(BEGIN_FINALIZATION_RPC_PATH, lease.lease_id, lease.peer_id)
                .await?;
            if rows.len() != 1
                || rows[0].lease_id != lease.lease_id
                || rows[0].policy_epoch != lease.policy_epoch
                || DateTime::parse_from_rfc3339(&rows[0].finalization_started_at).is_err()
            {
                return Err("CUSTODY_SIGNING_FINALIZATION_BEGIN_BINDING_MISMATCH".into());
            }
        }
        Ok(())
    }

    /// Complete leases only after the receipt verifier has persisted every
    /// planned peer/task receipt. SQL independently enforces the per-task quorum.
    pub async fn complete_all_finalizations(&self, plan: &SigningPlan) -> Result<(), String> {
        for lease in &plan.leases {
            let rows: Vec<CompleteFinalizationRow> = self
                .lease_transition_rpc(
                    COMPLETE_FINALIZATION_RPC_PATH,
                    lease.lease_id,
                    lease.peer_id,
                )
                .await?;
            if rows.len() != 1
                || rows[0].lease_state != "COMPLETED"
                || !matches!(rows[0].barrier_status.as_str(), "EFFECTIVE" | "PENDING")
                || rows[0].policy_epoch < lease.policy_epoch
            {
                return Err("CUSTODY_SIGNING_FINALIZATION_COMPLETE_BINDING_MISMATCH".into());
            }
        }
        Ok(())
    }

    pub async fn prepare(&self, request: &PlanRequest) -> Result<SigningPlan, String> {
        validate_request(request)?;
        let payload = RpcRequest {
            p_operation_row_id: request.operation_row_id,
            p_request_id: request.request_id,
            p_peer_ids: &request.trusted_peer_ids,
            p_expected_task_count: request.expected_task_count,
            p_expires_in_seconds: request.expires_in_seconds,
        };
        let response = self
            .client
            .post(self.rpc_url.clone())
            .header(header::CONTENT_TYPE, "application/json")
            .header("apikey", self.service_role_key.as_str())
            .bearer_auth(self.service_role_key.as_str())
            .json(&payload)
            .send()
            .await
            .map_err(|_| "CUSTODY_SIGNING_PLAN_RPC_UNAVAILABLE".to_string())?;
        if !response.status().is_success() {
            return Err("CUSTODY_SIGNING_PLAN_RPC_REJECTED".to_string());
        }
        let plan = response
            .json::<SigningPlan>()
            .await
            .map_err(|_| "CUSTODY_SIGNING_PLAN_RESPONSE_INVALID".to_string())?;
        validate_plan(&plan, request)?;
        Ok(plan)
    }
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "snake_case")]
struct BeginFinalizationRow {
    lease_id: Uuid,
    policy_epoch: u64,
    finalization_started_at: String,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "snake_case")]
struct CompleteFinalizationRow {
    lease_state: String,
    barrier_status: String,
    policy_epoch: u64,
}

fn validate_request(r: &PlanRequest) -> Result<(), String> {
    let mut peers = r.trusted_peer_ids.clone();
    peers.sort_unstable();
    peers.dedup();
    if peers != r.trusted_peer_ids
        || peers.len() != 2
        || peers.iter().any(|p| !(1..=3).contains(p))
        || r.expected_task_count == 0
        || r.expected_task_count > 60
        || r.expires_in_seconds < 5
        || r.expires_in_seconds > 60
    {
        return Err("CUSTODY_SIGNING_PLAN_INPUT_INVALID".to_string());
    }
    Ok(())
}

fn validate_plan(plan: &SigningPlan, request: &PlanRequest) -> Result<(), String> {
    if plan.operation_row_id != request.operation_row_id
        || plan.request_id != request.request_id
        || plan.peer_ids != request.trusted_peer_ids
        || plan.threshold_required != request.trusted_peer_ids.len() as u8
        || plan.expected_task_count != request.expected_task_count
        || plan.policy_epoch == 0
        || plan.operation_id.trim().is_empty()
        || plan.key_id.trim().is_empty()
        || plan.attestation_id.trim().is_empty()
        || plan.intent_digest.len() != 64
        || !plan.intent_digest.bytes().all(|b| b.is_ascii_hexdigit())
        || plan.leases.len() != plan.peer_ids.len() * usize::from(plan.expected_task_count)
    {
        return Err("CUSTODY_SIGNING_PLAN_BINDING_MISMATCH".to_string());
    }
    let mut seen = std::collections::HashSet::new();
    for lease in &plan.leases {
        let assignment = (lease.peer_id, lease.task_index);
        let expiry = DateTime::parse_from_rfc3339(&lease.expires_at)
            .map_err(|_| "CUSTODY_SIGNING_PLAN_LEASE_INVALID".to_string())?;
        if !plan.peer_ids.contains(&lease.peer_id)
            || lease.task_index >= plan.expected_task_count
            || !seen.insert(assignment)
            || lease.policy_epoch != plan.policy_epoch
            || lease.state != "ISSUED"
            || expiry.with_timezone(&Utc) <= Utc::now()
        {
            return Err("CUSTODY_SIGNING_PLAN_LEASE_INVALID".to_string());
        }
    }
    if seen.len() != plan.peer_ids.len() * usize::from(plan.expected_task_count) {
        return Err("CUSTODY_SIGNING_PLAN_LEASE_MATRIX_INCOMPLETE".to_string());
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    fn request() -> PlanRequest {
        PlanRequest {
            operation_row_id: Uuid::nil(),
            request_id: Uuid::from_u128(1),
            trusted_peer_ids: vec![1, 2],
            expected_task_count: 2,
            expires_in_seconds: 30,
        }
    }

    fn plan() -> SigningPlan {
        let expiry = (Utc::now() + chrono::Duration::seconds(20)).to_rfc3339();
        SigningPlan {
            operation_row_id: Uuid::nil(),
            operation_id: "withdrawal-12345678".into(),
            request_id: Uuid::from_u128(1),
            signing_session_id: Uuid::from_u128(2),
            intent_digest: "a".repeat(64),
            key_id: "main".into(),
            attestation_id: "attestation-123456".into(),
            threshold_required: 2,
            peer_ids: vec![1, 2],
            expected_task_count: 2,
            policy_epoch: 4,
            leases: vec![
                SigningPlanLease {
                    peer_id: 1,
                    task_index: 0,
                    lease_id: Uuid::from_u128(3),
                    policy_epoch: 4,
                    expires_at: expiry.clone(),
                    state: "ISSUED".into(),
                },
                SigningPlanLease {
                    peer_id: 1,
                    task_index: 1,
                    lease_id: Uuid::from_u128(4),
                    policy_epoch: 4,
                    expires_at: expiry.clone(),
                    state: "ISSUED".into(),
                },
                SigningPlanLease {
                    peer_id: 2,
                    task_index: 0,
                    lease_id: Uuid::from_u128(5),
                    policy_epoch: 4,
                    expires_at: expiry.clone(),
                    state: "ISSUED".into(),
                },
                SigningPlanLease {
                    peer_id: 2,
                    task_index: 1,
                    lease_id: Uuid::from_u128(6),
                    policy_epoch: 4,
                    expires_at: expiry,
                    state: "ISSUED".into(),
                },
            ],
        }
    }

    #[test]
    fn rejects_task_count_above_database_limit() {
        let mut request = request();
        request.expected_task_count = 61;
        assert_eq!(
            validate_request(&request).unwrap_err(),
            "CUSTODY_SIGNING_PLAN_INPUT_INVALID"
        );
    }

    #[test]
    fn rejects_non_https_and_credentials_in_url() {
        assert!(SupabaseSigningPlanProvider::new("http://db.example", "secret".into()).is_err());
        assert!(
            SupabaseSigningPlanProvider::new("https://user:pass@db.example", "secret".into())
                .is_err()
        );
    }

    #[test]
    fn validates_complete_db_owned_plan() {
        assert!(validate_plan(&plan(), &request()).is_ok());
    }

    #[test]
    fn rejects_peer_substitution_and_duplicate_task_lease() {
        let mut p = plan();
        p.peer_ids = vec![1, 3];
        assert!(validate_plan(&p, &request()).is_err());
        let mut p = plan();
        p.leases[3].task_index = 0;
        assert!(validate_plan(&p, &request()).is_err());
    }

    #[test]
    fn rejects_expired_or_non_issued_lease() {
        let mut p = plan();
        p.leases[0].state = "CONSUMED".into();
        assert!(validate_plan(&p, &request()).is_err());
        let mut p = plan();
        p.leases[0].expires_at = (Utc::now() - chrono::Duration::seconds(1)).to_rfc3339();
        assert!(validate_plan(&p, &request()).is_err());
    }
    #[test]
    fn lease_transition_rpc_paths_are_the_authoritative_database_functions() {
        assert_eq!(
            BEGIN_FINALIZATION_RPC_PATH,
            "/rest/v1/rpc/custody_begin_signing_finalization"
        );
        assert_eq!(
            COMPLETE_FINALIZATION_RPC_PATH,
            "/rest/v1/rpc/custody_complete_signing_finalization"
        );
    }

    #[test]
    fn provider_targets_atomic_begin_and_prepare_rpc() {
        assert_eq!(
            SIGNING_PLAN_RPC_PATH,
            "/rest/v1/rpc/custody_begin_and_prepare_operation_signing_plan"
        );
    }

    #[test]
    fn lease_lookup_is_exact_for_each_peer_and_task() {
        let p = plan();
        assert_eq!(p.lease_for(1, 0).unwrap().lease_id, Uuid::from_u128(3));
        assert_eq!(p.lease_for(1, 1).unwrap().lease_id, Uuid::from_u128(4));
        assert_eq!(p.lease_for(2, 0).unwrap().lease_id, Uuid::from_u128(5));
        assert_eq!(p.lease_for(2, 1).unwrap().lease_id, Uuid::from_u128(6));
        assert!(p.lease_for(3, 0).is_err());
        assert!(p.lease_for(1, 2).is_err());
    }

    #[test]
    fn lease_lookup_rejects_missing_and_duplicate_assignments() {
        let mut p = plan();
        p.leases
            .retain(|lease| !(lease.peer_id == 2 && lease.task_index == 1));
        assert_eq!(
            p.lease_for(2, 1).unwrap_err(),
            "CUSTODY_SIGNING_PLAN_LEASE_MISSING"
        );
        let mut p = plan();
        p.leases.push(p.leases[0].clone());
        assert_eq!(
            p.lease_for(1, 0).unwrap_err(),
            "CUSTODY_SIGNING_PLAN_LEASE_DUPLICATE"
        );
    }
}

impl SigningPlan {
    /// Bind the database-issued plan to the already authenticated gateway intent.
    /// This check is separate from RPC shape validation so callers cannot treat a
    /// structurally valid plan for another operation as authorization.
    pub fn validate_request_binding(
        &self,
        operation_id: &str,
        key_id: &str,
        attestation_id: &str,
        intent_digest: &str,
    ) -> Result<(), String> {
        if operation_id.trim().is_empty()
            || key_id.trim().is_empty()
            || attestation_id.trim().is_empty()
            || intent_digest.len() != 64
            || !intent_digest.bytes().all(|b| b.is_ascii_hexdigit())
            || self.operation_id != operation_id.trim()
            || self.key_id != key_id.trim()
            || self.attestation_id != attestation_id.trim()
            || !self
                .intent_digest
                .eq_ignore_ascii_case(intent_digest.trim())
        {
            return Err("CUSTODY_SIGNING_PLAN_INTENT_BINDING_MISMATCH".to_string());
        }
        Ok(())
    }
}

#[cfg(test)]
mod request_binding_tests {
    use super::*;

    fn fixture() -> SigningPlan {
        let expiry = (Utc::now() + chrono::Duration::seconds(20)).to_rfc3339();
        SigningPlan {
            operation_row_id: Uuid::from_u128(10),
            operation_id: "withdrawal-12345678".into(),
            request_id: Uuid::from_u128(11),
            signing_session_id: Uuid::from_u128(12),
            intent_digest: "ab".repeat(32),
            key_id: "main".into(),
            attestation_id: "attestation-123456".into(),
            threshold_required: 2,
            peer_ids: vec![1, 2],
            expected_task_count: 1,
            policy_epoch: 4,
            leases: vec![
                SigningPlanLease {
                    peer_id: 1,
                    task_index: 0,
                    lease_id: Uuid::from_u128(13),
                    policy_epoch: 4,
                    expires_at: expiry.clone(),
                    state: "ISSUED".into(),
                },
                SigningPlanLease {
                    peer_id: 2,
                    task_index: 0,
                    lease_id: Uuid::from_u128(14),
                    policy_epoch: 4,
                    expires_at: expiry,
                    state: "ISSUED".into(),
                },
            ],
        }
    }

    #[test]
    fn request_binding_accepts_exact_authenticated_intent() {
        let plan = fixture();
        assert!(plan
            .validate_request_binding(
                "withdrawal-12345678",
                "main",
                "attestation-123456",
                &"AB".repeat(32)
            )
            .is_ok());
    }

    #[test]
    fn request_binding_rejects_each_mismatched_authority_field() {
        let plan = fixture();
        assert!(plan
            .validate_request_binding(
                "other-operation",
                "main",
                "attestation-123456",
                &"ab".repeat(32)
            )
            .is_err());
        assert!(plan
            .validate_request_binding(
                "withdrawal-12345678",
                "other-key",
                "attestation-123456",
                &"ab".repeat(32)
            )
            .is_err());
        assert!(plan
            .validate_request_binding(
                "withdrawal-12345678",
                "main",
                "other-attestation-123456",
                &"ab".repeat(32)
            )
            .is_err());
        assert!(plan
            .validate_request_binding(
                "withdrawal-12345678",
                "main",
                "attestation-123456",
                &"cd".repeat(32)
            )
            .is_err());
        assert!(plan
            .validate_request_binding("withdrawal-12345678", "main", "attestation-123456", "short")
            .is_err());
    }
}

impl SigningPlan {
    /// Build the peer-facing authorization from the exact lease in this plan.
    /// The returned value is suitable for all four MPC rounds for this peer/task.
    pub fn peer_authorization(
        &self,
        peer_id: u8,
        task_index: usize,
    ) -> Result<crate::transport::PeerSigningLeaseAuthorization, String> {
        let lease = self.lease_for(peer_id, task_index)?;
        if self.operation_row_id.is_nil()
            || self.signing_session_id.is_nil()
            || self.intent_digest.len() != 64
            || !self.intent_digest.bytes().all(|b| b.is_ascii_hexdigit())
            || lease.lease_id.is_nil()
        {
            return Err("CUSTODY_SIGNING_PLAN_PEER_AUTHORIZATION_INVALID".to_string());
        }
        Ok(crate::transport::PeerSigningLeaseAuthorization {
            operation_row_id: self.operation_row_id.to_string(),
            operation_id: self.operation_id.clone(),
            signing_session_id: self.signing_session_id.to_string(),
            lease_id: lease.lease_id.to_string(),
            peer_id: lease.peer_id,
            task_index: usize::from(lease.task_index),
            policy_epoch: lease.policy_epoch,
            intent_digest: self.intent_digest.clone(),
            expires_at: lease.expires_at.clone(),
        })
    }
}

#[cfg(test)]
mod peer_authorization_tests {
    use super::*;

    #[test]
    fn peer_authorization_is_exactly_derived_from_plan_lease() {
        let expiry = (Utc::now() + chrono::Duration::seconds(20)).to_rfc3339();
        let plan = SigningPlan {
            operation_row_id: Uuid::from_u128(10),
            operation_id: "withdrawal-12345678".into(),
            request_id: Uuid::from_u128(11),
            signing_session_id: Uuid::from_u128(12),
            intent_digest: "ab".repeat(32),
            key_id: "main".into(),
            attestation_id: "attestation-123456".into(),
            threshold_required: 2,
            peer_ids: vec![1, 2],
            expected_task_count: 1,
            policy_epoch: 4,
            leases: vec![
                SigningPlanLease {
                    peer_id: 1,
                    task_index: 0,
                    lease_id: Uuid::from_u128(13),
                    policy_epoch: 4,
                    expires_at: expiry.clone(),
                    state: "ISSUED".into(),
                },
                SigningPlanLease {
                    peer_id: 2,
                    task_index: 0,
                    lease_id: Uuid::from_u128(14),
                    policy_epoch: 4,
                    expires_at: expiry.clone(),
                    state: "ISSUED".into(),
                },
            ],
        };
        let auth = plan.peer_authorization(2, 0).unwrap();
        assert_eq!(auth.operation_row_id, plan.operation_row_id.to_string());
        assert_eq!(auth.operation_id, plan.operation_id);
        assert_eq!(auth.signing_session_id, plan.signing_session_id.to_string());
        assert_eq!(auth.lease_id, Uuid::from_u128(14).to_string());
        assert_eq!(auth.peer_id, 2);
        assert_eq!(auth.task_index, 0);
        assert_eq!(auth.policy_epoch, 4);
        assert_eq!(auth.intent_digest, plan.intent_digest);
        assert_eq!(auth.expires_at, expiry);
    }

    #[test]
    fn peer_authorization_rejects_unauthorized_peer_and_task() {
        let expiry = (Utc::now() + chrono::Duration::seconds(20)).to_rfc3339();
        let plan = SigningPlan {
            operation_row_id: Uuid::from_u128(10),
            operation_id: "withdrawal-12345678".into(),
            request_id: Uuid::from_u128(11),
            signing_session_id: Uuid::from_u128(12),
            intent_digest: "ab".repeat(32),
            key_id: "main".into(),
            attestation_id: "attestation-123456".into(),
            threshold_required: 2,
            peer_ids: vec![1, 2],
            expected_task_count: 1,
            policy_epoch: 4,
            leases: vec![
                SigningPlanLease {
                    peer_id: 1,
                    task_index: 0,
                    lease_id: Uuid::from_u128(13),
                    policy_epoch: 4,
                    expires_at: expiry.clone(),
                    state: "ISSUED".into(),
                },
                SigningPlanLease {
                    peer_id: 2,
                    task_index: 0,
                    lease_id: Uuid::from_u128(14),
                    policy_epoch: 4,
                    expires_at: expiry,
                    state: "ISSUED".into(),
                },
            ],
        };
        assert!(plan.peer_authorization(3, 0).is_err());
        assert!(plan.peer_authorization(1, 1).is_err());
    }
}
