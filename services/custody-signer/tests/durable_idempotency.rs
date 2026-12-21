use wayones_custody_signer::state::{DurableState, ReservationCheck, SignedTransactionEnvelope};

#[test]
fn signed_idempotency_replay_returns_cached_envelope_before_request_replay_guard() {
    let state = DurableState::open_in_memory_test_only().expect("test state");
    let digest = "ab".repeat(32);
    let original_request_id = "11111111-2222-4333-8444-555555555555";
    let replay_request_id = "11111111-2222-4333-8444-666666666666";
    let idempotency_key = "wd:idem:retry";
    let operation_id = "wd-op-retry";
    let attestation_id = "aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee";

    assert_eq!(
        state
            .reserve_gateway_intent(
                original_request_id,
                Some(idempotency_key),
                operation_id,
                &digest,
                Some(attestation_id),
                "2026-12-21T10:00:00.000Z",
            )
            .expect("initial reservation"),
        ReservationCheck::ProceedNew,
    );

    let envelope = SignedTransactionEnvelope {
        signer_provider: "wayones-test-provider".to_string(),
        key_id: "wayones-test-key-v1".to_string(),
        intent_digest: digest.clone(),
        raw_signed_tx_hex: "02c0ffee".to_string(),
        tx_hash: "cd".repeat(32),
        signed_psbt_base64: None,
        tron_signatures_hex: None,
        tron_permission_id: None,
        signing_session_id: Some(original_request_id.to_string()),
        participating_peers: Some(vec![1, 2]),
        attested_at_iso: "2026-12-21T10:00:01.000Z".to_string(),
    };
    state
        .complete_gateway_intent(Some(idempotency_key), operation_id, &digest, &envelope)
        .expect("persist signed envelope");

    for request_id in [original_request_id, replay_request_id] {
        let replay = state
            .reserve_gateway_intent(
                request_id,
                Some(idempotency_key),
                operation_id,
                &digest,
                Some(attestation_id),
                "2026-12-21T10:00:02.000Z",
            )
            .expect("same-digest idempotent replay must return the stored envelope");
        let ReservationCheck::IdempotentReplay(raw) = replay else {
            panic!("expected cached idempotent envelope");
        };
        let cached: SignedTransactionEnvelope =
            serde_json::from_str(&raw).expect("cached envelope JSON");
        assert_eq!(cached.signing_session_id, envelope.signing_session_id);
        assert_eq!(cached.participating_peers, envelope.participating_peers);
        assert_eq!(cached.raw_signed_tx_hex, envelope.raw_signed_tx_hex);
        assert_eq!(cached.tx_hash, envelope.tx_hash);
        assert_eq!(cached.intent_digest, envelope.intent_digest);
    }

    let changed_digest = "cd".repeat(32);
    let conflict = state.reserve_gateway_intent(
        "11111111-2222-4333-8444-777777777777",
        Some(idempotency_key),
        operation_id,
        &changed_digest,
        Some("bbbbbbbb-cccc-4ddd-8eee-ffffffffffff"),
        "2026-12-21T10:00:03.000Z",
    );
    assert_eq!(
        conflict.expect_err("changed digest must not replay"),
        "CUSTODY_GATEWAY_IDEMPOTENCY_DIGEST_CONFLICT",
    );
}
