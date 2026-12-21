# PulseGate Architecture

PulseGate is an **Autonomous Change-to-Incident Control Plane** built on Atlassian Forge, Forge Remote (A2A v1.0), Forge Realtime, Teamwork Graph, and Atlassian MCP (`rovo:mcp`).

## End-to-End 4-Stage Closed Loop

```mermaid
flowchart LR
    A["1. Confluence /adr-policy + Jira Release Ticket"] -->|requestTeamworkGraph + KVS| B["Blast-Radius Gate (0-100 Score)"]
    B -->|jira:workflowValidator| C{"Invariants Pass?"}
    C -->|Blocked| D["Lead Waiver or Hotfix Evidence"]
    C -->|Assigned to @PulseGate-SRE| E["2. Forge Remote A2A v1.0 Canary Judge"]
    E -->|Welch t-test ticks every 1.5s| F["WebTrigger -> Forge Realtime"]
    F -->|Live Updates| G["Jira Panel + JSM War Room"]
    E -->|p < 0.01 Spike -> INPUT_REQUIRED| H["3. Human Rollback Approval"]
    H -->|Approve Rollback| I["0% Traffic + Freeze + JSM Sev-1 + Postmortem + Runbook Drift"]
    I -->|rovo:mcp + pulse-gate-skill.md| J["4. External IDE Hotfix Closure"]
    J -->|submit-fix-evidence| B
```

## Security & Platform Guardrails

1. **Forge Invocation Token (FIT) Verification:** `remote-agent/app/auth.py` verifies incoming RS256 FITs against Atlassian's public JWKS (`https://forge.cdn.prod.atlassian-dev.net/.well-known/jwks.json`) and enforces `aud` matching `FORGE_APP_ID`.
2. **A2A Callback Token Separation:** Outgoing `POST` callbacks to `taskPushNotificationConfig.url` strictly use `x-forge-oauth-user` or `x-forge-oauth-system` extracted at `SendMessage` time—never the incoming FIT.
3. **Multi-Tenant Isolation:** Remote state is keyed by `(cloudId, taskId)` and `(cloudId, contextId)`. Forge Realtime global channels use scoped `['subscribe']` tokens for frontends and `['publish']` tokens for backend ingress.
4. **Teamwork Graph Operation Naming:** Every curated GraphQL query uses `query pulsegate_<operation>(...)`, checks `!errors?.length && data`, uses exponential backoff on 429/5xx, and degrades cleanly to Jira/Confluence REST + ingested service topology.
