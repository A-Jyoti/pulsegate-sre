import { Queue } from '@forge/events';
import { publishControlPlaneEvent } from '../services/realtimeService.js';
import {
  appendAuditEntry,
  getCanaryRun,
  getService,
  saveCanaryRun,
  saveIncident,
  saveService,
} from '../services/storage.js';

const opsQueue = new Queue({ key: 'pulsegate-ops-queue' });

function parseBody(rawBody) {
  if (!rawBody) return {};
  if (typeof rawBody === 'object') return rawBody;
  try {
    return JSON.parse(rawBody);
  } catch {
    return {};
  }
}

/**
 * Authenticated Web Trigger ingress (`realtime-ingress`) called by Forge Remote
 * to broadcast batched canary ticks over Forge Realtime and execute closed-loop remediation.
 */
export async function handleWebTriggerIngress(request) {
  const headers = request?.headers || {};
  const expectedSecret = process.env.PULSEGATE_WEBHOOK_SECRET || 'pulsegate-dev-secret';
  const providedToken =
    headers['x-pulsegate-token']?.[0] ||
    headers['X-PulseGate-Token']?.[0] ||
    '';

  if (expectedSecret && providedToken !== expectedSecret) {
    return {
      statusCode: 401,
      headers: { 'Content-Type': ['application/json'] },
      body: JSON.stringify({ error: 'Unauthorized PulseGate webhook token' }),
    };
  }

  const envelope = parseBody(request.body);
  const { eventType, cloudId = 'default-site', payload = {} } = envelope;

  if (eventType === 'CANARY_TICK' || eventType === 'CANARY_INPUT_REQUIRED' || eventType === 'CANARY_PROMOTED') {
    const issueKey = payload.issueKey || 'DEMO-1';
    const existing = (await getCanaryRun(issueKey)) || {
      runId: payload.runId,
      issueKey,
      serviceId: payload.serviceId || 'checkout-api',
      scenario: payload.scenario,
      ticks: [],
    };
    const ticks = [...(existing.ticks || []).slice(-14), payload];
    let status = 'RUNNING';
    if (eventType === 'CANARY_INPUT_REQUIRED' || payload.verdict === 'DEGRADED_HALTED') {
      status = 'AWAITING_APPROVAL';
    } else if (eventType === 'CANARY_PROMOTED' || payload.verdict === 'PROMOTED_100') {
      status = 'PROMOTED';
    }

    await saveCanaryRun(issueKey, {
      ...existing,
      runId: payload.runId || existing.runId,
      serviceId: payload.serviceId || existing.serviceId,
      scenario: payload.scenario || existing.scenario,
      status,
      ticks,
      lastTick: payload,
    });

    await publishControlPlaneEvent(cloudId, eventType, payload);
    return {
      statusCode: 200,
      headers: { 'Content-Type': ['application/json'] },
      body: JSON.stringify({ ok: true, eventType, issueKey }),
    };
  }

  if (eventType === 'EXECUTE_REMEDIATION') {
    const {
      issueKey = 'DEMO-1',
      serviceId = 'checkout-api',
      runId,
      actorAccountId = 'a2a-incident-commander',
      reason = 'Canary SLA breach confirmed',
      suspectCommit = '8a4f2c',
      canaryP95Ms = 890,
      baselineP95Ms = 142,
      canaryErrorRatePct = 4.8,
      pValue = 0.0001,
    } = payload;

    const svc = (await getService(serviceId)) || {
      serviceId,
      name: serviceId,
      tier: 'tier-1',
      downstream: [],
    };
    await saveService({
      ...svc,
      frozen: true,
      freezeReason: `Auto-frozen after canary rollback on ${issueKey}: ${reason}`,
      frozenBy: actorAccountId,
    });

    const existing = (await getCanaryRun(issueKey)) || { runId, issueKey, serviceId, ticks: [] };
    await saveCanaryRun(issueKey, {
      ...existing,
      status: 'ROLLED_BACK',
    });

    const incidentId = `inc-${Date.now().toString().slice(-6)}`;
    await saveIncident({
      incidentId,
      jsmIssueKey: 'PENDING_ASYNC_SYNC',
      issueKey,
      serviceId,
      severity: 'Sev-1',
      status: 'OPEN',
      title: `Canary Rollback: ${serviceId} (${issueKey})`,
      createdAt: new Date().toISOString(),
    });

    await appendAuditEntry({
      action: 'CANARY_ROLLBACK_EXECUTED',
      issueKey,
      serviceId,
      actorAccountId,
      details: `Traffic -> 0%, service frozen, async JSM/Confluence closure queued (${reason})`,
    });

    await opsQueue.push({
      body: {
        taskType: 'POSTMORTEM_AND_DRIFT_SYNC',
        cloudId,
        issueKey,
        serviceId,
        runId,
        reason,
        suspectCommit,
        canaryP95Ms,
        baselineP95Ms,
        canaryErrorRatePct,
        pValue,
        incidentId,
      },
    });

    await publishControlPlaneEvent(cloudId, 'REMEDIATION_EXECUTED', {
      issueKey,
      serviceId,
      runId,
      frozen: true,
      incidentId,
    });

    return {
      statusCode: 202,
      headers: { 'Content-Type': ['application/json'] },
      body: JSON.stringify({ ok: true, queued: true, incidentId }),
    };
  }

  return {
    statusCode: 200,
    headers: { 'Content-Type': ['application/json'] },
    body: JSON.stringify({ ok: true, ignored: true }),
  };
}
