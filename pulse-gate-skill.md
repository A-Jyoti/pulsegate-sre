# PulseGate SRE Skill for External Coding Agents (Claude Code / Cursor / Codex)

Use this skill whenever the developer asks you to investigate a failed canary rollout, check release blast radius, verify ADR compliance, or ship a hotfix linked to an Atlassian Jira Release ticket governed by **PulseGate**.

## Prerequisites
Connect your AI coding client to PulseGate's Atlassian Forge MCP server:

- **Remote MCP Server URL:** `https://mcp.atlassian.com/forge/1997a7d0-f841-4dae-9cc6-2940a6828e7a`
- **Auth:** Atlassian OAuth 2.1 (prompted automatically on first connection)
- **Site Admin Requirement:** Ensure PulseGate's `PulseGate SRE MCP` tools are enabled in **Atlassian Administration → Apps → Sites → Connected apps**.

### Claude Code CLI Setup
```bash
claude mcp add --transport http pulsegate https://mcp.atlassian.com/forge/1997a7d0-f841-4dae-9cc6-2940a6828e7a
```

### Cursor / Windsurf / VS Code (`mcp.json`) Setup
```json
{
  "mcpServers": {
    "pulsegate": {
      "url": "https://mcp.atlassian.com/forge/1997a7d0-f841-4dae-9cc6-2940a6828e7a"
    }
  }
}
```

## Available Deterministic MCP Tools
1. **`get-blast-radius`** (`issueKey`, optional `serviceId`)
   - Returns blast-radius score (0–100), Teamwork Graph dependencies, active JSM incidents, and service freeze locks.
2. **`get-canary-regression`** (`issueKey` or `serviceId`)
   - Returns exact failing endpoint, baseline vs. canary p95 latency and 5xx rates, Welch's t-test `pValue`, and suspect commit hash (e.g. `8a4f2c`).
3. **`get-governing-adrs`** (`serviceId`)
   - Returns structured Confluence `/adr-policy` constraints (`maxP95Ms`, `maxErrorRatePct`, `requireDualWriteMigration`, `freezeOnDownstreamIncident`).
4. **`submit-fix-evidence`** (`issueKey`, `serviceId`, `commitSha`, `prUrl`, `testSummary`)
   - Records verified hotfix evidence in PulseGate's Control Ledger, lifts the service freeze, posts a verification comment to Jira, and unlocks `jira:workflowValidator`.
5. **`toggle-service-freeze`** (`serviceId`, `frozen`, `reason`)
   - Deterministically locks or unlocks releases for a microservice.

## Standard Closed-Loop Remediation Workflow
1. **Inspect Context First:** Call `get-blast-radius` and `get-canary-regression` for the target Jira key (e.g., `PG-12`) before editing any code.
2. **Load Architectural Invariants:** Call `get-governing-adrs` for the impacted `serviceId` so your hotfix satisfies all Confluence ADR rules (e.g., connection pool bounds, dual-write requirements).
3. **Implement & Test Locally:** Fix the root cause in the repository and run the full unit/integration test suite. Capture the exact passing test command and result summary.
4. **Close the Loop in Atlassian:** Call `submit-fix-evidence` with the `issueKey`, `serviceId`, `commitSha`, `prUrl`, and `testSummary`. Confirm that the freeze is lifted and the Jira release gate is now `PASS`.
5. **Never Hallucinate Evidence:** Only call `submit-fix-evidence` after tests genuinely pass.
