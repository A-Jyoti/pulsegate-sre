"""A2A v1.0 JSON-RPC Protocol Handler for @PulseGate-SRE (rovo:agentConnector)."""

from __future__ import annotations

import asyncio
import logging
import re
import uuid
from typing import Any, Dict, Optional

from .auth import ForgeAuthContext
from .canary_engine import run_canary_evaluation_loop
from .models import (
    A2AArtifact,
    A2AMessage,
    A2ATask,
    CanaryScenario,
    JsonRpcError,
    JsonRpcRequest,
    JsonRpcResponse,
    SendMessageParams,
    TaskIdParams,
    TaskState,
    TaskStatus,
    TelemetryTick,
    utc_now_iso,
)
from .realtime_bridge import (
    publish_canary_tick,
    send_a2a_push_callback,
    trigger_forge_remediation,
)
from .store import SimulationRun, TaskRecord, store

logger = logging.getLogger("pulsegate.a2a")

_APPROVAL_RE = re.compile(r"\b(approve|rollback|confirm|freeze|yes|proceed)\b", re.IGNORECASE)
_DISMISS_RE = re.compile(r"\b(reject|cancel|ignore|dismiss|continue|false positive)\b", re.IGNORECASE)
_HEALTHY_RE = re.compile(r"\b(healthy|clean|pass|green)\b", re.IGNORECASE)


def _agent_message(text: str, task_id: str, context_id: str) -> A2AMessage:
    return A2AMessage(
        role="ROLE_AGENT",
        parts=[{"text": text}],
        messageId=str(uuid.uuid4()),
        taskId=task_id,
        contextId=context_id,
    )


def _extract_invocation_context(params: SendMessageParams) -> Dict[str, Any]:
    text_parts: list[str] = []
    data_payload: Dict[str, Any] = {}
    for part in params.message.parts:
        if isinstance(part, dict):
            if "text" in part and part["text"]:
                text_parts.append(str(part["text"]))
            if "data" in part and isinstance(part["data"], dict):
                data_payload.update(part["data"])

    issue_obj = data_payload.get("issue") or {}
    issue_fields = issue_obj.get("fields") or {}
    issue_key = issue_fields.get("key")
    if not issue_key:
        m = re.search(r"\b([A-Z][A-Z0-9]+-\d+)\b", " ".join(text_parts))
        issue_key = m.group(1) if m else "PG-1"

    combined_text = " ".join(text_parts)
    service_id = "checkout-api"
    for svc in ("checkout-api", "payments-ledger", "order-gateway"):
        if svc in combined_text.lower():
            service_id = svc
            break

    scenario = (
        CanaryScenario.HEALTHY_ROLLOUT
        if _HEALTHY_RE.search(combined_text)
        else CanaryScenario.DEGRADED_CHECKOUT_SPIKE
    )
    return {
        "text": combined_text,
        "data": data_payload,
        "issue_key": issue_key,
        "summary": issue_fields.get("summary") or f"Release {issue_key}",
        "service_id": service_id,
        "scenario": scenario,
        "user_account_id": data_payload.get("userAccountId"),
    }


