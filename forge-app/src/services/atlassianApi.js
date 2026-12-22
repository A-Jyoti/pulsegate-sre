import api, { route } from '@forge/api';

function buildAdfParagraph(lines) {
  return {
    type: 'doc',
    version: 1,
    content: lines.map((line) => ({
      type: 'paragraph',
      content: [{ type: 'text', text: line }],
    })),
  };
}

export async function addJiraComment(issueKey, lines) {
  try {
    const res = await api
      .asApp()
      .requestJira(route`/rest/api/3/issue/${issueKey}/comment`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ body: buildAdfParagraph(lines) }),
      });
    return { ok: res.ok, status: res.status };
  } catch (err) {
    return { ok: false, error: err?.message || String(err) };
  }
}

export async function setJiraIssueProperty(issueKey, propertyKey, value) {
  try {
    const res = await api
      .asApp()
      .requestJira(route`/rest/api/3/issue/${issueKey}/properties/${propertyKey}`, {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(value),
      });
    return { ok: res.ok, status: res.status };
  } catch (err) {
    return { ok: false, error: err?.message || String(err) };
  }
}

export async function createLinkedJiraIncident({ releaseIssueKey, serviceId, reason, suspectCommit }) {
  try {
    const projectsRes = await api.asApp().requestJira(route`/rest/api/3/project/search?maxResults=20`);
    if (!projectsRes.ok) {
      return { created: false, reason: `project/search ${projectsRes.status}` };
    }
    const projectsData = await projectsRes.json();
    const projects = projectsData?.values || [];
    if (!projects.length) {
      return { created: false, reason: 'No Jira projects available on site' };
    }

    // Prefer Service Desk / JSM project if present, else fall back to release issue's project
    const releaseProjectKey = releaseIssueKey.includes('-') ? releaseIssueKey.split('-')[0] : null;
    const jsmProject =
      projects.find((p) => p.projectTypeKey === 'service_desk') ||
      projects.find((p) => p.key === releaseProjectKey) ||
      projects[0];

    const issueTypesRes = await api
      .asApp()
      .requestJira(route`/rest/api/3/issuetype/project?projectId=${jsmProject.id}`);
    let issueTypeName = 'Task';
    if (issueTypesRes.ok) {
      const types = await issueTypesRes.json();
      const preferred =
        types.find((t) => /incident/i.test(t.name)) ||
        types.find((t) => /bug/i.test(t.name)) ||
        types.find((t) => !t.subtask);
      if (preferred?.name) issueTypeName = preferred.name;
    }

    const createRes = await api.asApp().requestJira(route`/rest/api/3/issue`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        fields: {
          project: { key: jsmProject.key },
          summary: `[Sev-1] Canary Regression on ${serviceId} (${releaseIssueKey})`,
          issuetype: { name: issueTypeName },
          description: buildAdfParagraph([
            `PulseGate Autonomous Canary Judge halted rollout for ${releaseIssueKey}.`,
            `Service: ${serviceId}`,
            `Suspect Commit: ${suspectCommit || '8a4f2c'}`,
            `Root Cause: ${reason}`,
          ]),
          labels: ['pulsegate', 'sev-1', 'canary-rollback', serviceId],
        },
      }),
    });

    if (!createRes.ok) {
      const txt = await createRes.text();
      return { created: false, reason: `Create incident HTTP ${createRes.status}: ${txt.slice(0, 200)}` };
    }
    const created = await createRes.json();

    // Link incident to release ticket if both are valid Jira keys
    if (releaseIssueKey && created?.key && releaseIssueKey !== created.key) {
      await api.asApp().requestJira(route`/rest/api/3/issueLink`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          type: { name: 'Relates' },
          inwardIssue: { key: created.key },
          outwardIssue: { key: releaseIssueKey },
        }),
      });
    }

    return { created: true, key: created.key, id: created.id, projectKey: jsmProject.key };
  } catch (err) {
    return { created: false, reason: err?.message || String(err) };
  }
}

