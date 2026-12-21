import React, { useCallback, useEffect, useState } from 'react';
import ForgeReconciler, {
  Heading,
  Inline,
  LoadingButton,
  Lozenge,
  SectionMessage,
  Spinner,
  Stack,
  Text,
} from '@forge/react';
import { invoke } from '@forge/bridge';

const RunbookBylineApp = () => {
  const [data, setData] = useState(null);
  const [loading, setLoading] = useState(true);
  const [reconciling, setReconciling] = useState(false);

  const load = useCallback(async () => {
    try {
      setLoading(true);
      const res = await invoke('getRunbookDriftData');
      setData(res);
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    load();
  }, [load]);

  const handleReconcile = async () => {
    try {
      setReconciling(true);
      await invoke('reconcileRunbookDrift', { pageId: data?.pageId });
      await load();
    } finally {
      setReconciling(false);
    }
  };

  if (loading && !data) {
    return (
      <Inline space="space.100" alignBlock="center">
        <Spinner size="small" />
        <Text>Checking runbook drift...</Text>
      </Inline>
    );
  }

  const state = data?.state || {};
  return (
    <Stack space="space.150">
      <Inline space="space.100" alignBlock="center">
        <Heading size="small">PulseGate Runbook Guard</Heading>
        <Lozenge appearance={state.driftDetected ? 'removed' : 'success'}>
          {state.driftDetected ? 'DRIFT DETECTED' : 'SYNCED'}
        </Lozenge>
      </Inline>

      {state.driftDetected ? (
        <SectionMessage appearance="warning" title="Runbook Drift Detected After Canary Incident">
          <Stack space="space.100">
            <Text>{state.driftReason}</Text>
            {state.linkedIncidentKey && <Text>Linked Incident: {state.linkedIncidentKey}</Text>}
            <LoadingButton appearance="primary" isLoading={reconciling} onClick={handleReconcile}>
              Mark Runbook Reconciled
            </LoadingButton>
          </Stack>
        </SectionMessage>
      ) : (
        <SectionMessage appearance="success" title="Runbook Aligned with Production Telemetry">
          <Text>
            No stale thresholds or unacknowledged canary regressions detected for {state.serviceId || 'this service'}.
          </Text>
        </SectionMessage>
      )}
    </Stack>
  );
};

ForgeReconciler.render(
  <React.StrictMode>
    <RunbookBylineApp />
  </React.StrictMode>
);
