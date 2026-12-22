import api, { route } from '@forge/api';
import { kvs } from '@forge/kvs';
import {
  appendAuditEntry,
  getCanaryRun,
  getControlConfig,
  saveAdrPolicy,
  saveControlConfig,
  saveIncident,
  saveRunbookState,
  saveService,
} from './storage.js';

/**
 * One-Click Demo Seeder:
 * Idempotently provisions 3 interconnected microservices, Confluence ADR & Runbook pages,
 * a Jira Release ticket, and an optional active Sev-2 JSM incident so judges can test
 * all 4 closed-loop stages in <60 seconds without external Datadog/AWS credentials.
 */
export async function runDemoSeeder({
  includeActiveIncident = false,
  preferredProjectKey = null,
  actorAccountId = 'system',
} = {}) {
  const existingCfg = await getControlConfig();
  const latestCanary = await getCanaryRun('latest');
  if (latestCanary?.issueKey?.startsWith('VERIFY-')) {
    await kvs.delete('canary:latest');
  }

  // 1. Seed microservice dependency graph in Forge KVS
  await saveService({
    serviceId: 'checkout-api',
    name: 'Checkout API',
    tier: 'tier-1',
    ownerTeam: 'Core Commerce SRE',
    downstream: ['payments-ledger', 'order-gateway'],
    repoUrl: 'https://bitbucket.org/pulsegate-demo/checkout-api',
    frozen: false,
    freezeReason: '',
  });
  await saveService({
    serviceId: 'payments-ledger',
    name: 'Payments Ledger',
    tier: 'tier-1',
    ownerTeam: 'Payments Reliability',
    downstream: [],
    repoUrl: 'https://bitbucket.org/pulsegate-demo/payments-ledger',
    frozen: false,
    freezeReason: '',
  });
  await saveService({
    serviceId: 'order-gateway',
    name: 'Order Gateway',
    tier: 'tier-2',
    ownerTeam: 'Order Fulfillment',
    downstream: [],
    repoUrl: 'https://bitbucket.org/pulsegate-demo/order-gateway',
    frozen: false,
    freezeReason: '',
  });

  // 2. Seed governing Confluence ADR Policy
  let adrPageId = existingCfg.seededAdrPageId || 'demo-adr-checkout-api';
  let runbookPageId = existingCfg.seededRunbookPageId || 'demo-runbook-checkout-api';
  let releaseIssueKey = existingCfg.seededReleaseIssueKey || null;
  const jiraNotes = [];

  try {
    const spacesRes = await api.asApp().requestConfluence(route`/wiki/api/v2/spaces?limit=10`);
    if (spacesRes.ok) {
      const spaces = (await spacesRes.json())?.results || [];
      const space = spaces.find((s) => s.type === 'global') || spaces[0];
      if (space) {
        if (!existingCfg.seededAdrPageId) {
          const adrRes = await api.asApp().requestConfluence(route`/wiki/api/v2/pages`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
              spaceId: space.id,
              status: 'current',
              title: `ADR-014: Checkout API Progressive Delivery & Pool Policy (${Date.now().toString().slice(-4)})`,
              body: {
                representation: 'storage',
                value:
                  '<p>Governing invariants for <code>checkout-api</code>: maxErrorRatePct=1.0%, maxP95Ms=350ms, requireDualWriteMigration=true, freezeOnDownstreamIncident=true. Insert the <code>/adr-policy</code> PulseGate macro below to enforce live.</p>',
              },
            }),
          });
          if (adrRes.ok) {
            const page = await adrRes.json();
            adrPageId = String(page.id);
            jiraNotes.push(`Created Confluence ADR page ${adrPageId}`);
          }
        }
        if (!existingCfg.seededRunbookPageId) {
          const rbRes = await api.asApp().requestConfluence(route`/wiki/api/v2/pages`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
              spaceId: space.id,
              status: 'current',
              title: `Runbook: Checkout API PgBouncer & Canary Recovery (${Date.now().toString().slice(-4)})`,
              body: {
                representation: 'storage',
                value:
                  '<h2>Checkout API Incident Runbook</h2><p>Legacy PgBouncer pool size: 32 connections. Check PulseGate Runbook Byline for drift alerts after canary rollbacks.</p>',
              },
            }),
          });
          if (rbRes.ok) {
            const rb = await rbRes.json();
            runbookPageId = String(rb.id);
            jiraNotes.push(`Created Confluence Runbook page ${runbookPageId}`);
          }
        }
      }
    }
  } catch (err) {
    jiraNotes.push(`Confluence seed fallback: ${err?.message || 'skipped'}`);
  }

  await saveAdrPolicy({
    serviceId: 'checkout-api',
    pageId: adrPageId,
    pageTitle: 'ADR-014: Checkout API Progressive Delivery & Pool Policy',
    maxErrorRatePct: 1.0,
    maxP95Ms: 350,
    requireDualWriteMigration: true,
    freezeOnDownstreamIncident: true,
  });

  await saveRunbookState(runbookPageId, {
    title: 'Runbook: Checkout API PgBouncer & Canary Recovery',
    serviceId: 'checkout-api',
    driftDetected: false,
    driftReason: '',
    linkedIncidentKey: '',
  });

  // 3. Seed Jira Release ticket if not yet created
  if (!releaseIssueKey) {
    try {
      const projRes = await api.asApp().requestJira(route`/rest/api/3/project/search?maxResults=10`);
      if (projRes.ok) {
        const projects = (await projRes.json())?.values || [];
        const swProject =
          (preferredProjectKey && projects.find((p) => p.key === preferredProjectKey)) ||
          projects.find((p) => p.projectTypeKey === 'software') ||
          projects[0];
        if (swProject) {
          const typesRes = await api
            .asApp()
            .requestJira(route`/rest/api/3/issuetype/project?projectId=${swProject.id}`);
          let issueTypeName = 'Task';
          if (typesRes.ok) {
            const types = await typesRes.json();
            const picked =
              types.find((t) => /story|task/i.test(t.name) && !t.subtask) ||
              types.find((t) => !t.subtask);
            if (picked?.name) issueTypeName = picked.name;
          }
          const createRes = await api.asApp().requestJira(route`/rest/api/3/issue`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
              fields: {
                project: { key: swProject.key },
                summary: 'Release v2.14.0 — checkout-api connection pool refactor',
                issuetype: { name: issueTypeName },
                labels: ['pulsegate-release', 'checkout-api', 'canary-gated'],
              },
            }),
          });
          if (createRes.ok) {
            const created = await createRes.json();
            releaseIssueKey = created.key;
            jiraNotes.push(`Created Jira Release ticket ${releaseIssueKey}`);
          }
        }
      }
    } catch (err) {
      jiraNotes.push(`Jira ticket seed fallback: ${err?.message || 'skipped'}`);
    }
  }

  // 4. Optional active Sev-2 downstream incident on payments-ledger
  if (includeActiveIncident) {
    await saveIncident({
      incidentId: 'inc-demo-sev2',
      jsmIssueKey: 'JSM-DEMO-204',
      issueKey: releaseIssueKey || 'DEMO-1',
      serviceId: 'payments-ledger',
      severity: 'Sev-2',
      status: 'OPEN',
      title: 'Payments Ledger elevated Stripe gateway timeouts (downstream of checkout-api)',
      createdAt: new Date().toISOString(),
    });
  }

  await saveControlConfig({
    seeded: true,
    seededAt: new Date().toISOString(),
    seededAdrPageId: adrPageId,
    seededRunbookPageId: runbookPageId,
    seededReleaseIssueKey: releaseIssueKey,
  });

  await appendAuditEntry({
    action: 'DEMO_SEEDER_EXECUTED',
    actorAccountId,
    details: `Seeded 3 services, ADR ${adrPageId}, Runbook ${runbookPageId}, Release ${releaseIssueKey || 'local-demo'}`,
  });

  return {
    seeded: true,
    services: ['checkout-api', 'payments-ledger', 'order-gateway'],
    adrPageId,
    runbookPageId,
    releaseIssueKey,
    includeActiveIncident,
    notes: jiraNotes,
  };
}
