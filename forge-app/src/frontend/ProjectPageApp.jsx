import React, { useCallback, useEffect, useState } from 'react';
import ForgeReconciler, {
  Box,
  Button,
  CodeBlock,
  DynamicTable,
  Heading,
  Inline,
  Label,
  LoadingButton,
  Lozenge,
  SectionMessage,
  Spinner,
  Stack,
  Tab,
  TabList,
  TabPanel,
  Tabs,
  Text,
  TextArea,
  Toggle,
  useProductContext,
} from '@forge/react';
import { invoke } from '@forge/bridge';

const SAMPLE_TOPOLOGY = JSON.stringify(
  {
    nodes: [
      {
        serviceId: 'fraud-scoring-ml',
        name: 'Fraud Scoring ML',
        tier: 'tier-2',
        ownerTeam: 'Risk AI',
        downstream: ['payments-ledger'],
      },
    ],
    edges: [
      {
        relation: 'CALLS_GRPC',
        target: 'payments-ledger',
        targetType: 'ExternalService',
      },
    ],
  },
  null,
  2
);

const ProjectPageApp = () => {
  const context = useProductContext();
  const [data, setData] = useState(null);
  const [loading, setLoading] = useState(true);
  const [seeding, setSeeding] = useState(false);
  const [includeIncident, setIncludeIncident] = useState(false);
  const [seedResult, setSeedResult] = useState(null);
  const [topologyJson, setTopologyJson] = useState(SAMPLE_TOPOLOGY);
  const [ingesting, setIngesting] = useState(false);
  const [statusMsg, setStatusMsg] = useState(null);

  const loadCenter = useCallback(async () => {
    try {
      setLoading(true);
      const res = await invoke('getProjectControlCenter');
      setData(res);
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    loadCenter();
    invoke('warmRemote').catch(() => {});
  }, [loadCenter]);

  const handleSeedDemo = async () => {
    try {
      setSeeding(true);
      const res = await invoke('runDemoSeeder', {
        includeActiveIncident: includeIncident,
        projectKey: context?.extension?.project?.key || null,
      });
      setSeedResult(res);
      setStatusMsg({
        appearance: 'success',
        title: 'One-Click Demo Environment Ready',
        body: `Seeded ${res.services.length} services, ADR ${res.adrPageId}, Runbook ${res.runbookPageId}${
          res.releaseIssueKey ? `, and Release ${res.releaseIssueKey}` : ''
        }.`,
      });
      await loadCenter();
    } catch (err) {
      setStatusMsg({ appearance: 'error', title: 'Seeder Error', body: err?.message || String(err) });
    } finally {
      setSeeding(false);
    }
  };

  const handleIngestTopology = async () => {
    try {
      setIngesting(true);
      const saved = await invoke('ingestExternalTopology', { topologyJson });
      setStatusMsg({
        appearance: 'success',
        title: 'External Topology Ingested',
        body: `Stored ${saved.nodes?.length || 0} service nodes and ${saved.edges?.length || 0} dependency edges.`,
      });
      await loadCenter();
    } catch (err) {
      setStatusMsg({ appearance: 'error', title: 'Invalid Topology JSON', body: err?.message || String(err) });
    } finally {
      setIngesting(false);
    }
  };

  if (loading && !data) {
    return (
      <Box padding="space.300">
        <Inline space="space.100" alignBlock="center">
          <Spinner size="medium" />
          <Text>Loading PulseGate Project Control Plane...</Text>
        </Inline>
      </Box>
    );
  }

  const appAri = data?.appUuid || context?.extension?.app?.id || context?.appId || '1997a7d0-f841-4dae-9cc6-2940a6828e7a';
  const appUuid = appAri.includes('/') ? appAri.split('/').pop() : appAri;
  const mcpUrl = `https://mcp.atlassian.com/forge/${appUuid}`;

  const serviceRows = (data?.services || []).map((s) => ({
    key: s.serviceId,
    cells: [
      { key: 'id', content: <Text weight="bold">{s.serviceId}</Text> },
      { key: 'tier', content: <Lozenge>{s.tier || 'tier-1'}</Lozenge> },
      { key: 'down', content: <Text>{(s.downstream || []).join(', ') || 'None'}</Text> },
      {
        key: 'frozen',
        content: (
          <Lozenge appearance={s.frozen ? 'removed' : 'success'}>
            {s.frozen ? 'FROZEN' : 'CLEAR'}
          </Lozenge>
        ),
      },
    ],
  }));

  const auditRows = (data?.auditEntries || []).map((a) => ({
    key: a.id,
    cells: [
      { key: 'ts', content: <Text size="small">{a.timestamp}</Text> },
      { key: 'act', content: <Lozenge>{a.action}</Lozenge> },
      { key: 'det', content: <Text>{a.details}</Text> },
    ],
  }));

  return (
    <Stack space="space.250">
      <Inline spread="space-between" alignBlock="center">
        <Stack space="space.050">
          <Heading size="large">PulseGate Autonomous Control Plane</Heading>
          <Text color="color.text.subtle">
            Pre-Ship Blast-Radius Gating · A2A v1.0 Canary Judge · Forge Realtime War Room · Atlassian MCP Closure
          </Text>
        </Stack>
        <Button appearance="subtle" onClick={loadCenter}>Refresh</Button>
      </Inline>

      {statusMsg && (
        <SectionMessage appearance={statusMsg.appearance} title={statusMsg.title}>
          <Text>{statusMsg.body}</Text>
        </SectionMessage>
      )}

      <Box padding="space.200" backgroundColor="elevation.surface.sunken">
        <Stack space="space.100">
          <Heading size="small">One-Click Demo Seeder (Judge Quickstart &lt; 60s)</Heading>
          <Text>
            Seeds 3 microservices (checkout-api, payments-ledger, order-gateway), a governing Confluence ADR & Runbook page, and a Jira Release ticket so you can test every gate immediately without external credentials.
          </Text>
          <Inline space="space.200" alignBlock="center" shouldWrap>
            <Toggle
              id="seed-inc-toggle"
              label="Also seed active Sev-2 downstream incident (triggers BLOCK gate)"
              isChecked={includeIncident}
              onChange={() => setIncludeIncident((v) => !v)}
            />
            <Text>Include active Sev-2 downstream incident (tests BLOCK gate)</Text>
            <LoadingButton appearance="primary" isLoading={seeding} onClick={handleSeedDemo}>
              Seed PulseGate Demo Environment
            </LoadingButton>
          </Inline>
          {seedResult?.releaseIssueKey && (
            <Text weight="semibold">
              Active Demo Release Ticket: {seedResult.releaseIssueKey} (open this issue to view PulseGate Release Control).
            </Text>
          )}
        </Stack>
      </Box>

      <Tabs id="pulsegate-project-tabs">
        <TabList>
          <Tab>Service Topology</Tab>
          <Tab>IDE MCP & Skill.md Setup</Tab>
          <Tab>External Topology Ingestion</Tab>
          <Tab>Audit Ledger</Tab>
        </TabList>

        <TabPanel>
          <DynamicTable
            emptyView={<Text>No services seeded yet. Click "Seed PulseGate Demo Environment" above.</Text>}
            head={{
              cells: [
                { key: 'id', content: 'Service ID' },
                { key: 'tier', content: 'Tier' },
                { key: 'down', content: 'Downstream Dependencies' },
                { key: 'frozen', content: 'Gate Status' },
              ],
            }}
            rows={serviceRows}
          />
        </TabPanel>

        <TabPanel>
          <Stack space="space.150">
            <SectionMessage appearance="information" title="Connect Claude Code, Cursor, or Codex to PulseGate MCP">
              <Text>
                Site Admins: enable PulseGate tools under Atlassian Administration → Apps → Sites → Connected apps, then add this endpoint to your coding agent:
              </Text>
            </SectionMessage>
            <CodeBlock language="text" text={mcpUrl} />
            <Heading size="small">Claude Code CLI</Heading>
            <CodeBlock
              language="bash"
              text={`claude mcp add --transport http pulsegate ${mcpUrl}`}
            />
            <Heading size="small">Cursor / VS Code mcp.json</Heading>
            <CodeBlock
              language="json"
              text={JSON.stringify({ mcpServers: { pulsegate: { url: mcpUrl } } }, null, 2)}
            />
            <Text size="small">
              Pair with open-source pulse-gate-skill.md from the PulseGate repository so your IDE agent automatically calls get-blast-radius, get-canary-regression, get-governing-adrs, and submit-fix-evidence.
            </Text>
          </Stack>
        </TabPanel>

        <TabPanel>
          <Stack space="space.150">
            <Text>
              Push custom service topology nodes & edges (e.g., from Terraform, Backstage, or CI pipelines) into the PulseGate graph alongside Teamwork Graph queries.
            </Text>
            <Label labelFor="topo-json">Topology JSON Payload</Label>
            <TextArea
              id="topo-json"
              minimumRows={8}
              isMonospaced
              value={topologyJson}
              onChange={(e) => setTopologyJson(e.target.value)}
            />
            <LoadingButton appearance="primary" isLoading={ingesting} onClick={handleIngestTopology}>
              Ingest Topology into Graph
            </LoadingButton>
          </Stack>
        </TabPanel>

        <TabPanel>
          <DynamicTable
            emptyView={<Text>No audit entries yet.</Text>}
            head={{
              cells: [
                { key: 'ts', content: 'Timestamp' },
                { key: 'act', content: 'Action' },
                { key: 'det', content: 'Details' },
              ],
            }}
            rows={auditRows}
          />
        </TabPanel>
      </Tabs>
    </Stack>
  );
};

ForgeReconciler.render(
  <React.StrictMode>
    <ProjectPageApp />
  </React.StrictMode>
);
