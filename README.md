# PulseGate — Autonomous Change-to-Incident Control Plane

> **Atlassian Codegeist 2026 Submission** · Main Track: **Apps for Software Teams** · Designed for all 4 Bonus Prizes: **Best Agents (Rovo / Assignable Agents)**, **Best App with Atlassian MCP**, **Best Apps with Teamwork Graph Integration**, **Best Marketplace Published App**.

PulseGate unifies **Pre-Ship Blast-Radius Gating**, **Autonomous Progressive Delivery (Canary) Judging**, **Multiplayer Incident War Rooms**, and **Closed-Loop IDE Hotfix Remediation** directly inside Jira, Confluence, Jira Service Management (JSM), and Rovo.

## The 4-Stage Closed Loop

1. **Stage 1 — Pre-Ship Blast-Radius Gate (Jira + Confluence + Teamwork Graph):**
   - Confluence `/adr-policy` macro declares enforceable microservice invariants (`maxP95Ms`, `maxErrorRatePct`, `requireDualWriteMigration`, `freezeOnDownstreamIncident`).
   - Jira `jira:issuePanel` (**PulseGate Release Control**) queries Atlassian's **Teamwork Graph API** (`pulsegate_workItemBlastContext`), computes a deterministic **0–100 Blast-Radius Score**, displays a collapsible **Graph Proof** drawer (operation name, raw GraphQL, latency, node count, and transparent REST fallback), and enforces safety invariants via **`jira:workflowValidator`**.
2. **Stage 2 — Autonomous Live Canary Judge (Forge Remote + A2A v1.0 + Forge Realtime):**
   - Assigning a release ticket to **`@PulseGate-SRE`** (`rovo:agentConnector`) or clicking **Start Canary Simulation** invokes our Python FastAPI backend over **A2A v1.0 JSON-RPC (`SendMessage`)** with `pushNotifications: true`.
   - The backend runs a deterministic **Welch's t-test** canary analyzer (`HEALTHY_ROLLOUT` and `DEGRADED_CHECKOUT_SPIKE`) and broadcasts telemetry ticks every 1.5s through a Forge Web Trigger into **Forge Realtime (`@forge/realtime`)**—updating live `LineChart` graphs and progress bars with zero page reloads.
3. **Stage 3 — Human-in-the-Loop Rollback & Multiplayer JSM War Room (`TASK_STATE_INPUT_REQUIRED`):**
   - Upon detecting statistical degradation (e.g., `checkout-api` p95 `140ms → 890ms+`, 5xx `4.8%+`, `p < 0.001`, commit `8a4f2c`), `@PulseGate-SRE` halts promotion and transitions to **`TASK_STATE_INPUT_REQUIRED`**.
   - Approving rollback reverts traffic to `0%`, locks a service freeze in Forge KVS, opens a linked **Sev-1 Incident**, generates a **Confluence Postmortem**, and flags stale runbooks via **`confluence:contentBylineItem` ("Runbook Drift Detected")**.
4. **Stage 4 — Closed-Loop IDE Hotfix (`rovo:mcp` + `pulse-gate-skill.md` + Rovo Skills):**
   - External coding agents (Claude Code, Cursor, Codex) connect to `https://mcp.atlassian.com/forge/<APP_UUID>` paired with [`pulse-gate-skill.md`](./pulse-gate-skill.md) and call deterministic tools:
     - `get-blast-radius`
     - `get-canary-regression`
     - `get-governing-adrs`
     - `submit-fix-evidence`
     - `toggle-service-freeze`
   - Native Rovo Agent **PulseGate Copilot** uses modular `rovo:skill` playbooks (`blast-radius-audit` & `canary-postmortem-sync`) for structured in-product triage.

## Repository Structure

```text
pulsegate/
├── README.md
├── pulse-gate-skill.md                 # Open-source skill for Claude Code / Cursor / Codex
├── docs/
│   ├── architecture.md                 # Architecture & security guardrails
│   ├── marketplace-listing.md          # Marketplace listing copy, privacy policy, terms
│   └── demo-script.md                  # 4:15 Codegeist live demo script
├── remote-agent/                       # Python 3.12 FastAPI A2A v1.0 & Welch t-test server
│   ├── Dockerfile
│   ├── render.yaml
│   ├── requirements.txt
│   ├── app/
│   └── tests/test_a2a_and_canary.py
└── forge-app/                          # Atlassian Forge application
    ├── manifest.yml
    ├── package.json
    ├── skills/
    │   ├── blast-radius-audit/
    │   └── canary-postmortem-sync/
    ├── static/icons/pulsegate-icon.svg
    └── src/
```

## Quickstart for Judges (< 60 Seconds)

1. Install PulseGate onto your Atlassian site via the **Shareable Install Link** (or `forge install --demo-site`).
2. Open any Jira project → click **PulseGate Control Plane** in the project navigation.
3. Click **"Seed PulseGate Demo Environment"** (optionally toggle *"Include active Sev-2 downstream incident"* to test `BLOCK` mode immediately).
4. Open the created Jira Release ticket → expand **PulseGate Release Control** to test Blast Radius + Graph Proof + Live Realtime Canary Simulation + War Room Rollback + MCP Hotfix Closure.

## Local Development & Verification

### 1. Remote Agent (`remote-agent/`)
```bash
cd remote-agent
python -m venv .venv
source .venv/bin/activate  # or .venv\Scripts\activate on Windows
pip install -r requirements.txt
pytest -v
uvicorn app.main:app --host 0.0.0.0 --port 8080
```

### 2. Forge App (`forge-app/`)
```bash
cd forge-app
npm install
forge lint
npm test
forge deploy -e production
forge install -e production --upgrade
```

## External MCP Configuration (Claude Code / Cursor)
See [`pulse-gate-skill.md`](./pulse-gate-skill.md) and the **IDE MCP & Skill.md Setup** tab inside the Jira **PulseGate Control Plane** project page.
