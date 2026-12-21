"""FastAPI entrypoint for PulseGate Forge Remote A2A v1.0 & Canary Engine."""

from __future__ import annotations

import asyncio
import logging
import os
import uuid
from typing import Any, Dict

from fastapi import Depends, FastAPI, HTTPException
from fastapi.responses import JSONResponse

from .a2a_protocol import handle_a2a_jsonrpc
from .auth import ForgeAuthContext, authenticate_forge_request
from .canary_engine import run_canary_evaluation_loop
from .models import (
    ApproveRollbackRequest,
    CanaryScenario,
    JsonRpcRequest,
    SimulateRequest,
    TelemetryTick,
    TenantRegisterRequest,
)
from .realtime_bridge import (
    post_to_forge_webtrigger,
    publish_canary_tick,
    trigger_forge_remediation,
)
from .store import SimulationRun, store

logging.basicConfig(level=os.getenv("LOG_LEVEL", "INFO"))
logger = logging.getLogger("pulsegate.main")

app = FastAPI(
    title="PulseGate Forge Remote A2A Agent",
    version="1.0.0",
    description="Autonomous Change-to-Incident Statistical Canary Judge & A2A v1.0 Server",
)


@app.get("/health")
async def health() -> Dict[str, Any]:
    return {
        "status": "ok",
        "service": "pulsegate-remote-agent",
        "a2a_version": "1.0",
        "env": os.getenv("ENV", "development"),
    }


@app.post("/a2a/json-rpc")
async def a2a_json_rpc(
    rpc_req: JsonRpcRequest,
    auth: ForgeAuthContext = Depends(authenticate_forge_request),
) -> JSONResponse:
    resp = await handle_a2a_jsonrpc(rpc_req, auth)
    return JSONResponse(content=resp.model_dump(exclude_none=True))


@app.post("/api/tenant/register")
async def register_tenant_webtrigger(
    body: TenantRegisterRequest,
    auth: ForgeAuthContext = Depends(authenticate_forge_request),
) -> Dict[str, Any]:
    cloud_id = body.cloudId or auth.cloud_id
    store.set_tenant_webtrigger(cloud_id, body.webtriggerUrl, body.siteUrl)
    return {"registered": True, "cloudId": cloud_id}


async def _drive_ui_simulation(run: SimulationRun, total_steps: int, interval_seconds: float) -> None:
    async def on_tick(tick: TelemetryTick) -> None:
        await publish_canary_tick(tick, explicit_webtrigger_url=run.webtrigger_url)

    async def on_degraded(tick: TelemetryTick) -> None:
        await post_to_forge_webtrigger(
            cloud_id=run.cloud_id,
            event_type="CANARY_INPUT_REQUIRED",
            payload=tick.model_dump(),
            explicit_webtrigger_url=run.webtrigger_url,
        )

    async def on_healthy_complete(tick: TelemetryTick) -> None:
        await post_to_forge_webtrigger(
            cloud_id=run.cloud_id,
            event_type="CANARY_PROMOTED",
            payload=tick.model_dump(),
            explicit_webtrigger_url=run.webtrigger_url,
        )

    await run_canary_evaluation_loop(
        run=run,
        total_steps=total_steps,
        interval_seconds=interval_seconds,
        on_tick=on_tick,
        on_degraded=on_degraded,
        on_healthy_complete=on_healthy_complete,
    )


@app.post("/api/simulate")
async def start_canary_simulation(
    req: SimulateRequest,
    auth: ForgeAuthContext = Depends(authenticate_forge_request),
) -> Dict[str, Any]:
    cloud_id = req.cloudId or auth.cloud_id
    if req.webtriggerUrl:
        store.set_tenant_webtrigger(cloud_id, req.webtriggerUrl)

    run_id = f"sim-{uuid.uuid4().hex[:8]}"
    run = SimulationRun(
        run_id=run_id,
        cloud_id=cloud_id,
        issue_key=req.issueKey,
        service_id=req.serviceId,
        scenario=req.scenario,
        status="QUEUED",
        webtrigger_url=req.webtriggerUrl or store.get_tenant_webtrigger(cloud_id),
    )
    store.save_run(run)
    asyncio.create_task(_drive_ui_simulation(run, req.totalSteps, req.intervalSeconds))
    return {
        "runId": run_id,
        "cloudId": cloud_id,
        "issueKey": req.issueKey,
        "serviceId": req.serviceId,
        "scenario": req.scenario.value,
        "status": "STARTED",
    }


@app.post("/api/simulate/{run_id}/approve")
async def approve_simulation_rollback(
    run_id: str,
    body: ApproveRollbackRequest,
    auth: ForgeAuthContext = Depends(authenticate_forge_request),
) -> Dict[str, Any]:
    run = store.get_run(auth.cloud_id, run_id)
    if not run:
        raise HTTPException(status_code=404, detail=f"Simulation run {run_id} not found")

    last_tick = run.ticks[-1] if run.ticks else None
    if body.decision == "approve_rollback":
        run.status = "ROLLED_BACK"
        store.save_run(run)
        delivery = await trigger_forge_remediation(
            cloud_id=run.cloud_id,
            issue_key=run.issue_key,
            service_id=run.service_id,
            run_id=run.run_id,
            actor_account_id=body.actorAccountId or auth.principal_account_id,
            tick=last_tick,
            explicit_webtrigger_url=run.webtrigger_url,
        )
        return {"runId": run_id, "status": run.status, "remediation": delivery}

    run.status = "OVERRIDDEN"
    store.save_run(run)
    return {"runId": run_id, "status": run.status}


@app.get("/api/runs/{cloud_id}/{issue_key}")
async def get_latest_issue_run(
    cloud_id: str,
    issue_key: str,
    auth: ForgeAuthContext = Depends(authenticate_forge_request),
) -> Dict[str, Any]:
    if auth.cloud_id != cloud_id and auth.cloud_id != "dev-cloud-local":
        raise HTTPException(status_code=403, detail="Tenant cloudId mismatch")
    run = store.get_latest_run_for_issue(cloud_id, issue_key)
    if not run:
        return {"found": False}
    return {
        "found": True,
        "runId": run.run_id,
        "status": run.status,
        "scenario": run.scenario.value,
        "ticks": [t.model_dump() for t in run.ticks],
    }
