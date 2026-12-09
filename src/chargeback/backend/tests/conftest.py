# Copyright 2026 Imply Data, Inc.
# SPDX-License-Identifier: Apache-2.0
"""Test fixtures: an isolated metadata DB and a fake Druid cluster behind the HTTP client."""

from __future__ import annotations

import os

import pytest

# Default to SQLite; set CHARGEBACK_DB_URL to run the suite against Postgres or MySQL.
os.environ.setdefault("CHARGEBACK_DB_TYPE", "sqlite")
os.environ.setdefault("CHARGEBACK_DB_NAME", ":memory:")
os.environ.setdefault("CHARGEBACK_SECRET_KEY", "test-secret")
os.environ["CHARGEBACK_COLLECT_INTERVAL_MINUTES"] = "0"

from fastapi.testclient import TestClient  # noqa: E402
from sqlalchemy.pool import StaticPool  # noqa: E402

from getafix_chargeback import db  # noqa: E402
from getafix_chargeback.druid import DruidClient, DruidError  # noqa: E402

SEGMENTS = [
    {"datasource": "wikipedia", "segment_count": 10, "storage_bytes": 1_000,
     "replicated_storage_bytes": 2_000, "row_count": 500},
    {"datasource": "clicks", "segment_count": 30, "storage_bytes": 3_000,
     "replicated_storage_bytes": 6_000, "row_count": 1_500},
    {"datasource": "orphan", "segment_count": 1, "storage_bytes": 2_000,
     "replicated_storage_bytes": 2_000, "row_count": 10},
]
SUPERVISORS = [
    {"id": "clicks", "state": "RUNNING",
     "spec": {"type": "kafka", "spec": {"dataSchema": {"dataSource": "clicks"},
                                        "ioConfig": {"taskCount": 2, "replicas": 2}}}},
    {"id": "clicks-backfill", "state": "RUNNING",
     "spec": {"type": "kafka", "spec": {"dataSchema": {"dataSource": "clicks"},
                                        "ioConfig": {"taskCount": 1, "replicas": 1}}}},
    {"id": "paused", "state": "SUSPENDED",
     "spec": {"type": "kafka", "suspended": True,
              "spec": {"dataSchema": {"dataSource": "wikipedia"}, "ioConfig": {"taskCount": 4}}}},
]
# Loaded bytes per Historical tier (all replicas).
TIERS = [
    {"datasource": "clicks", "tier": "hot", "loaded_bytes": 4_000},
    {"datasource": "clicks", "tier": "cold", "loaded_bytes": 2_000},
    {"datasource": "wikipedia", "tier": "hot", "loaded_bytes": 2_000},
    {"datasource": "orphan", "tier": "cold", "loaded_bytes": 2_000},
]
TASKS = [
    {"datasource": "clicks", "running_tasks": 5, "task_ms_24h": 7_200_000},
    {"datasource": "wikipedia", "running_tasks": 0, "task_ms_24h": 3_600_000},
]
SERVERS = [
    {"server_type": "historical", "tier": "_default_tier", "server_count": 2,
     "used_bytes": 10_000, "capacity_bytes": 100_000},
    {"server_type": "broker", "tier": None, "server_count": 1, "used_bytes": 0, "capacity_bytes": 0},
]
WORKERS = [
    {"worker": {"capacity": 4, "category": "_default_worker_category"}, "currCapacityUsed": 3},
    {"worker": {"capacity": 4, "category": "_default_worker_category"}, "currCapacityUsed": 2},
]


class FakeDruid:
    def __init__(self):
        self.calls: list[tuple[str, str, dict]] = []
        self.fail: set[str] = set()

    def request(self, client: DruidClient, method: str, path: str, **kwargs):
        self.calls.append((method, path, {"auth": client.session.auth,
                                          "headers": dict(client.session.headers)}))
        if path == "/status":
            return {"version": "34.0.0"}
        if path == "/druid/v2/sql":
            q = kwargs["json"]["query"]
            # The tier query mentions sys.segments too, so match it first.
            for marker, rows in (("sys.server_segments", TIERS), ("sys.segments", SEGMENTS), ("sys.tasks", TASKS),
                                 ("sys.servers", SERVERS)):
                if marker in q:
                    if marker in self.fail:
                        raise DruidError(f"{marker} unavailable", 500)
                    return rows
            return [{"EXPR$0": 1}]
        if path.startswith("/druid/indexer/v1/supervisor"):
            if "supervisor" in self.fail:
                raise DruidError("forbidden", 403)
            return SUPERVISORS
        if path == "/druid/indexer/v1/workers":
            return WORKERS
        raise DruidError(f"unexpected {path}", 404)


@pytest.fixture
def druid(monkeypatch) -> FakeDruid:
    fake = FakeDruid()
    monkeypatch.setattr(DruidClient, "_request",
                        lambda self, method, path, **kw: fake.request(self, method, path, **kw))
    return fake


@pytest.fixture
def client(monkeypatch):
    from getafix_chargeback.config import get_settings
    from sqlalchemy import create_engine

    url = get_settings().database_url()
    if url.get_backend_name() == "sqlite":
        engine = create_engine(url, connect_args={"check_same_thread": False}, poolclass=StaticPool)
    else:
        engine = create_engine(url)
    db.get_engine.cache_clear()
    db._sessionmaker.cache_clear()
    monkeypatch.setattr(db, "get_engine", lambda: engine)
    from getafix_chargeback import models  # noqa: F401

    db.Base.metadata.drop_all(engine)
    from getafix_chargeback.main import create_app

    with TestClient(create_app()) as c:
        yield c
    db.Base.metadata.drop_all(engine)
    db._sessionmaker.cache_clear()
