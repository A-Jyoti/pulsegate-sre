import {
  appendAuditEntry,
  getFixEvidence,
  getWaiver,
} from '../services/storage.js';
import { evaluateBlastRadius } from '../services/riskEngine.js';

/**
 * Deterministic jira:workflowValidator handler.
 * Blocks transitioning a Release ticket if downstream Sev-1/2 incidents,
 * service freezes, or unverified canary regressions exist (unless a lead waiver is recorded).
 */
export async function handleWorkflowValidator(args) {
  const issueKey = args?.issue?.key || 'UNKNOWN';
  const issueId = args?.issue?.id || null;
  const cloudId = args?.context?.cloudId || 'default-site';
  const accountId = args?.user?.accountId || 'unknown';

  const [assessment, waiver, evidence] = await Promise.all([
    evaluateBlastRadius({
      cloudId,
      issueId,
      issueKey,
      accountId,
      useAsUser: false,
    }),
    getWaiver(issueKey),
    getFixEvidence(issueKey),
  ]);

  if (assessment.blockers.length === 0) {
    return { result: true };
  }

  if (waiver) {
    await appendAuditEntry({
      action: 'WORKFLOW_GATE_WAIVER_PASSED',
      issueKey,
      actorAccountId: accountId,
      details: `Transition permitted via lead waiver (${waiver.reason})`,
    });
    return { result: true };
  }

  if (evidence && assessment.activeIncidents.length === 0 && assessment.activeFreezes.length === 0) {
    return { result: true };
  }

  const blockerText = assessment.blockers.join(' | ');
  await appendAuditEntry({
    action: 'WORKFLOW_GATE_BLOCKED',
    issueKey,
    actorAccountId: accountId,
    details: blockerText,
  });

  return {
    result: false,
    errorMessage: `PulseGate Safety Gate BLOCKED transition (Risk ${assessment.riskScore}/100): ${blockerText}. Submit hotfix evidence via PulseGate MCP or record a lead waiver in the PulseGate panel.`,
  };
}
