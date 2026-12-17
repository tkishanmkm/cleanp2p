export const REQUIRED_DIDIT_KYC_FEATURES = [
  'ID_VERIFICATION',
  'LIVENESS',
  'FACE_MATCH',
  'AML',
  'IP_ANALYSIS',
] as const;

type DiditAssessmentContext = {
  applicationId: string;
  workflowId: string;
  userId: string;
  sessionId: string;
  environment: 'live' | 'sandbox';
};

export type DiditApprovalAssessment = {
  eligible: boolean;
  reason:
    | 'approved'
    | 'invalid_envelope'
    | 'wrong_environment'
    | 'wrong_application'
    | 'wrong_workflow'
    | 'wrong_session'
    | 'wrong_user'
    | 'wrong_session_kind'
    | 'outer_status_not_approved'
    | 'decision_status_not_approved'
    | 'feature_results_incomplete';
  missingFeatures: string[];
};

function asObject(value: unknown): Record<string, unknown> | null {
  return value && typeof value === 'object' && !Array.isArray(value)
    ? value as Record<string, unknown>
    : null;
}

function hasApprovedResults(value: unknown): boolean {
  if (!Array.isArray(value) || value.length === 0) return false;
  return value.every((item) => {
    const record = asObject(item);
    return typeof record?.status === 'string' && record.status.toLowerCase() === 'approved';
  });
}

/**
 * Didit V3 places app/workflow/session/vendor identifiers on the webhook
 * envelope. The decision object carries the per-feature arrays and may omit
 * duplicated identifiers/status fields. Never require non-documented copies.
 *
 * Only accept the configured live app/workflow/session/user and require all
 * KYC+AML steps configured in the WAYONES workflow to contain Approved results.
 */
export function assessDiditApproval(
  envelopeValue: unknown,
  context: DiditAssessmentContext,
): DiditApprovalAssessment {
  const envelope = asObject(envelopeValue);
  const decision = asObject(envelope?.decision);

  const result = (
    reason: DiditApprovalAssessment['reason'],
    missingFeatures: string[] = [],
  ): DiditApprovalAssessment => ({
    eligible: reason === 'approved',
    reason,
    missingFeatures,
  });

  if (!envelope || !decision) return result('invalid_envelope');
  if (
    envelope.environment !== context.environment ||
    (context.environment === 'live' && envelope.sandbox_scenario != null)
  ) return result('wrong_environment');
  if (envelope.application_id !== context.applicationId) return result('wrong_application');
  if (envelope.workflow_id !== context.workflowId) return result('wrong_workflow');
  if (envelope.session_id !== context.sessionId) return result('wrong_session');
  if (envelope.vendor_data !== context.userId) return result('wrong_user');
  const sessionKind = envelope.session_kind ?? decision.session_kind;
  if (sessionKind !== undefined && sessionKind !== 'user') {
    return result('wrong_session_kind');
  }
  if (envelope.status !== 'Approved') return result('outer_status_not_approved');
  if (typeof decision.status === 'string' && decision.status !== 'Approved') {
    return result('decision_status_not_approved');
  }

  const expectedArrays: Array<[typeof REQUIRED_DIDIT_KYC_FEATURES[number], unknown]> = [
    ['ID_VERIFICATION', decision.id_verifications],
    ['LIVENESS', decision.liveness_checks],
    ['FACE_MATCH', decision.face_matches],
    ['AML', decision.aml_screenings],
    ['IP_ANALYSIS', decision.ip_analyses],
  ];
  const incomplete = expectedArrays
    .filter(([, value]) => !hasApprovedResults(value))
    .map(([feature]) => feature);

  if (incomplete.length > 0) return result('feature_results_incomplete', incomplete);
  return result('approved');
}
