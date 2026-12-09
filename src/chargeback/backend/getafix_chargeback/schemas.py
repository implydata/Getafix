# Copyright 2026 Imply Data, Inc.
# SPDX-License-Identifier: Apache-2.0
"""Request and response models for the REST API."""

from __future__ import annotations

from datetime import datetime
from typing import Literal

from pydantic import BaseModel, ConfigDict, Field, field_validator

from .metrics import ALLOCATABLE_KEYS, PROJECT_METRIC_KEYS

AuthType = Literal["none", "basic", "bearer"]
Deployment = Literal["shared", "dedicated"]
EntityType = Literal["datasource", "supervisor", "service"]


class ConnectionIn(BaseModel):
    router_url: str = Field(min_length=1, max_length=512)
    auth_type: AuthType = "none"
    username: str | None = None
    # Password (basic) or token (bearer). Omit on update to keep the stored value.
    secret: str | None = None
    verify_tls: bool = True
    ca_bundle_path: str | None = None

    @field_validator("router_url")
    @classmethod
    def _url(cls, v: str) -> str:
        v = v.strip().rstrip("/")
        if not v.startswith(("http://", "https://")):
            raise ValueError("Router URL must start with http:// or https://")
        return v


class ClusterIn(ConnectionIn):
    name: str = Field(min_length=1, max_length=128)
    description: str | None = None
    deployment: Deployment = "shared"
    owner_project_id: int | None = None
    monthly_cost: float | None = Field(default=None, ge=0)
    currency: str = Field(default="USD", max_length=8)
    allocation_metric: str = "replicated_storage_bytes"

    @field_validator("allocation_metric")
    @classmethod
    def _metric(cls, v: str) -> str:
        if v not in ALLOCATABLE_KEYS:
            raise ValueError(f"allocation_metric must be one of {ALLOCATABLE_KEYS}")
        return v


class ClusterOut(BaseModel):
    model_config = ConfigDict(from_attributes=True)

    id: int
    name: str
    description: str | None
    router_url: str
    auth_type: str
    username: str | None
    has_secret: bool
    verify_tls: bool
    ca_bundle_path: str | None
    deployment: str
    owner_project_id: int | None
    monthly_cost: float | None
    currency: str
    allocation_metric: str
    created_at: datetime
    last_collected_at: datetime | None
    last_status: str | None
    last_error: str | None


class TestResult(BaseModel):
    ok: bool
    version: str | None = None
    message: str


class OwnerIn(BaseModel):
    """Fields shared by departments and projects."""

    name: str = Field(min_length=1, max_length=128)
    description: str | None = None
    owner_name: str | None = None
    owner_email: str | None = None
    cost_center: str | None = None
    labels: dict[str, str] = Field(default_factory=dict)


class DepartmentIn(OwnerIn):
    pass


class DepartmentOut(DepartmentIn):
    model_config = ConfigDict(from_attributes=True)

    id: int
    created_at: datetime


class ProjectIn(OwnerIn):
    department_id: int | None = None


class ProjectOut(ProjectIn):
    model_config = ConfigDict(from_attributes=True)

    id: int
    created_at: datetime


class QuotaIn(BaseModel):
    metric: str
    cluster_id: int | None = None
    limit_value: float = Field(ge=0)
    warn_pct: float = Field(default=80.0, gt=0, le=100)

    @field_validator("metric")
    @classmethod
    def _metric(cls, v: str) -> str:
        if v not in PROJECT_METRIC_KEYS:
            raise ValueError(f"metric must be one of {PROJECT_METRIC_KEYS}")
        return v


class QuotaOut(QuotaIn):
    model_config = ConfigDict(from_attributes=True)

    id: int
    project_id: int


class DepartmentQuotaOut(QuotaIn):
    model_config = ConfigDict(from_attributes=True)

    id: int
    department_id: int


class EntityIn(BaseModel):
    entity_type: EntityType
    entity_name: str = Field(min_length=1, max_length=255)
    project_id: int | None = None
    labels: dict[str, str] = Field(default_factory=dict)
    notes: str | None = None


class BulkAssignIn(BaseModel):
    entity_type: EntityType
    entity_names: list[str] = Field(min_length=1)
    project_id: int | None = None
