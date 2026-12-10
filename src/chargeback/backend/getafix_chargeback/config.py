# Copyright 2026 Imply Data, Inc.
# SPDX-License-Identifier: Apache-2.0
"""Runtime configuration, read from CHARGEBACK_* environment variables or a .env file."""

from __future__ import annotations

from functools import lru_cache
from typing import Literal

from pydantic_settings import BaseSettings, SettingsConfigDict
from sqlalchemy.engine import URL, make_url

DRIVERS = {
    "postgres": "postgresql+psycopg",
    "mysql": "mysql+pymysql",
    "sqlite": "sqlite",
}
DEFAULT_PORTS = {"postgres": 5432, "mysql": 3306}


class Settings(BaseSettings):
    model_config = SettingsConfigDict(env_prefix="CHARGEBACK_", env_file=".env", extra="ignore")

    # Either give a full SQLAlchemy URL...
    db_url: str | None = None
    # ...or the individual parts. db_type picks the metadata store.
    db_type: Literal["postgres", "mysql", "sqlite"] = "postgres"
    db_host: str = "localhost"
    db_port: int | None = None
    db_user: str = "chargeback"
    db_password: str = ""
    db_name: str = "chargeback"  # for sqlite: the file path

    # Used to encrypt stored Druid credentials. Required outside of local development.
    secret_key: str | None = None
    secret_key_file: str = "~/.getafix/chargeback.key"

    # Minutes between automatic usage collections. 0 disables the scheduler.
    collect_interval_minutes: int = 60
    druid_timeout_seconds: int = 60

    # Built frontend to serve at /. Defaults to ../frontend/dist when present.
    static_dir: str | None = None

    def database_url(self) -> URL:
        if self.db_url:
            return make_url(self.db_url)
        if self.db_type == "sqlite":
            return URL.create("sqlite", database=self.db_name)
        return URL.create(
            DRIVERS[self.db_type],
            username=self.db_user,
            password=self.db_password or None,
            host=self.db_host,
            port=self.db_port or DEFAULT_PORTS[self.db_type],
            database=self.db_name,
        )


@lru_cache
def get_settings() -> Settings:
    return Settings()
