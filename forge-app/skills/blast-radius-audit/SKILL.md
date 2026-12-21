---
name: blast-radius-audit
description: Audit pre-ship release risk, Teamwork Graph dependencies, active service freezes, JSM incidents, and Confluence ADR policies for any Jira release ticket before production promotion.
allowed-tools: get-blast-radius get-governing-adrs toggle-service-freeze
---

# PulseGate Blast-Radius Audit Playbook

Follow this deterministic procedure whenever an engineer asks to audit release readiness, evaluate blast radius, or inspect pre-ship safety gates for a Jira issue or service.

## Step 1: Retrieve Blast Radius & Graph Dependencies
1. Call `get-blast-radius` with the target `issueKey` (or fall back to the active Jira issue context).
2. Inspect the returned `riskScore` (0–100), `decision` (`PASS`, `WARN`, or `BLOCK`), `impactedServices`, `activeIncidents`, `activeFreezes`, and `graphProof`.
3. Note whether Teamwork Graph returned live cross-product edges or used the REST fallback, and surface the exact node count and operation name.

## Step 2: Check Governing Confluence ADRs
1. Call `get-governing-adrs` for the primary service (e.g., `checkout-api`) to load architectural invariants such as `maxErrorRatePct`, `maxP95Ms`, `requireDualWriteMigration`, and `freezeOnDownstreamIncident`.
2. Compare the ticket's change scope against every ADR invariant.

## Step 3: Formulate Deterministic Recommendation
- Reference the scoring thresholds in `references/risk-scoring-rubric.md`.
- If `decision` is `BLOCK`, explicitly list every blocking invariant (active Sev-1/Sev-2 JSM incident, locked service freeze, or missing hotfix verification evidence) and warn that `jira:workflowValidator` will block transitioning to `Ready for Prod`.
- Only call `toggle-service-freeze` if the user explicitly requests freezing or unfreezing a service and provides a clear reason.
- Always conclude with clear next actions: either start a canary simulation, freeze the service, or open a hotfix via the PulseGate MCP endpoint.
