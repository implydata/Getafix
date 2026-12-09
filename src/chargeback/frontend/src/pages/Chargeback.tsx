// Copyright 2026 Imply Data, Inc.
// SPDX-License-Identifier: Apache-2.0
import { DownloadIcon, InfoCircledIcon } from '@radix-ui/react-icons';
import { Badge, Button, Callout, Flex, Heading, Table, Text, TextField, Tooltip } from '@radix-ui/themes';
import { Fragment, useState } from 'react';
import { api, type ChargebackReport } from '../api';
import { Empty, ErrorCallout, Loading, Meter, PageHeader, Panel, useLoad } from '../components/common';
import { useMetricCatalog } from '../components/metrics';
import { formatGb, formatMoney, formatNumber, formatPct, formatRate, formatValue } from '../format';

function thisMonth() {
  const d = new Date();
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}`;
}

export function ChargebackPage() {
  const [month, setMonth] = useState(thisMonth);
  const { data, error, loading } = useLoad(() => api.chargeback(month), [month]);
  const { byKey } = useMetricCatalog();

  // Totals across clusters, per currency: department subtotals with their projects beneath.
  type Total = { name: string; currency: string; cost: number };
  const departments = new Map<string, Total & { projects: Map<string, Total> }>();
  data?.rows.forEach((r) => {
    if (r.cost == null) return;
    const dKey = `${r.department_name ?? ''}|${r.currency}`;
    const d = departments.get(dKey) ?? { name: r.department_name ?? '', currency: r.currency, cost: 0, projects: new Map() };
    d.cost += r.cost;
    const p = d.projects.get(r.project_name) ?? { name: r.project_name, currency: r.currency, cost: 0 };
    p.cost += r.cost;
    d.projects.set(r.project_name, p);
    departments.set(dKey, d);
  });
  // Named departments by cost, then projects without a department.
  const totalGroups = [...departments.values()].sort((a, b) => Number(!a.name) - Number(!b.name) || b.cost - a.cost);
  const hasDepartments = totalGroups.some((g) => g.name);

  return (
    <>
      <PageHeader
        title="Chargeback"
        subtitle="What each department and project owes per cluster: a share of the cluster's monthly cost, or usage at unit rates."
        actions={
          <>
            <TextField.Root type="month" value={month} onChange={(e) => e.target.value && setMonth(e.target.value)} />
            <Button variant="soft" asChild>
              <a href={`/api/chargeback.csv?month=${month}`} download><DownloadIcon /> Export CSV</a>
            </Button>
          </>
        }
      />
      <ErrorCallout error={error} />
      {loading && !data ? <Loading /> : data && (
        <Flex direction="column" gap="4">
          {data.projected && (
            <Callout.Root color="blue" size="1">
              <Callout.Icon><InfoCircledIcon /></Callout.Icon>
              <Callout.Text>
                {data.month} is in progress: amounts are projected for the full month from the usage collected so far.
              </Callout.Text>
            </Callout.Root>
          )}
          {data.clusters.some((c) => c.pricing_model === 'allocate' && c.monthly_cost == null) && (
            <Callout.Root color="gray" size="1">
              <Callout.Icon><InfoCircledIcon /></Callout.Icon>
              <Callout.Text>Clusters without a monthly cost or unit rates show usage shares only. Set pricing on the Clusters page to see amounts.</Callout.Text>
            </Callout.Root>
          )}

          {totalGroups.length > 0 && (
            <Panel title={hasDepartments ? 'Total by department and project' : 'Total by project'}>
              <Table.Root size="1">
                <Table.Header>
                  <Table.Row>
                    <Table.ColumnHeaderCell>{hasDepartments ? 'Department / project' : 'Project'}</Table.ColumnHeaderCell>
                    <Table.ColumnHeaderCell className="num">Cost</Table.ColumnHeaderCell>
                  </Table.Row>
                </Table.Header>
                <Table.Body>
                  {totalGroups.map((g) => (
                    <Fragment key={`${g.name}|${g.currency}`}>
                      {hasDepartments && (
                        <Table.Row style={{ background: 'var(--gray-a2)', fontWeight: 600 }}>
                          <Table.Cell>{g.name || 'No department'}</Table.Cell>
                          <Table.Cell className="num">{g.name ? formatMoney(g.cost, g.currency) : ''}</Table.Cell>
                        </Table.Row>
                      )}
                      {[...g.projects.values()].sort((a, b) => b.cost - a.cost).map((p) => (
                        <Table.Row key={p.name}>
                          <Table.Cell className={p.name === 'Unassigned' ? 'inherited' : undefined} style={hasDepartments ? { paddingLeft: 28 } : undefined}>{p.name}</Table.Cell>
                          <Table.Cell className="num">{formatMoney(p.cost, p.currency)}</Table.Cell>
                        </Table.Row>
                      ))}
                    </Fragment>
                  ))}
                </Table.Body>
              </Table.Root>
            </Panel>
          )}

          {data.clusters.length === 0 && <Panel><Empty>No clusters configured.</Empty></Panel>}
          {data.clusters.map((c) => {
            const rows = data.rows.filter((r) => r.cluster_id === c.id);
            const def = byKey.get(c.allocation_metric);
            return (
              <Panel
                key={c.id}
                title={
                  <Flex align="center" gap="3">
                    <Heading size="4">{c.name}</Heading>
                    <Text size="2" color="gray">
                      {c.pricing_model === 'rates'
                        ? [
                            c.storage_rate != null && formatRate(c.storage_rate, c.currency, 'GB-month'),
                            Object.keys(c.storage_tier_rates).length > 0 && `per tier: ${Object.entries(c.storage_tier_rates).map(([t, r]) => `${t} ${formatRate(r, c.currency, 'GB-month')}`).join(', ')}`,
                            c.slot_rate != null && formatRate(c.slot_rate, c.currency, 'slot-month'),
                            c.task_hour_rate != null && formatRate(c.task_hour_rate, c.currency, 'task-hour'),
                          ].filter(Boolean).join(' · ')
                        : `${formatMoney(c.monthly_cost, c.currency)} / month`}
                    </Text>
                  </Flex>
                }
                actions={
                  <Flex gap="2" align="center">
                    <Badge variant="soft" color="gray">
                      {c.method === 'rates' ? 'Unit rates' : c.method === 'owner' ? 'Charged to owner' : `Split by ${def?.label.toLowerCase() ?? c.allocation_metric}`}
                    </Badge>
                    <Text size="1" color="gray">{c.snapshot_count} {c.snapshot_count === 1 ? 'collection' : 'collections'}</Text>
                  </Flex>
                }
              >
                {rows.length === 0 ? (
                  <Empty>No successful collections for {c.name} in {data.month}.</Empty>
                ) : c.pricing_model === 'rates' ? (
                  <RatesTable cluster={c} rows={rows} />
                ) : (
                  <Table.Root size="1">
                    <Table.Header>
                      <Table.Row>
                        <Table.ColumnHeaderCell>Department</Table.ColumnHeaderCell>
                        <Table.ColumnHeaderCell>Project</Table.ColumnHeaderCell>
                        <Table.ColumnHeaderCell className="num">Avg {def?.label.toLowerCase() ?? c.allocation_metric}</Table.ColumnHeaderCell>
                        <Table.ColumnHeaderCell width="30%">Share</Table.ColumnHeaderCell>
                        <Table.ColumnHeaderCell className="num">Cost</Table.ColumnHeaderCell>
                      </Table.Row>
                    </Table.Header>
                    <Table.Body>
                      {rows.map((r) => (
                        <Table.Row key={r.project_id ?? 'unassigned'}>
                          <Table.Cell className="muted">{r.department_name ?? '–'}</Table.Cell>
                          <Table.Cell className={r.project_id == null ? 'inherited' : undefined}>{r.project_name}</Table.Cell>
                          <Table.Cell className="num">{formatValue(def?.unit, r.avg_value)}</Table.Cell>
                          <Table.Cell>
                            <div className="share">
                              <Meter pct={r.share * 100} />
                              <Text size="1" className="num" style={{ width: 44 }}>{formatPct(r.share * 100)}</Text>
                            </div>
                          </Table.Cell>
                          <Table.Cell className="num">{formatMoney(r.cost, r.currency)}</Table.Cell>
                        </Table.Row>
                      ))}
                    </Table.Body>
                  </Table.Root>
                )}
              </Panel>
            );
          })}
        </Flex>
      )}
    </>
  );
}

type Row = ChargebackReport['rows'][number];
type ClusterInfo = ChargebackReport['clusters'][number];

/** Itemised charges for a cluster priced at unit rates. */
function RatesTable({ cluster: c, rows }: { cluster: ClusterInfo; rows: Row[] }) {
  const money = (n: number | null) => (n == null ? <span className="muted">–</span> : formatMoney(n, c.currency));
  const sum = (k: 'storage_cost' | 'slot_cost' | 'task_cost' | 'cost') =>
    rows.some((r) => r[k] != null) ? rows.reduce((t, r) => t + (r[k] ?? 0), 0) : null;
  const tiered = rows.some((r) => r.storage_by_tier);
  return (
    <div className="table-wrap">
      <Table.Root size="1">
        <Table.Header>
          <Table.Row>
            <Table.ColumnHeaderCell>Department</Table.ColumnHeaderCell>
            <Table.ColumnHeaderCell>Project</Table.ColumnHeaderCell>
            <Table.ColumnHeaderCell className="num">{tiered ? 'Avg loaded storage' : c.storage_rate_metric === 'storage_bytes' ? 'Avg storage' : 'Avg replicated storage'}</Table.ColumnHeaderCell>
            <Table.ColumnHeaderCell className="num">Storage</Table.ColumnHeaderCell>
            <Table.ColumnHeaderCell className="num">Avg task slots</Table.ColumnHeaderCell>
            <Table.ColumnHeaderCell className="num">Slots</Table.ColumnHeaderCell>
            <Table.ColumnHeaderCell className="num">Task hours</Table.ColumnHeaderCell>
            <Table.ColumnHeaderCell className="num">Tasks</Table.ColumnHeaderCell>
            <Table.ColumnHeaderCell width="16%">Share</Table.ColumnHeaderCell>
            <Table.ColumnHeaderCell className="num">Cost</Table.ColumnHeaderCell>
          </Table.Row>
        </Table.Header>
        <Table.Body>
          {rows.map((r) => (
            <Table.Row key={r.project_id ?? 'unassigned'}>
              <Table.Cell className="muted">{r.department_name ?? '–'}</Table.Cell>
              <Table.Cell className={r.project_id == null ? 'inherited' : undefined}>{r.project_name}</Table.Cell>
              <Table.Cell className="num">{formatGb(r.storage_gb)}</Table.Cell>
              <Table.Cell className="num">
                {r.storage_by_tier ? (
                  <Tooltip content={
                    <span>
                      {r.storage_by_tier.map((t) => (
                        <span key={t.tier} style={{ display: 'block' }}>
                          {t.tier}: {formatGb(t.gb)} × {t.rate != null ? formatRate(t.rate, c.currency, 'GB-month') : 'no rate'} = {t.cost != null ? formatMoney(t.cost, c.currency) : '–'}
                        </span>
                      ))}
                    </span>
                  }>
                    <span style={{ borderBottom: '1px dotted var(--gray-9)', cursor: 'help' }}>{money(r.storage_cost)}</span>
                  </Tooltip>
                ) : money(r.storage_cost)}
              </Table.Cell>
              <Table.Cell className="num">{formatNumber(r.task_slots, 1)}</Table.Cell>
              <Table.Cell className="num">{money(r.slot_cost)}</Table.Cell>
              <Table.Cell className="num">{formatNumber(r.task_hours, 0)}</Table.Cell>
              <Table.Cell className="num">{money(r.task_cost)}</Table.Cell>
              <Table.Cell>
                <div className="share">
                  <Meter pct={r.share * 100} />
                  <Text size="1" className="num" style={{ width: 44 }}>{formatPct(r.share * 100)}</Text>
                </div>
              </Table.Cell>
              <Table.Cell className="num"><Text weight="medium">{money(r.cost)}</Text></Table.Cell>
            </Table.Row>
          ))}
          <Table.Row style={{ background: 'var(--gray-a2)', fontWeight: 600 }}>
            <Table.Cell colSpan={3}>Total</Table.Cell>
            <Table.Cell className="num">{money(sum('storage_cost'))}</Table.Cell>
            <Table.Cell />
            <Table.Cell className="num">{money(sum('slot_cost'))}</Table.Cell>
            <Table.Cell />
            <Table.Cell className="num">{money(sum('task_cost'))}</Table.Cell>
            <Table.Cell />
            <Table.Cell className="num">{money(sum('cost'))}</Table.Cell>
          </Table.Row>
        </Table.Body>
      </Table.Root>
    </div>
  );
}
