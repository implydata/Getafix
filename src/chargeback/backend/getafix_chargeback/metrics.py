# Copyright 2026 Imply Data, Inc.
# SPDX-License-Identifier: Apache-2.0
"""Catalog of the usage metrics the collector records and projects can be held to."""

from __future__ import annotations

from dataclasses import asdict, dataclass


@dataclass(frozen=True)
class Metric:
    key: str
    label: str
    unit: str  # bytes | count | slots | hours
    description: str
    quotable: bool = True
    allocatable: bool = True


PROJECT_METRICS: list[Metric] = [
    Metric("storage_bytes", "Storage", "bytes",
           "Size of published, non-overshadowed segments (one copy)."),
    Metric("replicated_storage_bytes", "Replicated storage", "bytes",
           "Segment size multiplied by the replicas currently loaded on Historicals."),
    Metric("segment_count", "Segments", "count", "Published, non-overshadowed segments."),
    Metric("row_count", "Rows", "count", "Rows across published segments."),
    Metric("ingest_task_slots", "Ingestion task slots", "slots",
           "Task slots reserved by running streaming supervisors (taskCount x replicas)."),
    Metric("running_tasks", "Running tasks", "count",
           "Tasks running at collection time (streaming, batch and compaction)."),
    Metric("task_hours_24h", "Task hours (24h)", "hours",
           "Duration of tasks completed in the 24 hours before collection."),
    Metric("datasource_count", "Datasources", "count", "Datasources attributed to the project.",
           allocatable=False),
]

CLUSTER_METRICS: list[Metric] = [
    Metric("storage_capacity_bytes", "Storage capacity", "bytes",
           "Sum of max_size over data servers.", quotable=False, allocatable=False),
    Metric("storage_used_bytes", "Storage used", "bytes",
           "Sum of curr_size over data servers.", quotable=False, allocatable=False),
    Metric("task_slot_capacity", "Task slot capacity", "slots",
           "Total worker capacity reported by the Overlord.", quotable=False, allocatable=False),
    Metric("task_slots_used", "Task slots used", "slots",
           "Worker capacity in use at collection time.", quotable=False, allocatable=False),
]

PROJECT_METRIC_KEYS = [m.key for m in PROJECT_METRICS]
ALLOCATABLE_KEYS = [m.key for m in PROJECT_METRICS if m.allocatable]


def catalog() -> dict:
    return {
        "project": [asdict(m) for m in PROJECT_METRICS],
        "cluster": [asdict(m) for m in CLUSTER_METRICS],
    }
