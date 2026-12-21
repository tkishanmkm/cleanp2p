use std::collections::{BTreeMap, HashSet};
use std::str::FromStr;

use alloy_rlp::{Encodable, Header};
use bitcoin::base64::Engine as _;
use bitcoin::hashes::Hash as BtcHash;
use bitcoin::psbt::Psbt;
use bitcoin::sighash::{EcdsaSighashType, SighashCache};
use bitcoin::{
    Address as BtcAddress, Amount as BtcAmount, Network as BtcNetwork, OutPoint, ScriptBuf,
    Sequence, Transaction as BtcTx, TxIn, TxOut, Txid, Witness,
};
use chrono::{DateTime, Utc};
use dkls23_secp256k1::{compute_btc_address, compute_eth_address, compute_tron_address};
use ed25519_dalek::{Signature as Ed25519Sig, VerifyingKey as Ed25519VerifyingKey};
use k256::ecdsa::{RecoveryId, Signature as K256Sig, VerifyingKey};
use k256::elliptic_curve::scalar::IsHigh;
use k256::AffinePoint;
use ripemd::Ripemd160;
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use sha3::Keccak256;
use subtle::ConstantTimeEq;

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CustodyGasParameters {
    #[serde(rename = "type")]
    pub tx_type: Option<u8>,
    pub gas_limit: String,
    pub max_fee_per_gas: Option<String>,
    pub max_priority_fee_per_gas: Option<String>,
    pub gas_price: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CustodyTronPermissionKey {
    pub address: String,
    pub weight: u32,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CustodyTronMetadata {
    pub expiration_ms: i64,
    pub timestamp_ms: Option<i64>,
    pub ref_block_bytes: String,
    pub ref_block_hash: String,
    pub fee_limit_sun: String,
    pub permission_id: Option<u32>,
    pub required_signature_weight: Option<u32>,
    pub signer_permissions: Option<Vec<CustodyTronPermissionKey>>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CustodyApprovalRecord {
    pub approver_id: String,
    pub role: String,
    pub totp_verified: bool,
    pub approved_at_iso: String,
    pub approval_signature_digest: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CustodyUtxoInputSpec {
    pub txid: String,
    pub vout: u32,
    pub value_sat: String,
    pub script_pub_key_hex: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CustodyUtxoOutputSpec {
    pub address: String,
    pub value_sat: String,
    pub role: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CustodySigningPolicyContext {
    pub initiator_user_id: Option<String>,
    pub wallet_id: Option<String>,
    pub usd_amount: Option<serde_json::Number>,
    pub per_tx_limit_usd: Option<serde_json::Number>,
    pub daily_window_limit_usd: Option<serde_json::Number>,
    pub daily_spent_usd: Option<serde_json::Number>,
    pub dual_approval_threshold_usd: Option<serde_json::Number>,
    pub allowlisted_destinations: Option<Vec<String>>,
    pub kyt_decision: Option<String>,
    pub kyt_outcome: Option<String>,
    pub kyt_screening_id: Option<String>,
    pub kyt_policy_version: Option<String>,
    pub kyt_evaluated_at_iso: Option<String>,
    pub kyt_max_age_ms: Option<i64>,
    pub approvals: Option<Vec<CustodyApprovalRecord>>,
    pub calldata_hex: Option<String>,
    pub gas_parameters: Option<serde_json::Value>,
    pub utxo_inputs: Option<Vec<CustodyUtxoInputSpec>>,
    pub utxo_outputs: Option<Vec<CustodyUtxoOutputSpec>>,
    pub psbt_base64: Option<String>,
    pub psbt_digest: Option<String>,
    pub tron_raw_data_hex: Option<String>,
    pub tron_contract_type: Option<String>,
    pub tron_metadata: Option<serde_json::Value>,
    pub derivation_index: Option<u32>,
    pub derivation_path: Option<String>,
    pub expected_signer_public_key_hex: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SigningIntentContract {
    pub request_id: Option<String>,
    pub idempotency_key: Option<String>,
    pub key_id: Option<String>,
    pub operation_id: String,
    pub operation_type: String,
    pub asset: String,
    pub network_code: String,
    pub chain_id: Option<u64>,
    pub token_contract: Option<String>,
    pub token_decimals: Option<u32>,
    pub source_hot_wallet_address: String,
    pub destination_address: String,
    pub amount_base_units: String,
    pub max_fee_base_units: String,
    pub tx_nonce: Option<u64>,
    pub nonce_or_utxo_digest: String,
    pub approval_digest: String,
    pub expires_at_iso: String,
    pub policy_context: Option<CustodySigningPolicyContext>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct VerifiedAdminApprovalClaim {
    pub approver_id: String,
    pub role: String,
    pub approval_record_id: String,
    pub aal2_session_verified_at_iso: String,
    pub approval_digest: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PolicyAuthorizationPayload {
    pub version: String,
    pub attestation_id: String,
    pub key_id: String,
    pub operation_id: String,
    pub operation_type: String,
    pub initiator_user_id: Option<String>,
    pub asset: String,
    pub network_code: String,
    pub chain_id: Option<u64>,
    pub token_contract: Option<String>,
    pub source_hot_wallet_address: String,
    pub destination_address: String,
    pub amount_base_units: String,
    pub max_fee_base_units: String,
    pub intent_digest: String,
    pub kyt_screening_id: String,
    pub kyt_provider_name: String,
    pub kyt_decision: String,
    pub kyt_outcome: String,
    pub kyt_evaluated_at_iso: String,
    pub kyt_raw_response_sha256: String,
    pub kyt_verification_mode: String,
    pub approvals_required: usize,
    pub approved_by: Vec<VerifiedAdminApprovalClaim>,
    pub policy_version: String,
    pub issued_at_iso: String,
    pub expires_at_iso: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SignedPolicyAuthorization {
    pub payload: PolicyAuthorizationPayload,
    pub attestor_key_id: String,
    pub signature_hex: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct GatewaySignRequest {
    pub request_id: String,
    pub idempotency_key: Option<String>,
    pub key_id: String,
    pub intent_digest: String,
    pub intent: SigningIntentContract,
    pub policy_authorization: Option<SignedPolicyAuthorization>,
}

pub fn canonical_policy_authorization_bytes(payload: &PolicyAuthorizationPayload) -> Vec<u8> {
    let mut sorted_approvals = payload.approved_by.clone();
    sorted_approvals.sort_by(|a, b| a.approver_id.cmp(&b.approver_id));
    let approval_tuples: Vec<serde_json::Value> = sorted_approvals
        .into_iter()
        .map(|a| {
            serde_json::json!([
                a.approver_id.trim(),
                a.role.trim().to_lowercase(),
                a.approval_record_id.trim(),
                a.aal2_session_verified_at_iso.trim(),
                a.approval_digest.trim().to_lowercase(),
            ])
        })
        .collect();

    let tuple = serde_json::json!([
        payload.version,
        payload.attestation_id.trim(),
        payload.key_id.trim(),
        payload.operation_id.trim(),
        payload.operation_type,
        payload
            .initiator_user_id
            .as_ref()
            .map(|s| s.trim().to_string()),
        payload.asset,
        payload.network_code,
        payload.chain_id,
        payload
            .token_contract
            .as_ref()
            .map(|s| s.trim().to_string()),
        payload.source_hot_wallet_address.trim(),
        payload.destination_address.trim(),
        payload.amount_base_units.trim(),
        payload.max_fee_base_units.trim(),
        payload.intent_digest.trim().to_lowercase(),
        payload.kyt_screening_id.trim(),
        payload.kyt_provider_name.trim().to_lowercase(),
        payload.kyt_decision,
        payload.kyt_outcome,
        payload.kyt_evaluated_at_iso.trim(),
        payload.kyt_raw_response_sha256.trim().to_lowercase(),
        payload.kyt_verification_mode,
        payload.approvals_required,
        approval_tuples,
        payload.policy_version.trim(),
        payload.issued_at_iso.trim(),
        payload.expires_at_iso.trim(),
    ]);

    format!(
        "wayones-policy-attestation-v1|{}",
        serde_json::to_string(&tuple).unwrap_or_default()
    )
    .into_bytes()
}

pub fn verify_signed_policy_authorization(
    auth: &SignedPolicyAuthorization,
    intent: &SigningIntentContract,
    expected_intent_digest: &str,
    expected_key_id: &str,
    trusted_attestor_pubkeys: &BTreeMap<String, String>,
    revoked_attestation_ids: &HashSet<String>,
    now_ms: i64,
) -> Result<(), String> {
    let attestor_key_id = auth.attestor_key_id.trim();
    let pub_hex = trusted_attestor_pubkeys
        .get(attestor_key_id)
        .ok_or_else(|| "POLICY_ATTESTOR_KEY_UNTRUSTED".to_string())?;
    let pub_bytes =
        hex::decode(pub_hex.trim()).map_err(|_| "POLICY_ATTESTOR_PUBKEY_INVALID".to_string())?;
    if pub_bytes.len() != 32 {
        return Err("POLICY_ATTESTOR_PUBKEY_LEN_INVALID".to_string());
    }
    let mut pub_arr = [0u8; 32];
    pub_arr.copy_from_slice(&pub_bytes);
    let vk = Ed25519VerifyingKey::from_bytes(&pub_arr)
        .map_err(|_| "POLICY_ATTESTOR_PUBKEY_DECODE_FAILED".to_string())?;

    let sig_bytes = hex::decode(auth.signature_hex.trim())
        .map_err(|_| "POLICY_ATTESTATION_SIGNATURE_MALFORMED".to_string())?;
    let sig = Ed25519Sig::from_slice(&sig_bytes)
        .map_err(|_| "POLICY_ATTESTATION_SIGNATURE_MALFORMED".to_string())?;

    let msg = canonical_policy_authorization_bytes(&auth.payload);
    vk.verify_strict(&msg, &sig)
        .map_err(|_| "POLICY_ATTESTATION_SIGNATURE_INVALID".to_string())?;

    let p = &auth.payload;
    if p.version != "wayones-policy-attestation-v1" {
        return Err("POLICY_ATTESTATION_VERSION_INVALID".to_string());
    }
    let att_id = p.attestation_id.trim();
    if att_id.len() < 16 || att_id.len() > 64 {
        return Err("POLICY_ATTESTATION_ID_INVALID".to_string());
    }
    if revoked_attestation_ids.contains(att_id) {
        return Err("POLICY_ATTESTATION_REVOKED".to_string());
    }
    if p.key_id.trim() != expected_key_id.trim() {
        return Err("POLICY_ATTESTATION_KEY_ID_MISMATCH".to_string());
    }

    let intent_contract_norm = intent
        .token_contract
        .as_deref()
        .map(|s| s.trim().to_lowercase());
    let att_contract_norm = p.token_contract.as_deref().map(|s| s.trim().to_lowercase());
    if p.operation_id.trim() != intent.operation_id.trim()
        || p.operation_type != intent.operation_type
        || p.asset != intent.asset
        || p.network_code != intent.network_code
        || p.chain_id != intent.chain_id
        || att_contract_norm != intent_contract_norm
        || !p
            .source_hot_wallet_address
            .trim()
            .eq_ignore_ascii_case(intent.source_hot_wallet_address.trim())
        || !p
            .destination_address
            .trim()
            .eq_ignore_ascii_case(intent.destination_address.trim())
        || p.amount_base_units.trim() != intent.amount_base_units.trim()
        || p.max_fee_base_units.trim() != intent.max_fee_base_units.trim()
        || !p
            .intent_digest
            .trim()
            .eq_ignore_ascii_case(expected_intent_digest.trim())
    {
        return Err("POLICY_ATTESTATION_INTENT_MISMATCH".to_string());
    }

    if p.kyt_provider_name.trim().to_lowercase() != "publicaml"
        || p.kyt_decision != "APPROVED"
        || p.kyt_outcome != "APPROVED"
        || p.kyt_verification_mode != "SERVER_DB_VERIFIED"
        || !is_valid_hex_64(p.kyt_raw_response_sha256.trim())
    {
        return Err("POLICY_ATTESTATION_KYT_INVALID".to_string());
    }

    let intent_kyt_ref = intent
        .policy_context
        .as_ref()
        .and_then(|c| c.kyt_screening_id.as_deref())
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .ok_or_else(|| "POLICY_ATTESTATION_KYT_INVALID".to_string())?;
    if !intent_kyt_ref.eq_ignore_ascii_case(p.kyt_screening_id.trim()) {
        return Err("POLICY_ATTESTATION_KYT_REF_MISMATCH".to_string());
    }

    let kyt_eval_ms = parse_iso_ms(&p.kyt_evaluated_at_iso)
        .map_err(|_| "POLICY_ATTESTATION_KYT_STALE".to_string())?;
    if kyt_eval_ms > now_ms + 60_000 || now_ms - kyt_eval_ms > 15 * 60_000 {
        return Err("POLICY_ATTESTATION_KYT_STALE".to_string());
    }

    let issued_ms =
        parse_iso_ms(&p.issued_at_iso).map_err(|_| "POLICY_ATTESTATION_EXPIRED".to_string())?;
    let exp_ms =
        parse_iso_ms(&p.expires_at_iso).map_err(|_| "POLICY_ATTESTATION_EXPIRED".to_string())?;
    if issued_ms > now_ms + 5_000 || exp_ms <= now_ms {
        return Err("POLICY_ATTESTATION_EXPIRED".to_string());
    }

    if p.approvals_required < 1 {
        return Err("POLICY_ATTESTATION_APPROVALS_ZERO_FORBIDDEN".to_string());
    }

    if p.approved_by.len() < p.approvals_required {
        return Err("POLICY_ATTESTATION_APPROVALS_INSUFFICIENT".to_string());
    }

    let mut seen_approvers = HashSet::new();
    for app in &p.approved_by {
        let id = app.approver_id.trim();
        let role = app.role.trim().to_lowercase();
        if id.is_empty()
            || p.initiator_user_id
                .as_deref()
                .map(|u| u.trim() == id)
                .unwrap_or(false)
        {
            return Err("POLICY_ATTESTATION_SELF_APPROVAL_FORBIDDEN".to_string());
        }
        if role.is_empty()
            || role.contains("support")
            || role.contains("user")
            || role.contains("customer")
            || role.contains("read_only")
            || role.contains("readonly")
        {
            return Err("POLICY_ATTESTATION_APPROVER_ROLE_INSUFFICIENT".to_string());
        }
        let aal2_ms = parse_iso_ms(&app.aal2_session_verified_at_iso)
            .map_err(|_| "POLICY_ATTESTATION_APPROVAL_UNVERIFIED".to_string())?;
        if aal2_ms > now_ms + 5_000 || app.approval_record_id.trim().is_empty() {
            return Err("POLICY_ATTESTATION_APPROVAL_UNVERIFIED".to_string());
        }
        if !is_valid_hex_64(app.approval_digest.trim()) {
            return Err("POLICY_ATTESTATION_APPROVAL_DIGEST_INVALID".to_string());
        }
        if !seen_approvers.insert(id.to_string()) {
            return Err("POLICY_ATTESTATION_DUPLICATE_APPROVER".to_string());
        }
    }

    Ok(())
}

#[derive(Debug, Clone)]
pub enum ChainSigningTask {
    Evm {
        prehash: [u8; 32],
        chain_id: u64,
        nonce: u64,
        tx_type: u8,
        gas_limit: u128,
        max_fee_per_gas: u128,
        max_priority_fee_per_gas: u128,
        gas_price: u128,
        to_addr: [u8; 20],
        value_wei: u128,
        data: Vec<u8>,
    },
    Tron {
        tx_id_bytes: [u8; 32],
        tx_hash_hex: String,
        permission_id: Option<u32>,
    },
    Btc {
        unsigned_tx: BtcTx,
        input_values_sat: Vec<u64>,
        sighashes: Vec<[u8; 32]>,
        psbt: Option<Psbt>,
    },
}

fn is_valid_hex_64(s: &str) -> bool {
    s.len() == 64 && s.bytes().all(|b| b.is_ascii_hexdigit())
}

fn is_positive_integer_string(s: &str) -> bool {
    if s == "0" {
        return true;
    }
    !s.is_empty()
        && s.len() <= 78
        && s.as_bytes()[0].is_ascii_digit()
        && s.as_bytes()[0] != b'0'
        && s.bytes().all(|b| b.is_ascii_digit())
}

fn parse_u128_decimal(s: &str) -> Result<u128, String> {
    if !is_positive_integer_string(s) {
        return Err("INVALID_DECIMAL_INTEGER".to_string());
    }
    s.parse::<u128>()
        .map_err(|_| "INTEGER_OVERFLOW_U128".to_string())
}

fn canonical_contract_for_pair(pair: &str) -> Option<Option<&'static str>> {
    match pair {
        "BTC:BTC" | "LTC:LTC" | "ETH:ERC20" | "BNB:BEP20" | "TRX:TRC20" => Some(None),
        "USDT:ERC20" => Some(Some("0xdAC17F958D2ee523a2206206994597C13D831ec7")),
        "USDT:BEP20" => Some(Some("0x55d398326f99059fF775485246999027B3197955")),
        "USDT:TRC20" => Some(Some("TR7NHqjeKQxGTCi8q8ZY4pL8otSzgjLj6t")),
        _ => None,
    }
}

fn canonical_decimals_for_pair(pair: &str) -> Option<u32> {
    match pair {
        "BTC:BTC" | "LTC:LTC" => Some(8),
        "ETH:ERC20" | "BNB:BEP20" | "USDT:BEP20" => Some(18),
        "TRX:TRC20" | "USDT:ERC20" | "USDT:TRC20" => Some(6),
        _ => None,
    }
}

fn canonical_evm_chain_id(network_code: &str) -> Option<u64> {
    match network_code {
        "ERC20" => Some(1),
        "BEP20" => Some(56),
        _ => None,
    }
}

fn is_operation_pair_supported(op_type: &str, pair: &str) -> bool {
    match op_type {
        // LTC intentionally kept blocked for mainnet production signing parity with Stage 6/7 KYT lock.
        "WITHDRAWAL" | "SWEEP" => matches!(
            pair,
            "BTC:BTC" | "ETH:ERC20" | "USDT:ERC20" | "USDT:BEP20" | "USDT:TRC20"
        ),
        "GAS_FUNDING" => matches!(pair, "ETH:ERC20" | "BNB:BEP20" | "TRX:TRC20"),
        "RESOURCE_DELEGATION" | "RESOURCE_UNDELEGATION" => pair == "TRX:TRC20",
        _ => false,
    }
}

pub fn canonical_sweep_derivation_path(
    network_code: &str,
    derivation_index: u32,
) -> Result<String, String> {
    if derivation_index < 1 || derivation_index > 0x7fff_ffff {
        return Err("SIGNING_DERIVATION_INDEX_INVALID".to_string());
    }
    match network_code {
        "BTC" => Ok(format!("m/84'/0'/0'/0/{derivation_index}")),
        "LTC" => Ok(format!("m/84'/2'/0'/0/{derivation_index}")),
        "TRC20" => Ok(format!("m/44'/195'/0'/0/{derivation_index}")),
        "ERC20" | "BEP20" => Ok(format!("m/44'/60'/0'/0/{derivation_index}")),
        _ => Err("SIGNING_NETWORK_UNSUPPORTED".to_string()),
    }
}

fn normalize_network_address(network_code: &str, address: &str) -> String {
    let t = address.trim();
    if network_code == "ERC20" || network_code == "BEP20" {
        t.to_lowercase()
    } else {
        t.to_string()
    }
}

pub fn parse_iso_ms(iso: &str) -> Result<i64, String> {
    DateTime::parse_from_rfc3339(iso.trim())
        .or_else(|_| DateTime::parse_from_str(iso.trim(), "%Y-%m-%dT%H:%M:%S%.fZ").map(|d| d))
        .map(|dt| dt.with_timezone(&Utc).timestamp_millis())
        .map_err(|_| "INVALID_ISO_TIMESTAMP".to_string())
}

/// Computes the exact SHA-256 hex digest matching TypeScript `computeCanonicalSigningIntentDigest`.
pub fn compute_canonical_signing_intent_digest(intent: &SigningIntentContract) -> String {
    let ctx_val = match &intent.policy_context {
        None => serde_json::Value::Null,
        Some(ctx) => {
            let allowlisted = ctx.allowlisted_destinations.as_ref().map(|v| {
                let mut cloned = v.clone();
                cloned.sort();
                serde_json::Value::Array(
                    cloned.into_iter().map(serde_json::Value::String).collect(),
                )
            });
            // Caller-supplied approval claims are not authority and must not be
            // folded into the intent digest. Verified administrator approvals
            // are independently bound by the signed policy-attestation payload.
            let approvals = serde_json::Value::Null;
            let utxo_inputs = ctx.utxo_inputs.as_ref().map(|list| {
                let mut items: Vec<(String, serde_json::Value)> = list
                    .iter()
                    .map(|inp| {
                        let v = serde_json::json!([inp.txid, inp.vout, inp.value_sat]);
                        (serde_json::to_string(&v).unwrap_or_default(), v)
                    })
                    .collect();
                items.sort_by(|a, b| a.0.cmp(&b.0));
                serde_json::Value::Array(items.into_iter().map(|(_, v)| v).collect())
            });
            let utxo_outputs = ctx.utxo_outputs.as_ref().map(|list| {
                let mut items: Vec<(String, serde_json::Value)> = list
                    .iter()
                    .map(|out| {
                        let v = serde_json::json!([out.address, out.value_sat, out.role]);
                        (serde_json::to_string(&v).unwrap_or_default(), v)
                    })
                    .collect();
                items.sort_by(|a, b| a.0.cmp(&b.0));
                serde_json::Value::Array(items.into_iter().map(|(_, v)| v).collect())
            });

            serde_json::json!([
                ctx.initiator_user_id,
                ctx.wallet_id,
                ctx.usd_amount,
                ctx.per_tx_limit_usd,
                ctx.daily_window_limit_usd,
                ctx.daily_spent_usd,
                ctx.dual_approval_threshold_usd,
                allowlisted.unwrap_or(serde_json::Value::Null),
                ctx.kyt_decision,
                ctx.kyt_screening_id,
                approvals.unwrap_or(serde_json::Value::Null),
                ctx.calldata_hex.as_ref().map(|s| s.trim().to_lowercase()),
                utxo_inputs.unwrap_or(serde_json::Value::Null),
                utxo_outputs.unwrap_or(serde_json::Value::Null),
                ctx.tron_raw_data_hex.as_ref().map(|s| s
                    .trim()
                    .trim_start_matches("0x")
                    .trim_start_matches("0X")
                    .trim()
                    .to_lowercase()),
                ctx.tron_contract_type,
                ctx.derivation_index,
                ctx.derivation_path.as_ref().map(|s| s.trim().to_string()),
                ctx.expected_signer_public_key_hex.as_ref().map(|s| s
                    .trim()
                    .trim_start_matches("0x")
                    .trim_start_matches("0X")
                    .trim()
                    .to_lowercase()),
            ])
        }
    };

    let ctx = intent.policy_context.as_ref();
    let has_extended_input_fields = ctx
        .and_then(|c| c.utxo_inputs.as_ref())
        .map(|inps| inps.iter().any(|i| i.script_pub_key_hex.is_some()))
        .unwrap_or(false);

    let has_extended_fields = intent.request_id.is_some()
        || intent.idempotency_key.is_some()
        || intent.key_id.is_some()
        || intent.token_decimals.is_some()
        || intent.tx_nonce.is_some()
        || ctx
            .map(|c| {
                c.kyt_outcome.is_some()
                    || c.kyt_policy_version.is_some()
                    || c.kyt_evaluated_at_iso.is_some()
                    || c.kyt_max_age_ms.is_some()
                    || c.gas_parameters.is_some()
                    || c.psbt_base64.is_some()
                    || c.psbt_digest.is_some()
                    || c.tron_metadata.is_some()
            })
            .unwrap_or(false)
        || has_extended_input_fields;

    let mut payload = vec![
        serde_json::Value::String("wayones-signing-intent-v2".to_string()),
        serde_json::json!(intent.operation_id.trim()),
        serde_json::json!(intent.operation_type),
        serde_json::json!(intent.asset),
        serde_json::json!(intent.network_code),
        serde_json::json!(intent.chain_id),
        serde_json::json!(intent.token_contract.as_ref().map(|s| s.trim().to_string())),
        serde_json::json!(intent.source_hot_wallet_address.trim()),
        serde_json::json!(intent.destination_address.trim()),
        serde_json::json!(intent.amount_base_units.trim()),
        serde_json::json!(intent.max_fee_base_units.trim()),
        serde_json::json!(intent.nonce_or_utxo_digest.trim()),
        serde_json::json!(intent.approval_digest.trim()),
        serde_json::json!(intent.expires_at_iso.trim()),
        ctx_val,
    ];

    if has_extended_fields {
        let psbt_sha = ctx
            .and_then(|c| c.psbt_base64.as_ref())
            .map(|b| hex::encode(Sha256::digest(b.trim().as_bytes())));
        let script_list: serde_json::Value = if has_extended_input_fields {
            serde_json::Value::Array(
                ctx.and_then(|c| c.utxo_inputs.as_ref())
                    .map(|inps| {
                        inps.iter()
                            .map(|i| {
                                i.script_pub_key_hex
                                    .as_ref()
                                    .map(|h| serde_json::Value::String(h.trim().to_lowercase()))
                                    .unwrap_or(serde_json::Value::Null)
                            })
                            .collect()
                    })
                    .unwrap_or_default(),
            )
        } else {
            serde_json::Value::Null
        };

        payload.extend([
            serde_json::Value::String("wayones-signing-intent-ext-v1".to_string()),
            serde_json::json!(intent.request_id.as_ref().map(|s| s.trim().to_string())),
            serde_json::json!(intent
                .idempotency_key
                .as_ref()
                .map(|s| s.trim().to_string())),
            serde_json::json!(intent.key_id.as_ref().map(|s| s.trim().to_string())),
            serde_json::json!(intent.token_decimals),
            serde_json::json!(intent.tx_nonce),
            serde_json::json!(ctx.and_then(|c| c.kyt_outcome.clone())),
            serde_json::json!(
                ctx.and_then(|c| c.kyt_policy_version.as_ref().map(|s| s.trim().to_string()))
            ),
            serde_json::json!(ctx.and_then(|c| c
                .kyt_evaluated_at_iso
                .as_ref()
                .map(|s| s.trim().to_string()))),
            serde_json::json!(ctx.and_then(|c| c.kyt_max_age_ms)),
            ctx.and_then(|c| c.gas_parameters.clone())
                .unwrap_or(serde_json::Value::Null),
            serde_json::json!(
                ctx.and_then(|c| c.psbt_digest.as_ref().map(|s| s.trim().to_lowercase()))
            ),
            serde_json::json!(psbt_sha),
            ctx.and_then(|c| c.tron_metadata.clone())
                .unwrap_or(serde_json::Value::Null),
            script_list,
        ]);
    }

    let serialized = serde_json::to_string(&payload).unwrap_or_default();
    hex::encode(Sha256::digest(serialized.as_bytes()))
}

pub fn verify_signing_intent_policy(
    intent: &SigningIntentContract,
    expected_digest: Option<&str>,
    now_ms: i64,
) -> Result<String, String> {
    let op_id = intent.operation_id.trim();
    if op_id.len() < 8
        || op_id.len() > 128
        || !op_id
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || matches!(b, b':' | b'_' | b'-'))
    {
        return Err("SIGNING_OPERATION_ID_INVALID".to_string());
    }
    if !is_valid_hex_64(intent.approval_digest.trim()) {
        return Err("SIGNING_APPROVAL_DIGEST_MISSING".to_string());
    }
    if !is_valid_hex_64(intent.nonce_or_utxo_digest.trim()) {
        return Err("SIGNING_NONCE_OR_UTXO_DIGEST_INVALID".to_string());
    }
    if intent.source_hot_wallet_address.trim().is_empty()
        || intent.destination_address.trim().is_empty()
        || intent.source_hot_wallet_address.trim() == intent.destination_address.trim()
    {
        return Err("SIGNING_ENDPOINT_ADDRESS_INVALID".to_string());
    }

    if intent.network_code == "LTC" || intent.asset == "LTC" {
        return Err("SIGNING_LTC_MAINNET_DISABLED".to_string());
    }

    let pair_key = format!("{}:{}", intent.asset, intent.network_code);
    let canonical_contract = canonical_contract_for_pair(&pair_key)
        .ok_or_else(|| "SIGNING_PAIR_UNSUPPORTED".to_string())?;
    if !is_operation_pair_supported(&intent.operation_type, &pair_key) {
        return Err("SIGNING_PAIR_UNSUPPORTED".to_string());
    }

    let norm_provided = intent
        .token_contract
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty());
    match canonical_contract {
        None => {
            if norm_provided.is_some() {
                return Err("SIGNING_NATIVE_ASSET_CANNOT_HAVE_CONTRACT".to_string());
            }
        }
        Some(expected_c) => {
            let ok = match norm_provided {
                Some(c) if intent.network_code == "TRC20" => c == expected_c,
                Some(c) => c.eq_ignore_ascii_case(expected_c),
                None => false,
            };
            if !ok {
                return Err("SIGNING_TOKEN_CONTRACT_MISMATCH".to_string());
            }
        }
    }

    if let Some(expected_chain) = canonical_evm_chain_id(&intent.network_code) {
        if intent.chain_id != Some(expected_chain) {
            return Err("SIGNING_EVM_CHAIN_ID_MISMATCH".to_string());
        }
    }

    if let Some(dec) = intent.token_decimals {
        if canonical_decimals_for_pair(&pair_key) != Some(dec) {
            return Err("SIGNING_TOKEN_DECIMALS_MISMATCH".to_string());
        }
    }

    let amount_val = parse_u128_decimal(intent.amount_base_units.trim())
        .map_err(|_| "SIGNING_AMOUNT_OR_FEE_INVALID".to_string())?;
    if amount_val == 0 {
        return Err("SIGNING_AMOUNT_OR_FEE_INVALID".to_string());
    }
    let max_fee_val = parse_u128_decimal(intent.max_fee_base_units.trim())
        .map_err(|_| "SIGNING_AMOUNT_OR_FEE_INVALID".to_string())?;

    let expires_ms =
        parse_iso_ms(&intent.expires_at_iso).map_err(|_| "SIGNING_INTENT_EXPIRED".to_string())?;
    if expires_ms <= now_ms {
        return Err("SIGNING_INTENT_EXPIRED".to_string());
    }

    let computed_digest = compute_canonical_signing_intent_digest(intent);
    if let Some(exp) = expected_digest {
        let norm = exp.trim().to_lowercase();
        if !is_valid_hex_64(&norm) {
            return Err("SIGNING_EXPECTED_DIGEST_INVALID".to_string());
        }
        let a = hex::decode(&computed_digest).map_err(|_| "DIGEST_DECODE_ERR".to_string())?;
        let b = hex::decode(&norm).map_err(|_| "DIGEST_DECODE_ERR".to_string())?;
        if a.ct_eq(&b).unwrap_u8() != 1 {
            return Err("SIGNING_INTENT_TAMPERED".to_string());
        }
    }

    let ctx = intent
        .policy_context
        .as_ref()
        .ok_or_else(|| "SIGNING_POLICY_CONTEXT_REQUIRED".to_string())?;

    if ctx.kyt_decision.as_deref() != Some("APPROVED")
        || ctx
            .kyt_outcome
            .as_deref()
            .map(|o| o != "APPROVED")
            .unwrap_or(false)
        || ctx
            .kyt_screening_id
            .as_deref()
            .map(|s| s.trim().is_empty())
            .unwrap_or(true)
    {
        return Err("SIGNING_KYT_NOT_APPROVED".to_string());
    }
    if let Some(eval_iso) = ctx.kyt_evaluated_at_iso.as_deref() {
        let eval_ms =
            parse_iso_ms(eval_iso).map_err(|_| "SIGNING_KYT_TIMESTAMP_INVALID".to_string())?;
        let max_age = ctx.kyt_max_age_ms.unwrap_or(15 * 60_000);
        if eval_ms > now_ms + 60_000 {
            return Err("SIGNING_KYT_TIMESTAMP_INVALID".to_string());
        }
        if now_ms - eval_ms > max_age {
            return Err("SIGNING_KYT_EVIDENCE_STALE".to_string());
        }
    }

    if (intent.network_code == "ERC20" || intent.network_code == "BEP20")
        && ctx.calldata_hex.is_none()
    {
        return Err("SIGNING_EVM_CALLDATA_MISSING".to_string());
    }
    if intent.network_code == "BTC"
        && (ctx
            .utxo_inputs
            .as_ref()
            .map(|v| v.is_empty())
            .unwrap_or(true)
            || ctx
                .utxo_outputs
                .as_ref()
                .map(|v| v.is_empty())
                .unwrap_or(true))
    {
        return Err("SIGNING_UTXO_PLAN_INCOMPLETE".to_string());
    }
    if intent.network_code == "TRC20"
        && ctx
            .tron_raw_data_hex
            .as_deref()
            .map(|s| s.trim().is_empty())
            .unwrap_or(true)
    {
        return Err("SIGNING_TRON_RAW_DATA_MISSING".to_string());
    }

    // Spend limits
    if let Some(usd_num) = &ctx.usd_amount {
        let usd = usd_num
            .as_f64()
            .filter(|v| v.is_finite() && *v > 0.0)
            .ok_or_else(|| "SIGNING_USD_AMOUNT_INVALID".to_string())?;
        if let Some(per_tx) = ctx.per_tx_limit_usd.as_ref().and_then(|n| n.as_f64()) {
            if usd > per_tx {
                return Err("SIGNING_EXCEEDS_PER_TX_LIMIT".to_string());
            }
        }
        if let Some(daily_lim) = ctx.daily_window_limit_usd.as_ref().and_then(|n| n.as_f64()) {
            let spent = ctx
                .daily_spent_usd
                .as_ref()
                .and_then(|n| n.as_f64())
                .unwrap_or(0.0);
            if usd + spent > daily_lim {
                return Err("SIGNING_EXCEEDS_DAILY_WINDOW_LIMIT".to_string());
            }
        }
    }

    // Destination allowlist
    if let Some(allowlist) = &ctx.allowlisted_destinations {
        if allowlist.is_empty() {
            return Err("SIGNING_ALLOWLIST_EMPTY".to_string());
        }
        let target = normalize_network_address(&intent.network_code, &intent.destination_address);
        let allowed: HashSet<String> = allowlist
            .iter()
            .map(|a| normalize_network_address(&intent.network_code, a))
            .collect();
        if !allowed.contains(&target) {
            return Err("SIGNING_DESTINATION_NOT_ALLOWLISTED".to_string());
        }
    }

    // Dual approval quorum check (missing or non-positive USD never lowers required quorum)
    let threshold_usd = ctx
        .dual_approval_threshold_usd
        .as_ref()
        .and_then(|n| n.as_f64())
        .unwrap_or(2000.0);
    let usd_amt = ctx.usd_amount.as_ref().and_then(|n| n.as_f64());
    let usd_missing_or_high = usd_amt
        .map(|v| !v.is_finite() || v <= 0.0 || v >= threshold_usd)
        .unwrap_or(true);
    if ctx.approvals.is_some() || (usd_missing_or_high && ctx.initiator_user_id.is_some()) {
        let approvals = ctx.approvals.as_deref().unwrap_or(&[]);
        let required_count = if usd_missing_or_high { 2 } else { 1 };
        let mut seen_approvers = HashSet::new();
        for a in approvals {
            let approver_id = a.approver_id.trim();
            let role = a.role.trim().to_lowercase();
            if approver_id.is_empty() || Some(approver_id) == ctx.initiator_user_id.as_deref() {
                return Err("SIGNING_SELF_APPROVAL_FORBIDDEN".to_string());
            }
            if role.is_empty()
                || role.contains("support")
                || role.contains("user")
                || role.contains("customer")
                || role.contains("read_only")
                || role.contains("readonly")
            {
                return Err("SIGNING_APPROVER_ROLE_INSUFFICIENT".to_string());
            }
            if !a.totp_verified {
                return Err("SIGNING_APPROVER_2FA_REQUIRED".to_string());
            }
            let app_ms = parse_iso_ms(&a.approved_at_iso)
                .map_err(|_| "SIGNING_APPROVAL_TIMESTAMP_INVALID".to_string())?;
            if app_ms > now_ms + 5_000 {
                return Err("SIGNING_APPROVAL_TIMESTAMP_INVALID".to_string());
            }
            if !is_valid_hex_64(a.approval_signature_digest.trim()) {
                return Err("SIGNING_APPROVAL_SIGNATURE_INVALID".to_string());
            }
            if !seen_approvers.insert(approver_id.to_string()) {
                return Err("SIGNING_DUPLICATE_APPROVER_QUORUM".to_string());
            }
        }
        if seen_approvers.len() < required_count {
            return Err("SIGNING_INSUFFICIENT_APPROVAL_QUORUM".to_string());
        }
    }

    // EVM calldata & gas validation
    if intent.network_code == "ERC20" || intent.network_code == "BEP20" {
        if let Some(calldata_raw) = ctx.calldata_hex.as_deref() {
            let clean = calldata_raw.trim().to_lowercase();
            if intent.token_contract.is_none() {
                if !clean.is_empty() && clean != "0x" {
                    return Err("SIGNING_NATIVE_EVM_CANNOT_HAVE_CALLDATA".to_string());
                }
            } else {
                let norm = if clean.starts_with("0x") {
                    clean
                } else {
                    format!("0x{clean}")
                };
                if !norm.starts_with("0xa9059cbb") || norm.len() != 138 {
                    return Err("SIGNING_EVM_UNAPPROVED_CALLDATA_SELECTOR".to_string());
                }
                let cd_bytes = hex::decode(&norm[2..])
                    .map_err(|_| "SIGNING_EVM_CALLDATA_DECODE_FAILED".to_string())?;
                if cd_bytes.len() != 68 || cd_bytes[4..16].iter().any(|&b| b != 0) {
                    return Err("SIGNING_EVM_CALLDATA_DECODE_FAILED".to_string());
                }
                let decoded_to = format!("0x{}", hex::encode(&cd_bytes[16..36]));
                if !decoded_to.eq_ignore_ascii_case(intent.destination_address.trim()) {
                    return Err("SIGNING_EVM_CALLDATA_RECIPIENT_MISMATCH".to_string());
                }
                let mut amt_bytes = [0u8; 32];
                amt_bytes.copy_from_slice(&cd_bytes[36..68]);
                if amt_bytes[..16].iter().any(|&b| b != 0) {
                    return Err("SIGNING_EVM_CALLDATA_AMOUNT_MISMATCH".to_string());
                }
                let mut lo = [0u8; 16];
                lo.copy_from_slice(&amt_bytes[16..32]);
                let decoded_amt = u128::from_be_bytes(lo);
                if decoded_amt != amount_val {
                    return Err("SIGNING_EVM_CALLDATA_AMOUNT_MISMATCH".to_string());
                }
            }
        }
        if let Some(gp_val) = &ctx.gas_parameters {
            let gp: CustodyGasParameters = serde_json::from_value(gp_val.clone())
                .map_err(|_| "SIGNING_EVM_GAS_LIMIT_INVALID".to_string())?;
            let gas_limit = parse_u128_decimal(gp.gas_limit.trim())
                .map_err(|_| "SIGNING_EVM_GAS_LIMIT_INVALID".to_string())?;
            if gas_limit == 0 {
                return Err("SIGNING_EVM_GAS_LIMIT_INVALID".to_string());
            }
            let fee_per_gas_str = if gp.tx_type == Some(0) {
                gp.gas_price.as_deref()
            } else {
                gp.max_fee_per_gas.as_deref().or(gp.gas_price.as_deref())
            }
            .ok_or_else(|| "SIGNING_EVM_FEE_PER_GAS_INVALID".to_string())?;
            let fee_per_gas = parse_u128_decimal(fee_per_gas_str.trim())
                .map_err(|_| "SIGNING_EVM_FEE_PER_GAS_INVALID".to_string())?;
            if fee_per_gas == 0 {
                return Err("SIGNING_EVM_FEE_PER_GAS_INVALID".to_string());
            }
            if let Some(prio_str) = gp.max_priority_fee_per_gas.as_deref() {
                let prio = parse_u128_decimal(prio_str.trim())
                    .map_err(|_| "SIGNING_EVM_PRIORITY_FEE_INVALID".to_string())?;
                if prio > fee_per_gas {
                    return Err("SIGNING_EVM_PRIORITY_FEE_INVALID".to_string());
                }
            }
            let max_total = gas_limit
                .checked_mul(fee_per_gas)
                .ok_or_else(|| "SIGNING_EVM_FEE_CAP_EXCEEDED".to_string())?;
            if max_total > max_fee_val {
                return Err("SIGNING_EVM_FEE_CAP_EXCEEDED".to_string());
            }
        }
    }

    // UTXO validation
    if ctx.utxo_inputs.is_some() || ctx.utxo_outputs.is_some() {
        let inputs = ctx
            .utxo_inputs
            .as_ref()
            .filter(|v| !v.is_empty())
            .ok_or_else(|| "SIGNING_UTXO_PLAN_INCOMPLETE".to_string())?;
        let outputs = ctx
            .utxo_outputs
            .as_ref()
            .filter(|v| !v.is_empty())
            .ok_or_else(|| "SIGNING_UTXO_PLAN_INCOMPLETE".to_string())?;

        let mut seen_outpoints = HashSet::new();
        let mut input_sum: u128 = 0;
        for inp in inputs {
            if !is_valid_hex_64(&inp.txid) {
                return Err("SIGNING_UTXO_INPUT_INVALID".to_string());
            }
            let val = parse_u128_decimal(inp.value_sat.trim())
                .map_err(|_| "SIGNING_UTXO_INPUT_INVALID".to_string())?;
            if val == 0 {
                return Err("SIGNING_UTXO_INPUT_INVALID".to_string());
            }
            let key = format!("{}:{}", inp.txid.to_lowercase(), inp.vout);
            if !seen_outpoints.insert(key) {
                return Err("SIGNING_UTXO_DUPLICATE_INPUT".to_string());
            }
            input_sum = input_sum
                .checked_add(val)
                .ok_or_else(|| "SIGNING_UTXO_INPUT_INVALID".to_string())?;
        }

        let payouts: Vec<&CustodyUtxoOutputSpec> =
            outputs.iter().filter(|o| o.role == "payout").collect();
        let changes: Vec<&CustodyUtxoOutputSpec> =
            outputs.iter().filter(|o| o.role == "change").collect();
        if payouts.len() != 1 || outputs.len() > 2 || payouts.len() + changes.len() != outputs.len()
        {
            return Err("SIGNING_UTXO_OUTPUT_STRUCTURE_INVALID".to_string());
        }
        let mut output_sum: u128 = 0;
        for o in outputs {
            if o.address.trim().is_empty() {
                return Err("SIGNING_UTXO_OUTPUT_STRUCTURE_INVALID".to_string());
            }
            let v = parse_u128_decimal(o.value_sat.trim())
                .map_err(|_| "SIGNING_UTXO_OUTPUT_STRUCTURE_INVALID".to_string())?;
            if v == 0 {
                return Err("SIGNING_UTXO_OUTPUT_STRUCTURE_INVALID".to_string());
            }
            output_sum += v;
        }
        if payouts[0].address.trim() != intent.destination_address.trim()
            || payouts[0].value_sat.trim() != intent.amount_base_units.trim()
        {
            return Err("SIGNING_UTXO_PAYOUT_MISMATCH".to_string());
        }
        for ch in changes {
            if ch.address.trim() != intent.source_hot_wallet_address.trim() {
                return Err("SIGNING_UTXO_UNAUTHORIZED_CHANGE_ADDRESS".to_string());
            }
        }
        if input_sum <= output_sum || (input_sum - output_sum) > max_fee_val {
            return Err("SIGNING_UTXO_FEE_OUT_OF_BOUNDS".to_string());
        }
    }

    // TRON raw_data_hex validation
    if intent.network_code == "TRC20" {
        if let Some(raw_hex) = ctx.tron_raw_data_hex.as_deref() {
            let clean = raw_hex
                .trim()
                .trim_start_matches("0x")
                .trim_start_matches("0X")
                .to_lowercase();
            if clean.len() < 16
                || clean.len() % 2 != 0
                || !clean.bytes().all(|b| b.is_ascii_hexdigit())
            {
                return Err("SIGNING_TRON_RAW_DATA_HEX_INVALID".to_string());
            }
            let raw_bytes = hex::decode(&clean).map_err(|_| "SIGNING_TRON_RAW_DATA_HEX_INVALID")?;
            let tx_id_hex = hex::encode(Sha256::digest(&raw_bytes));
            if tx_id_hex != intent.nonce_or_utxo_digest.trim().to_lowercase() {
                return Err("SIGNING_TRON_RAW_DATA_DIGEST_MISMATCH".to_string());
            }
            if let Some(ct) = ctx.tron_contract_type.as_deref() {
                let allowed = match intent.operation_type.as_str() {
                    "GAS_FUNDING" => ct == "TransferContract",
                    "RESOURCE_DELEGATION" => ct == "DelegateResourceContract",
                    "RESOURCE_UNDELEGATION" => ct == "UnDelegateResourceContract",
                    _ => ct == "TriggerSmartContract",
                };
                if !allowed {
                    return Err("SIGNING_TRON_CONTRACT_TYPE_MISMATCH".to_string());
                }
            }
            if let Some(meta_val) = &ctx.tron_metadata {
                let meta: CustodyTronMetadata = serde_json::from_value(meta_val.clone())
                    .map_err(|_| "SIGNING_TRON_METADATA_INVALID".to_string())?;
                if meta.expiration_ms <= now_ms {
                    return Err("SIGNING_TRON_TRANSACTION_EXPIRED".to_string());
                }
                if meta.ref_block_bytes.len() != 4
                    || !meta.ref_block_bytes.bytes().all(|b| b.is_ascii_hexdigit())
                    || meta.ref_block_hash.len() != 16
                    || !meta.ref_block_hash.bytes().all(|b| b.is_ascii_hexdigit())
                {
                    return Err("SIGNING_TRON_TAPOS_REFERENCE_INVALID".to_string());
                }
                let fee_lim = parse_u128_decimal(meta.fee_limit_sun.trim())
                    .map_err(|_| "SIGNING_TRON_FEE_LIMIT_EXCEEDED".to_string())?;
                if fee_lim > max_fee_val {
                    return Err("SIGNING_TRON_FEE_LIMIT_EXCEEDED".to_string());
                }
                if let Some(pid) = meta.permission_id {
                    if pid > 9 {
                        return Err("SIGNING_TRON_PERMISSION_ID_INVALID".to_string());
                    }
                }
                if let Some(w) = meta.required_signature_weight {
                    if w < 1 {
                        return Err("SIGNING_TRON_SIGNATURE_WEIGHT_INVALID".to_string());
                    }
                }
            }
        }
    }

    // HD derivation path validation for sweeps only
    if ctx.derivation_index.is_some() || ctx.derivation_path.is_some() {
        if intent.operation_type != "SWEEP" {
            return Err("SIGNING_DERIVATION_ONLY_ALLOWED_FOR_SWEEPS".to_string());
        }
        let idx = ctx
            .derivation_index
            .ok_or_else(|| "SIGNING_DERIVATION_INDEX_INVALID".to_string())?;
        let expected_path = canonical_sweep_derivation_path(&intent.network_code, idx)?;
        if let Some(p) = ctx.derivation_path.as_deref() {
            if p.trim() != expected_path {
                return Err("SIGNING_DERIVATION_PATH_MISMATCH".to_string());
            }
        }
    }

    Ok(computed_digest)
}

fn verify_signer_matches_source_address(
    intent: &SigningIntentContract,
    derived_pk: &AffinePoint,
) -> Result<(), String> {
    let comp_hex = hex::encode(
        k256::PublicKey::from_affine(*derived_pk)
            .map_err(|_| "SIGNER_PUBKEY_INVALID".to_string())?
            .to_sec1_bytes(),
    );

    if let Some(exp_pk) = intent
        .policy_context
        .as_ref()
        .and_then(|c| c.expected_signer_public_key_hex.as_deref())
    {
        let clean = exp_pk
            .trim()
            .trim_start_matches("0x")
            .trim_start_matches("0X")
            .to_lowercase();
        let dk_pk = derived_pk;
        if clean.len() == 66 {
            if clean != comp_hex {
                return Err("SIGNER_DERIVED_PUBKEY_MISMATCH".to_string());
            }
        } else {
            let uncomp = hex::encode(
                k256::elliptic_curve::sec1::ToSec1Point::to_sec1_point(dk_pk, false).as_bytes(),
            );
            if clean != uncomp {
                return Err("SIGNER_DERIVED_PUBKEY_MISMATCH".to_string());
            }
        }
    }

    let dk_aff = derived_pk;
    match intent.network_code.as_str() {
        "ERC20" | "BEP20" => {
            let derived_eth = compute_eth_address(dk_aff);
            if !derived_eth.eq_ignore_ascii_case(intent.source_hot_wallet_address.trim()) {
                return Err("SIGNER_EVM_SOURCE_ADDRESS_MISMATCH".to_string());
            }
        }
        "TRC20" => {
            // Single-key OR multisig hot-wallet check: if multisig tronMetadata is used, sourceHotWalletAddress
            // is the multisig account while one permission matches the derived signer address.
            let derived_tron = compute_tron_address(dk_aff);
            let tron_perms = intent
                .policy_context
                .as_ref()
                .and_then(|c| c.tron_metadata.as_ref())
                .and_then(|v| serde_json::from_value::<CustodyTronMetadata>(v.clone()).ok())
                .and_then(|m| m.signer_permissions);
            match tron_perms {
                Some(perms) if !perms.is_empty() => {
                    if !perms.iter().any(|p| p.address.trim() == derived_tron) {
                        return Err("SIGNER_TRON_PERMISSION_MISMATCH".to_string());
                    }
                }
                _ => {
                    if derived_tron != intent.source_hot_wallet_address.trim() {
                        return Err("SIGNER_TRON_SOURCE_ADDRESS_MISMATCH".to_string());
                    }
                }
            }
        }
        "BTC" => {
            let derived_btc = compute_btc_address(dk_aff);
            if derived_btc != intent.source_hot_wallet_address.trim() {
                return Err("SIGNER_BTC_SOURCE_ADDRESS_MISMATCH".to_string());
            }
        }
        _ => return Err("SIGNING_NETWORK_UNSUPPORTED".to_string()),
    }

    Ok(())
}

fn parse_evm_addr20(s: &str) -> Result<[u8; 20], String> {
    let clean = s.trim().trim_start_matches("0x").trim_start_matches("0X");
    let bytes = hex::decode(clean).map_err(|_| "EVM_ADDRESS_HEX_INVALID".to_string())?;
    if bytes.len() != 20 {
        return Err("EVM_ADDRESS_LEN_INVALID".to_string());
    }
    let mut out = [0u8; 20];
    out.copy_from_slice(&bytes);
    Ok(out)
}

fn encode_rlp_u128(v: u128, out: &mut Vec<u8>) {
    v.encode(out);
}

fn encode_rlp_bytes(bytes: &[u8], out: &mut Vec<u8>) {
    bytes.encode(out);
}

fn encode_rlp_list(payload: &[u8]) -> Vec<u8> {
    let mut out = Vec::with_capacity(payload.len() + 8);
    Header {
        list: true,
        payload_length: payload.len(),
    }
    .encode(&mut out);
    out.extend_from_slice(payload);
    out
}

pub fn reconstruct_chain_signing_task(
    intent: &SigningIntentContract,
    derived_pk: &AffinePoint,
) -> Result<ChainSigningTask, String> {
    verify_signer_matches_source_address(intent, derived_pk)?;

    let ctx = intent
        .policy_context
        .as_ref()
        .ok_or_else(|| "SIGNING_POLICY_CONTEXT_REQUIRED".to_string())?;

    match intent.network_code.as_str() {
        "ERC20" | "BEP20" => {
            let chain_id = intent
                .chain_id
                .ok_or_else(|| "SIGNING_EVM_CHAIN_ID_MISMATCH".to_string())?;
            let nonce = intent
                .tx_nonce
                .ok_or_else(|| "SIGNING_EVM_TX_NONCE_REQUIRED".to_string())?;
            let gp_val = ctx
                .gas_parameters
                .as_ref()
                .ok_or_else(|| "SIGNING_EVM_GAS_PARAMETERS_REQUIRED".to_string())?;
            let gp: CustodyGasParameters = serde_json::from_value(gp_val.clone())
                .map_err(|_| "SIGNING_EVM_GAS_LIMIT_INVALID".to_string())?;
            let gas_limit = parse_u128_decimal(gp.gas_limit.trim())?;
            let tx_type = gp.tx_type.unwrap_or(2);
            let max_fee_per_gas = gp
                .max_fee_per_gas
                .as_deref()
                .or(gp.gas_price.as_deref())
                .map(|s| parse_u128_decimal(s.trim()))
                .transpose()?
                .unwrap_or(0);
            let max_priority_fee_per_gas = gp
                .max_priority_fee_per_gas
                .as_deref()
                .map(|s| parse_u128_decimal(s.trim()))
                .transpose()?
                .unwrap_or(0);
            let gas_price = gp
                .gas_price
                .as_deref()
                .map(|s| parse_u128_decimal(s.trim()))
                .transpose()?
                .unwrap_or(max_fee_per_gas);

            let (to_addr, value_wei, data) = if let Some(tok) = intent.token_contract.as_deref() {
                let cd_raw = ctx.calldata_hex.as_deref().unwrap_or("").trim();
                let cd_clean = cd_raw.trim_start_matches("0x").trim_start_matches("0X");
                (
                    parse_evm_addr20(tok)?,
                    0u128,
                    hex::decode(cd_clean).map_err(|_| "EVM_CALLDATA_HEX_INVALID")?,
                )
            } else {
                (
                    parse_evm_addr20(&intent.destination_address)?,
                    parse_u128_decimal(intent.amount_base_units.trim())?,
                    Vec::new(),
                )
            };

            let mut list_body = Vec::new();
            let signing_payload = if tx_type == 0 {
                encode_rlp_u128(nonce as u128, &mut list_body);
                encode_rlp_u128(gas_price, &mut list_body);
                encode_rlp_u128(gas_limit, &mut list_body);
                encode_rlp_bytes(&to_addr, &mut list_body);
                encode_rlp_u128(value_wei, &mut list_body);
                encode_rlp_bytes(&data, &mut list_body);
                encode_rlp_u128(chain_id as u128, &mut list_body);
                encode_rlp_u128(0, &mut list_body);
                encode_rlp_u128(0, &mut list_body);
                encode_rlp_list(&list_body)
            } else {
                // EIP-2718 Type 2 (EIP-1559)
                encode_rlp_u128(chain_id as u128, &mut list_body);
                encode_rlp_u128(nonce as u128, &mut list_body);
                encode_rlp_u128(max_priority_fee_per_gas, &mut list_body);
                encode_rlp_u128(max_fee_per_gas, &mut list_body);
                encode_rlp_u128(gas_limit, &mut list_body);
                encode_rlp_bytes(&to_addr, &mut list_body);
                encode_rlp_u128(value_wei, &mut list_body);
                encode_rlp_bytes(&data, &mut list_body);
                // empty accessList []
                list_body.extend_from_slice(&encode_rlp_list(&[]));
                let mut typed = vec![0x02u8];
                typed.extend_from_slice(&encode_rlp_list(&list_body));
                typed
            };

            let digest: [u8; 32] = Keccak256::digest(&signing_payload).into();
            Ok(ChainSigningTask::Evm {
                prehash: digest,
                chain_id,
                nonce,
                tx_type,
                gas_limit,
                max_fee_per_gas,
                max_priority_fee_per_gas,
                gas_price,
                to_addr,
                value_wei,
                data,
            })
        }
        "TRC20" => {
            let raw_hex = ctx
                .tron_raw_data_hex
                .as_deref()
                .ok_or_else(|| "SIGNING_TRON_RAW_DATA_MISSING".to_string())?
                .trim()
                .trim_start_matches("0x")
                .trim_start_matches("0X");
            let raw_bytes =
                hex::decode(raw_hex).map_err(|_| "SIGNING_TRON_RAW_DATA_HEX_INVALID")?;
            let tx_id: [u8; 32] = Sha256::digest(&raw_bytes).into();
            let tx_hash_hex = hex::encode(tx_id);
            let permission_id = ctx
                .tron_metadata
                .as_ref()
                .and_then(|v| serde_json::from_value::<CustodyTronMetadata>(v.clone()).ok())
                .and_then(|m| m.permission_id);
            Ok(ChainSigningTask::Tron {
                tx_id_bytes: tx_id,
                tx_hash_hex,
                permission_id,
            })
        }
        "BTC" => {
            let inputs = ctx
                .utxo_inputs
                .as_ref()
                .ok_or_else(|| "SIGNING_UTXO_PLAN_INCOMPLETE".to_string())?;
            let outputs = ctx
                .utxo_outputs
                .as_ref()
                .ok_or_else(|| "SIGNING_UTXO_PLAN_INCOMPLETE".to_string())?;

            let comp_pk = k256::PublicKey::from_affine(*derived_pk)
                .map_err(|_| "BTC_PUBKEY_INVALID".to_string())?;
            let comp_bytes = comp_pk.to_sec1_bytes();
            let pk_hash160: [u8; 20] = Ripemd160::digest(Sha256::digest(&comp_bytes)).into();
            let expected_spk = ScriptBuf::new_p2wpkh(
                &bitcoin::WPubkeyHash::from_slice(&pk_hash160).map_err(|e| e.to_string())?,
            );

            let mut tx_ins = Vec::with_capacity(inputs.len());
            let mut input_values_sat = Vec::with_capacity(inputs.len());
            for inp in inputs {
                if let Some(spk_hex) = inp.script_pub_key_hex.as_deref() {
                    let norm = spk_hex.trim().trim_start_matches("0x").to_lowercase();
                    if norm != hex::encode(expected_spk.as_bytes()) {
                        return Err("SIGNER_BTC_INPUT_SCRIPT_PUBKEY_MISMATCH".to_string());
                    }
                }
                let txid = Txid::from_str(inp.txid.trim())
                    .map_err(|_| "SIGNING_UTXO_INPUT_INVALID".to_string())?;
                let val_u64 = inp
                    .value_sat
                    .trim()
                    .parse::<u64>()
                    .map_err(|_| "SIGNING_UTXO_INPUT_INVALID".to_string())?;
                input_values_sat.push(val_u64);
                tx_ins.push(TxIn {
                    previous_output: OutPoint::new(txid, inp.vout),
                    script_sig: ScriptBuf::new(),
                    sequence: Sequence::ENABLE_RBF_NO_LOCKTIME,
                    witness: Witness::new(),
                });
            }

            let mut tx_outs = Vec::with_capacity(outputs.len());
            for out in outputs {
                let addr = BtcAddress::from_str(out.address.trim())
                    .map_err(|_| "BTC_OUTPUT_ADDRESS_INVALID".to_string())?
                    .require_network(BtcNetwork::Bitcoin)
                    .map_err(|_| "BTC_OUTPUT_NETWORK_MISMATCH".to_string())?;
                let val_u64 = out
                    .value_sat
                    .trim()
                    .parse::<u64>()
                    .map_err(|_| "SIGNING_UTXO_OUTPUT_STRUCTURE_INVALID".to_string())?;
                tx_outs.push(TxOut {
                    value: BtcAmount::from_sat(val_u64),
                    script_pubkey: addr.script_pubkey(),
                });
            }

            let unsigned_tx = BtcTx {
                version: bitcoin::transaction::Version::TWO,
                lock_time: bitcoin::absolute::LockTime::ZERO,
                input: tx_ins,
                output: tx_outs,
            };

            let maybe_psbt = if let Some(b64) = ctx.psbt_base64.as_deref() {
                let b64_trimmed = b64.trim();
                let bytes = bitcoin::base64::engine::general_purpose::STANDARD
                    .decode(b64_trimmed)
                    .map_err(|_| "SIGNING_PSBT_DECODE_FAILED".to_string())?;
                let psbt = Psbt::deserialize(&bytes)
                    .map_err(|_| "SIGNING_PSBT_DESERIALIZE_FAILED".to_string())?;
                if let Some(expected_psbt_digest) = ctx.psbt_digest.as_deref() {
                    let actual_digest = hex::encode(Sha256::digest(b64_trimmed.as_bytes()));
                    if !actual_digest.eq_ignore_ascii_case(expected_psbt_digest.trim()) {
                        return Err("SIGNING_PSBT_DIGEST_MISMATCH".to_string());
                    }
                }
                if psbt.unsigned_tx.input.len() != unsigned_tx.input.len()
                    || psbt.unsigned_tx.output.len() != unsigned_tx.output.len()
                {
                    return Err("SIGNING_PSBT_STRUCTURE_MISMATCH".to_string());
                }
                Some(psbt)
            } else {
                None
            };

            let mut cache = SighashCache::new(&unsigned_tx);
            let mut sighashes = Vec::with_capacity(input_values_sat.len());
            for (i, &val_sat) in input_values_sat.iter().enumerate() {
                let sh = cache
                    .p2wpkh_signature_hash(
                        i,
                        &expected_spk,
                        BtcAmount::from_sat(val_sat),
                        EcdsaSighashType::All,
                    )
                    .map_err(|e| format!("BTC_SIGHASH_FAILED:{e}"))?;
                sighashes.push(sh.to_byte_array());
            }

            Ok(ChainSigningTask::Btc {
                unsigned_tx,
                input_values_sat,
                sighashes,
                psbt: maybe_psbt,
            })
        }
        _ => Err("SIGNING_NETWORK_UNSUPPORTED".to_string()),
    }
}

pub fn verify_low_s_and_pubkey(
    msg_digest32: &[u8; 32],
    r: &[u8; 32],
    s: &[u8; 32],
    rec_id: u8,
    expected_pk: &AffinePoint,
) -> Result<(), String> {
    let mut sig_bytes = [0u8; 64];
    sig_bytes[..32].copy_from_slice(r);
    sig_bytes[32..].copy_from_slice(s);
    let sig =
        K256Sig::from_slice(&sig_bytes).map_err(|_| "SIGNATURE_INVALID_SCALAR".to_string())?;
    if k256::ecdsa::signature::hazmat::PrehashVerifier::verify_prehash(
        &VerifyingKey::from_affine(*expected_pk).map_err(|_| "PUBKEY_INVALID".to_string())?,
        msg_digest32,
        &sig,
    )
    .is_err()
    {
        return Err("SIGNATURE_VERIFY_FAILED".to_string());
    }
    if bool::from(sig.s().is_high()) {
        return Err("SIGNATURE_NOT_LOW_S".to_string());
    }
    let rid = RecoveryId::try_from(rec_id).map_err(|_| "RECOVERY_ID_INVALID".to_string())?;
    let recovered = VerifyingKey::recover_from_prehash(msg_digest32, &sig, rid)
        .map_err(|_| "RECOVERY_KEY_FAILED".to_string())?;
    if recovered.as_affine() != expected_pk {
        return Err("RECOVERED_PUBKEY_MISMATCH".to_string());
    }
    Ok(())
}

pub fn finalize_signed_task(
    task: ChainSigningTask,
    signatures: &[([u8; 32], [u8; 32], u8)],
    derived_pk: &AffinePoint,
) -> Result<
    (
        String,
        String,
        Option<String>,
        Option<Vec<String>>,
        Option<u32>,
    ),
    String,
> {
    match task {
        ChainSigningTask::Evm {
            prehash,
            chain_id,
            nonce,
            tx_type,
            gas_limit,
            max_fee_per_gas,
            max_priority_fee_per_gas,
            gas_price,
            to_addr,
            value_wei,
            data,
        } => {
            if signatures.len() != 1 {
                return Err("EVM_EXPECTED_SINGLE_SIGNATURE".to_string());
            }
            let (r, s, rec_id) = signatures[0];
            verify_low_s_and_pubkey(&prehash, &r, &s, rec_id, derived_pk)?;

            // Strip leading zero bytes for RLP minimal integer encoding of r & s
            let r_trim = strip_leading_zeros(&r);
            let s_trim = strip_leading_zeros(&s);

            let mut list_body = Vec::new();
            let raw_signed = if tx_type == 0 {
                let v = (chain_id as u128) * 2 + 35 + (rec_id as u128);
                encode_rlp_u128(nonce as u128, &mut list_body);
                encode_rlp_u128(gas_price, &mut list_body);
                encode_rlp_u128(gas_limit, &mut list_body);
                encode_rlp_bytes(&to_addr, &mut list_body);
                encode_rlp_u128(value_wei, &mut list_body);
                encode_rlp_bytes(&data, &mut list_body);
                encode_rlp_u128(v, &mut list_body);
                encode_rlp_bytes(r_trim, &mut list_body);
                encode_rlp_bytes(s_trim, &mut list_body);
                encode_rlp_list(&list_body)
            } else {
                encode_rlp_u128(chain_id as u128, &mut list_body);
                encode_rlp_u128(nonce as u128, &mut list_body);
                encode_rlp_u128(max_priority_fee_per_gas, &mut list_body);
                encode_rlp_u128(max_fee_per_gas, &mut list_body);
                encode_rlp_u128(gas_limit, &mut list_body);
                encode_rlp_bytes(&to_addr, &mut list_body);
                encode_rlp_u128(value_wei, &mut list_body);
                encode_rlp_bytes(&data, &mut list_body);
                list_body.extend_from_slice(&encode_rlp_list(&[]));
                encode_rlp_u128(rec_id as u128, &mut list_body);
                encode_rlp_bytes(r_trim, &mut list_body);
                encode_rlp_bytes(s_trim, &mut list_body);
                let mut typed = vec![0x02u8];
                typed.extend_from_slice(&encode_rlp_list(&list_body));
                typed
            };
            let tx_hash = format!("0x{}", hex::encode(Keccak256::digest(&raw_signed)));
            let raw_hex = format!("0x{}", hex::encode(&raw_signed));
            Ok((raw_hex, tx_hash, None, None, None))
        }
        ChainSigningTask::Tron {
            tx_id_bytes,
            tx_hash_hex,
            permission_id,
        } => {
            if signatures.len() != 1 {
                return Err("TRON_EXPECTED_SINGLE_SIGNATURE".to_string());
            }
            let (r, s, rec_id) = signatures[0];
            verify_low_s_and_pubkey(&tx_id_bytes, &r, &s, rec_id, derived_pk)?;
            let mut sig65 = [0u8; 65];
            sig65[..32].copy_from_slice(&r);
            sig65[32..64].copy_from_slice(&s);
            sig65[64] = rec_id;
            let sig_hex = hex::encode(sig65);
            Ok((
                sig_hex.clone(),
                tx_hash_hex,
                None,
                Some(vec![sig_hex]),
                permission_id,
            ))
        }
        ChainSigningTask::Btc {
            mut unsigned_tx,
            input_values_sat: _,
            sighashes,
            psbt,
        } => {
            if signatures.len() != sighashes.len() {
                return Err("BTC_SIGNATURE_COUNT_MISMATCH".to_string());
            }
            let comp_pk = k256::PublicKey::from_affine(*derived_pk)
                .map_err(|_| "BTC_PUBKEY_INVALID".to_string())?;
            let comp_sec1 = comp_pk.to_sec1_bytes();
            let btc_pk = bitcoin::PublicKey::from_slice(&comp_sec1)
                .map_err(|e| format!("BTC_PK_CONVERT_FAILED:{e}"))?;

            let mut updated_psbt = psbt;
            for (i, (&(r, s, rec_id), sh)) in signatures.iter().zip(sighashes.iter()).enumerate() {
                verify_low_s_and_pubkey(sh, &r, &s, rec_id, derived_pk)?;
                let mut sig64 = [0u8; 64];
                sig64[..32].copy_from_slice(&r);
                sig64[32..].copy_from_slice(&s);
                let ksig = K256Sig::from_slice(&sig64).map_err(|_| "BTC_SIG_INVALID")?;
                let der = ksig.to_der();
                let mut der_with_sighash = Vec::with_capacity(der.as_bytes().len() + 1);
                der_with_sighash.extend_from_slice(der.as_bytes());
                der_with_sighash.push(EcdsaSighashType::All as u8);

                unsigned_tx.input[i].witness =
                    Witness::from_slice(&[der_with_sighash.as_slice(), comp_sec1.as_ref()]);

                if let Some(ref mut psbt_obj) = updated_psbt {
                    if let Some(psbt_in) = psbt_obj.inputs.get_mut(i) {
                        if let Ok(ecdsa_sig) =
                            bitcoin::ecdsa::Signature::from_slice(&der_with_sighash)
                        {
                            psbt_in.partial_sigs.insert(btc_pk, ecdsa_sig);
                        }
                    }
                }
            }

            let raw_hex = hex::encode(bitcoin::consensus::serialize(&unsigned_tx));
            let txid = unsigned_tx.compute_txid().to_string();
            let psbt_b64 = updated_psbt
                .map(|p| bitcoin::base64::engine::general_purpose::STANDARD.encode(p.serialize()));
            Ok((raw_hex, txid, psbt_b64, None, None))
        }
    }
}

fn strip_leading_zeros(b: &[u8]) -> &[u8] {
    let idx = b.iter().position(|&x| x != 0).unwrap_or(b.len());
    &b[idx..]
}


#[cfg(test)]
mod canonical_signing_digest_tests {
    use super::*;

    #[test]
    fn caller_approval_claims_do_not_change_intent_digest_but_threshold_does() {
        let mut intent: SigningIntentContract = serde_json::from_value(serde_json::json!({
            "operationId": "wd-digest-contract",
            "operationType": "WITHDRAWAL",
            "asset": "USDT",
            "networkCode": "ERC20",
            "chainId": 1,
            "tokenContract": "0x1111111111111111111111111111111111111111",
            "sourceHotWalletAddress": "0x2222222222222222222222222222222222222222",
            "destinationAddress": "0x3333333333333333333333333333333333333333",
            "amountBaseUnits": "1000000",
            "maxFeeBaseUnits": "100000",
            "nonceOrUtxoDigest": "nonce-1",
            "approvalDigest": "approval-digest",
            "expiresAtIso": "2026-12-21T23:00:00.000Z",
            "policyContext": {
                "initiatorUserId": "user-1",
                "usdAmount": 2500,
                "dualApprovalThresholdUsd": 2000,
                "kytDecision": "APPROVED",
                "kytScreeningId": "kyt-row-1"
            }
        }))
        .expect("test signing intent fixture must deserialize");

        let original_digest = compute_canonical_signing_intent_digest(&intent);
        intent.policy_context.as_mut().unwrap().approvals = Some(vec![
            CustodyApprovalRecord {
                approver_id: "admin-a".to_string(),
                role: "super_admin".to_string(),
                totp_verified: true,
                approved_at_iso: "2026-12-21T20:00:00.000Z".to_string(),
                approval_signature_digest: "a".repeat(64),
            },
        ]);
        assert_eq!(
            compute_canonical_signing_intent_digest(&intent),
            original_digest,
            "caller-supplied approval claims are bound by the separate signed policy attestation",
        );

        intent.policy_context.as_mut().unwrap().dual_approval_threshold_usd =
            Some(serde_json::Number::from(2500));
        assert_ne!(
            compute_canonical_signing_intent_digest(&intent),
            original_digest,
            "the dual-approval threshold is part of the canonical signing intent",
        );
    }
}
