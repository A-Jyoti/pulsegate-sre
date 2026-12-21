"""Tenant-scoped SQLite + in-memory store for A2A tasks, simulations, and webtriggers."""

from __future__ import annotations

import json
import os
import sqlite3
import threading
from dataclasses import dataclass, field
from typing import Dict, List, Optional

from .models import A2ATask, CanaryScenario, TaskState, TelemetryTick, utc_now_iso


@dataclass
class TaskRecord:
    cloud_id: str
    task: A2ATask
    issue_key: str
    service_id: str
    scenario: CanaryScenario
    push_callback_url: Optional[str] = None
    callback_token: Optional[str] = None
    callback_token_type: Optional[str] = None
    user_account_id: Optional[str] = None
    run_id: Optional[str] = None
    updated_at: str = field(default_factory=utc_now_iso)


@dataclass
class SimulationRun:
    run_id: str
    cloud_id: str
    issue_key: str
    service_id: str
    scenario: CanaryScenario
    status: str
    ticks: List[TelemetryTick] = field(default_factory=list)
    linked_task_id: Optional[str] = None
    webtrigger_url: Optional[str] = None
    created_at: str = field(default_factory=utc_now_iso)


class TenantStore:
    """Thread-safe tenant-isolated store keyed by (cloudId, taskId) & (cloudId, contextId)."""

    def __init__(self, db_path: Optional[str] = None) -> None:
        resolved = db_path or os.getenv("PULSEGATE_DB_PATH", "/tmp/pulsegate_remote.db")
        if resolved != ":memory:":
            parent = os.path.dirname(resolved)
            if parent:
                os.makedirs(parent, exist_ok=True)
        self._lock = threading.RLock()
        self._conn = sqlite3.connect(resolved, check_same_thread=False)
        self._init_schema()
        self._tasks: Dict[tuple[str, str], TaskRecord] = {}
        self._context_active_task: Dict[tuple[str, str], str] = {}
        self._runs: Dict[tuple[str, str], SimulationRun] = {}
        self._tenant_webtriggers: Dict[str, str] = {}

    def _init_schema(self) -> None:
        with self._conn:
            self._conn.execute(
                """
                CREATE TABLE IF NOT EXISTS tenant_configs (
                    cloud_id TEXT PRIMARY KEY,
                    webtrigger_url TEXT NOT NULL,
                    site_url TEXT,
                    updated_at TEXT NOT NULL
                )
                """
            )
            self._conn.execute(
                """
                CREATE TABLE IF NOT EXISTS a2a_tasks (
                    cloud_id TEXT NOT NULL,
                    task_id TEXT NOT NULL,
                    context_id TEXT NOT NULL,
                    state TEXT NOT NULL,
                    payload_json TEXT NOT NULL,
                    updated_at TEXT NOT NULL,
                    PRIMARY KEY (cloud_id, task_id)
                )
                """
            )

    def set_tenant_webtrigger(
        self, cloud_id: str, webtrigger_url: str, site_url: Optional[str] = None
    ) -> None:
        now = utc_now_iso()
        with self._lock:
            self._tenant_webtriggers[cloud_id] = webtrigger_url
            with self._conn:
                self._conn.execute(
                    """
                    INSERT INTO tenant_configs (cloud_id, webtrigger_url, site_url, updated_at)
                    VALUES (?, ?, ?, ?)
                    ON CONFLICT(cloud_id) DO UPDATE SET
                        webtrigger_url = excluded.webtrigger_url,
                        site_url = COALESCE(excluded.site_url, tenant_configs.site_url),
                        updated_at = excluded.updated_at
                    """,
                    (cloud_id, webtrigger_url, site_url, now),
                )

    def get_tenant_webtrigger(self, cloud_id: str) -> Optional[str]:
        with self._lock:
            if cloud_id in self._tenant_webtriggers:
                return self._tenant_webtriggers[cloud_id]
            cur = self._conn.execute(
                "SELECT webtrigger_url FROM tenant_configs WHERE cloud_id = ?",
                (cloud_id,),
            )
            row = cur.fetchone()
            if row:
                self._tenant_webtriggers[cloud_id] = row[0]
                return row[0]
        return os.getenv("DEFAULT_FORGE_WEBTRIGGER_URL") or None

    def save_task(self, record: TaskRecord) -> None:
        terminal = {
            TaskState.COMPLETED,
            TaskState.CANCELED,
            TaskState.FAILED,
            TaskState.REJECTED,
        }
        with self._lock:
            record.updated_at = utc_now_iso()
            key = (record.cloud_id, record.task.id)
            self._tasks[key] = record
            ctx_key = (record.cloud_id, record.task.contextId)
            if record.task.status.state in terminal:
                if self._context_active_task.get(ctx_key) == record.task.id:
                    self._context_active_task.pop(ctx_key, None)
            else:
                self._context_active_task[ctx_key] = record.task.id

            serialized = json.dumps(
                {
                    "task": record.task.model_dump(),
                    "issue_key": record.issue_key,
                    "service_id": record.service_id,
                    "scenario": record.scenario.value,
                    "push_callback_url": record.push_callback_url,
                    "run_id": record.run_id,
                }
            )
            with self._conn:
                self._conn.execute(
                    """
                    INSERT INTO a2a_tasks (cloud_id, task_id, context_id, state, payload_json, updated_at)
                    VALUES (?, ?, ?, ?, ?, ?)
                    ON CONFLICT(cloud_id, task_id) DO UPDATE SET
                        state = excluded.state,
                        payload_json = excluded.payload_json,
                        updated_at = excluded.updated_at
                    """,
                    (
                        record.cloud_id,
                        record.task.id,
                        record.task.contextId,
                        record.task.status.state.value,
                        serialized,
                        record.updated_at,
                    ),
                )

    def get_task(self, cloud_id: str, task_id: str) -> Optional[TaskRecord]:
        with self._lock:
            return self._tasks.get((cloud_id, task_id))

    def get_active_task_for_context(
        self, cloud_id: str, context_id: str
    ) -> Optional[TaskRecord]:
        with self._lock:
            task_id = self._context_active_task.get((cloud_id, context_id))
            if not task_id:
                return None
            return self._tasks.get((cloud_id, task_id))

    def save_run(self, run: SimulationRun) -> None:
        with self._lock:
            self._runs[(run.cloud_id, run.run_id)] = run

    def get_run(self, cloud_id: str, run_id: str) -> Optional[SimulationRun]:
        with self._lock:
            return self._runs.get((cloud_id, run_id))

    def get_latest_run_for_issue(
        self, cloud_id: str, issue_key: str
    ) -> Optional[SimulationRun]:
        with self._lock:
            matches = [
                r
                for (cid, _), r in self._runs.items()
                if cid == cloud_id and r.issue_key == issue_key
            ]
            if not matches:
                return None
            matches.sort(key=lambda r: r.created_at, reverse=True)
            return matches[0]


store = TenantStore()
