import {
  getAdrPolicy,
  getCanaryRun,
  getFixEvidence,
  getService,
  getWaiver,
  listIncidents,
  listServices,
} from './storage.js';
import { queryBlastRadiusGraph } from './teamworkGraph.js';

export function inferServiceIdFromIssue(issueKey, summary = '', explicitServiceId = '') {
  if (explicitServiceId) return explicitServiceId;
  const text = `${issueKey} ${summary}`.toLowerCase();
  if (text.includes('payment')) return 'payments-ledger';
  if (text.includes('order')) return 'order-gateway';
  return 'checkout-api';
}

export async function evaluateBlastRadius({
  cloudId,
  issueId,
  issueKey,
  summary = '',
  serviceId: explicitServiceId,
  accountId,
  useAsUser = true,
}) {
  const serviceId = inferServiceIdFromIssue(issueKey, summary, explicitServiceId);

  const [service, allServices, adr, incidents, canaryRun, fixEvidence, waiver, graphProof] =
    await Promise.all([
      getService(serviceId),
      listServices(),
      getAdrPolicy(serviceId),
      listIncidents(),
      getCanaryRun(issueKey),
      getFixEvidence(issueKey),
      getWaiver(issueKey),
      queryBlastRadiusGraph({ cloudId, issueId, issueKey, accountId, useAsUser }),
    ]);

  const downstreamIds = service?.downstream || [];
  const impactedServices = [
    ...(service ? [service] : [{ serviceId, name: serviceId, tier: 'tier-1', frozen: false }]),
    ...allServices.filter((s) => downstreamIds.includes(s.serviceId)),
  ];

  const impactedSet = new Set(impactedServices.map((s) => s.serviceId));

  const activeIncidents = incidents.filter(
    (inc) =>
      inc.status !== 'RESOLVED' &&
      (impactedSet.has(inc.serviceId) || inc.issueKey === issueKey)
  );

  const activeFreezes = impactedServices.filter((s) => s.frozen);

  const hasUnverifiedCanaryRegression =
    canaryRun &&
    ['AWAITING_APPROVAL', 'ROLLED_BACK', 'DEGRADED_HALTED'].includes(canaryRun.status) &&
    !fixEvidence;

  let riskScore = 0;
  const blockers = [];
  const warnings = [];

  const sev12Incidents = activeIncidents.filter((inc) =>
    ['Sev-1', 'Sev-2', 'SEV-1', 'SEV-2'].includes(inc.severity)
  );
  if (sev12Incidents.length > 0) {
    riskScore += 45;
    blockers.push(
      `Active ${sev12Incidents[0].severity} incident on ${sev12Incidents[0].serviceId}: ${sev12Incidents[0].title}`
    );
  }

  if (activeFreezes.length > 0) {
    riskScore += 35;
    blockers.push(
      `Active service freeze on ${activeFreezes.map((s) => s.serviceId).join(', ')}: ${
        activeFreezes[0].freezeReason || 'Freeze lock enabled'
      }`
    );
  }

  if (hasUnverifiedCanaryRegression) {
    riskScore += 30;
    blockers.push(
      `Unverified canary regression on ${issueKey} (run ${canaryRun.runId}) awaiting hotfix evidence`
    );
  }

  const fanOutPoints = Math.min(20, downstreamIds.length * 5);
  riskScore += fanOutPoints;
  if (downstreamIds.length > 0) {
    warnings.push(`Downstream fan-out impacts ${downstreamIds.join(', ')}`);
  }

  if (!adr) {
    riskScore += 10;
    warnings.push(`No /adr-policy Confluence macro registered for ${serviceId}`);
  }

  const edgePoints = Math.min(10, (graphProof?.edgeCount || 0) * 2);
  riskScore += edgePoints;

  riskScore = Math.min(100, riskScore);

  let decision = 'PASS';
  if (blockers.length > 0 || riskScore >= 65) {
    decision = waiver ? 'WARN' : 'BLOCK';
  } else if (riskScore >= 35) {
    decision = 'WARN';
  }

  return {
    issueKey,
    serviceId,
    riskScore,
    decision,
    canTransitionToProd: blockers.length === 0 || Boolean(waiver),
    blockers,
    warnings,
    impactedServices,
    activeIncidents,
    activeFreezes,
    governingAdr: adr,
    canaryRun,
    fixEvidence,
    waiver,
    graphProof,
  };
}
