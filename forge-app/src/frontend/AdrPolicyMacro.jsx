import React, { useEffect, useState } from 'react';
import ForgeReconciler, {
  Box,
  Button,
  CheckboxGroup,
  Heading,
  Inline,
  Label,
  Lozenge,
  Select,
  Stack,
  Text,
  Textfield,
  useConfig,
} from '@forge/react';
import { invoke } from '@forge/bridge';

const DEFAULT_CONFIG = {
  serviceId: 'checkout-api',
  maxErrorRatePct: '1.0',
  maxP95Ms: '350',
  policyFlags: ['requireDualWriteMigration', 'freezeOnDownstreamIncident'],
};

const AdrPolicyMacro = () => {
  const rawConfig = useConfig();
  const cfg = rawConfig || DEFAULT_CONFIG;
  const serviceId =
    typeof cfg.serviceId === 'object' ? cfg.serviceId?.value : cfg.serviceId || 'checkout-api';
  const maxErrorRatePct = Number(cfg.maxErrorRatePct || 1.0);
  const maxP95Ms = Number(cfg.maxP95Ms || 350);
  const flags = Array.isArray(cfg.policyFlags) ? cfg.policyFlags : DEFAULT_CONFIG.policyFlags;
  const requireDualWrite = flags.includes('requireDualWriteMigration');
  const freezeOnDownstream = flags.includes('freezeOnDownstreamIncident');

  const [synced, setSynced] = useState(false);
  const [serviceState, setServiceState] = useState(null);

  useEffect(() => {
    invoke('saveAdrPolicyMacro', {
      serviceId,
      maxErrorRatePct,
      maxP95Ms,
      requireDualWriteMigration: requireDualWrite,
      freezeOnDownstreamIncident: freezeOnDownstream,
    })
      .then(() => invoke('getAdrPolicyData', { serviceId }))
      .then((res) => {
        setServiceState(res?.service || null);
        setSynced(true);
      })
      .catch(() => {});
  }, [serviceId, maxErrorRatePct, maxP95Ms, requireDualWrite, freezeOnDownstream]);

  return (
    <Box padding="space.200" backgroundColor="elevation.surface.sunken">
      <Stack space="space.100">
        <Inline spread="space-between" alignBlock="center">
          <Inline space="space.100" alignBlock="center">
            <Heading size="small">PulseGate ADR Policy — {serviceId}</Heading>
            <Lozenge appearance={synced ? 'success' : 'inprogress'}>
              {synced ? 'ENFORCED IN CONTROL LEDGER' : 'SYNCING'}
            </Lozenge>
          </Inline>
          {serviceState && (
            <Lozenge appearance={serviceState.frozen ? 'removed' : 'success'}>
              {serviceState.frozen ? 'SERVICE FROZEN' : 'RELEASE CLEAR'}
            </Lozenge>
          )}
        </Inline>
        <Inline space="space.200" shouldWrap>
          <Text>Max 5xx Error Rate: {maxErrorRatePct}%</Text>
          <Text>Max p95 Latency: {maxP95Ms}ms</Text>
          <Text>Dual-Write Migration: {requireDualWrite ? 'Required' : 'Optional'}</Text>
          <Text>Freeze on Downstream Sev-1/2: {freezeOnDownstream ? 'Enabled' : 'Disabled'}</Text>
        </Inline>
      </Stack>
    </Box>
  );
};

const Config = () => (
  <>
    <Label labelFor="serviceId">Target Microservice</Label>
    <Select
      name="serviceId"
      defaultValue={{ label: 'checkout-api', value: 'checkout-api' }}
      options={[
        { label: 'checkout-api', value: 'checkout-api' },
        { label: 'payments-ledger', value: 'payments-ledger' },
        { label: 'order-gateway', value: 'order-gateway' },
      ]}
    />
    <Label labelFor="maxErrorRatePct">Max Canary 5xx Error Rate (%)</Label>
    <Textfield name="maxErrorRatePct" defaultValue="1.0" />
    <Label labelFor="maxP95Ms">Max Canary p95 Latency (ms)</Label>
    <Textfield name="maxP95Ms" defaultValue="350" />
    <Label labelFor="policyFlags">Hard Deployment Invariants</Label>
    <CheckboxGroup
      name="policyFlags"
      defaultValue={['requireDualWriteMigration', 'freezeOnDownstreamIncident']}
      options={[
        { label: 'Require Dual-Write DB Migration', value: 'requireDualWriteMigration' },
        { label: 'Freeze on Downstream Sev-1/2 Incident', value: 'freezeOnDownstreamIncident' },
      ]}
    />
  </>
);

ForgeReconciler.render(
  <React.StrictMode>
    <AdrPolicyMacro />
  </React.StrictMode>
);

ForgeReconciler.addConfig(<Config />);