async def _drive_a2a_canary(record: TaskRecord) -> None:
    run = store.get_run(record.cloud_id, record.run_id or "")
    if not run:
        return

    async def on_tick(tick: TelemetryTick) -> None:
        await publish_canary_tick(tick)

    async def on_degraded(tick: TelemetryTick) -> None:
        prompt_text = (
            f"### Canary Degradation Halted — {record.issue_key} (`{record.service_id}`)\n\n"
            f"- **Traffic Split:** {tick.trafficPct}% (halted prior to 50% promotion)\n"
            f"- **Canary p95 Latency:** `{tick.canaryP95Ms}ms` (baseline `{tick.baselineP95Ms}ms`)\n"
            f"- **Canary 5xx Error Rate:** `{tick.canaryErrorRatePct}%` (baseline `{tick.baselineErrorRatePct}%`)\n"
            f"- **Welch's t-test:** `t = {tick.welchTStat}`, `p = {tick.pValue}` (statistically significant regression)\n"
            f"- **Suspect Commit:** `{tick.suspectCommit}` — {tick.rootCauseSummary}\n\n"
            "**Proposed Autonomous Remediation Plan:**\n"
            "1. Roll back canary traffic to **0%**\n"
            f"2. Activate deterministic service freeze on **`{record.service_id}`**\n"
            "3. Open linked **Sev-1 JSM Incident** in the War Room\n"
            "4. Generate evidence-linked **Confluence Postmortem** & flag stale runbooks\n\n"
            "Reply **\"Approve rollback\"** to execute, or **\"Dismiss\"** to override."
        )
        record.task.status = TaskStatus(
            state=TaskState.INPUT_REQUIRED,
            message=_agent_message(prompt_text, record.task.id, record.task.contextId),
            timestamp=utc_now_iso(),
        )
        record.task.artifacts.append(
            A2AArtifact(
                artifactId=str(uuid.uuid4()),
                name="canary-regression-telemetry",
                description="Statistical canary regression evidence",
                parts=[{"data": tick.model_dump()}],
            )
        )
        store.save_task(record)
        await send_a2a_push_callback(record, TaskState.INPUT_REQUIRED)

    async def on_healthy_complete(tick: TelemetryTick) -> None:
        done_text = (
            f"### Canary Promoted to 100% — {record.issue_key} (`{record.service_id}`)\n\n"
            f"All {tick.totalSteps} progressive bake windows passed.\n"
            f"- **Canary p95:** `{tick.canaryP95Ms}ms` (baseline `{tick.baselineP95Ms}ms`)\n"
            f"- **5xx Error Rate:** `{tick.canaryErrorRatePct}%`\n"
            f"- **Welch's t-test:** `p = {tick.pValue}` (no statistically significant regression)."
        )
        record.task.status = TaskStatus(
            state=TaskState.COMPLETED,
            message=_agent_message(done_text, record.task.id, record.task.contextId),
            timestamp=utc_now_iso(),
        )
        store.save_task(record)
        await send_a2a_push_callback(record, TaskState.COMPLETED)

    await run_canary_evaluation_loop(
        run=run,
        total_steps=10,
        interval_seconds=1.5,
        on_tick=on_tick,
        on_degraded=on_degraded,
        on_healthy_complete=on_healthy_complete,
        is_cancelled=lambda: (
            (latest := store.get_task(record.cloud_id, record.task.id)) is not None
            and latest.task.status.state == TaskState.CANCELED
        ),
    )


async def _handle_followup_message(
    record: TaskRecord, user_text: str, auth: ForgeAuthContext
) -> JsonRpcResponse:
    run = store.get_run(record.cloud_id, record.run_id or "")
    last_tick = run.ticks[-1] if run and run.ticks else None

    if _APPROVAL_RE.search(user_text):
        remediation_res = await trigger_forge_remediation(
            cloud_id=record.cloud_id,
            issue_key=record.issue_key,
            service_id=record.service_id,
            run_id=record.run_id or record.task.id,
            actor_account_id=auth.principal_account_id or record.user_account_id,
            tick=last_tick,
        )
        if run:
            run.status = "ROLLED_BACK"
            store.save_run(run)

        completed_text = (
            f"### Rollback & Incident Closure Executed — {record.issue_key}\n\n"
            f"- Canary traffic reverted to **0%** on `{record.service_id}`\n"
            f"- Service freeze **LOCKED** in PulseGate Control Ledger\n"
            "- Linked Sev-1 JSM Incident + Confluence Postmortem queued/created\n"
            "- External IDE coding agents can now query `get-canary-regression` via Atlassian MCP to ship the hotfix.\n"
            f"- Forge Bridge Delivery: `{remediation_res}`"
        )
        record.task.status = TaskStatus(
            state=TaskState.COMPLETED,
            message=_agent_message(completed_text, record.task.id, record.task.contextId),
            timestamp=utc_now_iso(),
        )
        store.save_task(record)
        await send_a2a_push_callback(record, TaskState.COMPLETED)
        return JsonRpcResponse(result={"task": record.task.model_dump()})

    if _DISMISS_RE.search(user_text):
        if run:
            run.status = "OVERRIDDEN"
            store.save_run(run)
        record.task.status = TaskStatus(
            state=TaskState.COMPLETED,
            message=_agent_message(
                f"Rollback dismissed by Incident Commander for {record.issue_key}. Canary alert marked as acknowledged.",
                record.task.id,
                record.task.contextId,
            ),
            timestamp=utc_now_iso(),
        )
        store.save_task(record)
        await send_a2a_push_callback(record, TaskState.COMPLETED)
        return JsonRpcResponse(result={"task": record.task.model_dump()})

    # Clarify while staying in INPUT_REQUIRED
    clarify_msg = _agent_message(
        f"Awaiting your decision for `{record.service_id}` on {record.issue_key}. "
        'Reply **"Approve rollback"** to roll back canary & freeze the service, or **"Dismiss"** to acknowledge.',
        record.task.id,
        record.task.contextId,
    )
    record.task.status = TaskStatus(
        state=TaskState.INPUT_REQUIRED,
        message=clarify_msg,
        timestamp=utc_now_iso(),
    )
    store.save_task(record)
    return JsonRpcResponse(result={"task": record.task.model_dump()})


