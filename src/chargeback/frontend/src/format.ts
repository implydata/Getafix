// Copyright 2026 Imply Data, Inc.
// SPDX-License-Identifier: Apache-2.0
import type { MetricDef } from './api';

const BYTE_UNITS = ['B', 'KB', 'MB', 'GB', 'TB', 'PB'];

export function formatBytes(bytes: number | undefined | null): string {
  if (bytes == null || !Number.isFinite(bytes)) return '–';
  let v = bytes;
  let i = 0;
  while (Math.abs(v) >= 1024 && i < BYTE_UNITS.length - 1) {
    v /= 1024;
    i++;
  }
  return `${v.toLocaleString(undefined, { maximumFractionDigits: v < 10 && i > 0 ? 2 : 1 })} ${BYTE_UNITS[i]}`;
}

export function formatNumber(n: number | undefined | null, digits = 0): string {
  if (n == null || !Number.isFinite(n)) return '–';
  if (Math.abs(n) >= 1e6) return n.toLocaleString(undefined, { notation: 'compact', maximumFractionDigits: 1 });
  return n.toLocaleString(undefined, { maximumFractionDigits: digits });
}

export function formatValue(unit: MetricDef['unit'] | undefined, n: number | undefined | null): string {
  if (unit === 'bytes') return formatBytes(n);
  if (unit === 'hours') return `${formatNumber(n, 1)} h`;
  return formatNumber(n);
}

export function formatMoney(n: number | null | undefined, currency: string): string {
  if (n == null) return '–';
  try {
    return n.toLocaleString(undefined, { style: 'currency', currency, maximumFractionDigits: 2 });
  } catch {
    return `${n.toFixed(2)} ${currency}`;
  }
}

export function formatPct(p: number | null | undefined): string {
  if (p == null || !Number.isFinite(p)) return '–';
  return `${p.toLocaleString(undefined, { maximumFractionDigits: p < 10 ? 1 : 0 })}%`;
}

export function formatTime(iso: string | null | undefined): string {
  if (!iso) return 'Never';
  // The API returns naive UTC timestamps.
  const d = new Date(iso.endsWith('Z') ? iso : `${iso}Z`);
  return d.toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'short' });
}

export const BYTE_SCALES = [
  { label: 'GB', factor: 1024 ** 3 },
  { label: 'TB', factor: 1024 ** 4 },
  { label: 'PB', factor: 1024 ** 5 },
];
