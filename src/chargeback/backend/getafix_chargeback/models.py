# Copyright 2026 Imply Data, Inc.
# SPDX-License-Identifier: Apache-2.0
"""ORM models. Column types are chosen to work identically on PostgreSQL and MySQL."""

from __future__ import annotations

from datetime import datetime, timezone

from sqlalchemy import (
    JSON,
    BigInteger,
    Boolean,
    DateTime,
    Float,
    ForeignKey,
    Integer,
    Numeric,
    String,
    Text,
    UniqueConstraint,
)
from sqlalchemy.orm import Mapped, mapped_column, relationship

from .db import Base

# BIGINT autoincrement keys on Postgres/MySQL; SQLite only autoincrements INTEGER.
BigId = BigInteger().with_variant(Integer(), "sqlite")


def utcnow() -> datetime:
    return datetime.now(timezone.utc).replace(tzinfo=None)


class Department(Base):
    """A group of projects: usage, quotas and cost roll up from its projects."""

    __tablename__ = "cb_department"

    id: Mapped[int] = mapped_column(Integer, primary_key=True)
    name: Mapped[str] = mapped_column(String(128), unique=True)
    description: Mapped[str | None] = mapped_column(Text)
    owner_name: Mapped[str | None] = mapped_column(String(255))
    owner_email: Mapped[str | None] = mapped_column(String(255))
    cost_center: Mapped[str | None] = mapped_column(String(128))
    labels: Mapped[dict] = mapped_column(JSON, default=dict)
    created_at: Mapped[datetime] = mapped_column(DateTime, default=utcnow)

    quotas: Mapped[list[DepartmentQuota]] = relationship(
        back_populates="department", cascade="all, delete-orphan", passive_deletes=True
    )


class Project(Base):
    """A stakeholder or cost centre that owns datasources, services or whole clusters."""

    __tablename__ = "cb_project"

    id: Mapped[int] = mapped_column(Integer, primary_key=True)
    name: Mapped[str] = mapped_column(String(128), unique=True)
    # Added after 0.1.0; existing databases get it from migrations.upgrade().
    department_id: Mapped[int | None] = mapped_column(
        ForeignKey("cb_department.id", ondelete="SET NULL")
    )
    description: Mapped[str | None] = mapped_column(Text)
    owner_name: Mapped[str | None] = mapped_column(String(255))
    owner_email: Mapped[str | None] = mapped_column(String(255))
    cost_center: Mapped[str | None] = mapped_column(String(128))
    labels: Mapped[dict] = mapped_column(JSON, default=dict)
    created_at: Mapped[datetime] = mapped_column(DateTime, default=utcnow)

    quotas: Mapped[list[Quota]] = relationship(
        back_populates="project", cascade="all, delete-orphan", passive_deletes=True
    )


class Cluster(Base):
    """A Druid cluster reachable through its Router (or any service that proxies the APIs)."""

    __tablename__ = "cb_cluster"

    id: Mapped[int] = mapped_column(Integer, primary_key=True)
    name: Mapped[str] = mapped_column(String(128), unique=True)
    description: Mapped[str | None] = mapped_column(Text)
    router_url: Mapped[str] = mapped_column(String(512))
    auth_type: Mapped[str] = mapped_column(String(16), default="none")  # none | basic | bearer
    username: Mapped[str | None] = mapped_column(String(255))
    secret_encrypted: Mapped[str | None] = mapped_column(Text)
    verify_tls: Mapped[bool] = mapped_column(Boolean, default=True)
    ca_bundle_path: Mapped[str | None] = mapped_column(String(1024))

    # shared: usage is attributed per datasource. dedicated: everything belongs to owner_project.
    deployment: Mapped[str] = mapped_column(String(16), default="shared")
    owner_project_id: Mapped[int | None] = mapped_column(
        ForeignKey("cb_project.id", ondelete="SET NULL")
    )
    monthly_cost: Mapped[float | None] = mapped_column(Numeric(14, 2))
    currency: Mapped[str] = mapped_column(String(8), default="USD")
    allocation_metric: Mapped[str] = mapped_column(String(64), default="replicated_storage_bytes")

    # Pricing. allocate: split monthly_cost by allocation_metric. rates: charge usage at unit rates.
    # Added after 0.1.0; existing databases get these from migrations.upgrade().
    pricing_model: Mapped[str] = mapped_column(String(16), default="allocate")
    storage_rate: Mapped[float | None] = mapped_column(Numeric(18, 6))  # per GB-month
    storage_rate_metric: Mapped[str] = mapped_column(String(64), default="replicated_storage_bytes")
    # Per-tier rate per GB-month of loaded storage; tiers not listed use storage_rate.
    storage_tier_rates: Mapped[dict | None] = mapped_column(JSON, default=dict)
    slot_rate: Mapped[float | None] = mapped_column(Numeric(18, 6))  # per reserved task-slot-month
    task_hour_rate: Mapped[float | None] = mapped_column(Numeric(18, 6))  # per task-hour

    created_at: Mapped[datetime] = mapped_column(DateTime, default=utcnow)
    last_collected_at: Mapped[datetime | None] = mapped_column(DateTime)
    last_status: Mapped[str | None] = mapped_column(String(16))
    last_error: Mapped[str | None] = mapped_column(Text)


