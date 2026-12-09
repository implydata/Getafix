# Copyright 2026 Imply Data, Inc.
# SPDX-License-Identifier: Apache-2.0
"""Cluster connections, connection tests, collection and per-cluster inventory/metadata."""

from __future__ import annotations

from fastapi import APIRouter, Depends, HTTPException
from sqlalchemy import select
from sqlalchemy.exc import IntegrityError
from sqlalchemy.orm import Session

from ..collector import client_for, run_collection
from ..config import get_settings
from ..db import get_session
from ..druid import DruidClient, DruidError
from ..models import Cluster, EntityMetadata, Project
from ..schemas import BulkAssignIn, ClusterIn, ClusterOut, ConnectionIn, EntityIn, TestResult
from ..usage import inventory
from ..vault import decrypt, encrypt

router = APIRouter(prefix="/api/clusters", tags=["clusters"])


DECIMALS = ("monthly_cost", "storage_rate", "slot_rate", "task_hour_rate")


def _out(c: Cluster) -> ClusterOut:
    data = {k: getattr(c, k) for k in ClusterOut.model_fields if k != "has_secret"}
    for k in DECIMALS:  # Numeric columns come back as Decimal
        data[k] = float(data[k]) if data[k] is not None else None
    data["storage_tier_rates"] = data["storage_tier_rates"] or {}
    return ClusterOut.model_validate({**data, "has_secret": bool(c.secret_encrypted)})


def _get(session: Session, cluster_id: int) -> Cluster:
    c = session.get(Cluster, cluster_id)
    if not c:
        raise HTTPException(404, "Cluster not found")
    return c


def _check_project(session: Session, project_id: int | None) -> None:
    if project_id is not None and not session.get(Project, project_id):
        raise HTTPException(422, f"Project {project_id} does not exist")


def _apply(c: Cluster, body: ClusterIn) -> None:
    previous_auth = c.auth_type
    for k, v in body.model_dump(exclude={"secret"}).items():
        setattr(c, k, v)
    if body.auth_type != previous_auth:
        c.secret_encrypted = None  # never reuse a password as a token or vice versa
    if body.auth_type == "none":
        c.username = None
        return
    if body.auth_type == "bearer":
        c.username = None
    if body.secret:
        c.secret_encrypted = encrypt(body.secret)
    if body.auth_type == "basic" and not c.username:
        raise HTTPException(422, "A username is required for basic authentication")
    if body.auth_type == "bearer" and not c.secret_encrypted:
        raise HTTPException(422, "A bearer token is required")


def _commit(session: Session) -> None:
    try:
        session.commit()
    except IntegrityError as e:
        session.rollback()
        raise HTTPException(409, "A cluster with that name already exists") from e


@router.get("", response_model=list[ClusterOut])
def list_clusters(session: Session = Depends(get_session)):
    return [_out(c) for c in session.scalars(select(Cluster).order_by(Cluster.name))]


@router.post("", response_model=ClusterOut, status_code=201)
def create_cluster(body: ClusterIn, session: Session = Depends(get_session)):
    _check_project(session, body.owner_project_id)
    c = Cluster()
    _apply(c, body)
    session.add(c)
    _commit(session)
    return _out(c)


@router.get("/{cluster_id}", response_model=ClusterOut)
def get_cluster(cluster_id: int, session: Session = Depends(get_session)):
    return _out(_get(session, cluster_id))


@router.put("/{cluster_id}", response_model=ClusterOut)
def update_cluster(cluster_id: int, body: ClusterIn, session: Session = Depends(get_session)):
    _check_project(session, body.owner_project_id)
    c = _get(session, cluster_id)
    _apply(c, body)
    _commit(session)
    return _out(c)


@router.delete("/{cluster_id}", status_code=204)
def delete_cluster(cluster_id: int, session: Session = Depends(get_session)):
    session.delete(_get(session, cluster_id))
    session.commit()


def _test(client: DruidClient) -> TestResult:
    try:
        status = client.status()
        client.sql("SELECT 1")
    except DruidError as e:
        return TestResult(ok=False, message=str(e))
    version = status.get("version")
    return TestResult(ok=True, version=version, message=f"Connected to Druid {version or ''}".strip())


@router.post("/test", response_model=TestResult)
def test_connection(body: ConnectionIn, cluster_id: int | None = None,
                    session: Session = Depends(get_session)):
    """Test connection details before saving. With cluster_id, a blank secret reuses the stored one."""
    secret = body.secret
    if not secret and cluster_id is not None:
        secret = decrypt(_get(session, cluster_id).secret_encrypted)
    try:
        client = DruidClient(body.router_url, body.auth_type, body.username, secret,
                             body.verify_tls, body.ca_bundle_path,
                             timeout=min(get_settings().druid_timeout_seconds, 20))
    except ValueError as e:
        return TestResult(ok=False, message=str(e))
    return _test(client)


@router.post("/{cluster_id}/test", response_model=TestResult)
def test_saved(cluster_id: int, session: Session = Depends(get_session)):
    try:
        return _test(client_for(_get(session, cluster_id)))
    except (ValueError, RuntimeError) as e:
        return TestResult(ok=False, message=str(e))


@router.post("/{cluster_id}/collect")
def collect_now(cluster_id: int, session: Session = Depends(get_session)):
    snap = run_collection(session, _get(session, cluster_id))
    return {"id": snap.id, "status": snap.status, "error": snap.error,
            "collected_at": snap.collected_at, "duration_ms": snap.duration_ms}


@router.get("/{cluster_id}/inventory")
def get_inventory(cluster_id: int, session: Session = Depends(get_session)):
    return inventory(session, _get(session, cluster_id))


def _upsert(session: Session, cluster_id: int, entity_type: str, name: str) -> EntityMetadata:
    m = session.scalars(select(EntityMetadata).where(
        EntityMetadata.cluster_id == cluster_id,
        EntityMetadata.entity_type == entity_type,
        EntityMetadata.entity_name == name,
    )).first()
    if not m:
        m = EntityMetadata(cluster_id=cluster_id, entity_type=entity_type, entity_name=name, labels={})
        session.add(m)
    return m


@router.put("/{cluster_id}/entities")
def put_entity(cluster_id: int, body: EntityIn, session: Session = Depends(get_session)):
    _get(session, cluster_id)
    _check_project(session, body.project_id)
    m = _upsert(session, cluster_id, body.entity_type, body.entity_name)
    m.project_id, m.labels, m.notes = body.project_id, body.labels, body.notes
    session.commit()
    return {"ok": True}


@router.post("/{cluster_id}/entities/bulk")
def bulk_assign(cluster_id: int, body: BulkAssignIn, session: Session = Depends(get_session)):
    _get(session, cluster_id)
    _check_project(session, body.project_id)
    for name in dict.fromkeys(body.entity_names):
        _upsert(session, cluster_id, body.entity_type, name).project_id = body.project_id
    session.commit()
    return {"ok": True, "count": len(set(body.entity_names))}


@router.delete("/{cluster_id}/entities/{entity_type}/{entity_name:path}", status_code=204)
def delete_entity(cluster_id: int, entity_type: str, entity_name: str,
                  session: Session = Depends(get_session)):
    m = session.scalars(select(EntityMetadata).where(
        EntityMetadata.cluster_id == cluster_id,
        EntityMetadata.entity_type == entity_type,
        EntityMetadata.entity_name == entity_name,
    )).first()
    if m:
        session.delete(m)
        session.commit()
