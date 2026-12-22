import React, { useCallback, useEffect, useState } from 'react';
import ForgeReconciler, {
  Badge,
  Box,
  Button,
  CodeBlock,
  DynamicTable,
  Heading,
  Inline,
  Label,
  LineChart,
  LoadingButton,
  Lozenge,
  Modal,
  ModalBody,
  ModalFooter,
  ModalHeader,
  ModalTitle,
  ModalTransition,
  ProgressBar,
  SectionMessage,
  Spinner,
  Stack,
  Tab,
  TabList,
  TabPanel,
  Tabs,
  Tag,
  TagGroup,
  Text,
  TextArea,
  Textfield,
  useProductContext,
} from '@forge/react';
import { invoke, realtime, rovo } from '@forge/bridge';

const DECISION_APPEARANCE = {
  PASS: 'success',
  WARN: 'moved',
  BLOCK: 'removed',
};

const IssuePanelApp = () => {
  const context = useProductContext();
  const issueKey = context?.extension?.issue?.key || '';

  const [data, setData] = useState(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState(null);
  const [liveTicks, setLiveTicks] = useState([]);
  const [canaryStatus, setCanaryStatus] = useState(null);
  const [busyAction, setBusyAction] = useState('');
  const [actionBanner, setActionBanner] = useState(null);
  const [showGraphProof, setShowGraphProof] = useState(false);
  const [waiverModalOpen, setWaiverModalOpen] = useState(false);
  const [waiverReason, setWaiverReason] = useState('');
  const [fixModalOpen, setFixModalOpen] = useState(false);
  const [commitSha, setCommitSha] = useState('c91f4d2');
  const [prUrl, setPrUrl] = useState('https://bitbucket.org/pulsegate-demo/checkout-api/pull-requests/42');
  const [testSummary, setTestSummary] = useState('pytest tests/test_pool.py: 18 passed, max_pool_size=64 verified');

  const loadData = useCallback(async () => {
    if (!issueKey) return;
    try {
      setLoading(true);
      const res = await invoke('getIssueControlData', { issueKey });
      setData(res);
      if (res?.assessment?.canaryRun) {
        setCanaryStatus(res.assessment.canaryRun.status);
        setLiveTicks(res.assessment.canaryRun.ticks || []);
      }
      setError(null);
    } catch (err) {
      setError(err?.message || 'Failed to load PulseGate control plane');
    } finally {
      setLoading(false);
    }
  }, [issueKey]);

  useEffect(() => {
    loadData();
    invoke('warmRemote').catch(() => {});
  }, [loadData]);

  // Subscribe to Forge Realtime global channel with subscribe-only scoped token
  useEffect(() => {
    const channel = data?.realtimeAuth?.channel;
    const token = data?.realtimeAuth?.token;
    if (!channel || !issueKey) return;

    let subPromise;
    const onEvent = (envelope) => {
      if (!envelope) return;
      const evType = envelope.eventType;
      const payload = envelope.data || {};
      if (
        (evType === 'CANARY_TICK' ||
          evType === 'CANARY_INPUT_REQUIRED' ||
          evType === 'CANARY_PROMOTED') &&
        payload.issueKey === issueKey
      ) {
        setLiveTicks((prev) => {
          const exists = prev.some((t) => t.step === payload.step && t.runId === payload.runId);
          return exists ? prev : [...prev.slice(-14), payload];
        });
        if (evType === 'CANARY_INPUT_REQUIRED') setCanaryStatus('AWAITING_APPROVAL');
        else if (evType === 'CANARY_PROMOTED') setCanaryStatus('PROMOTED');
        else setCanaryStatus('RUNNING');
      } else if (
        evType === 'REMEDIATION_EXECUTED' ||
        evType === 'HOTFIX_VERIFIED' ||
        evType === 'WAIVER_RECORDED' ||
        evType === 'SERVICE_FREEZE_UPDATED'
      ) {
        loadData();
      }
    };

    const opts = token ? { token } : undefined;
    subPromise = realtime.subscribeGlobal(channel, onEvent, opts);

    return () => {
      if (subPromise) {
        subPromise.then((s) => s?.unsubscribe && s.unsubscribe()).catch(() => {});
      }
    };
  }, [data?.realtimeAuth?.channel, data?.realtimeAuth?.token, issueKey, loadData]);

  const handleStartSimulation = async (scenario) => {
    const serviceId = data?.assessment?.serviceId || 'checkout-api';
    try {
      setBusyAction(scenario);
      setActionBanner({
        appearance: 'information',
        title: 'Connecting to Forge Remote Canary Engine...',
        body: `Starting ${scenario} for ${serviceId} (auto-waking remote container if idle).`,
      });
      setLiveTicks([]);
      setCanaryStatus('RUNNING');
      let res;
      try {
        res = await invoke('startCanarySimulation', {
          issueKey,
          serviceId,
          scenario,
        });
      } catch (firstErr) {
        await invoke('warmRemote').catch(() => {});
        res = await invoke('startCanarySimulation', {
          issueKey,
          serviceId,
          scenario,
        });
      }
      setActionBanner({
        appearance: 'information',
        title: `Canary Simulation Started (${res.runId})`,
        body: `Streaming Welch's t-test telemetry over Forge Realtime for ${serviceId} (${scenario}).`,
      });
    } catch (err) {
      setCanaryStatus(null);
      setActionBanner({
        appearance: 'error',
        title: 'Simulation Start Error',
        body: err?.message || String(err),
      });
    } finally {
      setBusyAction('');
    }
  };

  const handleApproveRollback = async () => {
    const runId = liveTicks[liveTicks.length - 1]?.runId || data?.assessment?.canaryRun?.runId;
    if (!runId) return;
    try {
      setBusyAction('rollback');
      await invoke('approveCanaryRollback', {
        issueKey,
        runId,
        decision: 'approve_rollback',
      });
      setCanaryStatus('ROLLED_BACK');
      setActionBanner({
        appearance: 'warning',
        title: 'Rollback & Incident Closure Executed',
        body: 'Canary reverted to 0%, service freeze locked, Sev-1 JSM incident & Confluence postmortem queued.',
      });
      await loadData();
    } catch (err) {
      setActionBanner({
        appearance: 'error',
        title: 'Rollback Failed',
        body: err?.message || String(err),
      });
    } finally {
      setBusyAction('');
    }
  };

  const handleSubmitWaiver = async () => {
    try {
      setBusyAction('waiver');
      await invoke('recordLeadWaiver', { issueKey, reason: waiverReason });
      setWaiverModalOpen(false);
      setWaiverReason('');
      await loadData();
    } catch (err) {
      setActionBanner({ appearance: 'error', title: 'Waiver Error', body: err?.message || String(err) });
    } finally {
      setBusyAction('');
    }
  };

  const handleSubmitFixEvidence = async () => {
    try {
      setBusyAction('fix');
      await invoke('submitHotfixEvidence', {
        issueKey,
        serviceId: data?.assessment?.serviceId || 'checkout-api',
        commitSha,
        prUrl,
        testSummary,
      });
      setFixModalOpen(false);
      setActionBanner({
        appearance: 'success',
        title: 'Hotfix Evidence Verified',
        body: `Commit ${commitSha} recorded in Control Ledger. Service freeze lifted & workflow gate unlocked.`,
      });
      await loadData();
    } catch (err) {
      setActionBanner({ appearance: 'error', title: 'Fix Evidence Error', body: err?.message || String(err) });
    } finally {
      setBusyAction('');
    }
  };

  const handleOpenRovo = async () => {
    try {
      const enabled = await rovo.isEnabled();
      if (!enabled) {
        setActionBanner({
          appearance: 'information',
          title: 'Rovo Chat Not Enabled',
          body: 'Enable Rovo on this site to launch PulseGate Copilot directly from Jira.',
        });
        return;
      }
      await rovo.open({
        type: 'forge',
        agentName: 'PulseGate Copilot',
        agentKey: 'pulsegate-copilot',
        prompt: `Audit blast radius and latest canary status for ${issueKey} (${data?.assessment?.serviceId || 'checkout-api'}).`,
      });
    } catch (err) {
      setActionBanner({ appearance: 'information', title: 'Rovo Launch Note', body: err?.message || String(err) });
    }
  };

  if (loading && !data) {
    return (
      <Box padding="space.200">
        <Inline space="space.100" alignBlock="center">
          <Spinner size="medium" />
          <Text>Loading PulseGate Release Control Plane...</Text>
        </Inline>
      </Box>
    );
  }

  if (error) {
    return (
      <SectionMessage appearance="error" title="PulseGate Error">
        <Text>{error}</Text>
      </SectionMessage>
    );
  }

  const assessment = data?.assessment;
  const graphProof = assessment?.graphProof;
  const latestTick = liveTicks[liveTicks.length - 1] || assessment?.canaryRun?.lastTick || null;

  const latencyChartData = liveTicks.flatMap((t) => [
    { step: `T${t.step}`, series: 'Baseline p95 (ms)', ms: t.baselineP95Ms },
    { step: `T${t.step}`, series: 'Canary p95 (ms)', ms: t.canaryP95Ms },
  ]);

  const serviceRows = (assessment?.impactedServices || []).map((svc) => ({
    key: svc.serviceId,
    cells: [
      { key: 'svc', content: <Text weight="semibold">{svc.serviceId}</Text> },
      { key: 'tier', content: <Lozenge>{svc.tier || 'tier-1'}</Lozenge> },
      {
        key: 'freeze',
        content: (
          <Lozenge appearance={svc.frozen ? 'removed' : 'success'}>
            {svc.frozen ? 'FROZEN' : 'CLEAR'}
          </Lozenge>
        ),
      },
      { key: 'owner', content: <Text>{svc.ownerTeam || 'Platform SRE'}</Text> },
    ],
  }));

  return (
    <Stack space="space.200">
      <Inline spread="space-between" alignBlock="center">
        <Inline space="space.100" alignBlock="center">
          <Heading size="small">PulseGate Control Plane</Heading>
          <Lozenge appearance={DECISION_APPEARANCE[assessment?.decision] || 'default'}>
            {assessment?.decision || 'PASS'}
          </Lozenge>
          <Badge appearance={assessment?.riskScore >= 65 ? 'important' : 'primary'}>
            {assessment?.riskScore ?? 0}
          </Badge>
          <Lozenge appearance={graphProof?.mode === 'LIVE_TWG' ? 'success' : 'inprogress'}>
            {graphProof?.mode === 'LIVE_TWG' ? 'Teamwork Graph: Live' : 'Graph: REST Fallback'}
          </Lozenge>
        </Inline>
        <Inline space="space.100">
          <Button appearance="subtle" onClick={handleOpenRovo}>
            Triage with Rovo
          </Button>
          <Button appearance="subtle" onClick={loadData}>
            Refresh
          </Button>
        </Inline>
      </Inline>

      {actionBanner && (
        <SectionMessage appearance={actionBanner.appearance} title={actionBanner.title}>
          <Text>{actionBanner.body}</Text>
        </SectionMessage>
      )}

      {assessment?.blockers?.length > 0 && (
        <SectionMessage appearance="error" title="Pre-Ship Safety Gate Blocked">
          <Stack space="space.050">
            {assessment.blockers.map((b, idx) => (
              <Text key={idx}>• {b}</Text>
            ))}
          </Stack>
        </SectionMessage>
      )}

      {assessment?.waiver && (
        <SectionMessage appearance="warning" title="Lead Waiver Active">
          <Text>Override reason: {assessment.waiver.reason}</Text>
        </SectionMessage>
      )}

      {assessment?.fixEvidence && (
        <SectionMessage appearance="success" title="Hotfix Evidence Verified (MCP / Control Ledger)">
          <Text>
            Commit {assessment.fixEvidence.commitSha} — {assessment.fixEvidence.testSummary}
          </Text>
        </SectionMessage>
      )}

      <Tabs id="pulsegate-issue-tabs">
        <TabList>
          <Tab>Blast Radius & Gate</Tab>
          <Tab>Live Canary Judge</Tab>
          <Tab>Graph Proof</Tab>
        </TabList>

        <TabPanel>
          <Stack space="space.150">
            <Inline space="space.200" shouldWrap>
              <Box padding="space.150" backgroundColor="elevation.surface.sunken">
                <Stack space="space.050">
                  <Text size="small" color="color.text.subtle">Target Service</Text>
                  <Text weight="bold">{assessment?.serviceId}</Text>
                </Stack>
              </Box>
              <Box padding="space.150" backgroundColor="elevation.surface.sunken">
                <Stack space="space.050">
                  <Text size="small" color="color.text.subtle">Workflow Gate</Text>
                  <Lozenge appearance={assessment?.canTransitionToProd ? 'success' : 'removed'}>
                    {assessment?.canTransitionToProd ? 'READY FOR PROD' : 'BLOCKED'}
                  </Lozenge>
                </Stack>
              </Box>
              <Box padding="space.150" backgroundColor="elevation.surface.sunken">
                <Stack space="space.050">
                  <Text size="small" color="color.text.subtle">Governing ADR</Text>
                  <Text weight="semibold">
                    {assessment?.governingAdr
                      ? `p95 ≤ ${assessment.governingAdr.maxP95Ms}ms · 5xx ≤ ${assessment.governingAdr.maxErrorRatePct}%`
                      : 'No ADR Registered'}
                  </Text>
                </Stack>
              </Box>
            </Inline>

            <DynamicTable
              caption="Impacted Dependency Graph"
              head={{
                cells: [
                  { key: 'svc', content: 'Service' },
                  { key: 'tier', content: 'Tier' },
                  { key: 'freeze', content: 'Gate Lock' },
                  { key: 'owner', content: 'Owner Team' },
                ],
              }}
              rows={serviceRows}
            />

            <Inline space="space.100" shouldWrap>
              <Button appearance="primary" onClick={() => setFixModalOpen(true)}>
                Submit Hotfix Evidence
              </Button>
              <Button appearance="warning" onClick={() => setWaiverModalOpen(true)}>
                Record Lead Waiver
              </Button>
            </Inline>
          </Stack>
        </TabPanel>

        <TabPanel>
          <Stack space="space.150">
            <Inline space="space.100" shouldWrap alignBlock="center">
              <LoadingButton
                appearance="danger"
                isLoading={busyAction === 'DEGRADED_CHECKOUT_SPIKE'}
                onClick={() => handleStartSimulation('DEGRADED_CHECKOUT_SPIKE')}
              >
                Start Degraded Canary Simulation
              </LoadingButton>
              <LoadingButton
                appearance="primary"
                isLoading={busyAction === 'HEALTHY_ROLLOUT'}
                onClick={() => handleStartSimulation('HEALTHY_ROLLOUT')}
              >
                Start Healthy Rollout
              </LoadingButton>
              {canaryStatus && (
                <Lozenge
                  appearance={
                    canaryStatus === 'AWAITING_APPROVAL' || canaryStatus === 'ROLLED_BACK'
                      ? 'removed'
                      : canaryStatus === 'PROMOTED'
                      ? 'success'
                      : 'inprogress'
                  }
                >
                  {canaryStatus}
                </Lozenge>
              )}
            </Inline>

            {latestTick && (
              <Box padding="space.150" backgroundColor="elevation.surface.sunken">
                <Stack space="space.100">
                  <Inline spread="space-between">
                    <Text weight="bold">
                      Step {latestTick.step}/{latestTick.totalSteps} · Traffic Split: {latestTick.trafficPct}%
                    </Text>
                    <Text size="small">
                      Welch t = {latestTick.welchTStat} · p = {latestTick.pValue}
                    </Text>
                  </Inline>
                  <ProgressBar
                    value={Math.min(1, latestTick.trafficPct / 100)}
                    appearance={latestTick.verdict === 'DEGRADED_HALTED' ? 'default' : 'success'}
                    ariaLabel="Canary traffic progression"
                  />
                  <Inline space="space.200" shouldWrap>
                    <Text>Baseline p95: {latestTick.baselineP95Ms}ms</Text>
                    <Text weight="bold" color={latestTick.canaryP95Ms > 350 ? 'color.text.danger' : 'color.text.success'}>
                      Canary p95: {latestTick.canaryP95Ms}ms
                    </Text>
                    <Text weight="bold" color={latestTick.canaryErrorRatePct > 1 ? 'color.text.danger' : 'color.text.success'}>
                      5xx Rate: {latestTick.canaryErrorRatePct}%
                    </Text>
                  </Inline>
                  {latestTick.rootCauseSummary && (
                    <SectionMessage appearance="error" title={`Suspect Commit ${latestTick.suspectCommit || '8a4f2c'}`}>
                      <Text>{latestTick.rootCauseSummary}</Text>
                    </SectionMessage>
                  )}
                </Stack>
              </Box>
            )}

            {canaryStatus === 'AWAITING_APPROVAL' && (
              <SectionMessage appearance="warning" title="Human-in-the-Loop Approval Required (A2A INPUT_REQUIRED)">
                <Stack space="space.100">
                  <Text>
                    Canary halted prior to 50% promotion. Approve rollback to revert traffic to 0%, lock service freeze, open a Sev-1 JSM incident, and draft a Confluence Postmortem.
                  </Text>
                  <LoadingButton
                    appearance="danger"
                    isLoading={busyAction === 'rollback'}
                    onClick={handleApproveRollback}
                  >
                    Approve Rollback & Freeze Service
                  </LoadingButton>
                </Stack>
              </SectionMessage>
            )}

            {latencyChartData.length > 0 && (
              <LineChart
                title="Live Canary vs. Baseline Latency (p95 ms)"
                subtitle="Streamed via Forge Remote -> WebTrigger -> Forge Realtime"
                height={260}
                data={latencyChartData}
                xAccessor="step"
                yAccessor="ms"
                colorAccessor="series"
              />
            )}
          </Stack>
        </TabPanel>

        <TabPanel>
          <Stack space="space.150">
            <Inline spread="space-between" alignBlock="center">
              <Text weight="semibold">
                Operation: {graphProof?.operationName} · Latency: {graphProof?.latencyMs}ms · Nodes: {graphProof?.nodeCount}
              </Text>
              <Button appearance="subtle" onClick={() => setShowGraphProof(!showGraphProof)}>
                {showGraphProof ? 'Hide Raw GraphQL' : 'Show Raw GraphQL'}
              </Button>
            </Inline>

            {graphProof?.errorDiagnostics && (
              <SectionMessage appearance="information" title="Graph Diagnostic Note">
                <Text>{graphProof.errorDiagnostics}</Text>
              </SectionMessage>
            )}

            {graphProof?.nodes?.length > 0 && (
              <TagGroup>
                {graphProof.nodes.slice(0, 12).map((n, idx) => (
                  <Tag key={idx} text={`${n.type}: ${n.label}`} />
                ))}
              </TagGroup>
            )}

            {showGraphProof && graphProof?.query && (
              <CodeBlock language="graphql" text={graphProof.query} showLineNumbers />
            )}
          </Stack>
        </TabPanel>
      </Tabs>

      <ModalTransition>
        {waiverModalOpen && (
          <Modal onClose={() => setWaiverModalOpen(false)}>
            <ModalHeader>
              <ModalTitle appearance="warning">Record Lead Safety Gate Override</ModalTitle>
            </ModalHeader>
            <ModalBody>
              <Stack space="space.100">
                <Label labelFor="waiver-reason">Justification (logged to immutable audit ledger)</Label>
                <TextArea
                  id="waiver-reason"
                  value={waiverReason}
                  onChange={(e) => setWaiverReason(e.target.value)}
                  placeholder="e.g., Downstream Sev-2 incident isolated to sandbox payment rail; emergency hotfix verified."
                />
              </Stack>
            </ModalBody>
            <ModalFooter>
              <Button appearance="subtle" onClick={() => setWaiverModalOpen(false)}>Cancel</Button>
              <LoadingButton appearance="warning" isLoading={busyAction === 'waiver'} onClick={handleSubmitWaiver}>
                Record Override Waiver
              </LoadingButton>
            </ModalFooter>
          </Modal>
        )}
      </ModalTransition>

      <ModalTransition>
        {fixModalOpen && (
          <Modal onClose={() => setFixModalOpen(false)}>
            <ModalHeader>
              <ModalTitle>Attach Verified Hotfix Evidence</ModalTitle>
            </ModalHeader>
            <ModalBody>
              <Stack space="space.100">
                <Label labelFor="fix-sha">Commit SHA</Label>
                <Textfield id="fix-sha" value={commitSha} onChange={(e) => setCommitSha(e.target.value)} />
                <Label labelFor="fix-pr">Pull Request URL</Label>
                <Textfield id="fix-pr" value={prUrl} onChange={(e) => setPrUrl(e.target.value)} />
                <Label labelFor="fix-tests">Test Verification Summary</Label>
                <TextArea id="fix-tests" value={testSummary} onChange={(e) => setTestSummary(e.target.value)} />
              </Stack>
            </ModalBody>
            <ModalFooter>
              <Button appearance="subtle" onClick={() => setFixModalOpen(false)}>Cancel</Button>
              <LoadingButton appearance="primary" isLoading={busyAction === 'fix'} onClick={handleSubmitFixEvidence}>
                Verify & Lift Freeze
              </LoadingButton>
            </ModalFooter>
          </Modal>
        )}
      </ModalTransition>
    </Stack>
  );
};

ForgeReconciler.render(
  <React.StrictMode>
    <IssuePanelApp />
  </React.StrictMode>
);
