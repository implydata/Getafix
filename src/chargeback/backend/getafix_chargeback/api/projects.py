# Copyright 2026 Imply Data, Inc.
# SPDX-License-Identifier: Apache-2.0
"""Projects (stakeholders / cost centres) and their quotas."""

from __future__ import annotations

from fastapi import APIRouter, Depends, HTTPException
from sqlalchemy import select, update
from sqlalchemy.exc import IntegrityError
from sqlalchemy.orm import Session

from ..db import get_session
from ..models import Cluster, Department, EntityMetadata, Project, Quota
from ..schemas import ProjectIn, ProjectOut, QuotaIn, QuotaOut

router = APIRouter(prefix="/api/projects", tags=["projects"])


def _get(session: Session, project_id: int) -> Project:
    p = session.get(Project, project_id)
    if not p:
        raise HTTPException(404, "Project not found")
    return p


def _check_department(session: Session, department_id: int | None) -> None:
    if department_id is not None and not session.get(Department, department_id):
        raise HTTPException(422, f"Department {department_id} does not exist")


def validate_quotas(session: Session, body: list[QuotaIn]) -> None:
    seen = set()
    for q in body:
        key = (q.metric, q.cluster_id)
        if key in seen:
            raise HTTPException(422, f"Duplicate quota for {q.metric} on the same scope")
        seen.add(key)
        if q.cluster_id is not None and not session.get(Cluster, q.cluster_id):
            raise HTTPException(422, f"Cluster {q.cluster_id} does not exist")


def _commit(session: Session) -> None:
    try:
        session.commit()
    except IntegrityError as e:
        session.rollback()
        raise HTTPException(409, "A project with that name already exists") from e


@router.get("", response_model=list[ProjectOut])
def list_projects(session: Session = Depends(get_session)):
    return session.scalars(select(Project).order_by(Project.name)).all()


@router.post("", response_model=ProjectOut, status_code=201)
def create_project(body: ProjectIn, session: Session = Depends(get_session)):
    _check_department(session, body.department_id)
    p = Project(**body.model_dump())
    session.add(p)
    _commit(session)
    return p


@router.put("/{project_id}", response_model=ProjectOut)
def update_project(project_id: int, body: ProjectIn, session: Session = Depends(get_session)):
    _check_department(session, body.department_id)
    p = _get(session, project_id)
    for k, v in body.model_dump().items():
        setattr(p, k, v)
    _commit(session)
    return p


@router.delete("/{project_id}", status_code=204)
def delete_project(project_id: int, session: Session = Depends(get_session)):
    project = _get(session, project_id)
    # Done here as well as by ON DELETE SET NULL, which SQLite does not enforce by default.
    session.execute(update(EntityMetadata).where(EntityMetadata.project_id == project_id).values(project_id=None))
    session.execute(update(Cluster).where(Cluster.owner_project_id == project_id).values(owner_project_id=None))
    session.delete(project)
    session.commit()


@router.get("/{project_id}/quotas", response_model=list[QuotaOut])
def list_quotas(project_id: int, session: Session = Depends(get_session)):
    return _get(session, project_id).quotas


@router.put("/{project_id}/quotas", response_model=list[QuotaOut])
def replace_quotas(project_id: int, body: list[QuotaIn], session: Session = Depends(get_session)):
    """Replace the project's full set of quotas."""
    p = _get(session, project_id)
    validate_quotas(session, body)
    p.quotas = [Quota(**q.model_dump()) for q in body]
    session.commit()
    return p.quotas
