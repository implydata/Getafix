# Copyright 2026 Imply Data, Inc.
# SPDX-License-Identifier: Apache-2.0
"""Collects a usage snapshot from a Druid cluster and stores it."""

from __future__ import annotations

import logging
import time
from collections import defaultdict
from dataclasses import dataclass, field
from datetime import datetime, timedelta, timezone

from sqlalchemy import select
from sqlalchemy.orm import Session

from .config import get_settings
from .druid import DruidClient, DruidError
from .models import Cluster, Snapshot, UsageRecord, utcnow
from .vault import decrypt

log = logging.getLogger(__name__)

CLUSTER_ENTITY = "_cluster"

SEGMENTS_SQL = """
SELECT "datasource",
       COUNT(*) AS segment_count,
       SUM("size") AS storage_bytes,
       SUM("size" * "num_replicas") AS replicated_storage_bytes,
       SUM("num_rows") AS row_count
FROM sys.segments
WHERE "is_published" = 1 AND "is_overshadowed" = 0
GROUP BY "datasource"
"""

# Bytes each datasource has loaded on each Historical tier (all replicas), for tiered storage pricing.
TIER_SQL = """
SELECT s."datasource", sv."tier", SUM(s."size") AS loaded_bytes
FROM sys.segments AS s
INNER JOIN sys.server_segments AS ss ON s."segment_id" = ss."segment_id"
INNER JOIN sys.servers AS sv ON ss."server" = sv."server"
WHERE sv."server_type" = 'historical' AND s."is_published" = 1 AND s."is_overshadowed" = 0
GROUP BY s."datasource", sv."tier"
"""
TIER_METRIC_PREFIX = "tier_bytes:"

TASKS_SQL = """
SELECT "datasource",
       SUM(CASE WHEN "status" = 'RUNNING' THEN 1 ELSE 0 END) AS running_tasks,
       SUM(CASE WHEN "status" <> 'RUNNING' AND "duration" > 0 AND "created_time" >= '{cutoff}'
                THEN "duration" ELSE 0 END) AS task_ms_24h
FROM sys.tasks
GROUP BY "datasource"
"""

SERVERS_SQL = """
SELECT "server_type", "tier",
       COUNT(*) AS server_count,
       SUM("curr_size") AS used_bytes,
       SUM("max_size") AS capacity_bytes
FROM sys.servers
GROUP BY "server_type", "tier"
"""

DATA_SERVER_TYPES = {"historical", "indexer-executor"}


@dataclass
class Collected:
    records: list[tuple[str, str, str | None, str, float]] = field(default_factory=list)
    warnings: list[str] = field(default_factory=list)

    def add(self, entity_type: str, name: str, metric: str, value, parent: str | None = None):
        if value is None:
            return
        self.records.append((entity_type, name, parent, metric, float(value)))


def client_for(cluster: Cluster) -> DruidClient:
    return DruidClient(
        cluster.router_url,
        auth_type=cluster.auth_type,
        username=cluster.username,
        secret=decrypt(cluster.secret_encrypted),
        verify_tls=cluster.verify_tls,
        ca_bundle_path=cluster.ca_bundle_path,
        timeout=get_settings().druid_timeout_seconds,
    )


def parse_supervisor(item: dict) -> tuple[str, str | None, int, bool] | None:
    """Return (id, datasource, reserved task slots, suspended) for one entry of ?full."""
    sup_id = item.get("id")
    spec = item.get("spec") or {}
    if not sup_id or not isinstance(spec, dict):
        return None
    inner = spec.get("spec") if isinstance(spec.get("spec"), dict) else spec
    datasource = (inner.get("dataSchema") or {}).get("dataSource") or item.get("dataSource")
    io = inner.get("ioConfig") or {}
    task_count = int(io.get("taskCount") or 1)
    replicas = int(io.get("replicas") or 1)
    state = str(item.get("state") or item.get("detailedState") or "").upper()
    suspended = bool(spec.get("suspended")) or state == "SUSPENDED"
    # Non-streaming supervisors (compaction, materialized views) do not reserve slots this way.
    streaming = "taskCount" in io or spec.get("type") in ("kafka", "kinesis", "rabbit", "rabbitStream")
    slots = 0 if suspended or not streaming else task_count * replicas
    return sup_id, datasource, slots, suspended


