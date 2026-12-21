# PulseGate Codegeist 2026 — 4:15 Live Demo Script

**Total Runtime:** ~4 minutes 15 seconds (under the 5-minute Codegeist limit).

## 0:00 – 0:35 | Hook & One-Click Demo Setup
- Show **Jira Project Page → PulseGate Control Plane**.
- Explain the pain: blind merges during downstream incidents, unmonitored 30-minute canaries, tab-switching in war rooms, and IDE coding agents blind to prod telemetry.
- Click **"Seed PulseGate Demo Environment"** (demonstrates zero-credential judge onboarding in <10 seconds).

## 0:35 – 1:25 | Stage 1: Pre-Ship Blast-Radius Gate & Teamwork Graph Proof
- Open the seeded **Confluence ADR page** showing the `/adr-policy` macro (`checkout-api`, max p95 `350ms`, max 5xx `1.0%`).
- Open the seeded **Jira Release Ticket** → expand **PulseGate Release Control** (`jira:issuePanel`).
- Highlight the **Blast Radius Score**, **Impacted Dependency Graph**, and click **"Show Raw GraphQL"** in the **Graph Proof** tab to prove live `pulsegate_workItemBlastContext` Teamwork Graph integration (with transparent diagnostic & REST fallback).
- Demonstrate **deterministic `jira:workflowValidator`** blocking transition when a Sev-2 downstream incident or service freeze is active.

## 1:25 – 2:35 | Stage 2: Autonomous Canary Judge (Forge Remote A2A v1.0 + Forge Realtime)
- Open the **Live Canary Judge** tab (or assign the Jira ticket to **`@PulseGate-SRE`** via `rovo:agentConnector`).
- Click **"Start Degraded Canary Simulation"**.
- Watch the **LineChart** and traffic progress bar (`5% → 10% → 25%`) update live in real time without refreshing the page via **Forge Realtime**!
- At Step 4, Welch's t-test detects `p95` spiking from `140ms → 890ms+` and `5xx` hitting `4.8%` (`p < 0.001`), pinpointing commit `8a4f2c` (PgBouncer pool exhaustion) and transitioning A2A state to **`TASK_STATE_INPUT_REQUIRED`**.

## 2:35 – 3:25 | Stage 3: Human-in-the-Loop Rollback & Multiplayer JSM War Room
- Switch to **JSM → Queues → PulseGate SRE War Room** (`jiraServiceManagement:queuePage`) side-by-side (or in tab) showing the live Forge Realtime alert.
- Click **"Approve Rollback & Freeze Service"**.
- Show deterministic execution: canary reverted to `0%`, `checkout-api` marked **FROZEN**, linked **Sev-1 Incident** created, **Confluence Postmortem** generated, and the Runbook page flagged with **`confluence:contentBylineItem` "Runbook Drift Detected"**.

## 3:25 – 4:15 | Stage 4: Closed-Loop IDE Hotfix (Atlassian MCP + Rovo Skills)
- Open **PulseGate Control Plane → IDE MCP & Skill.md Setup** tab, copying `https://mcp.atlassian.com/forge/<APP_UUID>`.
- In Claude Code / Cursor (loaded with `pulse-gate-skill.md`), run: *"Investigate and fix the canary regression on our release ticket."*
- Show the IDE agent invoking `get-blast-radius`, `get-canary-regression`, `get-governing-adrs`, and `submit-fix-evidence`.
- Return to Jira: refresh **PulseGate Release Control** — freeze is lifted, hotfix evidence badge is green, and the workflow gate transitions cleanly to **Ready for Prod**!
- Also open **Rovo Chat ("Triage with Rovo")** to show **PulseGate Copilot** backed by `rovo:skill` (`blast-radius-audit` & `canary-postmortem-sync`).
