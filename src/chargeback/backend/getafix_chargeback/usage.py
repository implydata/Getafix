# Copyright 2026 Imply Data, Inc.
# SPDX-License-Identifier: Apache-2.0
"""Attributes collected usage to projects, evaluates quotas and allocates cluster cost.

Departments group projects: a department's usage is the sum of its projects' usage, and its quotas
apply to that sum.

Attribution rules, in order:
  datasource  -> its own project assignment, else the cluster owner (dedicated clusters), else unassigned
  supervisor  -> its own project assignment, else the project of its datasource
  service     -> its own project assignment only (shown in inventory, not added to project totals)
"""

from __future__ import annotations

from collections import defaultdict
from dataclasses import dataclass, field
from datetime import datetime, timezone

from sqlalchemy import func, select
from sqlalchemy.orm import Session

from .collector import CLUSTER_ENTITY, TIER_METRIC_PREFIX
from .metrics import PROJECT_METRIC_KEYS
from .models import Cluster, Department, DepartmentQuota, EntityMetadata, Project, Quota, Snapshot, UsageRecord

UNASSIGNED = None


@dataclass
class Entity:
    entity_type: str
    entity_name: str
    parent_name: str | None = None
    metrics: dict[str, float] = field(default_factory=dict)


def metadata_map(session: Session, cluster_id: int) -> dict[tuple[str, str], EntityMetadata]:
    rows = session.scalars(select(EntityMetadata).where(EntityMetadata.cluster_id == cluster_id))
    return {(m.entity_type, m.entity_name): m for m in rows}


def latest_snapshot(session: Session, cluster_id: int) -> Snapshot | None:
    return session.scalars(
        select(Snapshot)
        .where(Snapshot.cluster_id == cluster_id, Snapshot.status != "error")
        .order_by(Snapshot.collected_at.desc(), Snapshot.id.desc())
        .limit(1)
    ).first()


def snapshot_entities(session: Session, snapshot_id: int) -> dict[tuple[str, str], Entity]:
    entities: dict[tuple[str, str], Entity] = {}
    for r in session.scalars(select(UsageRecord).where(UsageRecord.snapshot_id == snapshot_id)):
        key = (r.entity_type, r.entity_name)
        e = entities.get(key)
        if e is None:
            e = entities[key] = Entity(r.entity_type, r.entity_name, r.parent_name)
        e.metrics[r.metric] = r.value
    return entities


class Attributor:
    def __init__(self, cluster: Cluster, meta: dict[tuple[str, str], EntityMetadata]):
        self.cluster = cluster
        self.meta = meta

    def _explicit(self, entity_type: str, name: str | None) -> int | None:
        m = self.meta.get((entity_type, name)) if name else None
        return m.project_id if m else None

    def datasource(self, name: str | None) -> int | None:
        pid = self._explicit("datasource", name)
        if pid is None and self.cluster.deployment == "dedicated":
            pid = self.cluster.owner_project_id
        return pid

    def supervisor(self, name: str, datasource: str | None) -> int | None:
        return self._explicit("supervisor", name) or self.datasource(datasource)

    def service(self, name: str) -> int | None:
        pid = self._explicit("service", name)
        if pid is None and self.cluster.deployment == "dedicated":
            pid = self.cluster.owner_project_id
        return pid

    def resolve(self, e: Entity) -> int | None:
        if e.entity_type == "datasource":
            return self.datasource(e.entity_name)
        if e.entity_type == "supervisor":
            return self.supervisor(e.entity_name, e.parent_name)
        if e.entity_type == "service":
            return self.service(e.entity_name)
        return None


def project_totals(
    entities: dict[tuple[str, str], Entity], attr: Attributor
) -> dict[int | None, dict[str, float]]:
    totals: dict[int | None, dict[str, float]] = defaultdict(lambda: defaultdict(float))
    for e in entities.values():
        if e.entity_type == "datasource":
            pid = attr.datasource(e.entity_name)
            for metric, value in e.metrics.items():
                # Slots come from supervisors so a supervisor can be assigned on its own.
                if (metric in PROJECT_METRIC_KEYS and metric != "ingest_task_slots") or \
                        metric.startswith(TIER_METRIC_PREFIX):
                    totals[pid][metric] += value
            totals[pid]["datasource_count"] += 1
        elif e.entity_type == "supervisor":
            pid = attr.supervisor(e.entity_name, e.parent_name)
            totals[pid]["ingest_task_slots"] += e.metrics.get("ingest_task_slots", 0)
    return totals


