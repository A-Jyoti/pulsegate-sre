import Resolver from '@forge/resolver';
import { invokeRemote, webTrigger } from '@forge/api';
import { handleRovoAction } from './rovoActions.js';
import { flagConfluenceRunbookDrift, getConfluenceRunbookDrift } from '../services/atlassianApi.js';
import { issueFrontendSubscribeToken, publishControlPlaneEvent } from '../services/realtimeService.js';
import { evaluateBlastRadius } from '../services/riskEngine.js';
import { runDemoSeeder } from '../services/seeder.js';
import {
  appendAuditEntry,
  getAdrPolicy,
  getCanaryRun,
  getControlConfig,
  getExternalTopology,
  getRunbookState,
  listAdrPolicies,
  listAuditEntries,
  listIncidents,
  listRunbooks,
  listServices,
  saveAdrPolicy,
  saveCanaryRun,
  saveControlConfig,
  saveExternalTopology,
  saveIncident,
  saveRunbookState,
  saveService,
  saveWaiver,
} from '../services/storage.js';

const resolver = new Resolver();

const PULSEGATE_APP_UUID = '1997a7d0-f841-4dae-9cc6-2940a6828e7a';

function getAppUuid(context) {
  const raw = context?.extension?.app?.id || context?.appId || process.env.FORGE_APP_ID || '';
  if (raw && raw.includes('/')) return raw.split('/').pop();
  if (raw && raw.length > 20) return raw;
  return PULSEGATE_APP_UUID;
}

function getCloudId(context) {
  return (
    context?.cloudId ||
    context?.installContext?.split('/').pop() ||
    'default-site'
  );
}

async function getWebtriggerUrl() {
  try {
    const cfg = await getControlConfig();
    if (cfg.webtriggerUrl) {
      return cfg.webtriggerUrl;
    }
    const url = await webTrigger.getUrl('pulsegate-telemetry-ingress');
    if (url) {
      await saveControlConfig({ webtriggerUrl: url });
    }
    return url;
  } catch {
    return null;
  }
}

resolver.define('warmRemote', async () => {
  try {
    const res = await invokeRemote('pulsegate-remote', { path: '/health', method: 'GET' });
    return { ok: res.ok, status: res.status };
  } catch (err) {
    return { ok: false, error: err?.message || String(err) };
  }
});

resolver.define('getIssueControlData', async ({ payload, context }) => {
  const cloudId = getCloudId(context);
  const issueKey = payload?.issueKey || context?.extension?.issue?.key || 'DEMO-1';
  const issueId = payload?.issueId || context?.extension?.issue?.id || null;
  const accountId = context?.accountId || null;

  const [assessment, realtimeAuth, cfg] = await Promise.all([
    evaluateBlastRadius({
      cloudId,
      issueId,
      issueKey,
      summary: payload?.summary || '',
      serviceId: payload?.serviceId || '',
      accountId,
      useAsUser: Boolean(accountId),
    }),
    issueFrontendSubscribeToken(cloudId),
    getControlConfig(),
  ]);

  return {
    cloudId,
    assessment,
    realtimeAuth,
    appUuid: getAppUuid(context),
    seeded: Boolean(cfg.seeded),
  };
});

resolver.define('startCanarySimulation', async ({ payload, context }) => {
  const cloudId = getCloudId(context);
  const issueKey = payload?.issueKey || context?.extension?.issue?.key || 'DEMO-1';
  const serviceId = payload?.serviceId || 'checkout-api';
  const scenario = payload?.scenario || 'DEGRADED_CHECKOUT_SPIKE';

  const webtriggerUrl = await getWebtriggerUrl();
  const bodyStr = JSON.stringify({
    issueKey,
    serviceId,
    scenario,
    cloudId,
    webtriggerUrl,
    totalSteps: 10,
    intervalSeconds: 1.5,
  });

  let res = null;
  let lastErrText = '';
  for (let attempt = 1; attempt <= 3; attempt += 1) {
    res = await invokeRemote('pulsegate-remote', {
      path: '/api/simulate',
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: bodyStr,
    });
    if (res.ok) break;
    lastErrText = await res.text();
    if (![502, 503, 504].includes(res.status) || attempt === 3) {
      throw new Error(`Remote canary start failed (${res.status}): ${lastErrText.slice(0, 240)}`);
    }
    await new Promise((r) => setTimeout(r, 2000));
  }

  const started = await res.json();
  await saveCanaryRun(issueKey, {
    runId: started.runId,
    issueKey,
    serviceId,
    scenario,
    status: 'RUNNING',
    ticks: [],
    lastTick: null,
  });

  await appendAuditEntry({
    action: 'CANARY_SIMULATION_STARTED',
    issueKey,
    serviceId,
    actorAccountId: context?.accountId || 'user',
    details: `Started ${scenario} run ${started.runId}`,
  });

  return started;
});

