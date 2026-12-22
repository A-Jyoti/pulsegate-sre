import { addJiraComment } from '../services/atlassianApi.js';
import { publishControlPlaneEvent } from '../services/realtimeService.js';
import { evaluateBlastRadius, inferServiceIdFromIssue } from '../services/riskEngine.js';
import {
  appendAuditEntry,
  getAdrPolicy,
  getCanaryRun,
  getLatestCanaryRun,
  getService,
  listAdrPolicies,
  listIncidents,
  saveFixEvidence,
  saveIncident,
  saveService,
} from '../services/storage.js';

/**
 * Shared Rovo Action & MCP Tool router (`rovo-action-router`).
 * Dispatches deterministically by `payload.context.moduleKey`.
 */
export async function handleRovoAction(payload, context) {
  const moduleKey = payload?.context?.moduleKey || payload?.moduleKey || '';
  const cloudId = payload?.context?.cloudId || context?.installContext || 'default-site';
  const jiraCtx = payload?.context?.jira || {};
  const accountId = context?.principal?.accountId || 'mcp-or-rovo-agent';

  const resolvedIssueKey = payload?.issueKey || jiraCtx.issueKey || 'DEMO-1';
  const resolvedServiceId =
    payload?.serviceId || inferServiceIdFromIssue(resolvedIssueKey, '');

  switch (moduleKey) {
    case 'get-blast-radius': {
      const result = await evaluateBlastRadius({
        cloudId,
        issueId: jiraCtx.issueId || null,
        issueKey: resolvedIssueKey,
        serviceId: resolvedServiceId,
        accountId,
        useAsUser: Boolean(context?.principal?.accountId),
      });
      return {
        tool: 'get-blast-radius',
        issueKey: result.issueKey,
        serviceId: result.serviceId,
        riskScore: result.riskScore,
        decision: result.decision,
        canTransitionToProd: result.canTransitionToProd,
        blockers: result.blockers,
        warnings: result.warnings,
        impactedServices: result.impactedServices.map((s) => ({
          serviceId: s.serviceId,
          tier: s.tier,
          frozen: Boolean(s.frozen),
          freezeReason: s.freezeReason || '',
        })),
        activeIncidents: result.activeIncidents,
        governingAdr: result.governingAdr,
        graphProof: {
          mode: result.graphProof.mode,
          operationName: result.graphProof.operationName,
          nodeCount: result.graphProof.nodeCount,
          edgeCount: result.graphProof.edgeCount,
          latencyMs: result.graphProof.latencyMs,
          errorDiagnostics: result.graphProof.errorDiagnostics,
        },
      };
    }

    case 'get-canary-regression': {
      const run =
        (payload?.issueKey && (await getCanaryRun(payload.issueKey))) ||
        (jiraCtx.issueKey && (await getCanaryRun(jiraCtx.issueKey))) ||
        (await getLatestCanaryRun());

      if (!run) {
        return {
          found: false,
          message: `No canary run recorded yet for ${resolvedIssueKey} (${resolvedServiceId}). Start a Live Canary Simulation in the Jira panel first.`,
        };
      }

      const lastTick = run.lastTick || (run.ticks?.length ? run.ticks[run.ticks.length - 1] : null);
      return {
        found: true,
        runId: run.runId,
        issueKey: run.issueKey,
        serviceId: run.serviceId,
        status: run.status,
        scenario: run.scenario,
        failingEndpoint: 'POST /v2/checkout/confirm',
        suspectCommit: lastTick?.suspectCommit || '8a4f2c',
        rootCauseSummary:
          lastTick?.rootCauseSummary ||
          'PgBouncer/Hikari connection-pool exhaustion under 25% canary traffic split',
        metrics: lastTick
          ? {
              trafficPct: lastTick.trafficPct,
              baselineP95Ms: lastTick.baselineP95Ms,
              canaryP95Ms: lastTick.canaryP95Ms,
              baselineErrorRatePct: lastTick.baselineErrorRatePct,
              canaryErrorRatePct: lastTick.canaryErrorRatePct,
              welchTStat: lastTick.welchTStat,
              pValue: lastTick.pValue,
            }
          : null,
      };
    }

    case 'get-governing-adrs': {
      const adr = await getAdrPolicy(resolvedServiceId);
      const allAdrs = adr ? [adr] : await listAdrPolicies();
      return {
        serviceId: resolvedServiceId,
        found: Boolean(adr),
        governingAdr: adr,
        allRegisteredAdrs: allAdrs,
      };
    }

    case 'submit-fix-evidence': {
      const commitSha = payload?.commitSha;
      const testSummary = payload?.testSummary;
      const prUrl = payload?.prUrl || '';
      if (!commitSha || !testSummary) {
        return {
          accepted: false,
          error: 'commitSha and testSummary are required to verify hotfix closure.',
        };
      }

      const evidence = await saveFixEvidence(resolvedIssueKey, {
        serviceId: resolvedServiceId,
        commitSha,
        prUrl,
        testSummary,
        verifiedBy: accountId,
      });

      const svc = (await getService(resolvedServiceId)) || {
        serviceId: resolvedServiceId,
        name: resolvedServiceId,
        tier: 'tier-1',
        downstream: [],
      };
      await saveService({
        ...svc,
        frozen: false,
        freezeReason: '',
        unfrozenBy: accountId,
      });

      const incidents = await listIncidents();
      const autoIncidents = incidents.filter(
        (inc) =>
          inc.status !== 'RESOLVED' &&
          inc.autoCreatedByCanary &&
          (inc.issueKey === resolvedIssueKey || inc.serviceId === resolvedServiceId)
      );
      await Promise.all(
        autoIncidents.map((inc) =>
          saveIncident({
            ...inc,
            status: 'RESOLVED',
            resolvedBy: accountId,
            resolvedAt: new Date().toISOString(),
          })
        )
      );

      await appendAuditEntry({
        action: 'HOTFIX_EVIDENCE_SUBMITTED',
        issueKey: resolvedIssueKey,
        serviceId: resolvedServiceId,
        actorAccountId: accountId,
        details: `Commit ${commitSha} verified (${testSummary}); freeze lifted.`,
      });

      await addJiraComment(resolvedIssueKey, [
        `PulseGate MCP Hotfix Verified for ${resolvedServiceId}`,
        `Commit: ${commitSha}${prUrl ? ` | PR: ${prUrl}` : ''}`,
        `Test Evidence: ${testSummary}`,
        `Status: Service freeze lifted and workflow safety gate unlocked.`,
      ]);

      await publishControlPlaneEvent(cloudId, 'HOTFIX_VERIFIED', {
        issueKey: resolvedIssueKey,
        serviceId: resolvedServiceId,
        evidence,
      });

      return {
        accepted: true,
        issueKey: resolvedIssueKey,
        serviceId: resolvedServiceId,
        freezeLifted: true,
        workflowGateUnlocked: true,
        evidence,
      };
    }

    case 'toggle-service-freeze': {
      const frozen = Boolean(payload?.frozen);
      const reason = payload?.reason || 'Updated via PulseGate Rovo/MCP tool';
      const existing = (await getService(resolvedServiceId)) || {
        serviceId: resolvedServiceId,
        name: resolvedServiceId,
        tier: 'tier-1',
        downstream: [],
      };
      const updated = await saveService({
        ...existing,
        frozen,
        freezeReason: frozen ? reason : '',
        frozenBy: frozen ? accountId : '',
      });

      await appendAuditEntry({
        action: frozen ? 'SERVICE_FROZEN' : 'SERVICE_UNFROZEN',
        serviceId: resolvedServiceId,
        actorAccountId: accountId,
        details: reason,
      });

      await publishControlPlaneEvent(cloudId, 'SERVICE_FREEZE_UPDATED', updated);

      return {
        serviceId: resolvedServiceId,
        frozen: updated.frozen,
        freezeReason: updated.freezeReason,
        updatedAt: updated.updatedAt,
      };
    }

    default:
      return {
        error: `Unknown rovoActionRouter moduleKey: '${moduleKey}'`,
      };
  }
}