def _quota_status(usage: float, limit: float, warn_pct: float) -> tuple[float | None, str]:
    if limit <= 0:
        return None, "ok" if usage <= 0 else "exceeded"
    pct = usage / limit * 100
    if pct >= 100:
        return pct, "exceeded"
    if pct >= warn_pct:
        return pct, "warning"
    return pct, "ok"


def summary(session: Session) -> dict:
    clusters = session.scalars(select(Cluster).order_by(Cluster.name)).all()
    projects = session.scalars(select(Project).order_by(Project.name)).all()

    by_project: dict[int | None, dict] = {
        p.id: {"totals": defaultdict(float), "by_cluster": {}} for p in projects
    }
    by_project[UNASSIGNED] = {"totals": defaultdict(float), "by_cluster": {}}
    cluster_out = []

    for c in clusters:
        snap = latest_snapshot(session, c.id)
        info = {
            "id": c.id, "name": c.name, "deployment": c.deployment,
            "owner_project_id": c.owner_project_id,
            "collected_at": snap.collected_at if snap else None,
            "status": snap.status if snap else None,
            "last_status": c.last_status, "last_error": c.last_error,
            "capacity": {},
        }
        cluster_out.append(info)
        if not snap:
            continue
        entities = snapshot_entities(session, snap.id)
        cl = entities.get(("cluster", CLUSTER_ENTITY))
        if cl:
            info["capacity"] = cl.metrics
        totals = project_totals(entities, Attributor(c, metadata_map(session, c.id)))
        for pid, metrics in totals.items():
            target = by_project.setdefault(pid, {"totals": defaultdict(float), "by_cluster": {}})
            target["by_cluster"][c.id] = dict(metrics)
            for k, v in metrics.items():
                target["totals"][k] += v

    departments = session.scalars(select(Department).order_by(Department.name)).all()
    by_department: dict[int, dict] = {
        d.id: {"totals": defaultdict(float), "by_cluster": defaultdict(lambda: defaultdict(float))}
        for d in departments
    }
    for p in projects:
        if p.department_id in by_department:
            dept = by_department[p.department_id]
            for k, v in by_project[p.id]["totals"].items():
                dept["totals"][k] += v
            for cid, metrics in by_project[p.id]["by_cluster"].items():
                for k, v in metrics.items():
                    dept["by_cluster"][cid][k] += v

    quotas_by_project: dict[int, list] = defaultdict(list)
    for q in session.scalars(select(Quota)):
        quotas_by_project[q.project_id].append(q)
    quotas_by_department: dict[int, list] = defaultdict(list)
    for q in session.scalars(select(DepartmentQuota)):
        quotas_by_department[q.department_id].append(q)

    project_out = []
    for p in [*projects, None]:
        pid = p.id if p else UNASSIGNED
        data = by_project[pid]
        if p is None and not data["by_cluster"]:
            continue
        project_out.append({
            "id": pid,
            "name": p.name if p else "Unassigned",
            "department_id": p.department_id if p else None,
            "owner_name": p.owner_name if p else None,
            "cost_center": p.cost_center if p else None,
            "totals": dict(data["totals"]),
            "by_cluster": {str(k): v for k, v in data["by_cluster"].items()},
            "quotas": _evaluate(quotas_by_project.get(pid, []) if p else [], data),
        })

    department_out = []
    for d in departments:
        data = by_department[d.id]
        department_out.append({
            "id": d.id,
            "name": d.name,
            "owner_name": d.owner_name,
            "cost_center": d.cost_center,
            "project_ids": [p.id for p in projects if p.department_id == d.id],
            "totals": dict(data["totals"]),
            "by_cluster": {str(k): dict(v) for k, v in data["by_cluster"].items()},
            "quotas": _evaluate(quotas_by_department.get(d.id, []), data),
        })
    return {"clusters": cluster_out, "departments": department_out, "projects": project_out}


def _evaluate(quotas: list, data: dict) -> list[dict]:
    out = []
    for q in quotas:
        scope = data["totals"] if q.cluster_id is None else data["by_cluster"].get(q.cluster_id, {})
        used = float(scope.get(q.metric, 0.0))
        pct, status = _quota_status(used, q.limit_value, q.warn_pct)
        out.append({
            "id": q.id, "metric": q.metric, "cluster_id": q.cluster_id,
            "limit_value": q.limit_value, "warn_pct": q.warn_pct,
            "usage": used, "pct": pct, "status": status,
        })
    return out