resolver.define('approveCanaryRollback', async ({ payload, context }) => {
  const cloudId = getCloudId(context);
  const issueKey = payload?.issueKey || context?.extension?.issue?.key || 'DEMO-1';
  const runId = payload?.runId;
  const decision = payload?.decision || 'approve_rollback';

  if (runId) {
    const res = await invokeRemote('pulsegate-remote', {
      path: `/api/simulate/${encodeURIComponent(runId)}/approve`,
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        decision,
        actorAccountId: context?.accountId || 'user',
      }),
    });
    if (!res.ok) {
      const txt = await res.text();
      throw new Error(`Remote approval failed (${res.status}): ${txt}`);
    }
    return await res.json();
  }

  return { ok: false, error: 'Missing runId' };
});

resolver.define('recordLeadWaiver', async ({ payload, context }) => {
  const cloudId = getCloudId(context);
  const issueKey = payload?.issueKey || context?.extension?.issue?.key || 'DEMO-1';
  const reason = payload?.reason?.trim();
  if (!reason) {
    throw new Error('Override reason is required');
  }
  const waiver = await saveWaiver(issueKey, {
    reason,
    actorAccountId: context?.accountId || 'lead-user',
  });
  await appendAuditEntry({
    action: 'LEAD_WAIVER_RECORDED',
    issueKey,
    actorAccountId: context?.accountId || 'lead-user',
    details: reason,
  });
  await publishControlPlaneEvent(cloudId, 'WAIVER_RECORDED', { issueKey, waiver });
  return waiver;
});

resolver.define('submitHotfixEvidence', async ({ payload, context }) => {
  const cloudId = getCloudId(context);
  return await handleRovoAction(
    {
      ...payload,
      context: {
        moduleKey: 'submit-fix-evidence',
        cloudId,
        jira: { issueKey: payload?.issueKey },
      },
    },
    { principal: { accountId: context?.accountId || 'ui-user' }, installContext: cloudId }
  );
});

resolver.define('getWarRoomData', async ({ context }) => {
  const cloudId = getCloudId(context);
  const [services, incidents, adrs, auditEntries, realtimeAuth, latestCanary] =
    await Promise.all([
      listServices(),
      listIncidents(),
      listAdrPolicies(),
      listAuditEntries(20),
      issueFrontendSubscribeToken(cloudId),
      getCanaryRun('latest'),
    ]);

  return {
    cloudId,
    services,
    incidents,
    adrs,
    auditEntries,
    realtimeAuth,
    latestCanary,
  };
});

resolver.define('toggleServiceFreeze', async ({ payload, context }) => {
  const cloudId = getCloudId(context);
  return await handleRovoAction(
    {
      ...payload,
      context: {
        moduleKey: 'toggle-service-freeze',
        cloudId,
      },
    },
    { principal: { accountId: context?.accountId || 'sre-user' }, installContext: cloudId }
  );
});

resolver.define('resolveIncident', async ({ payload, context }) => {
  const cloudId = getCloudId(context);
  const incidents = await listIncidents();
  const target = incidents.find((i) => i.incidentId === payload?.incidentId);
  if (!target) throw new Error('Incident not found');
  const updated = await saveIncident({
    ...target,
    status: 'RESOLVED',
    resolvedAt: new Date().toISOString(),
  });
  await appendAuditEntry({
    action: 'INCIDENT_RESOLVED',
    issueKey: target.issueKey,
    serviceId: target.serviceId,
    actorAccountId: context?.accountId || 'sre-user',
    details: `Resolved ${target.jsmIssueKey || target.incidentId}`,
  });
  await publishControlPlaneEvent(cloudId, 'INCIDENT_RESOLVED', updated);
  return updated;
});

resolver.define('getProjectControlCenter', async ({ context }) => {
  const cloudId = getCloudId(context);
  const [services, incidents, adrs, runbooks, auditEntries, cfg, extTopo] =
    await Promise.all([
      listServices(),
      listIncidents(),
      listAdrPolicies(),
      listRunbooks(),
      listAuditEntries(25),
      getControlConfig(),
      getExternalTopology(),
    ]);

  let webtriggerUrl = cfg.webtriggerUrl || null;
  if (!webtriggerUrl) {
    webtriggerUrl = await getWebtriggerUrl();
  }

  return {
    cloudId,
    appUuid: getAppUuid(context),
    services,
    incidents,
    adrs,
    runbooks,
    auditEntries,
    config: cfg,
    webtriggerUrl,
    externalTopology: extTopo,
  };
});

resolver.define('runDemoSeeder', async ({ payload, context }) => {
  const cloudId = getCloudId(context);
  await getWebtriggerUrl();
  const res = await runDemoSeeder({
    includeActiveIncident: Boolean(payload?.includeActiveIncident),
    preferredProjectKey: payload?.projectKey || context?.extension?.project?.key || null,
    actorAccountId: context?.accountId || 'user',
  });
  await publishControlPlaneEvent(cloudId, 'DEMO_SEEDED', res);
  return res;
});

