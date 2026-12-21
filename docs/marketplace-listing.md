# PulseGate — Atlassian Marketplace Listing & Legal Docs

## App Listing Metadata
- **App Name:** PulseGate — Autonomous Change-to-Incident Control Plane
- **Tagline:** Pre-ship blast-radius gating, statistical A2A canary judging, live Forge Realtime war rooms, and closed-loop IDE MCP hotfixes.
- **Categories:** DevOps, Continuous Delivery, Incident Management, AI & Rovo Agents
- **Pricing:** Free (Open-Source Codegeist 2026 Release)

## Short Description (Marketplace Card)
Unite Jira release gates, Confluence ADRs, Teamwork Graph dependencies, autonomous A2A canary rollouts, Forge Realtime JSM war rooms, and external IDE MCP hotfix closure in one closed-loop Atlassian control plane.

## Key Value Propositions
1. **Pre-Ship Blast-Radius Gating:** Deterministic 0–100 risk score powered by Teamwork Graph curated queries (`jiraWorkItemHierarchy`, `jiraWorkItemDevelopmentArtifacts`, `jiraWorkItemLinkedExternalDeployments`, `atlassianUserInTeams`), Confluence `/adr-policy` macros, and enforced via `jira:workflowValidator`.
2. **Autonomous Canary Judging (A2A v1.0 + Forge Remote):** Assign release tickets to `@PulseGate-SRE` for statistical Welch's t-test canary evaluation that halts regressions and requests human approval via `TASK_STATE_INPUT_REQUIRED`.
3. **Live Multiplayer War Room (Forge Realtime):** Zero-reload latency/5xx charts, service freeze toggles, automated Sev-1 incident creation, Confluence Postmortems, and runbook drift detection.
4. **Closed-Loop IDE Remediation (`rovo:mcp` + `pulse-gate-skill.md`):** Connect Claude Code, Cursor, or Codex to `https://mcp.atlassian.com/forge/<APP_UUID>` to inspect regressions and submit verified hotfix evidence that unlocks Jira gates.

## Privacy Policy & Data Handling
- PulseGate stores service topology, ADR policy thresholds, canary run metrics, freeze locks, and audit ledger entries in tenant-isolated Atlassian Forge KVS (`storage:app`) and tenant-keyed Forge Remote state (`(cloudId, taskId)`).
- No customer credentials or source code are stored on Forge Remote. Incoming requests are authenticated via Atlassian Forge Invocation Tokens (FIT) verified against Atlassian's public JWKS.
- Forge Realtime tokens are strictly scoped to the tenant's `cloudId` with `subscribe`-only permissions for frontend UI views.

## Support & Terms of Use
- **Support Contact:** PulseGate Engineering (`arka.jyoti.dey2005@gmail.com`)
- **Documentation & Issue Tracker:** Included `README.md` and `pulse-gate-skill.md`
- **License:** MIT License (Codegeist 2026)
