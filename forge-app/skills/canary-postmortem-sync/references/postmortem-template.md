# PulseGate Blameless Canary Postmortem Template

## Summary
- **Release Ticket:** `<issueKey>`
- **Service:** `<serviceId>`
- **Suspect Commit:** `<suspectCommit>`
- **Detection Method:** Autonomous Welch's t-test Canary Judge (`p < 0.01`)

## Quantitative Impact
- **Canary Traffic Split at Halt:** `<trafficPct>%`
- **Latency (p95):** Baseline `<baselineP95Ms>ms` -> Canary `<canaryP95Ms>ms`
- **5xx Error Rate:** Baseline `<baselineErrorRatePct>%` -> Canary `<canaryErrorRatePct>%`
- **Statistical Confidence:** `t = <welchTStat>`, `p = <pValue>`

## Remediation & Prevention
1. Canary traffic reverted to `0%` and service freeze activated.
2. Linked JSM incident opened and runbook flagged for drift reconciliation.
3. Hotfix verified via Atlassian MCP `submit-fix-evidence` before lifting freeze.