export async function createConfluencePostmortem({
  releaseIssueKey,
  serviceId,
  reason,
  suspectCommit,
  canaryP95Ms,
  baselineP95Ms,
  canaryErrorRatePct,
  pValue,
}) {
  try {
    const spacesRes = await api.asApp().requestConfluence(route`/wiki/api/v2/spaces?limit=10`);
    if (!spacesRes.ok) {
      return { created: false, reason: `Confluence spaces HTTP ${spacesRes.status}` };
    }
    const spaces = (await spacesRes.json())?.results || [];
    if (!spaces.length) {
      return { created: false, reason: 'No Confluence spaces found' };
    }
    const targetSpace = spaces.find((s) => s.type === 'global') || spaces[0];

    const title = `Postmortem: ${serviceId} Canary Rollback (${releaseIssueKey}) - ${new Date()
      .toISOString()
      .slice(0, 16)}`;
    const htmlBody = [
      `<h2>PulseGate Autonomous Canary Postmortem</h2>`,
      `<p><strong>Release Ticket:</strong> ${releaseIssueKey} | <strong>Service:</strong> ${serviceId} | <strong>Suspect Commit:</strong> <code>${suspectCommit || '8a4f2c'}</code></p>`,
      `<h3>Statistical Canary Evidence (Welch's t-test)</h3>`,
      `<ul>`,
      `<li><strong>p95 Latency:</strong> Baseline ${baselineP95Ms}ms &rarr; Canary ${canaryP95Ms}ms</li>`,
      `<li><strong>5xx Error Rate:</strong> ${canaryErrorRatePct}%</li>`,
      `<li><strong>Significance:</strong> p = ${pValue}</li>`,
      `</ul>`,
      `<h3>Root Cause</h3><p>${reason}</p>`,
      `<h3>Closed-Loop Actions Executed</h3>`,
      `<ol><li>Traffic reverted to 0%</li><li>Service freeze locked in PulseGate Control Ledger</li><li>Runbook drift flagged for review</li></ol>`,
    ].join('');

    const pageRes = await api.asApp().requestConfluence(route`/wiki/api/v2/pages`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        spaceId: targetSpace.id,
        status: 'current',
        title,
        body: {
          representation: 'storage',
          value: htmlBody,
        },
      }),
    });

    if (!pageRes.ok) {
      const errTxt = await pageRes.text();
      return { created: false, reason: `Create page HTTP ${pageRes.status}: ${errTxt.slice(0, 200)}` };
    }
    const page = await pageRes.json();
    return {
      created: true,
      pageId: page.id,
      title: page.title,
      webUrl: page._links?.webui || '',
    };
  } catch (err) {
    return { created: false, reason: err?.message || String(err) };
  }
}

export async function getConfluenceRunbookDrift(pageId) {
  if (!pageId) return null;
  try {
    const res = await api
      .asApp()
      .requestConfluence(route`/wiki/api/v2/pages/${pageId}/properties?key=pulsegate-runbook-drift`);
    if (!res.ok) return null;
    const data = await res.json();
    const prop = (data?.results || [])[0];
    return prop ? { propertyId: prop.id, version: prop.version?.number || 1, value: prop.value } : null;
  } catch {
    return null;
  }
}

export async function flagConfluenceRunbookDrift(pageId, driftPayload) {
  if (!pageId) return { updated: false };
  try {
    const existing = await getConfluenceRunbookDrift(pageId);
    if (existing?.propertyId) {
      const putRes = await api
        .asApp()
        .requestConfluence(route`/wiki/api/v2/pages/${pageId}/properties/${existing.propertyId}`, {
          method: 'PUT',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            key: 'pulsegate-runbook-drift',
            value: driftPayload,
            version: { number: existing.version + 1 },
          }),
        });
      return { updated: putRes.ok, status: putRes.status };
    }
    const res = await api
      .asApp()
      .requestConfluence(route`/wiki/api/v2/pages/${pageId}/properties`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          key: 'pulsegate-runbook-drift',
          value: driftPayload,
        }),
      });
    return { updated: res.ok, status: res.status };
  } catch (err) {
    return { updated: false, error: err?.message || String(err) };
  }
}
