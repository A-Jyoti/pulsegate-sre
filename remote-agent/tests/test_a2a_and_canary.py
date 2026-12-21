"""Pytest suite verifying A2A v1.0 lifecycle, callback auth separation, and Welch canary judge."""

from __future__ import annotations

import asyncio
import os
import sys
from pathlib import Path
from unittest.mock import AsyncMock, patch

import pytest
from fastapi.testclient import TestClient

os.environ["ENV"] = "test"
os.environ["DEV_BYPASS_AUTH"] = "true"
os.environ["PULSEGATE_DB_PATH"] = ":memory:"

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))

from app.canary_engine import evaluate_tick, welch_t_test  # noqa: E402
from app.main import app  # noqa: E402
from app.models import CanaryScenario  # noqa: E402
from app.store import SimulationRun, store  # noqa: E402


def test_welch_t_test_distinguishes_spike_vs_healthy():
    healthy_base = [120, 125, 130, 128, 135, 140, 122, 131]
    healthy_canary = [119, 126, 129, 130, 136, 139, 124, 133]
    _, _, p_healthy = welch_t_test(healthy_base, healthy_canary)
    assert p_healthy > 0.5

    degraded_canary = [610, 640, 690, 720, 780, 810, 850, 890]
    t_stat, _, p_degraded = welch_t_test(healthy_base, degraded_canary)
    assert t_stat > 10.0
    assert p_degraded < 1e-5


def test_canary_scenarios_produce_expected_verdicts():
    run_degraded = SimulationRun(
        run_id="r-deg",
        cloud_id="cloud-1",
        issue_key="PG-12",
        service_id="checkout-api",
        scenario=CanaryScenario.DEGRADED_CHECKOUT_SPIKE,
        status="RUNNING",
    )
    tick1 = evaluate_tick(run_degraded, 1, 10)
    assert tick1.verdict == "HEALTHY_BAKING"
    tick4 = evaluate_tick(run_degraded, 4, 10)
    assert tick4.verdict == "DEGRADED_HALTED"
    assert tick4.suspectCommit == "8a4f2c"
    assert tick4.canaryP95Ms > 500.0

    run_healthy = SimulationRun(
        run_id="r-ok",
        cloud_id="cloud-1",
        issue_key="PG-13",
        service_id="checkout-api",
        scenario=CanaryScenario.HEALTHY_ROLLOUT,
        status="RUNNING",
    )
    tick10 = evaluate_tick(run_healthy, 10, 10)
    assert tick10.verdict == "PROMOTED_100"


@pytest.mark.asyncio
async def test_a2a_send_message_input_required_and_approval_callback_uses_oauth_header():
    callback_calls = []

    class MockAsyncClient:
        def __init__(self, *args, **kwargs):
            pass

        async def __aenter__(self):
            return self

        async def __aexit__(self, *args):
            return False

        async def post(self, url, json=None, content=None, headers=None):
            callback_calls.append({"url": url, "json": json, "headers": headers})

            class Resp:
                status_code = 202
                text = '{"accepted": true}'
                headers = {}

            return Resp()

    with patch("app.realtime_bridge.httpx.AsyncClient", MockAsyncClient), patch(
        "app.canary_engine.asyncio.sleep", new=AsyncMock()
    ):
        client = TestClient(app)
        headers = {
            "Authorization": "Bearer dev-fit-token",
            "x-dev-cloud-id": "cloud-a2a-test",
            "x-forge-oauth-user": "user-oauth-secret-token",
            "x-forge-oauth-system": "system-oauth-secret-token",
        }
        send_payload = {
            "jsonrpc": "2.0",
            "id": "req-1",
            "method": "SendMessage",
            "params": {
                "message": {
                    "role": "ROLE_USER",
                    "messageId": "msg-1",
                    "parts": [
                        {"text": "Assigned to PG-12 checkout-api canary rollout."},
                        {
                            "data": {
                                "userAccountId": "acc-1",
                                "invocationType": "ISSUE_ASSIGNMENT",
                                "issue": {
                                    "id": "10012",
                                    "fields": {
                                        "key": "PG-12",
                                        "summary": "Release v2.14.0 checkout-api",
                                    },
                                },
                            }
                        },
                    ],
                },
                "configuration": {
                    "returnImmediately": True,
                    "taskPushNotificationConfig": {
                        "id": "push-1",
                        "url": "https://api.atlassian.com/a2a/callback/123",
                        "authentication": {"scheme": "ForgeToken"},
                    },
                },
            },
        }
        res = client.post("/a2a/json-rpc", json=send_payload, headers=headers)
        assert res.status_code == 200
        body = res.json()
        task = body["result"]["task"]
        task_id = task["id"]
        context_id = task["contextId"]
        assert task["status"]["state"] == "TASK_STATE_WORKING"

        # Let background loop reach step 4 -> INPUT_REQUIRED
        await asyncio.sleep(0.05)

        get_res = client.post(
            "/a2a/json-rpc",
            json={"jsonrpc": "2.0", "id": "req-2", "method": "GetTask", "params": {"id": task_id}},
            headers=headers,
        )
        assert get_res.status_code == 200
        assert get_res.json()["result"]["status"]["state"] == "TASK_STATE_INPUT_REQUIRED"

        # Verify callback NEVER sent the incoming FIT, and sent x-forge-oauth-user!
        a2a_callbacks = [c for c in callback_calls if "a2a/callback" in c["url"]]
        assert len(a2a_callbacks) >= 1
        cb_headers = a2a_callbacks[0]["headers"]
        assert cb_headers["Authorization"] == "Bearer user-oauth-secret-token"
        assert "dev-fit-token" not in cb_headers["Authorization"]

        # Follow-up user approval transitions task to COMPLETED
        approve_payload = {
            "jsonrpc": "2.0",
            "id": "req-3",
            "method": "SendMessage",
            "params": {
                "message": {
                    "role": "ROLE_USER",
                    "messageId": "msg-2",
                    "contextId": context_id,
                    "parts": [{"text": "Approve rollback"}],
                }
            },
        }
        app_res = client.post("/a2a/json-rpc", json=approve_payload, headers=headers)
        assert app_res.status_code == 200
        assert app_res.json()["result"]["task"]["status"]["state"] == "TASK_STATE_COMPLETED"


def test_tenant_isolation_blocks_cross_tenant_task_access():
    client = TestClient(app)
    res = client.post(
        "/a2a/json-rpc",
        json={"jsonrpc": "2.0", "id": "req-x", "method": "GetTask", "params": {"id": "nonexistent"}},
        headers={"Authorization": "Bearer dev-fit-token", "x-dev-cloud-id": "cloud-other"},
    )
    assert res.status_code == 200
    assert res.json()["error"]["code"] == -32001
