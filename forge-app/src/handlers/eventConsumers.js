import {
  addJiraComment,
  createConfluencePostmortem,
  createLinkedJiraIncident,
  flagConfluenceRunbookDrift,
  getConfluenceRunbookDrift,
} from '../services/atlassianApi.js';
import { publishControlPlaneEvent } from '../services/realtimeService.js';
import {
  appendAuditEntry,
  getControlConfig,
  getRunbookState,
  saveIncident,
  saveRunbookState,
} from '../services/storage.js';

/**
 * Async Queue consumer + Jira issue event handler + Confluence dynamic byline provider.
 */
export async function handleQueueEvent(event, context) {
  const body = event?.body || {};
  const cloudId = body.cloudId || context?.installContext || 'default-site';

  if (body.taskType === 'POSTMORTEM_AND_DRIFT_SYNC') {
    const {
      issueKey,
      serviceId,
      reason,
      suspectCommit,
      canaryP95Ms,
      baselineP95Ms,
      canaryErrorRatePct,
      pValue,
      incidentId,
    } = body;

    const [jsmResult, pmResult, cfg] = await Promise.all([
      createLinkedJiraIncident({
        releaseIssueKey: issueKey,
        serviceId,
        reason,
        suspectCommit,
      }),
      createConfluencePostmortem({
        releaseIssueKey: issueKey,
        serviceId,
        reason,
        suspectCommit,
        canaryP95Ms,
        baselineP95Ms,
        canaryErrorRatePct,
        pValue,
      }),
      getControlConfig(),
    ]);

    const runbookPageId = cfg.seededRunbookPageId;
    if (runbookPageId) {
      const currentRb = (await getRunbookState(runbookPageId)) || {
        title: 'Runbook: Checkout API Recovery',
        serviceId,
      };
      const driftInfo = {
        ...currentRb,
        driftDetected: true,
        driftReason: `Runbook pool threshold conflicts with commit ${suspectCommit} regression (${reason})`,
        linkedIncidentKey: jsmResult.key || incidentId,
      };
      await saveRunbookState(runbookPageId, driftInfo);
      await flagConfluenceRunbookDrift(runbookPageId, {
        title: 'Runbook Drift Detected',
        tooltip: driftInfo.driftReason,
        driftDetected: true,
        driftReason: driftInfo.driftReason,
        serviceId,
        linkedIncidentKey: jsmResult.key || incidentId,
      });
    }

    await saveIncident({
      incidentId: incidentId || `inc-${Date.now()}`,
      jsmIssueKey: jsmResult.key || `INC-${Date.now().toString().slice(-4)}`,
      issueKey,
      serviceId,
      severity: 'Sev-1',
      status: 'OPEN',
      autoCreatedByCanary: true,
      title: `Canary Rollback: ${serviceId} (${issueKey})`,
      postmortemPageId: pmResult.pageId || null,
      postmortemTitle: pmResult.title || null,
      createdAt: new Date().toISOString(),
    });

    await addJiraComment(issueKey, [
      `PulseGate Autonomous Rollback & War Room Closure Executed:`,
      `- Service Frozen: ${serviceId}`,
      `- Linked Incident: ${jsmResult.key || 'Recorded in War Room'}`,
      `- Confluence Postmortem: ${pmResult.title || 'Draft queued'}`,
      `- Runbook Drift Flagged: ${runbookPageId || 'N/A'}`,
    ]);

    await appendAuditEntry({
      action: 'POSTMORTEM_AND_DRIFT_SYNCED',
      issueKey,
      serviceId,
      details: `Incident=${jsmResult.key || 'local'}, Postmortem=${pmResult.pageId || 'local'}`,
    });

    await publishControlPlaneEvent(cloudId, 'WAR_ROOM_UPDATED', {
      issueKey,
      serviceId,
      jsmIssueKey: jsmResult.key,
      postmortemPageId: pmResult.pageId,
    });
  }
}

export async function handleJiraProductTrigger(event) {
  const issueKey = event?.issue?.key;
  if (!issueKey) return;
  await appendAuditEntry({
    action: 'JIRA_ISSUE_UPDATED_OBSERVED',
    issueKey,
    details: `Observed Jira update event on ${issueKey}`,
  });
}

export async function handleRunbookBylineProperties(payload) {
  const contentId = payload?.extension?.content?.id;
  if (!contentId) {
    return { title: 'PulseGate Runbook', tooltip: 'Runbook health verified' };
  }
  const [kvsState, prop] = await Promise.all([
    getRunbookState(String(contentId)),
    getConfluenceRunbookDrift(String(contentId)),
  ]);
  const propVal = prop?.value || {};
  const driftDetected = Boolean(propVal.driftDetected ?? kvsState?.driftDetected);
  const driftReason = propVal.driftReason || kvsState?.driftReason || '';

  if (driftDetected) {
    return {
      title: 'Runbook Drift Detected',
      tooltip: driftReason || 'Recent canary incident diverged from this runbook',
    };
  }
  return {
    title: 'PulseGate: Runbook Synced',
    tooltip: 'No active canary or ADR drift detected on this runbook',
  };
}
