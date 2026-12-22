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
    | 'feature_results_incomplete'
    | 'aml_warning_requires_review';
  missingFeatures: string[];
  riskWarnings: string[];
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

const AML_WARNING_CODES_REQUIRING_REVIEW = new Set([
  'POSSIBLE_MATCH_FOUND',
  'MATCH_FOUND',
  'HIGH_RISK_COUNTRY',
  'ADVERSE_MEDIA_HIT',
  'SANCTIONED_ENTITY',
  'PEP_MATCH',
]);

function collectAmlRiskWarnings(
  amlResults: unknown,
  decisionWarnings: unknown,
): string[] {
  const warnings = new Set<string>();

  const addWarnings = (
    value: unknown,
    requireAmlFeature: boolean,
  ): void => {
    if (value === undefined || value === null) return;
    if (!Array.isArray(value)) {
      warnings.add('MALFORMED_AML_WARNINGS');
      return;
    }

    for (const item of value) {
      const record = asObject(item);
      const rawCode = typeof item === 'string'
        ? item
        : typeof record?.risk === 'string'
          ? record.risk
          : typeof record?.code === 'string'
            ? record.code
            : '';
      const code = rawCode.trim().toUpperCase();
      const feature = typeof record?.feature === 'string'
        ? record.feature.trim().toUpperCase()
        : '';

      if (requireAmlFeature && feature && feature !== 'AML') continue;
      if (!requireAmlFeature && feature !== 'AML' && !AML_WARNING_CODES_REQUIRING_REVIEW.has(code) && code !== 'ONGOING_MONITORING_ENABLED') continue;

      if (!code) {
        warnings.add('UNKNOWN_AML_WARNING');
        continue;
      }

      // Ongoing monitoring being enabled is informational: it confirms future
      // surveillance, not a current adverse finding. Every other AML warning
      // is routed to human review even if Didit's threshold status says Approved.
      const logType = typeof record?.log_type === 'string'
        ? record.log_type.trim().toLowerCase()
        : '';
      if (code === 'ONGOING_MONITORING_ENABLED' && (logType === '' || logType === 'information')) {
        continue;
      }

      warnings.add(AML_WARNING_CODES_REQUIRING_REVIEW.has(code) ? code : 'UNKNOWN_AML_WARNING');
    }
  };

  if (!Array.isArray(amlResults) || amlResults.length === 0) {
    warnings.add('AML_RESULTS_UNAVAILABLE');
  } else {
    for (const item of amlResults) {
      const record = asObject(item);
      if (!record) {
        warnings.add('MALFORMED_AML_RESULT');
        continue;
      }
      addWarnings(record.warnings, true);
    }
  }

  addWarnings(decisionWarnings, false);
  return [...warnings].sort();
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
    riskWarnings: string[] = [],
  ): DiditApprovalAssessment => ({
    eligible: reason === 'approved',
    reason,
    missingFeatures,
    riskWarnings,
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

  // Didit can return an Approved AML screening together with a warning when a
  // risk score is exactly on the approve threshold. Keep material sanctions,
  // PEP, adverse-media and possible-match warnings out of automatic Tier 2
  // approval; a human reviewer must resolve them first.
  const amlRiskWarnings = collectAmlRiskWarnings(
    decision.aml_screenings,
    decision.warnings,
  );
  if (amlRiskWarnings.length > 0) {
    return result('aml_warning_requires_review', [], amlRiskWarnings);
  }

  return result('approved');
}
