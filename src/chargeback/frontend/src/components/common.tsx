// Copyright 2026 Imply Data, Inc.
// SPDX-License-Identifier: Apache-2.0
import {
  CheckCircledIcon,
  CrossCircledIcon,
  ExclamationTriangleIcon,
  InfoCircledIcon,
} from '@radix-ui/react-icons';
import { Badge, Callout, Flex, Heading, Spinner, Text, Tooltip } from '@radix-ui/themes';
import { type ReactNode, useCallback, useEffect, useState } from 'react';
import type { QuotaStatus } from '../api';
import { formatPct, formatTime } from '../format';

export function PageHeader({ title, subtitle, actions }: { title: string; subtitle?: ReactNode; actions?: ReactNode }) {
  return (
    <div className="page-header">
      <div>
        <Heading size="5">{title}</Heading>
        {subtitle && (
          <Text as="p" size="2" color="gray" mt="1">
            {subtitle}
          </Text>
        )}
      </div>
      {actions && <Flex gap="2">{actions}</Flex>}
    </div>
  );
}

export function Panel({ title, actions, children }: { title?: ReactNode; actions?: ReactNode; children: ReactNode }) {
  return (
    <section className="panel">
      {(title || actions) && (
        <Flex justify="between" align="center" mb="3" gap="3">
          {typeof title === 'string' ? <Heading size="4">{title}</Heading> : title}
          {actions && <Flex gap="2">{actions}</Flex>}
        </Flex>
      )}
      {children}
    </section>
  );
}

export function ErrorCallout({ error }: { error: unknown }) {
  if (!error) return null;
  return (
    <Callout.Root color="red" mb="3">
      <Callout.Icon>
        <ExclamationTriangleIcon />
      </Callout.Icon>
      <Callout.Text>{error instanceof Error ? error.message : String(error)}</Callout.Text>
    </Callout.Root>
  );
}

export function Loading() {
  return (
    <Flex justify="center" p="6">
      <Spinner size="3" />
    </Flex>
  );
}

export function Empty({ children }: { children: ReactNode }) {
  return <div className="empty">{children}</div>;
}

const QUOTA_BADGE: Record<QuotaStatus, { color: 'green' | 'amber' | 'red'; label: string; icon: ReactNode }> = {
  ok: { color: 'green', label: 'Within limit', icon: <CheckCircledIcon /> },
  warning: { color: 'amber', label: 'Near limit', icon: <ExclamationTriangleIcon /> },
  exceeded: { color: 'red', label: 'Over limit', icon: <CrossCircledIcon /> },
};

/** Status is never colour alone: icon and label travel with it. */
export function QuotaBadge({ status }: { status: QuotaStatus }) {
  const s = QUOTA_BADGE[status];
  return (
    <Badge color={s.color} variant="soft">
      {s.icon}
      {s.label}
    </Badge>
  );
}

export function Meter({ pct, status }: { pct: number | null; status?: QuotaStatus | 'neutral' }) {
  const width = Math.max(0, Math.min(100, pct ?? 0));
  return (
    <div
      className="meter"
      data-status={status}
      role="meter"
      aria-valuemin={0}
      aria-valuemax={100}
      aria-valuenow={Math.round(pct ?? 0)}
      aria-label={formatPct(pct)}
    >
      <span style={{ width: `${width}%` }} />
    </div>
  );
}

export function CollectionStatus({ status, at, error }: { status: string | null; at: string | null; error?: string | null }) {
  if (!status) {
    return (
      <Badge color="gray" variant="soft">
        <InfoCircledIcon />
        Not collected
      </Badge>
    );
  }
  const color = status === 'ok' ? 'green' : status === 'partial' ? 'amber' : 'red';
  const icon = status === 'ok' ? <CheckCircledIcon /> : status === 'partial' ? <ExclamationTriangleIcon /> : <CrossCircledIcon />;
  const badge = (
    <Badge color={color} variant="soft">
      {icon}
      {status === 'ok' ? 'Collected' : status === 'partial' ? 'Partial' : 'Failed'} · {formatTime(at)}
    </Badge>
  );
  return error ? (
    <Tooltip content={<span style={{ whiteSpace: 'pre-wrap' }}>{error}</span>}>{badge}</Tooltip>
  ) : (
    badge
  );
}

export function Labels({ labels }: { labels: Record<string, string> }) {
  const entries = Object.entries(labels ?? {});
  if (!entries.length) return null;
  return (
    <span>
      {entries.map(([k, v]) => (
        <span key={k} className="label-pill">
          {k}={v}
        </span>
      ))}
    </span>
  );
}

/** Minimal data hook: load once, reload on demand. */
export function useLoad<T>(load: () => Promise<T>, deps: unknown[] = []) {
  const [data, setData] = useState<T | null>(null);
  const [error, setError] = useState<unknown>(null);
  const [loading, setLoading] = useState(true);
  // eslint-disable-next-line react-hooks/exhaustive-deps
  const reload = useCallback(() => {
    setLoading(true);
    return load()
      .then((d) => {
        setData(d);
        setError(null);
      })
      .catch(setError)
      .finally(() => setLoading(false));
  }, deps);
  useEffect(() => {
    void reload();
  }, [reload]);
  return { data, error, loading, reload, setData };
}
