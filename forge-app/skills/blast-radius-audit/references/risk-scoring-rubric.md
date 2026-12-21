# PulseGate Blast-Radius Risk Scoring Rubric

PulseGate computes a deterministic score from **0 to 100** using the following weighted signals:

| Signal | Points | Condition |
| --- | --- | --- |
| Active Sev-1 / Sev-2 Incident | +45 | Any open Sev-1 or Sev-2 JSM incident on the target or downstream service |
| Active Service Freeze Lock | +35 | Service is currently frozen in the PulseGate Control Ledger |
| Unverified Canary Regression | +30 | Latest canary run halted (`AWAITING_APPROVAL` / `ROLLED_BACK`) without verified hotfix evidence |
| Downstream Fan-Out | +5 per service (max +20) | Number of dependent services in the topology graph |
| Missing Governing ADR | +10 | No `/adr-policy` macro registered for the target service |
| Graph Edge Density | +2 per edge (max +10) | Linked Jira/Confluence/Deployment dependencies discovered via Teamwork Graph |

## Gate Decisions
- **0 – 34 (`PASS`):** Safe for canary rollout; `jira:workflowValidator` allows transition.
- **35 – 64 (`WARN`):** Elevated blast radius; canary monitoring mandatory with tightened rollback thresholds.
- **65 – 100 (`BLOCK`):** Hard invariant failure; `jira:workflowValidator` blocks transition unless a lead records a reason-coded override waiver or submits verified hotfix evidence.
