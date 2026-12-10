// Copyright 2026 Imply Data, Inc.
// SPDX-License-Identifier: Apache-2.0
import { ReloadIcon } from '@radix-ui/react-icons';
import { Badge, Box, Button, Flex, Heading, Table, Text } from '@radix-ui/themes';
import { Fragment, useState } from 'react';
import { api, type Metrics, type QuotaStatus, type Summary } from '../api';
import { navigate } from '../App';
import { CollectionStatus, Empty, ErrorCallout, Loading, Meter, PageHeader, Panel, QuotaBadge, useLoad } from '../components/common';
import { useMetricCatalog } from '../components/metrics';
import { formatBytes, formatNumber, formatPct, formatValue } from '../format';

const SEVERITY: Record<QuotaStatus, number> = { ok: 0, warning: 1, exceeded: 2 };

function CapacityRow({ label, used, capacity, fmt }: { label: string; used?: number; capacity?: number; fmt: (n?: number) => string }) {
  const pct = capacity ? ((used ?? 0) / capacity) * 100 : null;
  return (
    <Box mb="3">
      <Flex justify="between" mb="1">
        <Text size="2" weight="medium">{label}</Text>
        <Text size="2" color="gray" className="num">
          {capacity ? `${fmt(used)} of ${fmt(capacity)} · ${formatPct(pct)}` : 'No data'}
        </Text>
      </Flex>
      <Meter pct={pct} status="neutral" />
    </Box>
  );
}

function ClusterCard({ c, projectName }: { c: Summary['clusters'][number]; projectName: (id: number | null) => string }) {
  const cap = c.capacity;
  return (
    <section className="panel">
      <Flex justify="between" align="start" mb="3" gap="2">
        <div>
          <Heading size="4">{c.name}</Heading>
          <Flex gap="2" mt="1" align="center">
            <Badge variant="soft" color={c.deployment === 'dedicated' ? 'violet' : 'gray'}>
              {c.deployment === 'dedicated' ? 'Dedicated' : 'Shared'}
            </Badge>
            {c.deployment === 'dedicated' && (
              <Text size="1" color="gray">Owner: {projectName(c.owner_project_id)}</Text>
            )}
          </Flex>
        </div>
        <Button size="1" variant="soft" onClick={() => navigate('inventory', c.id)}>
          Inventory
        </Button>
      </Flex>
      <CapacityRow label="Historical storage" used={cap.storage_used_bytes} capacity={cap.storage_capacity_bytes} fmt={formatBytes} />
      <CapacityRow label="Task slots" used={cap.task_slots_used} capacity={cap.task_slot_capacity} fmt={(n) => formatNumber(n)} />
      <Flex justify="between" align="center" mt="2">
        <Text size="1" color="gray">{formatNumber(cap.datasource_count)} datasources</Text>
        <CollectionStatus status={c.last_status} at={c.collected_at} error={c.last_error} />
      </Flex>
    </section>
  );
}

function UsageRow({ name, costCenter, totals, strong, indent, unassigned }: {
  name: string; costCenter: string | null; totals: Metrics; strong?: boolean; indent?: boolean; unassigned?: boolean;
}) {
  const t = (k: string) => totals[k] ?? 0;
  return (
    <Table.Row style={strong ? { background: 'var(--gray-a2)', fontWeight: 600 } : undefined}>
      <Table.Cell className={unassigned ? 'inherited' : undefined} style={indent ? { paddingLeft: 28 } : undefined}>{name}</Table.Cell>
      <Table.Cell className="muted">{costCenter ?? '–'}</Table.Cell>
      <Table.Cell className="num">{formatNumber(t('datasource_count'))}</Table.Cell>
      <Table.Cell className="num">{formatBytes(t('storage_bytes'))}</Table.Cell>
      <Table.Cell className="num">{formatBytes(t('replicated_storage_bytes'))}</Table.Cell>
      <Table.Cell className="num">{formatNumber(t('segment_count'))}</Table.Cell>
      <Table.Cell className="num">{formatNumber(t('row_count'))}</Table.Cell>
      <Table.Cell className="num">{formatNumber(t('ingest_task_slots'))}</Table.Cell>
      <Table.Cell className="num">{formatNumber(t('task_hours_24h'), 1)}</Table.Cell>
    </Table.Row>
  );
}