resolver.define('ingestExternalTopology', async ({ payload, context }) => {
  const cloudId = getCloudId(context);
  const parsed = typeof payload?.topologyJson === 'string'
    ? JSON.parse(payload.topologyJson)
    : payload?.topology || {};
  const saved = await saveExternalTopology({
    nodes: Array.isArray(parsed.nodes) ? parsed.nodes : [],
    edges: Array.isArray(parsed.edges) ? parsed.edges : [],
  });

  // Also upsert any declared services into KVS topology
  for (const node of saved.nodes) {
    if (node.serviceId) {
      await saveService({
        serviceId: node.serviceId,
        name: node.name || node.serviceId,
        tier: node.tier || 'tier-2',
        ownerTeam: node.ownerTeam || 'Platform',
        downstream: node.downstream || [],
        frozen: Boolean(node.frozen),
        freezeReason: node.freezeReason || '',
      });
    }
  }

  await appendAuditEntry({
    action: 'TOPOLOGY_INGESTED',
    actorAccountId: context?.accountId || 'user',
    details: `Ingested ${saved.nodes.length} nodes and ${saved.edges.length} edges`,
  });
  await publishControlPlaneEvent(cloudId, 'TOPOLOGY_UPDATED', saved);
  return saved;
});

resolver.define('saveAdrPolicyMacro', async ({ payload, context }) => {
  const cloudId = getCloudId(context);
  const serviceId = payload?.serviceId || 'checkout-api';
  const saved = await saveAdrPolicy({
    serviceId,
    pageId: context?.extension?.content?.id || payload?.pageId || 'confluence-page',
    pageTitle: payload?.pageTitle || `ADR Policy (${serviceId})`,
    maxErrorRatePct: Number(payload?.maxErrorRatePct ?? 1.0),
    maxP95Ms: Number(payload?.maxP95Ms ?? 350),
    requireDualWriteMigration: Boolean(payload?.requireDualWriteMigration ?? true),
    freezeOnDownstreamIncident: Boolean(payload?.freezeOnDownstreamIncident ?? true),
  });
  await appendAuditEntry({
    action: 'ADR_POLICY_SAVED',
    serviceId,
    actorAccountId: context?.accountId || 'user',
    details: `p95<=${saved.maxP95Ms}ms, 5xx<=${saved.maxErrorRatePct}%`,
  });
  await publishControlPlaneEvent(cloudId, 'ADR_UPDATED', saved);
  return saved;
});

resolver.define('getAdrPolicyData', async ({ payload }) => {
  const serviceId = payload?.serviceId || 'checkout-api';
  return {
    policy: await getAdrPolicy(serviceId),
    service: await (await import('../services/storage.js')).getService(serviceId),
  };
});

resolver.define('getRunbookDriftData', async ({ context }) => {
  const pageId = String(context?.extension?.content?.id || '');
  const [kvsState, prop, runbooks] = await Promise.all([
    pageId ? getRunbookState(pageId) : null,
    pageId ? getConfluenceRunbookDrift(pageId) : null,
    listRunbooks(),
  ]);
  const propVal = prop?.value || {};
  const merged = {
    pageId,
    title: kvsState?.title || 'Confluence Runbook',
    serviceId: propVal.serviceId || kvsState?.serviceId || 'checkout-api',
    driftDetected: Boolean(propVal.driftDetected ?? kvsState?.driftDetected),
    driftReason: propVal.driftReason || kvsState?.driftReason || '',
    linkedIncidentKey: propVal.linkedIncidentKey || kvsState?.linkedIncidentKey || '',
  };
  return {
    pageId,
    state: merged,
    allRunbooks: runbooks,
  };
});

resolver.define('reconcileRunbookDrift', async ({ payload, context }) => {
  const cloudId = getCloudId(context);
  const pageId = String(payload?.pageId || context?.extension?.content?.id || '');
  if (!pageId) throw new Error('Missing Confluence pageId');
  const current = (await getRunbookState(pageId)) || { serviceId: 'checkout-api' };
  const updated = await saveRunbookState(pageId, {
    ...current,
    driftDetected: false,
    driftReason: '',
    reconciledBy: context?.accountId || 'user',
    reconciledAt: new Date().toISOString(),
  });
  await flagConfluenceRunbookDrift(pageId, {
    title: 'PulseGate: Runbook Synced',
    tooltip: 'Runbook reconciled with production telemetry',
    driftDetected: false,
    driftReason: '',
    serviceId: updated.serviceId,
  });
  await appendAuditEntry({
    action: 'RUNBOOK_DRIFT_RECONCILED',
    serviceId: updated.serviceId,
    actorAccountId: context?.accountId || 'user',
    details: `Reconciled runbook ${pageId}`,
  });
  await publishControlPlaneEvent(cloudId, 'RUNBOOK_RECONCILED', updated);
  return updated;
});

export const uiResolverHandler = resolver.getDefinitions();
