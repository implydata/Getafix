// Copyright 2026 Imply Data, Inc.
// SPDX-License-Identifier: Apache-2.0
import { DownloadIcon, InfoCircledIcon } from '@radix-ui/react-icons';
import { Badge, Button, Callout, Flex, Heading, Table, Text, TextField } from '@radix-ui/themes';
import { Fragment, useState } from 'react';
import { api } from '../api';
import { Empty, ErrorCallout, Loading, Meter, PageHeader, Panel, useLoad } from '../components/common';
import { useMetricCatalog } from '../components/metrics';
import { formatMoney, formatPct, formatValue } from '../format';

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
        subtitle="Each cluster's monthly cost split across projects by their average share of the cluster's allocation metric."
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
          {data.clusters.some((c) => c.monthly_cost == null) && (
            <Callout.Root color="gray" size="1">
              <Callout.Icon><InfoCircledIcon /></Callout.Icon>
              <Callout.Text>Clusters without a monthly cost show usage shares only. Set a cost on the Clusters page to see amounts.</Callout.Text>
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
                    <Text size="2" color="gray">{formatMoney(c.monthly_cost, c.currency)} / month</Text>
                  </Flex>
                }
                actions={
                  <Flex gap="2" align="center">
                    <Badge variant="soft" color="gray">
                      {c.method === 'owner' ? 'Charged to owner' : `Split by ${def?.label.toLowerCase() ?? c.allocation_metric}`}
                    </Badge>
                    <Text size="1" color="gray">{c.snapshot_count} {c.snapshot_count === 1 ? 'collection' : 'collections'}</Text>
                  </Flex>
                }
              >
                {rows.length === 0 ? (
                  <Empty>No successful collections for {c.name} in {data.month}.</Empty>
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