def inventory(session: Session, cluster: Cluster) -> dict:
    snap = latest_snapshot(session, cluster.id)
    entities = snapshot_entities(session, snap.id) if snap else {}
    meta = metadata_map(session, cluster.id)
    attr = Attributor(cluster, meta)

    keys = {k for k in entities if k[0] != "cluster"} | set(meta)
    rows = []
    for key in sorted(keys):
        e = entities.get(key) or Entity(*key)
        m = meta.get(key)
        rows.append({
            "entity_type": e.entity_type,
            "entity_name": e.entity_name,
            "parent_name": e.parent_name,
            "metrics": e.metrics,
            "present": key in entities,
            "project_id": m.project_id if m else None,
            "effective_project_id": attr.resolve(e),
            "labels": m.labels if m else {},
            "notes": m.notes if m else None,
        })
    return {
        "snapshot": {"id": snap.id, "collected_at": snap.collected_at, "status": snap.status,
                     "error": snap.error} if snap else None,
        "entities": rows,
    }


def month_bounds(month: str) -> tuple[datetime, datetime]:
    start = datetime.strptime(month, "%Y-%m")
    end = start.replace(year=start.year + 1, month=1) if start.month == 12 else start.replace(month=start.month + 1)
    return start, end


GB = 1024**3  # matches how the UI displays sizes


def _float(v) -> float | None:
    return float(v) if v is not None else None


def _storage_cost(avg: dict[str, float], storage_gb: float, default_rate: float | None,
                  tier_rates: dict[str, float]) -> tuple[float | None, list[dict] | None]:
    """Storage cost, priced per tier on loaded bytes when tier rates are set and tier data exists."""
    tiers = {k[len(TIER_METRIC_PREFIX):]: v / GB for k, v in avg.items() if k.startswith(TIER_METRIC_PREFIX)}
    if not tier_rates or not tiers:
        return (storage_gb * default_rate if default_rate is not None else None), None
    by_tier, total, priced = [], 0.0, False
    for tier, gb in sorted(tiers.items()):
        rate = tier_rates.get(tier, default_rate)
        cost = gb * rate if rate is not None else None
        if cost is not None:
            total += cost
            priced = True
        by_tier.append({"tier": tier, "gb": gb, "rate": rate,
                        "cost": round(cost, 2) if cost is not None else None})
    return (total if priced else None), by_tier


