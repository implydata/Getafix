# Copyright 2026 Imply Data, Inc.
# SPDX-License-Identifier: Apache-2.0
"""Usage summary, chargeback report and metadata endpoints."""

from __future__ import annotations

import csv
import io
from datetime import date

from fastapi import APIRouter, Depends, HTTPException, Query
from fastapi.responses import StreamingResponse
from sqlalchemy.orm import Session

from .. import __version__
from ..db import backend_name, get_session
from ..metrics import catalog
from ..usage import chargeback, snapshot_count, summary

router = APIRouter(prefix="/api", tags=["reports"])

MONTH = Query(default=None, pattern=r"^\d{4}-\d{2}$", description="YYYY-MM; defaults to this month")


def _month(month: str | None) -> str:
    month = month or date.today().strftime("%Y-%m")
    if not 1 <= int(month[5:]) <= 12:
        raise HTTPException(422, "month must be YYYY-MM")
    return month


@router.get("/health")
def health(session: Session = Depends(get_session)):
    return {"ok": True, "version": __version__, "database": backend_name(),
            "snapshots": snapshot_count(session)}


@router.get("/metrics")
def metric_catalog():
    return catalog()


@router.get("/usage/summary")
def usage_summary(session: Session = Depends(get_session)):
    return summary(session)


@router.get("/chargeback")
def chargeback_report(month: str | None = MONTH, session: Session = Depends(get_session)):
    return chargeback(session, _month(month))


@router.get("/chargeback.csv")
def chargeback_csv(month: str | None = MONTH, session: Session = Depends(get_session)):
    report = chargeback(session, _month(month))
    by_cluster = {c["id"]: c for c in report["clusters"]}
    buf = io.StringIO()
    w = csv.writer(buf)
    w.writerow(["month", "cluster", "department", "project", "pricing_model", "allocation_metric",
                "avg_value", "share", "storage_gb", "task_slots", "task_hours",
                "storage_cost", "slot_cost", "task_cost", "cost", "currency", "storage_by_tier"])

    def num(v, digits):
        return "" if v is None else f"{v:.{digits}f}"

    for r in report["rows"]:
        c = by_cluster[r["cluster_id"]]
        w.writerow([report["month"], r["cluster_name"], r["department_name"] or "", r["project_name"],
                    c["pricing_model"], c["allocation_metric"] if c["pricing_model"] == "allocate" else "",
                    num(r["avg_value"], 4), num(r["share"], 6), num(r["storage_gb"], 3),
                    num(r["task_slots"], 3), num(r["task_hours"], 2), num(r["storage_cost"], 2),
                    num(r["slot_cost"], 2), num(r["task_cost"], 2), num(r["cost"], 2), r["currency"],
                    "; ".join(f'{t["tier"]}={t["gb"]:.3f}GB:{num(t["cost"], 2)}'
                              for t in r["storage_by_tier"] or [])])
    buf.seek(0)
    return StreamingResponse(
        iter([buf.getvalue()]), media_type="text/csv",
        headers={"Content-Disposition": f'attachment; filename="chargeback-{report["month"]}.csv"'},
    )
