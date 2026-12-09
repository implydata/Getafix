# Copyright 2026 Imply Data, Inc.
# SPDX-License-Identifier: Apache-2.0
"""Symmetric encryption for Druid credentials stored in the metadata database."""

from __future__ import annotations

import base64
import hashlib
import logging
import os
from functools import lru_cache
from pathlib import Path

from cryptography.fernet import Fernet, InvalidToken

from .config import get_settings

log = logging.getLogger(__name__)


def _derive(secret: str) -> bytes:
    return base64.urlsafe_b64encode(hashlib.sha256(secret.encode()).digest())


@lru_cache
def _fernet() -> Fernet:
    settings = get_settings()
    if settings.secret_key:
        return Fernet(_derive(settings.secret_key))
    path = Path(settings.secret_key_file).expanduser()
    if not path.exists():
        path.parent.mkdir(parents=True, exist_ok=True)
        path.write_text(Fernet.generate_key().decode())
        os.chmod(path, 0o600)
        log.warning(
            "CHARGEBACK_SECRET_KEY is not set; generated a key at %s. "
            "Set CHARGEBACK_SECRET_KEY in production so credentials survive redeploys.",
            path,
        )
    return Fernet(_derive(path.read_text().strip()))


def encrypt(value: str | None) -> str | None:
    if not value:
        return None
    return _fernet().encrypt(value.encode()).decode()


def decrypt(value: str | None) -> str | None:
    if not value:
        return None
    try:
        return _fernet().decrypt(value.encode()).decode()
    except InvalidToken as e:
        raise RuntimeError(
            "Stored Druid credential cannot be decrypted: CHARGEBACK_SECRET_KEY has changed. "
            "Re-enter the cluster's password or token."
        ) from e
