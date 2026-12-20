import assert from 'node:assert/strict';
import test from 'node:test';
import { assessDiditApproval } from '../src/lib/didit-decision';

const context = {
  applicationId: '81119e4a-6634-4ad9-af2e-02cda01559aa',
  workflowId: '237880ce-0fd1-4313-8d1c-0e5fb6e499fa',
  userId: 'c19a5c3e-4d80-4b0e-b30e-6c7ca9ea9b7c',
  sessionId: '85a1d4e9-78d8-4e30-9780-3384b734d9a1',
  environment: 'live' as const,
};

function makeApprovedPayload() {
  const approved = () => [{ status: 'Approved' }];
  return {
    environment: 'live',
    application_id: context.applicationId,
    workflow_id: context.workflowId,
    session_id: context.sessionId,
    vendor_data: context.userId,
    status: 'Approved',
    decision: {
      status: 'Approved',
      id_verifications: approved(),
      liveness_checks: approved(),
      face_matches: approved(),
      aml_screenings: approved(),
      ip_analyses: approved(),
    },
  };
}

test('fully approved live Didit envelope with all required features qualifies for separate age validation', () => {
  const result = assessDiditApproval(makeApprovedPayload(), context);
  assert.equal(result.eligible, true);
  assert.equal(result.reason, 'approved');
  assert.deepEqual(result.missingFeatures, []);
  assert.deepEqual(result.riskWarnings, []);
});

test('material AML warnings block automatic Tier 2 approval even when Didit reports the AML step Approved', () => {
  for (const code of [
    'POSSIBLE_MATCH_FOUND',
    'MATCH_FOUND',
    'HIGH_RISK_COUNTRY',
    'ADVERSE_MEDIA_HIT',
    'SANCTIONED_ENTITY',
    'PEP_MATCH',
  ]) {
    const payload = makeApprovedPayload();
    (payload.decision.aml_screenings[0] as Record<string, unknown>).warnings = [
      { feature: 'AML', risk: code, log_type: 'warning' },
    ];

    const result = assessDiditApproval(payload, context);
    assert.equal(result.eligible, false, code);
    assert.equal(result.reason, 'aml_warning_requires_review', code);
    assert.deepEqual(result.riskWarnings, [code], code);
  }
});

test('ongoing-monitoring informational warning does not block an otherwise clean AML approval', () => {
  const payload = makeApprovedPayload();
  (payload.decision.aml_screenings[0] as Record<string, unknown>).warnings = [
    { feature: 'AML', risk: 'ONGOING_MONITORING_ENABLED', log_type: 'information' },
  ];

  const result = assessDiditApproval(payload, context);
  assert.equal(result.eligible, true);
  assert.equal(result.reason, 'approved');
  assert.deepEqual(result.riskWarnings, []);
});

test('decision-level AML warnings and malformed AML warning arrays fail closed', () => {
  const decisionWarning = makeApprovedPayload();
  (decisionWarning.decision as unknown as Record<string, unknown>).warnings = [
    { feature: 'AML', risk: 'SANCTIONED_ENTITY', log_type: 'warning' },
  ];
  const blocked = assessDiditApproval(decisionWarning, context);
  assert.equal(blocked.eligible, false);
  assert.equal(blocked.reason, 'aml_warning_requires_review');
  assert.deepEqual(blocked.riskWarnings, ['SANCTIONED_ENTITY']);

  const malformed = makeApprovedPayload();
  (malformed.decision.aml_screenings[0] as Record<string, unknown>).warnings = 'not-an-array';
  const failClosed = assessDiditApproval(malformed, context);
  assert.equal(failClosed.eligible, false);
  assert.equal(failClosed.reason, 'aml_warning_requires_review');
  assert.deepEqual(failClosed.riskWarnings, ['MALFORMED_AML_WARNINGS']);
});

test('sandbox event cannot approve a live production session', () => {
  const payload = makeApprovedPayload();
  payload.environment = 'sandbox';
  assert.equal(assessDiditApproval(payload, context).reason, 'wrong_environment');
});

test('unrelated app, workflow, session or user cannot approve a WAYONES account', () => {
  const wrongApplication = makeApprovedPayload();
  wrongApplication.application_id = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
  assert.equal(assessDiditApproval(wrongApplication, context).reason, 'wrong_application');

  const wrongWorkflow = makeApprovedPayload();
  wrongWorkflow.workflow_id = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
  assert.equal(assessDiditApproval(wrongWorkflow, context).reason, 'wrong_workflow');

  const wrongSession = makeApprovedPayload();
  wrongSession.session_id = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
  assert.equal(assessDiditApproval(wrongSession, context).reason, 'wrong_session');

  const wrongUser = makeApprovedPayload();
  wrongUser.vendor_data = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
  assert.equal(assessDiditApproval(wrongUser, context).reason, 'wrong_user');
});

test('a nested decision status, when present, cannot contradict the approved webhook envelope', () => {
  const payload = makeApprovedPayload();
  payload.decision.status = 'In Review';
  assert.equal(assessDiditApproval(payload, context).reason, 'decision_status_not_approved');
});

test('missing AML or another configured feature blocks Tier 2 approval', () => {
  const payload = makeApprovedPayload();
  delete payload.decision.aml_screenings;
  const result = assessDiditApproval(payload, context);
  assert.equal(result.eligible, false);
  assert.deepEqual(result.missingFeatures, ['AML']);
});

test('missing, empty or non-approved per-feature result arrays fail closed', () => {
  const missing = makeApprovedPayload();
  delete missing.decision.liveness_checks;
  assert.equal(assessDiditApproval(missing, context).reason, 'feature_results_incomplete');

  const failed = makeApprovedPayload();
  failed.decision.aml_screenings = [{ status: 'Declined' }];
  const result = assessDiditApproval(failed, context);
  assert.equal(result.eligible, false);
  assert.deepEqual(result.missingFeatures, ['AML']);

  const noIp = makeApprovedPayload();
  noIp.decision.ip_analyses = [];
  assert.deepEqual(assessDiditApproval(noIp, context).missingFeatures, ['IP_ANALYSIS']);
});

test('business verification sessions cannot qualify when the session kind is on the webhook envelope or decision', () => {
  const envelopeKind = makeApprovedPayload();
  envelopeKind.session_kind = 'business';
  assert.equal(assessDiditApproval(envelopeKind, context).reason, 'wrong_session_kind');

  const decisionKind = makeApprovedPayload();
  decisionKind.decision.session_kind = 'business';
  assert.equal(assessDiditApproval(decisionKind, context).reason, 'wrong_session_kind');

  const unexpectedKind = makeApprovedPayload();
  unexpectedKind.decision.session_kind = 'organization';
  assert.equal(assessDiditApproval(unexpectedKind, context).reason, 'wrong_session_kind');
});

test('missing decision envelope never qualifies', () => {
  assert.equal(assessDiditApproval({ status: 'Approved' }, context).reason, 'invalid_envelope');
});
