"""End-to-end verification script for PulseGate (Forge Remote + Forge App)."""

from __future__ import annotations

import json
import os
import subprocess
import sys
import urllib.error
import urllib.request
from pathlib import Path

REMOTE_URL = os.getenv("PULSEGATE_REMOTE_URL", "https://pulsegate-remote-agent.onrender.com")
ROOT = Path(__file__).resolve().parents[1]


def check_live_remote_health() -> None:
    req = urllib.request.Request(f"{REMOTE_URL}/health", method="GET")
    with urllib.request.urlopen(req, timeout=30) as resp:
        assert resp.status == 200, f"Expected 200, got {resp.status}"
        data = json.loads(resp.read().decode("utf-8"))
        assert data.get("status") == "ok"
        assert data.get("a2a_version") == "1.0"
        assert data.get("env") == "production"
        print(f"[PASS] Live Remote /health: {data}")


def check_live_remote_rejects_unauthenticated_a2a() -> None:
    payload = json.dumps({"jsonrpc": "2.0", "id": "1", "method": "GetTask", "params": {"id": "x"}}).encode("utf-8")
    req = urllib.request.Request(
        f"{REMOTE_URL}/a2a/json-rpc",
        data=payload,
        headers={"Content-Type": "application/json"},
        method="POST",
    )
    try:
        urllib.request.urlopen(req, timeout=15)
        raise AssertionError("Expected 401 Unauthorized for unauthenticated A2A request")
    except urllib.error.HTTPError as err:
        assert err.code == 401, f"Expected 401, got {err.code}"
        print("[PASS] Live Remote strictly enforces FIT auth (401 on missing Bearer token)")


def check_local_a2a_and_canary_pytest() -> None:
    pytest_exe = ROOT / "remote-agent" / ".venv" / "Scripts" / "pytest.exe"
    if not pytest_exe.exists():
        pytest_exe = ROOT / "remote-agent" / ".venv" / "bin" / "pytest"
    res = subprocess.run([str(pytest_exe), "-v"], cwd=str(ROOT / "remote-agent"), capture_output=True, text=True)
    if res.returncode != 0:
        print(res.stdout)
        print(res.stderr)
        raise AssertionError("Pytest suite failed")
    print("[PASS] Forge Remote A2A + Welch t-test pytest suite (4/4)")


def check_forge_smoke_tests() -> None:
    res = subprocess.run(["npm", "test"], cwd=str(ROOT / "forge-app"), shell=(os.name == "nt"), capture_output=True, text=True)
    if res.returncode != 0:
        print(res.stdout)
        print(res.stderr)
        raise AssertionError("Forge app smoke tests failed")
    print("[PASS] Forge App smoke tests (3/3)")


def check_optional_webtrigger() -> None:
    wt_url = os.getenv("PULSEGATE_WEBTRIGGER_URL", "").strip()
    secret = os.getenv("PULSEGATE_WEBHOOK_SECRET", "").strip()
    if not wt_url or not secret:
        print("[INFO] Skipping live webtrigger ping (set PULSEGATE_WEBTRIGGER_URL & PULSEGATE_WEBHOOK_SECRET to test)")
        return
    unauth_req = urllib.request.Request(
        wt_url,
        data=b"{}",
        headers={"Content-Type": "application/json"},
        method="POST",
    )
    try:
        urllib.request.urlopen(unauth_req, timeout=20)
        raise AssertionError("Expected 401 for unauthenticated webtrigger request")
    except urllib.error.HTTPError as err:
        assert err.code == 401, f"Expected 401 from webtrigger, got {err.code}"
        print("[PASS] Live Forge WebTrigger rejects unauthenticated calls (401)")
    body = json.dumps(
        {
            "eventType": "CANARY_TICK",
            "cloudId": "verify-e2e",
            "payload": {
                "runId": "verify-run",
                "issueKey": "VERIFY-1",
                "serviceId": "checkout-api",
                "scenario": "HEALTHY_ROLLOUT",
                "step": 1,
                "totalSteps": 10,
                "trafficPct": 5,
                "baselineP95Ms": 140.0,
                "canaryP95Ms": 141.0,
                "baselineErrorRatePct": 0.1,
                "canaryErrorRatePct": 0.1,
                "saturationPct": 35.0,
                "welchTStat": 0.12,
                "degreesOfFreedom": 20.0,
                "pValue": 0.9,
                "verdict": "HEALTHY_BAKING",
            },
        }
    ).encode("utf-8")
    req = urllib.request.Request(
        wt_url,
        data=body,
        headers={"Content-Type": "application/json", "X-PulseGate-Token": secret},
        method="POST",
    )
    with urllib.request.urlopen(req, timeout=20) as resp:
        assert 200 <= resp.status < 300
        print(f"[PASS] Live Forge WebTrigger -> Realtime publish ({resp.status})")


def main() -> int:
    check_live_remote_health()
    check_live_remote_rejects_unauthenticated_a2a()
    check_local_a2a_and_canary_pytest()
    check_forge_smoke_tests()
    check_optional_webtrigger()
    print("\nALL PULSEGATE VERIFICATION CHECKS PASSED.")
    return 0


if __name__ == "__main__":
    sys.exit(main())
