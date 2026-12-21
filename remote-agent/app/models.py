"""Pydantic v2 models for A2A v1.0 JSON-RPC and PulseGate Canary Telemetry."""

from __future__ import annotations

from datetime import datetime, timezone
from enum import Enum
from typing import Any, Dict, List, Literal, Optional, Union
from pydantic import BaseModel, Field


def utc_now_iso() -> str:
    return datetime.now(timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ")


class TaskState(str, Enum):
    SUBMITTED = "TASK_STATE_SUBMITTED"
    WORKING = "TASK_STATE_WORKING"
    INPUT_REQUIRED = "TASK_STATE_INPUT_REQUIRED"
    AUTH_REQUIRED = "TASK_STATE_AUTH_REQUIRED"
    COMPLETED = "TASK_STATE_COMPLETED"
    CANCELED = "TASK_STATE_CANCELED"
    FAILED = "TASK_STATE_FAILED"
    REJECTED = "TASK_STATE_REJECTED"


class CanaryScenario(str, Enum):
    HEALTHY_ROLLOUT = "HEALTHY_ROLLOUT"
    DEGRADED_CHECKOUT_SPIKE = "DEGRADED_CHECKOUT_SPIKE"


class A2APart(BaseModel):
    text: Optional[str] = None
    data: Optional[Dict[str, Any]] = None


class A2AMessage(BaseModel):
    role: str = "ROLE_AGENT"
    parts: List[Dict[str, Any]]
    messageId: str
    taskId: Optional[str] = None
    contextId: Optional[str] = None


class TaskStatus(BaseModel):
    state: TaskState
    message: Optional[A2AMessage] = None
    timestamp: str = Field(default_factory=utc_now_iso)


class A2AArtifact(BaseModel):
    artifactId: str
    name: str
    description: Optional[str] = None
    parts: List[Dict[str, Any]]


class A2ATask(BaseModel):
    id: str
    contextId: str
    status: TaskStatus
    artifacts: List[A2AArtifact] = Field(default_factory=list)


class PushNotificationAuth(BaseModel):
    scheme: str = "ForgeToken"


class TaskPushNotificationConfig(BaseModel):
    id: Optional[str] = None
    url: str
    authentication: Optional[PushNotificationAuth] = None


class SendMessageConfiguration(BaseModel):
    returnImmediately: bool = True
    taskPushNotificationConfig: Optional[TaskPushNotificationConfig] = None


class SendMessageParams(BaseModel):
    message: A2AMessage
    configuration: Optional[SendMessageConfiguration] = None


class TaskIdParams(BaseModel):
    id: str


class JsonRpcRequest(BaseModel):
    jsonrpc: Literal["2.0"] = "2.0"
    id: Union[str, int]
    method: str
    params: Dict[str, Any] = Field(default_factory=dict)


class JsonRpcError(BaseModel):
    code: int
    message: str
    data: Optional[Any] = None


class JsonRpcResponse(BaseModel):
    jsonrpc: Literal["2.0"] = "2.0"
    id: Union[str, int, None] = None
    result: Optional[Any] = None
    error: Optional[JsonRpcError] = None


class TelemetryTick(BaseModel):
    runId: str
    cloudId: str
    issueKey: str
    serviceId: str
    scenario: CanaryScenario
    step: int
    totalSteps: int
    trafficPct: int
    baselineP95Ms: float
    canaryP95Ms: float
    baselineErrorRatePct: float
    canaryErrorRatePct: float
    saturationPct: float
    welchTStat: float
    degreesOfFreedom: float
    pValue: float
    verdict: str
    suspectCommit: Optional[str] = None
    rootCauseSummary: Optional[str] = None
    timestamp: str = Field(default_factory=utc_now_iso)


class SimulateRequest(BaseModel):
    issueKey: str
    serviceId: str = "checkout-api"
    scenario: CanaryScenario = CanaryScenario.DEGRADED_CHECKOUT_SPIKE
    webtriggerUrl: Optional[str] = None
    cloudId: Optional[str] = None
    totalSteps: int = 10
    intervalSeconds: float = 1.5


class ApproveRollbackRequest(BaseModel):
    decision: Literal["approve_rollback", "dismiss_alert"] = "approve_rollback"
    actorAccountId: Optional[str] = None
    reason: Optional[str] = None


class TenantRegisterRequest(BaseModel):
    webtriggerUrl: str
    siteUrl: Optional[str] = None
    cloudId: Optional[str] = None
