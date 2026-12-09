# Copyright 2026 Imply Data, Inc.
# SPDX-License-Identifier: Apache-2.0
"""In-place upgrades for databases created by earlier versions.

create_all() adds new tables but never changes existing ones, so column additions live here. Each step
checks the live schema first, so running it on every start is safe. Replace with Alembic once the model
settles.
"""

from __future__ import annotations

import logging

from sqlalchemy import Engine, inspect, text

log = logging.getLogger(__name__)


def _add_project_department(engine: Engine) -> None:
    columns = {c["name"] for c in inspect(engine).get_columns("cb_project")}
    if "department_id" in columns:
        return
    dialect = engine.dialect.name
    if dialect == "mysql":
        # InnoDB ignores inline REFERENCES, so the constraint must be added explicitly.
        ddl = ("ALTER TABLE cb_project ADD COLUMN department_id INTEGER NULL, "
               "ADD CONSTRAINT fk_cb_project_department FOREIGN KEY (department_id) "
               "REFERENCES cb_department (id) ON DELETE SET NULL")
    else:  # postgresql, sqlite
        ddl = ("ALTER TABLE cb_project ADD COLUMN department_id INTEGER "
               "REFERENCES cb_department (id) ON DELETE SET NULL")
    with engine.begin() as conn:
        conn.execute(text(ddl))
    log.info("Upgraded schema: added cb_project.department_id")


STEPS = [_add_project_department]


def upgrade(engine: Engine) -> None:
    for step in STEPS:
        step(engine)
