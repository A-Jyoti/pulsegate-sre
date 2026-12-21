---
name: canary-postmortem-sync
description: Inspect failed canary telemetry, extract root-cause regressions, sync postmortem evidence, and validate hotfix closure in PulseGate after a canary rollback or production incident.
allowed-tools: get-canary-regression get-governing-adrs submit-fix-evidence
---

# PulseGate Canary Regression & Postmortem Sync Playbook

Use this skill when investigating a halted or rolled-back canary deployment, drafting a blameless postmortem, or verifying that a hotfix resolves an active freeze.

## Step 1: Retrieve Canary Regression Telemetry
1. Call `get-canary-regression` for the affected `issueKey` or `serviceId`.
2. Capture:
   - `baselineP95Ms` vs. `canaryP95Ms`
   - `baselineErrorRatePct` vs. `canaryErrorRatePct`
   - Welch's t-test `welchTStat` and `pValue`
   - `suspectCommit` and `rootCauseSummary`

## Step 2: Cross-Check Governing ADRs
1. Call `get-governing-adrs` for the impacted `serviceId` to confirm which SLO thresholds (`maxP95Ms`, `maxErrorRatePct`) were breached.

## Step 3: Postmortem & Hotfix Closure
- Format postmortem findings using `references/postmortem-template.md`, citing exact timestamps, p-values, and suspect commit hashes.
- If the user provides a verified hotfix commit SHA, PR URL, and passing test summary, call `submit-fix-evidence` to attach the proof to the Jira Release Control Ledger and lift the service freeze.
- Never fabricate test results or commit SHAs; ask the user if any verification artifact is missing.
