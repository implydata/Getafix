# Copyright 2026 Imply Data, Inc.
# SPDX-License-Identifier: Apache-2.0
"""Minimal Druid HTTP client supporting unauthenticated, basic and bearer-token access."""

from __future__ import annotations

import os
from typing import Any
from urllib.parse import urlsplit

import requests

AUTH_TYPES = ("none", "basic", "bearer")


class DruidError(Exception):
    def __init__(self, message: str, status: int | None = None):
        super().__init__(message)
        self.status = status


class DruidClient:
    def __init__(
        self,
        base_url: str,
        auth_type: str = "none",
        username: str | None = None,
        secret: str | None = None,
        verify_tls: bool = True,
        ca_bundle_path: str | None = None,
        timeout: int = 60,
    ):
        if auth_type not in AUTH_TYPES:
            raise ValueError(f"auth_type must be one of {AUTH_TYPES}")
        self.base_url = base_url.rstrip("/")
        self.timeout = timeout
        self.session = requests.Session()
        self.session.verify = ca_bundle_path or verify_tls
        if auth_type == "basic":
            if not username:
                raise ValueError("Basic authentication needs a username")
            self.session.auth = (username, secret or "")
        elif auth_type == "bearer":
            if not secret:
                raise ValueError("Bearer authentication needs a token")
            self.session.headers["Authorization"] = f"Bearer {secret}"

    def _request(self, method: str, path: str, **kwargs) -> Any:
        url = self.base_url + path
        try:
            resp = self.session.request(method, url, timeout=self.timeout, **kwargs)
        except requests.exceptions.SSLError as e:
            raise DruidError(f"TLS error talking to {url}: {e}") from e
        except requests.exceptions.ConnectionError as e:
            raise DruidError(f"Cannot reach {url}: {_reason(e)}{_container_hint(url)}") from e
        except requests.exceptions.RequestException as e:
            raise DruidError(f"Cannot reach {url}: {e}") from e
        if resp.status_code in (401, 403):
            raise DruidError(
                f"{method} {path} was refused ({resp.status_code}): check credentials and permissions",
                resp.status_code,
            )
        if not resp.ok:
            raise DruidError(f"{method} {path} failed ({resp.status_code}): {_error_text(resp)}", resp.status_code)
        if not resp.content:
            return None
        try:
            return resp.json()
        except ValueError as e:
            raise DruidError(f"{method} {path} did not return JSON") from e

    def get(self, path: str) -> Any:
        return self._request("GET", path)

    def post(self, path: str, body: Any) -> Any:
        return self._request("POST", path, json=body)

    def sql(self, query: str) -> list[dict]:
        return self.post("/druid/v2/sql", {"query": query, "resultFormat": "object"}) or []

    def status(self) -> dict:
        return self.get("/status") or {}


def _error_text(resp: requests.Response) -> str:
    try:
        body = resp.json()
    except ValueError:
        return resp.text[:500]
    if isinstance(body, dict):
        for key in ("errorMessage", "error", "message"):
            if body.get(key):
                return str(body[key])
    return str(body)[:500]


def _reason(e: Exception) -> str:
    text = str(e)
    for marker in ("Connection refused", "Name or service not known", "nodename nor servname",
                   "timed out", "No route to host"):
        if marker in text:
            return marker.lower()
    return text


def _container_hint(url: str) -> str:
    """Inside a container, localhost is the container itself, not the machine running Druid."""
    host = urlsplit(url).hostname or ""
    if host in ("localhost", "127.0.0.1", "::1") and os.path.exists("/.dockerenv"):
        return (". This app is running in a container, where localhost is the container itself. "
                "For Druid on the Docker host, use host.docker.internal instead of localhost.")
    return ""