async def handle_a2a_jsonrpc(
    req: JsonRpcRequest, auth: ForgeAuthContext
) -> JsonRpcResponse:
    method = req.method.strip()

    if method in ("SendMessage", "message/send"):
        try:
            params = SendMessageParams.model_validate(req.params)
        except Exception as exc:
            return JsonRpcResponse(
                id=req.id,
                error=JsonRpcError(code=-32602, message=f"Invalid SendMessage params: {exc}"),
            )

        incoming_ctx = params.message.contextId
        if incoming_ctx:
            existing = store.get_active_task_for_context(auth.cloud_id, incoming_ctx)
            if existing and existing.task.status.state == TaskState.INPUT_REQUIRED:
                user_text = " ".join(
                    str(p.get("text", ""))
                    for p in params.message.parts
                    if isinstance(p, dict)
                )
                resp = await _handle_followup_message(existing, user_text, auth)
                resp.id = req.id
                return resp

        context_id = incoming_ctx or str(uuid.uuid4())
        task_id = str(uuid.uuid4())
        run_id = f"run-{task_id[:8]}"
        extracted = _extract_invocation_context(params)
        cb_url = (
            params.configuration.taskPushNotificationConfig.url
            if params.configuration and params.configuration.taskPushNotificationConfig
            else None
        )

        initial_msg = _agent_message(
            (
                f"PulseGate SRE initialized autonomous canary evaluation (`{extracted['scenario'].value}`) "
                f"for **{extracted['issue_key']}** (`{extracted['service_id']}`). "
                "Streaming Welch's t-test telemetry to the Jira Release Control Panel & War Room."
            ),
            task_id=task_id,
            context_id=context_id,
        )
        task = A2ATask(
            id=task_id,
            contextId=context_id,
            status=TaskStatus(state=TaskState.WORKING, message=initial_msg),
        )
        run = SimulationRun(
            run_id=run_id,
            cloud_id=auth.cloud_id,
            issue_key=extracted["issue_key"],
            service_id=extracted["service_id"],
            scenario=extracted["scenario"],
            status="QUEUED",
            linked_task_id=task_id,
        )
        store.save_run(run)

        record = TaskRecord(
            cloud_id=auth.cloud_id,
            task=task,
            issue_key=extracted["issue_key"],
            service_id=extracted["service_id"],
            scenario=extracted["scenario"],
            push_callback_url=cb_url,
            callback_token=auth.callback_token,
            callback_token_type=auth.callback_token_type,
            user_account_id=extracted["user_account_id"] or auth.principal_account_id,
            run_id=run_id,
        )
        store.save_task(record)

        asyncio.create_task(_drive_a2a_canary(record))
        return JsonRpcResponse(id=req.id, result={"task": task.model_dump()})

    if method in ("GetTask", "tasks/get"):
        try:
            params = TaskIdParams.model_validate(req.params)
        except Exception as exc:
            return JsonRpcResponse(
                id=req.id,
                error=JsonRpcError(code=-32602, message=f"Invalid GetTask params: {exc}"),
            )
        record = store.get_task(auth.cloud_id, params.id)
        if not record:
            return JsonRpcResponse(
                id=req.id,
                error=JsonRpcError(code=-32001, message=f"Task {params.id} not found"),
            )
        return JsonRpcResponse(id=req.id, result=record.task.model_dump())

    if method in ("CancelTask", "tasks/cancel"):
        try:
            params = TaskIdParams.model_validate(req.params)
        except Exception as exc:
            return JsonRpcResponse(
                id=req.id,
                error=JsonRpcError(code=-32602, message=f"Invalid CancelTask params: {exc}"),
            )
        record = store.get_task(auth.cloud_id, params.id)
        if not record:
            return JsonRpcResponse(
                id=req.id,
                error=JsonRpcError(code=-32001, message=f"Task {params.id} not found"),
            )
        record.task.status = TaskStatus(
            state=TaskState.CANCELED,
            message=_agent_message(
                f"PulseGate SRE canceled canary evaluation for {record.issue_key}.",
                record.task.id,
                record.task.contextId,
            ),
            timestamp=utc_now_iso(),
        )
        store.save_task(record)
        return JsonRpcResponse(id=req.id, result=record.task.model_dump())

    return JsonRpcResponse(
        id=req.id,
        error=JsonRpcError(code=-32601, message=f"Method not found: {method}"),
    )
