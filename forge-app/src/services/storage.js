import { kvs, WhereConditions } from '@forge/kvs';

const KEY_PREFIX = {
  SERVICE: 'svc:',
  ADR: 'adr:',
  INCIDENT: 'inc:',
  CANARY: 'canary:',
  EVIDENCE: 'evidence:',
  WAIVER: 'waiver:',
  RUNBOOK: 'runbook:',
  AUDIT: 'audit:',
  CONFIG: 'cfg:',
};

export async function getService(serviceId) {
  return (await kvs.get(`${KEY_PREFIX.SERVICE}${serviceId}`)) || null;
}

export async function saveService(service) {
  const payload = {
    ...service,
    updatedAt: new Date().toISOString(),
  };
  await kvs.set(`${KEY_PREFIX.SERVICE}${service.serviceId}`, payload);
  return payload;
}

export async function listServices() {
  const res = await kvs
    .query()
    .where('key', WhereConditions.beginsWith(KEY_PREFIX.SERVICE))
    .limit(50)
    .getMany();
  return (res?.results || []).map((r) => r.value);
}

export async function getAdrPolicy(serviceId) {
  return (await kvs.get(`${KEY_PREFIX.ADR}${serviceId}`)) || null;
}

export async function saveAdrPolicy(policy) {
  const payload = {
    ...policy,
    updatedAt: new Date().toISOString(),
  };
  await kvs.set(`${KEY_PREFIX.ADR}${policy.serviceId}`, payload);
  return payload;
}

export async function listAdrPolicies() {
  const res = await kvs
    .query()
    .where('key', WhereConditions.beginsWith(KEY_PREFIX.ADR))
    .limit(50)
    .getMany();
  return (res?.results || []).map((r) => r.value);
}

export async function saveIncident(incident) {
  const payload = {
    ...incident,
    updatedAt: new Date().toISOString(),
  };
  await kvs.set(`${KEY_PREFIX.INCIDENT}${incident.incidentId}`, payload);
  return payload;
}

export async function listIncidents() {
  const res = await kvs
    .query()
    .where('key', WhereConditions.beginsWith(KEY_PREFIX.INCIDENT))
    .limit(50)
    .getMany();
  return (res?.results || [])
    .map((r) => r.value)
    .sort((a, b) => (b.createdAt || '').localeCompare(a.createdAt || ''));
}

export async function getCanaryRun(issueKey) {
  return (await kvs.get(`${KEY_PREFIX.CANARY}${issueKey}`)) || null;
}

export async function saveCanaryRun(issueKey, data) {
  const payload = {
    ...data,
    issueKey,
    updatedAt: new Date().toISOString(),
  };
  await kvs.set(`${KEY_PREFIX.CANARY}${issueKey}`, payload);
  if (!String(issueKey).startsWith('VERIFY-')) {
    await kvs.set(`${KEY_PREFIX.CANARY}latest`, payload);
  }
  return payload;
}

export async function getLatestCanaryRun() {
  return (await kvs.get(`${KEY_PREFIX.CANARY}latest`)) || null;
}

export async function getFixEvidence(issueKey) {
  return (await kvs.get(`${KEY_PREFIX.EVIDENCE}${issueKey}`)) || null;
}

export async function saveFixEvidence(issueKey, evidence) {
  const payload = {
    ...evidence,
    issueKey,
    verifiedAt: new Date().toISOString(),
  };
  await kvs.set(`${KEY_PREFIX.EVIDENCE}${issueKey}`, payload);
  return payload;
}

export async function getWaiver(issueKey) {
  return (await kvs.get(`${KEY_PREFIX.WAIVER}${issueKey}`)) || null;
}

export async function saveWaiver(issueKey, waiver) {
  const payload = {
    ...waiver,
    issueKey,
    createdAt: new Date().toISOString(),
  };
  await kvs.set(`${KEY_PREFIX.WAIVER}${issueKey}`, payload);
  return payload;
}

export async function getRunbookState(pageId) {
  return (await kvs.get(`${KEY_PREFIX.RUNBOOK}${pageId}`)) || null;
}

export async function saveRunbookState(pageId, state) {
  const payload = {
    ...state,
    pageId: String(pageId),
    updatedAt: new Date().toISOString(),
  };
  await kvs.set(`${KEY_PREFIX.RUNBOOK}${pageId}`, payload);
  return payload;
}

export async function listRunbooks() {
  const res = await kvs
    .query()
    .where('key', WhereConditions.beginsWith(KEY_PREFIX.RUNBOOK))
    .limit(30)
    .getMany();
  return (res?.results || []).map((r) => r.value);
}

export async function appendAuditEntry(entry) {
  const ts = Date.now();
  const suffix = Math.random().toString(36).slice(2, 7);
  const key = `${KEY_PREFIX.AUDIT}${ts}-${suffix}`;
  const payload = {
    id: key,
    timestamp: new Date(ts).toISOString(),
    ...entry,
  };
  await kvs.set(key, payload);
  return payload;
}

export async function listAuditEntries(limit = 25) {
  const res = await kvs
    .query()
    .where('key', WhereConditions.beginsWith(KEY_PREFIX.AUDIT))
    .limit(limit)
    .getMany();
  return (res?.results || [])
    .map((r) => r.value)
    .sort((a, b) => (b.timestamp || '').localeCompare(a.timestamp || ''));
}

export async function getControlConfig() {
  return (await kvs.get(`${KEY_PREFIX.CONFIG}settings`)) || {};
}

export async function saveControlConfig(patch) {
  const current = await getControlConfig();
  const next = { ...current, ...patch, updatedAt: new Date().toISOString() };
  await kvs.set(`${KEY_PREFIX.CONFIG}settings`, next);
  return next;
}

export async function getExternalTopology() {
  return (await kvs.get(`${KEY_PREFIX.CONFIG}externalTopology`)) || { nodes: [], edges: [] };
}

export async function saveExternalTopology(topology) {
  const payload = {
    nodes: topology.nodes || [],
    edges: topology.edges || [],
    ingestedAt: new Date().toISOString(),
  };
  await kvs.set(`${KEY_PREFIX.CONFIG}externalTopology`, payload);
  return payload;
}
