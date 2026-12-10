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

/** A unit price, e.g. "€0.10 / GB-month". Keeps up to 4 decimals for small per-GB rates. */
export function formatRate(n: number | null | undefined, currency: string, unit: string): string {
  if (n == null) return '';
  let money: string;
  try {
    money = n.toLocaleString(undefined, { style: 'currency', currency, minimumFractionDigits: 2, maximumFractionDigits: 4 });
  } catch {
    money = `${n} ${currency}`;
  }
  return `${money} / ${unit}`;
}

/** Plain GB figure for chargeback tables (GB = 1024³ bytes, as elsewhere in the app). */
export function formatGb(gb: number | null | undefined): string {
  if (gb == null) return '–';
  return `${gb.toLocaleString(undefined, { maximumFractionDigits: gb < 10 ? 2 : 0 })} GB`;
}
