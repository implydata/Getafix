// Copyright 2026 Imply Data, Inc.
// SPDX-License-Identifier: Apache-2.0
import { useEffect, useState } from 'react';
import { api, type MetricDef } from '../api';

let cache: Promise<{ project: MetricDef[]; cluster: MetricDef[] }> | null = null;

export function useMetricCatalog() {
  const [defs, setDefs] = useState<{ project: MetricDef[]; cluster: MetricDef[] } | null>(null);
  useEffect(() => {
    cache ??= api.metrics();
    cache.then(setDefs).catch(() => {
      cache = null;
    });
  }, []);
  const byKey = new Map<string, MetricDef>();
  defs?.project.forEach((m) => byKey.set(m.key, m));
  defs?.cluster.forEach((m) => byKey.set(m.key, m));
  return { defs, byKey };
}
