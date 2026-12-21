"""Outbound bridge to Forge Web Trigger (Realtime + KVS) and A2A Push Notification callbacks."""

from __future__ import annotations

import hashlib
import hmac
import json
import logging
import os
from typing import Any, Dict, Optional

import httpx

from .models import TaskState, TelemetryTick, utc_now_iso
from .store import TaskRecord, store

logger = logging.getLogger("pulsegate.bridge")


def _sign_webhook_body(body_bytes: bytes, secret: str) -> str:
    digest = hmac.new(secret.encode("utf-8"), body_bytes, hashlib.sha256).hexdigest()
    return f"sha256={digest}"


async def post_to_forge_webtrigger(
    cloud_id: str,
    event_type: str,
    payload: Dict[str, Any],
    explicit_webtrigger_url: Optional[str] = None,
) -> Dict[str, Any]:
    """Sends a signed telemetry or remediation event to the tenant's Forge Web Trigger."""
    url = explicit_webtrigger_url or store.get_tenant_webtrigger(cloud_id)
    if not url:
        logger.debug("No webtrigger URL registered for cloud_id=%s; skipping push", cloud_id)
        return {"delivered": False, "reason": "no_webtrigger_registered"}

    secret = os.getenv("PULSEGATE_WEBHOOK_SECRET", "pulsegate-dev-secret")
    envelope = {
        "eventType": event_type,
        "cloudId": cloud_id,
        "timestamp": utc_now_iso(),
        "payload": payload,
    }
    body_bytes = json.dumps(envelope).encode("utf-8")
    headers = {
        "Content-Type": "application/json",
        "X-PulseGate-Signature": _sign_webhook_body(body_bytes, secret),
        "X-PulseGate-Token": secret,
    }

    try:
        async with httpx.AsyncClient(timeout=8.0) as client:
            resp = await client.post(url, content=body_bytes, headers=headers)
            return {
                "delivered": 200 <= resp.status_code < 300,
                "statusCode": resp.status_code,
                "body": resp.text[:400],
            }
    except Exception as exc:
        logger.warning("Failed posting to Forge webtrigger %s: %s", url, exc)
        return {"delivered": False, "reason": str(exc)}


async def publish_canary_tick(
    tick: TelemetryTick, explicit_webtrigger_url: Optional[str] = None
) -> Dict[str, Any]:
    return await post_to_forge_webtrigger(
        cloud_id=tick.cloudId,
        event_type="CANARY_TICK",
        payload=tick.model_dump(),
        explicit_webtrigger_url=explicit_webtrigger_url,
    )


async def trigger_forge_remediation(
    cloud_id: str,
    issue_key: str,
    service_id: str,
    run_id: str,
    actor_account_id: Optional[str],
    tick: Optional[TelemetryTick],
    explicit_webtrigger_url: Optional[str] = None,
) -> Dict[str, Any]:
    payload = {
        "issueKey": issue_key,
        "serviceId": service_id,
        "runId": run_id,
        "actorAccountId": actor_account_id,
        "reason": (
            tick.rootCauseSummary
            if tick and tick.rootCauseSummary
            else "Canary SLA breach confirmed by Incident Commander"
        ),
        "suspectCommit": tick.suspectCommit if tick else "8a4f2c",
        "canaryP95Ms": tick.canaryP95Ms if tick else 890.0,
        "baselineP95Ms": tick.baselineP95Ms if tick else 142.0,
        "canaryErrorRatePct": tick.canaryErrorRatePct if tick else 4.8,
        "pValue": tick.pValue if tick else 0.0001,
    }
    return await post_to_forge_webtrigger(
        cloud_id=cloud_id,
        event_type="EXECUTE_REMEDIATION",
        payload=payload,
        explicit_webtrigger_url=explicit_webtrigger_url,
    )


async def send_a2a_push_callback(record: TaskRecord, state: TaskState) -> Dict[str, Any]:
    """Sends A2A v1.0 StreamResponse statusUpdate to Jira pushNotificationConfig.url.

    CRITICAL: Uses ONLY `record.callback_token` (extracted from `x-forge-oauth-user` or
    `x-forge-oauth-system`), never the incoming FIT. Never falls back across token types.
    """
    if not record.push_callback_url:
        return {"sent": False, "reason": "no_callback_url"}
    if not record.callback_token:
        return {"sent": False, "reason": "no_callback_oauth_token"}

    body = {
        "statusUpdate": {
            "taskId": record.task.id,
            "contextId": record.task.contextId,
            "status": {
                "state": state.value,
                "timestamp": utc_now_iso(),
            },
        }
    }
    headers = {
        "Authorization": f"Bearer {record.callback_token}",
        "Content-Type": "application/json",
    }

    try:
        async with httpx.AsyncClient(timeout=10.0) as client:
            resp = await client.post(record.push_callback_url, json=body, headers=headers)
            if resp.status_code in (429, 502, 503):
                retry_after = int(resp.headers.get("Retry-After", "5") or "5")
                await __import__("asyncio").sleep(min(retry_after, 10))
                resp = await client.post(record.push_callback_url, json=body, headers=headers)
            return {
                "sent": resp.status_code in (200, 202),
                "statusCode": resp.status_code,
                "tokenType": record.callback_token_type,
            }
    except Exception as exc:
        logger.warning("A2A push callback failed for task %s: %s", record.task.id, exc)
        return {"sent": False, "reason": str(exc)}