export function OverviewPage() {
  const { data, error, loading, reload } = useLoad(() => api.summary());
  const { byKey } = useMetricCatalog();
  const [collecting, setCollecting] = useState(false);
  const [collectError, setCollectError] = useState<unknown>(null);

  async function collectAll() {
    if (!data) return;
    setCollecting(true);
    setCollectError(null);
    try {
      await Promise.all(data.clusters.map((c) => api.collect(c.id)));
    } catch (e) {
      setCollectError(e);
    } finally {
      setCollecting(false);
      void reload();
    }
  }

  const projectName = (id: number | null) => data?.projects.find((p) => p.id === id)?.name ?? 'Unassigned';
  const quotaRows = [
    ...(data?.departments.flatMap((d) => d.quotas.map((q) => ({ ...q, key: `d${q.id}`, owner: d.name, isDepartment: true }))) ?? []),
    ...(data?.projects.flatMap((p) => p.quotas.map((q) => ({ ...q, key: `p${q.id}`, owner: p.name, isDepartment: false }))) ?? []),
  ].sort((a, b) => SEVERITY[b.status] - SEVERITY[a.status] || (b.pct ?? 0) - (a.pct ?? 0));

  // Usage rows: each department (subtotal) followed by its projects, then projects without one.
  const usageGroups = data
    ? [
        ...data.departments.map((d) => ({
          department: d as { name: string; cost_center: string | null; totals: Metrics } | null,
          projects: data.projects.filter((p) => p.id != null && p.department_id === d.id),
        })),
        { department: null, projects: data.projects.filter((p) => p.id == null || p.department_id == null) },
      ].filter((g) => g.department || g.projects.length)
    : [];
  const clusterName = (id: number | null) => (id == null ? 'All clusters' : data?.clusters.find((c) => c.id === id)?.name ?? `#${id}`);

  return (
    <>
      <PageHeader
        title="Overview"
        subtitle="Current resource usage per cluster and project, from the latest successful collection."
        actions={
          <Button variant="soft" onClick={collectAll} loading={collecting} disabled={!data?.clusters.length}>
            <ReloadIcon /> Collect now
          </Button>
        }
      />
      <ErrorCallout error={error || collectError} />
      {loading && !data && <Loading />}
      {data && !data.clusters.length && (
        <Panel>
          <Empty>
            <img className="welcome-logo" src="/getafix-logo.png" alt="" />
            <Text as="p" size="4" weight="bold" style={{ fontStyle: 'normal', color: 'var(--gray-12)' }} mb="1">Welcome to Getafix Chargeback</Text>
            No clusters yet.{' '}
            <Button variant="ghost" onClick={() => navigate('clusters')}>Add a cluster</Button>
          </Empty>
        </Panel>
      )}
      {data && data.clusters.length > 0 && (
        <Flex direction="column" gap="4">
          <div className="grid-cards">
            {data.clusters.map((c) => (
              <ClusterCard key={c.id} c={c} projectName={projectName} />
            ))}
          </div>

          <Panel title="Quotas">
            {quotaRows.length === 0 ? (
              <Empty>No quotas defined. Add limits to a project on the Projects page.</Empty>
            ) : (
              <Table.Root size="1">
                <Table.Header>
                  <Table.Row>
                    <Table.ColumnHeaderCell>Department / project</Table.ColumnHeaderCell>
                    <Table.ColumnHeaderCell>Metric</Table.ColumnHeaderCell>
                    <Table.ColumnHeaderCell>Scope</Table.ColumnHeaderCell>
                    <Table.ColumnHeaderCell width="28%">Usage</Table.ColumnHeaderCell>
                    <Table.ColumnHeaderCell className="num">Used / limit</Table.ColumnHeaderCell>
                    <Table.ColumnHeaderCell>Status</Table.ColumnHeaderCell>
                  </Table.Row>
                </Table.Header>
                <Table.Body>
                  {quotaRows.map((q) => {
                    const def = byKey.get(q.metric);
                    return (
                      <Table.Row key={q.key}>
                        <Table.Cell>
                          <Flex gap="2" align="center">
                            {q.owner}
                            {q.isDepartment && <Badge variant="soft" color="gray">Department</Badge>}
                          </Flex>
                        </Table.Cell>
                        <Table.Cell>{def?.label ?? q.metric}</Table.Cell>
                        <Table.Cell className="muted">{clusterName(q.cluster_id)}</Table.Cell>
                        <Table.Cell>
                          <Flex align="center" gap="2">
                            <Box flexGrow="1"><Meter pct={q.pct} status={q.status} /></Box>
                            <Text size="1" className="num" style={{ width: 44 }}>{formatPct(q.pct)}</Text>
                          </Flex>
                        </Table.Cell>
                        <Table.Cell className="num">
                          {formatValue(def?.unit, q.usage)} / {formatValue(def?.unit, q.limit_value)}
                        </Table.Cell>
                        <Table.Cell><QuotaBadge status={q.status} /></Table.Cell>
                      </Table.Row>
                    );
                  })}
                </Table.Body>
              </Table.Root>
            )}
          </Panel>

          <Panel title="Usage by department and project">
            <div className="table-wrap">
              <Table.Root size="1">
                <Table.Header>
                  <Table.Row>
                    <Table.ColumnHeaderCell>Department / project</Table.ColumnHeaderCell>
                    <Table.ColumnHeaderCell>Cost centre</Table.ColumnHeaderCell>
                    <Table.ColumnHeaderCell className="num">Datasources</Table.ColumnHeaderCell>
                    <Table.ColumnHeaderCell className="num">Storage</Table.ColumnHeaderCell>
                    <Table.ColumnHeaderCell className="num">Replicated</Table.ColumnHeaderCell>
                    <Table.ColumnHeaderCell className="num">Segments</Table.ColumnHeaderCell>
                    <Table.ColumnHeaderCell className="num">Rows</Table.ColumnHeaderCell>
                    <Table.ColumnHeaderCell className="num">Ingest slots</Table.ColumnHeaderCell>
                    <Table.ColumnHeaderCell className="num">Task hours (24h)</Table.ColumnHeaderCell>
                  </Table.Row>
                </Table.Header>
                <Table.Body>
                  {usageGroups.map((g) => (
                    <Fragment key={g.department?.name ?? '__none__'}>
                      {g.department ? (
                        <UsageRow name={g.department.name} costCenter={g.department.cost_center} totals={g.department.totals} strong />
                      ) : usageGroups.length > 1 && (
                        <Table.Row style={{ background: 'var(--gray-a2)' }}>
                          <Table.Cell colSpan={9}><Text weight="bold">No department</Text></Table.Cell>
                        </Table.Row>
                      )}
                      {g.projects.map((p) => (
                        <UsageRow key={p.id ?? 'unassigned'} name={p.name} costCenter={p.cost_center} totals={p.totals}
                          indent={usageGroups.length > 1} unassigned={p.id == null} />
                      ))}
                    </Fragment>
                  ))}
                </Table.Body>
              </Table.Root>
            </div>
          </Panel>
        </Flex>
      )}
    </>
  );
}
