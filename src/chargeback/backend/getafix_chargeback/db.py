# Copyright 2026 Imply Data, Inc.
# SPDX-License-Identifier: Apache-2.0
"""Database engine and session handling. Supports PostgreSQL and MySQL (and SQLite for development)."""

from __future__ import annotations

from collections.abc import Iterator
from functools import lru_cache

from sqlalchemy import Engine, create_engine
from sqlalchemy.orm import DeclarativeBase, Session, sessionmaker

from .config import get_settings


class Base(DeclarativeBase):
    pass


@lru_cache
def get_engine() -> Engine:
    url = get_settings().database_url()
    kwargs: dict = {"pool_pre_ping": True}
    if url.get_backend_name() == "sqlite":
        kwargs["connect_args"] = {"check_same_thread": False}
    else:
        kwargs["pool_recycle"] = 1800  # MySQL drops idle connections after wait_timeout
    return create_engine(url, **kwargs)


@lru_cache
def _sessionmaker() -> sessionmaker[Session]:
    return sessionmaker(bind=get_engine(), expire_on_commit=False)


def new_session() -> Session:
    return _sessionmaker()()


def get_session() -> Iterator[Session]:
    """FastAPI dependency."""
    with new_session() as session:
        yield session


def init_db() -> None:
    from . import migrations, models  # noqa: F401  register tables

    Base.metadata.create_all(get_engine())
    migrations.upgrade(get_engine())


def backend_name() -> str:
    return get_engine().url.get_backend_name()