def collect(client: DruidClient, now: datetime | None = None) -> Collected:
    now = now or datetime.now(timezone.utc)
    out = Collected()
    datasources: set[str] = set()

    # Storage per datasource. Without sys.segments there is nothing to report, so let it raise.
    for row in client.sql(SEGMENTS_SQL):
        ds = row["datasource"]
        datasources.add(ds)
        for metric in ("segment_count", "storage_bytes", "replicated_storage_bytes", "row_count"):
            out.add("datasource", ds, metric, row.get(metric) or 0)

    # Loaded bytes per tier.
    try:
        for row in client.sql(TIER_SQL):
            if row.get("datasource") and row.get("tier"):
                out.add("datasource", row["datasource"], TIER_METRIC_PREFIX + row["tier"],
                        row.get("loaded_bytes") or 0)
    except DruidError as e:
        out.warnings.append(f"storage by tier: {e}")

    # Streaming ingestion reservations.
    slots_by_ds: dict[str, int] = defaultdict(int)
    try:
        for item in client.get("/druid/indexer/v1/supervisor?full") or []:
            parsed = parse_supervisor(item)
            if not parsed:
                continue
            sup_id, ds, slots, suspended = parsed
            out.add("supervisor", sup_id, "ingest_task_slots", slots, parent=ds)
            out.add("supervisor", sup_id, "suspended", 1 if suspended else 0, parent=ds)
            if ds:
                datasources.add(ds)
                slots_by_ds[ds] += slots
    except DruidError as e:
        out.warnings.append(f"supervisors: {e}")
    for ds, slots in slots_by_ds.items():
        out.add("datasource", ds, "ingest_task_slots", slots)

    # Task activity.
    cutoff = (now - timedelta(hours=24)).strftime("%Y-%m-%dT%H:%M:%S")
    try:
        for row in client.sql(TASKS_SQL.format(cutoff=cutoff)):
            ds = row.get("datasource")
            if not ds:
                continue
            datasources.add(ds)
            out.add("datasource", ds, "running_tasks", row.get("running_tasks") or 0)
            out.add("datasource", ds, "task_hours_24h", (row.get("task_ms_24h") or 0) / 3_600_000)
    except DruidError as e:
        out.warnings.append(f"tasks: {e}")

    # Services and cluster capacity.
    storage_capacity = storage_used = 0.0
    try:
        for row in client.sql(SERVERS_SQL):
            stype, tier = row.get("server_type"), row.get("tier")
            name = f"{stype}/{tier}" if tier else str(stype)
            out.add("service", name, "server_count", row.get("server_count") or 0)
            if stype in DATA_SERVER_TYPES:
                used, cap = row.get("used_bytes") or 0, row.get("capacity_bytes") or 0
                out.add("service", name, "storage_used_bytes", used)
                out.add("service", name, "storage_capacity_bytes", cap)
                if stype == "historical":
                    storage_used += used
                    storage_capacity += cap
    except DruidError as e:
        out.warnings.append(f"servers: {e}")

    try:
        slot_capacity = slots_used = 0
        by_category: dict[str, list[int]] = defaultdict(lambda: [0, 0])
        for w in client.get("/druid/indexer/v1/workers") or []:
            worker = w.get("worker") or {}
            cap, used = int(worker.get("capacity") or 0), int(w.get("currCapacityUsed") or 0)
            slot_capacity += cap
            slots_used += used
            cat = by_category[str(worker.get("category") or "_default_worker_category")]
            cat[0] += cap
            cat[1] += used
        for cat, (cap, used) in by_category.items():
            out.add("service", f"worker/{cat}", "task_slot_capacity", cap)
            out.add("service", f"worker/{cat}", "task_slots_used", used)
        out.add("cluster", CLUSTER_ENTITY, "task_slot_capacity", slot_capacity)
        out.add("cluster", CLUSTER_ENTITY, "task_slots_used", slots_used)
    except DruidError as e:
        out.warnings.append(f"workers: {e}")

    out.add("cluster", CLUSTER_ENTITY, "storage_capacity_bytes", storage_capacity)
    out.add("cluster", CLUSTER_ENTITY, "storage_used_bytes", storage_used)
    out.add("cluster", CLUSTER_ENTITY, "datasource_count", len(datasources))
    return out


def run_collection(session: Session, cluster: Cluster) -> Snapshot:
    """Collect from one cluster and persist the snapshot, recording failures rather than raising."""
    started = time.monotonic()
    snapshot = Snapshot(cluster_id=cluster.id, collected_at=utcnow())
    try:
        result = collect(client_for(cluster))
        snapshot.status = "partial" if result.warnings else "ok"
        snapshot.error = "\n".join(result.warnings) or None
    except (DruidError, ValueError, RuntimeError) as e:
        result = None
        snapshot.status = "error"
        snapshot.error = str(e)
    snapshot.duration_ms = int((time.monotonic() - started) * 1000)
    session.add(snapshot)
    session.flush()
    if result:
        session.add_all(
            UsageRecord(snapshot_id=snapshot.id, entity_type=t, entity_name=n,
                        parent_name=p, metric=m, value=v)
            for t, n, p, m, v in result.records
        )
    cluster.last_collected_at = snapshot.collected_at
    cluster.last_status = snapshot.status
    cluster.last_error = snapshot.error
    session.commit()
    log.info("Collected %s: %s in %d ms", cluster.name, snapshot.status, snapshot.duration_ms)
    return snapshot


def collect_all(session: Session) -> list[Snapshot]:
    return [run_collection(session, c) for c in session.scalars(select(Cluster)).all()]