def chargeback(session: Session, month: str, now: datetime | None = None) -> dict:
    """Charge each cluster's usage to projects for one month, by the cluster's pricing model.

    allocate: split the cluster's monthly cost by each project's average share of the allocation
      metric. A dedicated cluster with an owner is charged entirely to that owner.
    rates: charge each project's average usage at unit rates:
      storage      average GB (single or replicated)          x rate per GB-month
                   or, with tier rates, average GB loaded on each Historical tier x that tier's rate
      task slots   average reserved streaming task slots      x rate per slot-month
      task hours   average daily task hours x days in month   x rate per task-hour

    Each successful snapshot in the month counts equally, so regular collection approximates a
    time-weighted average. For the current month the figures are a projection for the full month.
    """
    start, end = month_bounds(month)
    now = now or datetime.now(timezone.utc).replace(tzinfo=None)
    days_in_month = (end - start).days
    project_rows = session.scalars(select(Project)).all()
    projects = {p.id: p.name for p in project_rows}
    project_department = {p.id: p.department_id for p in project_rows}
    departments = {d.id: d.name for d in session.scalars(select(Department))}
    rows, clusters_out = [], []

    for c in session.scalars(select(Cluster).order_by(Cluster.name)):
        snaps = session.scalars(
            select(Snapshot).where(
                Snapshot.cluster_id == c.id, Snapshot.status != "error",
                Snapshot.collected_at >= start, Snapshot.collected_at < end,
            )
        ).all()
        attr = Attributor(c, metadata_map(session, c.id))
        rates_model = (c.pricing_model or "allocate") == "rates"
        storage_metric = c.storage_rate_metric or "replicated_storage_bytes"

        # Sum of each project's metrics over the snapshots, and of its allocation share.
        sums: dict[int | None, dict[str, float]] = defaultdict(lambda: defaultdict(float))
        share_sum: dict[int | None, float] = defaultdict(float)
        counted = 0
        for s in snaps:
            totals = project_totals(snapshot_entities(session, s.id), attr)
            for pid, t in totals.items():
                for m, v in t.items():
                    sums[pid][m] += v
            whole = sum(t.get(c.allocation_metric, 0.0) for t in totals.values())
            if whole > 0:
                counted += 1
                for pid, t in totals.items():
                    share_sum[pid] += t.get(c.allocation_metric, 0.0) / whole
        n = len(snaps)
        avg = {pid: {m: v / n for m, v in ms.items()} for pid, ms in sums.items()} if n else {}

        rates = {"storage": _float(c.storage_rate), "slot": _float(c.slot_rate),
                 "task_hour": _float(c.task_hour_rate)}
        tier_rates = {t: float(r) for t, r in (c.storage_tier_rates or {}).items()}
        monthly_cost = _float(c.monthly_cost)
        owner_takes_all = (not rates_model and c.deployment == "dedicated"
                           and c.owner_project_id is not None)
        method = "rates" if rates_model else ("owner" if owner_takes_all else "share")

        cluster_rows = []
        for pid in set(avg) | ({c.owner_project_id} if owner_takes_all else set()):
            a = avg.get(pid, {})
            storage_gb = a.get(storage_metric, 0.0) / GB
            slots = a.get("ingest_task_slots", 0.0)
            task_hours = a.get("task_hours_24h", 0.0) * days_in_month
            row = {
                "cluster_id": c.id, "cluster_name": c.name,
                "project_id": pid, "project_name": projects.get(pid, "Unassigned"),
                "department_id": project_department.get(pid),
                "department_name": departments.get(project_department.get(pid)),
                "avg_value": a.get(c.allocation_metric, 0.0),
                "storage_gb": storage_gb, "task_slots": slots, "task_hours": task_hours,
                "storage_cost": None, "slot_cost": None, "task_cost": None,
                "storage_by_tier": None,
                "currency": c.currency,
            }
            if rates_model:
                storage_cost, by_tier = _storage_cost(a, storage_gb, rates["storage"], tier_rates)
                if by_tier:
                    row["storage_gb"] = sum(t["gb"] for t in by_tier)
                    row["storage_by_tier"] = by_tier
                parts = {
                    "storage_cost": storage_cost,
                    "slot_cost": slots * rates["slot"] if rates["slot"] is not None else None,
                    "task_cost": task_hours * rates["task_hour"] if rates["task_hour"] is not None else None,
                }
                row.update({k: round(v, 2) if v is not None else None for k, v in parts.items()})
                row["cost"] = round(sum(v for v in parts.values() if v is not None), 2)
            else:
                share = 1.0 if owner_takes_all and pid == c.owner_project_id else (
                    0.0 if owner_takes_all else (share_sum.get(pid, 0.0) / counted if counted else 0.0))
                row["share"] = share
                row["cost"] = round(monthly_cost * share, 2) if monthly_cost is not None else None
            cluster_rows.append(row)

        total = sum(r["cost"] or 0.0 for r in cluster_rows)
        if rates_model:  # share of what this cluster charges out, for display
            for r in cluster_rows:
                r["share"] = (r["cost"] / total) if total else 0.0
        cluster_rows.sort(key=lambda r: (r["project_id"] is None, r["project_name"]))
        rows.extend(cluster_rows)

        clusters_out.append({
            "id": c.id, "name": c.name, "deployment": c.deployment,
            "monthly_cost": monthly_cost, "currency": c.currency,
            "allocation_metric": c.allocation_metric,
            "pricing_model": "rates" if rates_model else "allocate",
            "storage_rate": rates["storage"], "storage_rate_metric": storage_metric,
            "storage_tier_rates": tier_rates,
            "slot_rate": rates["slot"], "task_hour_rate": rates["task_hour"],
            "total_cost": round(total, 2) if (rates_model or monthly_cost is not None) else None,
            "snapshot_count": n,
            "method": method,
        })
    return {"month": month, "projected": start <= now < end, "days_in_month": days_in_month,
            "clusters": clusters_out, "rows": rows}


def snapshot_count(session: Session) -> int:
    return session.scalar(select(func.count(Snapshot.id))) or 0
