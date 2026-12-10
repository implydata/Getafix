# Copyright 2026 Imply Data, Inc.
# SPDX-License-Identifier: Apache-2.0
"""Departments (groups of projects) and their quotas."""

from __future__ import annotations

from fastapi import APIRouter, Depends, HTTPException
from sqlalchemy import select, update
from sqlalchemy.exc import IntegrityError
from sqlalchemy.orm import Session

from ..db import get_session
from ..models import Department, DepartmentQuota, Project
from ..schemas import DepartmentIn, DepartmentOut, DepartmentQuotaOut, QuotaIn
from .projects import validate_quotas

router = APIRouter(prefix="/api/departments", tags=["departments"])


def _get(session: Session, department_id: int) -> Department:
    d = session.get(Department, department_id)
    if not d:
        raise HTTPException(404, "Department not found")
    return d


def _commit(session: Session) -> None:
    try:
        session.commit()
    except IntegrityError as e:
        session.rollback()
        raise HTTPException(409, "A department with that name already exists") from e


@router.get("", response_model=list[DepartmentOut])
def list_departments(session: Session = Depends(get_session)):
    return session.scalars(select(Department).order_by(Department.name)).all()


@router.post("", response_model=DepartmentOut, status_code=201)
def create_department(body: DepartmentIn, session: Session = Depends(get_session)):
    d = Department(**body.model_dump())
    session.add(d)
    _commit(session)
    return d


@router.put("/{department_id}", response_model=DepartmentOut)
def update_department(department_id: int, body: DepartmentIn, session: Session = Depends(get_session)):
    d = _get(session, department_id)
    for k, v in body.model_dump().items():
        setattr(d, k, v)
    _commit(session)
    return d


@router.delete("/{department_id}", status_code=204)
def delete_department(department_id: int, session: Session = Depends(get_session)):
    """Delete the department; its projects are kept, without a department."""
    d = _get(session, department_id)
    session.execute(update(Project).where(Project.department_id == department_id).values(department_id=None))
    session.delete(d)
    session.commit()


@router.get("/{department_id}/quotas", response_model=list[DepartmentQuotaOut])
def list_quotas(department_id: int, session: Session = Depends(get_session)):
    return _get(session, department_id).quotas


@router.put("/{department_id}/quotas", response_model=list[DepartmentQuotaOut])
def replace_quotas(department_id: int, body: list[QuotaIn], session: Session = Depends(get_session)):
    """Replace the department's full set of quotas (limits on the sum over its projects)."""
    d = _get(session, department_id)
    validate_quotas(session, body)
    d.quotas = [DepartmentQuota(**q.model_dump()) for q in body]
    session.commit()
    return d.quotas
