import React, { useCallback, useEffect, useState } from 'react';
import ForgeReconciler, {
  Box,
  Button,
  DynamicTable,
  Heading,
  Inline,
  LoadingButton,
  Lozenge,
  SectionMessage,
  Spinner,
  Stack,
  Text,
} from '@forge/react';
import { invoke, realtime, rovo } from '@forge/bridge';

const JsmWarRoomApp = () => {
  const [data, setData] = useState(null);
  const [loading, setLoading] = useState(true);
  const [busyKey, setBusyKey] = useState('');
  const [liveBanner, setLiveBanner] = useState(null);
  const [liveTick, setLiveTick] = useState(null);

  const loadWarRoom = useCallback(async () => {
    try {
      setLoading(true);
      const res = await invoke('getWarRoomData');
      setData(res);
      if (res?.latestCanary?.lastTick) {
        setLiveTick(res.latestCanary.lastTick);
      }
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    loadWarRoom();
    invoke('warmRemote').catch(() => {});
  }, [loadWarRoom]);

  useEffect(() => {
    const channel = data?.realtimeAuth?.channel;
    const token = data?.realtimeAuth?.token;
    if (!channel) return;

    const subPromise = realtime.subscribeGlobal(
      channel,
      (envelope) => {
        if (!envelope) return;
        if (envelope.eventType === 'CANARY_TICK' || envelope.eventType === 'CANARY_INPUT_REQUIRED') {
          setLiveTick(envelope.data);
          if (envelope.eventType === 'CANARY_INPUT_REQUIRED') {
            setLiveBanner({
              appearance: 'error',
              title: `Live Canary Alert — ${envelope.data?.serviceId} (${envelope.data?.issueKey})`,
              body: envelope.data?.rootCauseSummary || 'Statistical SLA degradation detected.',
            });
          }
        } else {
          loadWarRoom();
        }
      },
      token ? { token } : undefined
    );

    return () => {
      subPromise.then((s) => s?.unsubscribe && s.unsubscribe()).catch(() => {});
    };
  }, [data?.realtimeAuth?.channel, data?.realtimeAuth?.token, loadWarRoom]);

  const handleToggleFreeze = async (serviceId, nextFrozen) => {
    try {
      setBusyKey(serviceId);
      await invoke('toggleServiceFreeze', {
        serviceId,
        frozen: nextFrozen,
        reason: nextFrozen
          ? 'Manual freeze activated from JSM War Room'
          : 'Freeze lifted by Incident Commander in JSM War Room',
      });
      await loadWarRoom();
    } finally {
      setBusyKey('');
    }
  };

  const handleResolveIncident = async (incidentId) => {
    try {
      setBusyKey(incidentId);
      await invoke('resolveIncident', { incidentId });
      await loadWarRoom();
    } finally {
      setBusyKey('');
    }
  };

  const handleApproveRollback = async () => {
    if (!data?.latestCanary?.runId) return;
    try {
      setBusyKey('rollback');
      await invoke('approveCanaryRollback', {
        issueKey: data.latestCanary.issueKey,
        runId: data.latestCanary.runId,
        decision: 'approve_rollback',
      });
      setLiveBanner({
        appearance: 'success',
        title: 'Multiplayer Rollback Executed',
        body: 'Canary traffic reverted to 0%, service frozen, and Confluence Postmortem queued.',
      });
      await loadWarRoom();
    } finally {
      setBusyKey('');
    }
  };

  const handleRovoTriage = async () => {
    try {
      if (await rovo.isEnabled()) {
        await rovo.open({
          type: 'forge',
          agentName: 'PulseGate Copilot',
          agentKey: 'pulsegate-copilot',
          prompt: 'Summarize all open incidents, frozen services, and canary regressions in the War Room.',
        });
      }
    } catch {
      // Ignore if Rovo sidebar unavailable
    }
  };

  if (loading && !data) {
    return (
      <Box padding="space.300">
        <Inline space="space.100" alignBlock="center">
          <Spinner size="medium" />
          <Text>Connecting to PulseGate Multiplayer SRE War Room...</Text>
        </Inline>
      </Box>
    );
  }

  const incidentRows = (data?.incidents || []).map((inc) => ({
    key: inc.incidentId,
    cells: [
      { key: 'key', content: <Text weight="bold">{inc.jsmIssueKey || inc.incidentId}</Text> },
      { key: 'sev', content: <Lozenge appearance="removed">{inc.severity}</Lozenge> },
      { key: 'svc', content: <Text>{inc.serviceId}</Text> },
      { key: 'title', content: <Text>{inc.title}</Text> },
      {
        key: 'status',
        content: (
          <Lozenge appearance={inc.status === 'RESOLVED' ? 'success' : 'moved'}>
            {inc.status}
          </Lozenge>
        ),
      },
      {
        key: 'act',
        content:
          inc.status !== 'RESOLVED' ? (
            <LoadingButton
              appearance="subtle"
              isLoading={busyKey === inc.incidentId}
              onClick={() => handleResolveIncident(inc.incidentId)}
            >
              Mark Resolved
            </LoadingButton>
          ) : (
            <Text size="small">Closed</Text>
          ),
      },
    ],
  }));

  const serviceRows = (data?.services || []).map((svc) => ({
    key: svc.serviceId,
    cells: [
      { key: 'id', content: <Text weight="semibold">{svc.serviceId}</Text> },
      { key: 'owner', content: <Text>{svc.ownerTeam || 'SRE'}</Text> },
      {
        key: 'state',
        content: (
          <Lozenge appearance={svc.frozen ? 'removed' : 'success'}>
            {svc.frozen ? 'FROZEN' : 'ACTIVE'}
          </Lozenge>
        ),
      },
      { key: 'reason', content: <Text size="small">{svc.freezeReason || '—'}</Text> },
      {
        key: 'btn',
        content: (
          <LoadingButton
            appearance={svc.frozen ? 'primary' : 'danger'}
            isLoading={busyKey === svc.serviceId}
            onClick={() => handleToggleFreeze(svc.serviceId, !svc.frozen)}
          >
            {svc.frozen ? 'Unfreeze' : 'Freeze'}
          </LoadingButton>
        ),
      },
    ],
  }));

  return (
    <Stack space="space.250">
      <Inline spread="space-between" alignBlock="center">
        <Inline space="space.100" alignBlock="center">
          <Heading size="large">PulseGate Multiplayer SRE War Room</Heading>
          <Lozenge appearance="inprogress">Forge Realtime Connected</Lozenge>
        </Inline>
        <Inline space="space.100">
          <Button appearance="subtle" onClick={handleRovoTriage}>Triage with Rovo</Button>
          <Button appearance="subtle" onClick={loadWarRoom}>Refresh</Button>
        </Inline>
      </Inline>

      {liveBanner && (
        <SectionMessage appearance={liveBanner.appearance} title={liveBanner.title}>
          <Text>{liveBanner.body}</Text>
        </SectionMessage>
      )}

      {liveTick && (
        <Box padding="space.200" backgroundColor="elevation.surface.sunken">
          <Inline spread="space-between" alignBlock="center" shouldWrap>
            <Stack space="space.050">
              <Text weight="bold">
                Active Canary Feed: {liveTick.issueKey} ({liveTick.serviceId}) — Step {liveTick.step}/{liveTick.totalSteps}
              </Text>
              <Text>
                Split: {liveTick.trafficPct}% · Canary p95: {liveTick.canaryP95Ms}ms (base {liveTick.baselineP95Ms}ms) · 5xx: {liveTick.canaryErrorRatePct}% · p = {liveTick.pValue}
              </Text>
            </Stack>
            {data?.latestCanary?.status === 'AWAITING_APPROVAL' && (
              <LoadingButton
                appearance="danger"
                isLoading={busyKey === 'rollback'}
                onClick={handleApproveRollback}
              >
                Approve Rollback (0%)
              </LoadingButton>
            )}
          </Inline>
        </Box>
      )}

      <Stack space="space.100">
        <Heading size="medium">Active & Recent Incidents</Heading>
        <DynamicTable
          emptyView={<Text>No incidents recorded yet. Seed demo data or run a degraded canary simulation.</Text>}
          head={{
            cells: [
              { key: 'key', content: 'Incident' },
              { key: 'sev', content: 'Severity' },
              { key: 'svc', content: 'Service' },
              { key: 'title', content: 'Summary' },
              { key: 'status', content: 'Status' },
              { key: 'act', content: 'Action' },
            ],
          }}
          rows={incidentRows}
        />
      </Stack>

      <Stack space="space.100">
        <Heading size="medium">Service Release Freeze Controls</Heading>
        <DynamicTable
          emptyView={<Text>No services registered. Run the One-Click Demo Seeder in Project Control Plane.</Text>}
          head={{
            cells: [
              { key: 'id', content: 'Service ID' },
              { key: 'owner', content: 'Owner Team' },
              { key: 'state', content: 'Freeze State' },
              { key: 'reason', content: 'Audit Reason' },
              { key: 'btn', content: 'Control' },
            ],
          }}
          rows={serviceRows}
        />
      </Stack>
    </Stack>
  );
};

ForgeReconciler.render(
  <React.StrictMode>
    <JsmWarRoomApp />
  </React.StrictMode>
);