class EntityMetadata(Base):
    """User-maintained metadata for a datasource, supervisor or service on a cluster."""

    __tablename__ = "cb_entity"
    __table_args__ = (UniqueConstraint("cluster_id", "entity_type", "entity_name"),)

    id: Mapped[int] = mapped_column(Integer, primary_key=True)
    cluster_id: Mapped[int] = mapped_column(ForeignKey("cb_cluster.id", ondelete="CASCADE"))
    entity_type: Mapped[str] = mapped_column(String(32))  # datasource | supervisor | service
    entity_name: Mapped[str] = mapped_column(String(255))
    project_id: Mapped[int | None] = mapped_column(ForeignKey("cb_project.id", ondelete="SET NULL"))
    labels: Mapped[dict] = mapped_column(JSON, default=dict)
    notes: Mapped[str | None] = mapped_column(Text)
    updated_at: Mapped[datetime] = mapped_column(DateTime, default=utcnow, onupdate=utcnow)


class Quota(Base):
    """A limit on one usage metric for a project, on one cluster or across all clusters."""

    __tablename__ = "cb_quota"

    id: Mapped[int] = mapped_column(Integer, primary_key=True)
    project_id: Mapped[int] = mapped_column(ForeignKey("cb_project.id", ondelete="CASCADE"))
    cluster_id: Mapped[int | None] = mapped_column(ForeignKey("cb_cluster.id", ondelete="CASCADE"))
    metric: Mapped[str] = mapped_column(String(64))
    limit_value: Mapped[float] = mapped_column(Float)
    warn_pct: Mapped[float] = mapped_column(Float, default=80.0)

    project: Mapped[Project] = relationship(back_populates="quotas")


class DepartmentQuota(Base):
    """A limit on one usage metric summed over all of a department's projects."""

    __tablename__ = "cb_department_quota"

    id: Mapped[int] = mapped_column(Integer, primary_key=True)
    department_id: Mapped[int] = mapped_column(ForeignKey("cb_department.id", ondelete="CASCADE"))
    cluster_id: Mapped[int | None] = mapped_column(ForeignKey("cb_cluster.id", ondelete="CASCADE"))
    metric: Mapped[str] = mapped_column(String(64))
    limit_value: Mapped[float] = mapped_column(Float)
    warn_pct: Mapped[float] = mapped_column(Float, default=80.0)

    department: Mapped[Department] = relationship(back_populates="quotas")


class Snapshot(Base):
    """One usage collection run against a cluster."""

    __tablename__ = "cb_snapshot"

    id: Mapped[int] = mapped_column(BigId, primary_key=True)
    cluster_id: Mapped[int] = mapped_column(
        ForeignKey("cb_cluster.id", ondelete="CASCADE"), index=True
    )
    collected_at: Mapped[datetime] = mapped_column(DateTime, default=utcnow, index=True)
    status: Mapped[str] = mapped_column(String(16))  # ok | partial | error
    error: Mapped[str | None] = mapped_column(Text)
    duration_ms: Mapped[int | None] = mapped_column(Integer)


class UsageRecord(Base):
    """One metric value for one entity in a snapshot (long format)."""

    __tablename__ = "cb_usage"

    id: Mapped[int] = mapped_column(BigId, primary_key=True)
    snapshot_id: Mapped[int] = mapped_column(
        ForeignKey("cb_snapshot.id", ondelete="CASCADE"), index=True
    )
    entity_type: Mapped[str] = mapped_column(String(32))  # cluster | datasource | supervisor | service
    entity_name: Mapped[str] = mapped_column(String(255))
    parent_name: Mapped[str | None] = mapped_column(String(255))  # datasource of a supervisor
    metric: Mapped[str] = mapped_column(String(64))
    value: Mapped[float] = mapped_column(Float)
