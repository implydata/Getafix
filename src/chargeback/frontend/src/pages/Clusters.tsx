// Copyright 2026 Imply Data, Inc.
// SPDX-License-Identifier: Apache-2.0
import { CheckCircledIcon, CrossCircledIcon, LockClosedIcon, LightningBoltIcon, LockOpen1Icon, Pencil1Icon, PlusIcon, ReloadIcon, TrashIcon } from '@radix-ui/react-icons';
import { AlertDialog, Badge, Button, Callout, Checkbox, Dialog, Flex, Grid, IconButton, SegmentedControl, Select, Table, Text, TextArea, TextField, Tooltip } from '@radix-ui/themes';
import { type ReactNode, useState } from 'react';
import { api, type Cluster, type ClusterInput, type Department, type Project, type TestResult } from '../api';
import { navigate } from '../App';
import { CollectionStatus, Empty, ErrorCallout, Loading, PageHeader, Panel, useLoad } from '../components/common';
import { useMetricCatalog } from '../components/metrics';
import { ProjectOptions } from '../components/ProjectOptions';
import { formatMoney, formatRate } from '../format';

const NONE = '__none__';

const EMPTY: ClusterInput = {
  name: '',
  description: null,
  router_url: '',
  auth_type: 'none',
  username: null,
  secret: null,
  verify_tls: true,
  ca_bundle_path: null,
  deployment: 'shared',
  owner_project_id: null,
  monthly_cost: null,
  currency: 'USD',
  allocation_metric: 'replicated_storage_bytes',
  pricing_model: 'allocate',
  storage_rate: null,
  storage_rate_metric: 'replicated_storage_bytes',
  storage_tier_rates: {},
  slot_rate: null,
  task_hour_rate: null,
};

type TierRow = { tier: string; rate: string };

const numberOrNull = (v: string) => (v === '' ? null : Number(v));

function Field({ label, hint, children }: { label: string; hint?: ReactNode; children: ReactNode }) {
  return (
    <label>
      <Text as="div" size="2" weight="medium" mb="1">{label}</Text>
      {children}
      {hint && <Text as="div" size="1" color="gray" mt="1">{hint}</Text>}
    </label>
  );
}

function TestOutcome({ result }: { result: TestResult | null }) {
  if (!result) return null;
  return (
    <Callout.Root color={result.ok ? 'green' : 'red'} size="1">
      <Callout.Icon>{result.ok ? <CheckCircledIcon /> : <CrossCircledIcon />}</Callout.Icon>
      <Callout.Text>{result.message}</Callout.Text>
    </Callout.Root>
  );
}

function ClusterDialog({
  cluster, projects, departments, open, onOpenChange, onSaved,
}: {
  cluster: Cluster | null;
  projects: Project[];
  departments: Department[];
  open: boolean;
  onOpenChange: (o: boolean) => void;
  onSaved: () => void;
}) {
  const { defs } = useMetricCatalog();
  const [form, setForm] = useState<ClusterInput>(EMPTY);
  const [error, setError] = useState<unknown>(null);
  const [saving, setSaving] = useState(false);
  const [testing, setTesting] = useState(false);
  const [test, setTest] = useState<TestResult | null>(null);
  const [lastOpen, setLastOpen] = useState(false);
  const [tierRows, setTierRows] = useState<TierRow[]>([]);

  // Reset the form each time the dialog opens.
  if (open !== lastOpen) {
    setLastOpen(open);
    if (open) {
      setForm(cluster ? { ...cluster, secret: null } : EMPTY);
      setError(null);
      setTest(null);
      const saved = Object.entries(cluster?.storage_tier_rates ?? {}).map(([tier, rate]) => ({ tier, rate: String(rate) }));
      setTierRows(saved);
      if (cluster) {
        // Offer a rate row for every Historical tier seen in the latest collection.
        api.inventory(cluster.id).then((inv) => {
          const seen = inv.entities
            .filter((e) => e.entity_type === 'service' && e.entity_name.startsWith('historical/'))
            .map((e) => e.entity_name.slice('historical/'.length));
          setTierRows((rows) => [...rows, ...seen.filter((t) => !rows.some((r) => r.tier === t)).map((tier) => ({ tier, rate: '' }))]);
        }).catch(() => undefined);
      }
    }
  }

  const set = <K extends keyof ClusterInput>(k: K, v: ClusterInput[K]) => setForm((f) => ({ ...f, [k]: v }));
  const authChanged = cluster != null && cluster.auth_type !== form.auth_type;
  const keepsSecret = cluster?.has_secret && !authChanged;

  async function runTest() {
    setTesting(true);
    setTest(null);
    try {
      setTest(await api.testConnection(form, keepsSecret ? cluster?.id : undefined));
    } catch (e) {
      setTest({ ok: false, version: null, message: e instanceof Error ? e.message : String(e) });
    } finally {
      setTesting(false);
    }
  }

  async function save() {
    setSaving(true);
    setError(null);
    try {
      const storage_tier_rates: Record<string, number> = {};
      for (const r of tierRows) {
        if (r.tier.trim() && r.rate !== '') storage_tier_rates[r.tier.trim()] = Number(r.rate);
      }
      const body = { ...form, secret: form.secret || null, storage_tier_rates };
      if (cluster) await api.updateCluster(cluster.id, body);
      else await api.createCluster(body);
      onSaved();
      onOpenChange(false);
    } catch (e) {
      setError(e);
    } finally {
      setSaving(false);
    }
  }

  return (
    <Dialog.Root open={open} onOpenChange={onOpenChange}>
      <Dialog.Content maxWidth="640px">
        <Dialog.Title>{cluster ? `Edit ${cluster.name}` : 'Add cluster'}</Dialog.Title>
        <Dialog.Description size="2" color="gray" mb="4">
          Connect through the Router (or any endpoint that proxies the Druid APIs).
        </Dialog.Description>
        <ErrorCallout error={error} />
        <Flex direction="column" gap="3">
          <Grid columns="2" gap="3">
            <Field label="Name">
              <TextField.Root value={form.name} onChange={(e) => set('name', e.target.value)} placeholder="production" />
            </Field>
            <Field label="Router URL">
              <TextField.Root value={form.router_url} onChange={(e) => set('router_url', e.target.value)} placeholder="https://router.example.com:9088" />
            </Field>
          </Grid>

          <Field label="Authentication">
            <SegmentedControl.Root value={form.auth_type} onValueChange={(v) => set('auth_type', v as ClusterInput['auth_type'])}>
              <SegmentedControl.Item value="none">None</SegmentedControl.Item>
              <SegmentedControl.Item value="basic">Basic</SegmentedControl.Item>
              <SegmentedControl.Item value="bearer">Bearer token</SegmentedControl.Item>
            </SegmentedControl.Root>
          </Field>
          {form.auth_type === 'basic' && (
            <Grid columns="2" gap="3">
              <Field label="Username">
                <TextField.Root value={form.username ?? ''} onChange={(e) => set('username', e.target.value)} autoComplete="off" />
              </Field>
              <Field label="Password" hint={keepsSecret ? 'Leave blank to keep the stored password.' : undefined}>
                <TextField.Root type="password" value={form.secret ?? ''} onChange={(e) => set('secret', e.target.value)} autoComplete="new-password" placeholder={keepsSecret ? '••••••••' : ''} />
              </Field>
            </Grid>
          )}
          {form.auth_type === 'bearer' && (
            <Field label="Token" hint={keepsSecret ? 'Leave blank to keep the stored token.' : undefined}>
              <TextField.Root type="password" value={form.secret ?? ''} onChange={(e) => set('secret', e.target.value)} autoComplete="new-password" placeholder={keepsSecret ? '••••••••' : ''} />
            </Field>
          )}
          <Grid columns="2" gap="3" align="end">
            <Text as="label" size="2">
              <Flex gap="2" align="center">
                <Checkbox checked={form.verify_tls} onCheckedChange={(v) => set('verify_tls', v === true)} />
                Verify TLS certificates
              </Flex>
            </Text>
            <Field label="CA bundle path (optional)">
              <TextField.Root value={form.ca_bundle_path ?? ''} onChange={(e) => set('ca_bundle_path', e.target.value || null)} placeholder="/etc/ssl/certs/corp-ca.pem" />
            </Field>
          </Grid>
          <Flex gap="3" align="center">
            <Button variant="soft" onClick={runTest} loading={testing} disabled={!form.router_url}>
              Test connection
            </Button>
            <div style={{ flex: 1 }}><TestOutcome result={test} /></div>
          </Flex>

          <Field label="Deployment" hint="A dedicated cluster's usage and cost belong to its owner unless a datasource is assigned elsewhere.">
            <SegmentedControl.Root value={form.deployment} onValueChange={(v) => set('deployment', v as ClusterInput['deployment'])}>
              <SegmentedControl.Item value="shared">Shared</SegmentedControl.Item>
              <SegmentedControl.Item value="dedicated">Dedicated</SegmentedControl.Item>
            </SegmentedControl.Root>
          </Field>
          {form.deployment === 'dedicated' && (
            <Field label="Owner project">
              <Select.Root value={form.owner_project_id?.toString() ?? NONE} onValueChange={(v) => set('owner_project_id', v === NONE ? null : Number(v))}>
                <Select.Trigger placeholder="Choose a project" />
                <Select.Content>
                  <Select.Item value={NONE}>No owner</Select.Item>
                  <ProjectOptions projects={projects} departments={departments} />
                </Select.Content>
              </Select.Root>
            </Field>
          )}
          <Field label="Pricing">
            <SegmentedControl.Root value={form.pricing_model} onValueChange={(v) => set('pricing_model', v as ClusterInput['pricing_model'])}>
              <SegmentedControl.Item value="allocate">Split a monthly cost</SegmentedControl.Item>
              <SegmentedControl.Item value="rates">Unit rates</SegmentedControl.Item>
            </SegmentedControl.Root>
          </Field>
          {form.pricing_model === 'allocate' ? (
            <Grid columns="3" gap="3">
              <Field label="Monthly cost">
                <TextField.Root type="number" min="0" value={form.monthly_cost ?? ''} onChange={(e) => set('monthly_cost', numberOrNull(e.target.value))} placeholder="Optional" />
              </Field>
              <Field label="Currency">
                <TextField.Root value={form.currency} onChange={(e) => set('currency', e.target.value.toUpperCase())} maxLength={8} />
              </Field>
              <Field label="Split cost by">
                <Select.Root value={form.allocation_metric} onValueChange={(v) => set('allocation_metric', v)}>
                  <Select.Trigger />
                  <Select.Content>
                    {defs?.project.filter((m) => m.allocatable).map((m) => (
                      <Select.Item key={m.key} value={m.key}>{m.label}</Select.Item>
                    ))}
                  </Select.Content>
                </Select.Root>
              </Field>
            </Grid>
          ) : (
            <Flex direction="column" gap="3">
              <Text size="1" color="gray">
                Each project pays for its average usage over the month. Leave a rate empty to not charge for it. GB = 1024³ bytes.
              </Text>
              <Grid columns="3" gap="3">
                <Field label={`Storage, ${form.currency} per GB-month`}>
                  <TextField.Root type="number" min="0" step="any" value={form.storage_rate ?? ''} onChange={(e) => set('storage_rate', numberOrNull(e.target.value))} placeholder="e.g. 0.10" />
                </Field>
                <Field label="Charge storage on">
                  <Select.Root value={form.storage_rate_metric} onValueChange={(v) => set('storage_rate_metric', v as ClusterInput['storage_rate_metric'])}>
                    <Select.Trigger />
                    <Select.Content>
                      <Select.Item value="replicated_storage_bytes">Replicated storage</Select.Item>
                      <Select.Item value="storage_bytes">One copy</Select.Item>
                    </Select.Content>
                  </Select.Root>
                </Field>
                <Field label="Currency">
                  <TextField.Root value={form.currency} onChange={(e) => set('currency', e.target.value.toUpperCase())} maxLength={8} />
                </Field>
              </Grid>
              <Field
                label="Storage rate per tier (optional)"
                hint="With any tier rate set, storage is charged on the bytes loaded on each Historical tier. Tiers left empty use the storage rate above."
              >
                <Flex direction="column" gap="2">
                  {tierRows.map((r, i) => (
                    <Flex key={i} gap="2" align="center">
                      <TextField.Root size="1" value={r.tier} placeholder="tier name" style={{ width: 200 }}
                        onChange={(e) => setTierRows((rows) => rows.map((x, j) => (j === i ? { ...x, tier: e.target.value } : x)))} />
                      <TextField.Root size="1" type="number" min="0" step="any" value={r.rate} placeholder={form.storage_rate != null ? `${form.storage_rate} (default)` : 'not charged'} style={{ width: 160 }}
                        onChange={(e) => setTierRows((rows) => rows.map((x, j) => (j === i ? { ...x, rate: e.target.value } : x)))} />
                      <Text size="1" color="gray">{form.currency} per GB-month</Text>
                      <IconButton size="1" variant="ghost" color="red" aria-label="Remove tier" onClick={() => setTierRows((rows) => rows.filter((_, j) => j !== i))}><TrashIcon /></IconButton>
                    </Flex>
                  ))}
                  <div>
                    <Button size="1" variant="soft" onClick={() => setTierRows((rows) => [...rows, { tier: '', rate: '' }])}><PlusIcon /> Add tier</Button>
                  </div>
                </Flex>
              </Field>
              <Grid columns="2" gap="3">
                <Field label={`Task slots, ${form.currency} per slot-month`} hint="Reserved by streaming supervisors.">
                  <TextField.Root type="number" min="0" step="any" value={form.slot_rate ?? ''} onChange={(e) => set('slot_rate', numberOrNull(e.target.value))} placeholder="e.g. 40" />
                </Field>
                <Field label={`Task hours, ${form.currency} per hour`} hint="Completed tasks: batch, compaction, streaming.">
                  <TextField.Root type="number" min="0" step="any" value={form.task_hour_rate ?? ''} onChange={(e) => set('task_hour_rate', numberOrNull(e.target.value))} placeholder="e.g. 0.05" />
                </Field>
              </Grid>
            </Flex>
          )}
          <Field label="Description">
            <TextArea value={form.description ?? ''} onChange={(e) => set('description', e.target.value || null)} rows={2} />
          </Field>
        </Flex>
        <Flex gap="3" mt="5" justify="end">
          <Dialog.Close><Button variant="soft" color="gray">Cancel</Button></Dialog.Close>
          <Button onClick={save} loading={saving} disabled={!form.name || !form.router_url}>
            {cluster ? 'Save' : 'Add cluster'}
          </Button>
        </Flex>
      </Dialog.Content>
    </Dialog.Root>
  );
}

export function ClustersPage() {
  const { data, error, loading, reload } = useLoad(() => Promise.all([api.clusters(), api.projects(), api.departments()]));
  const [editing, setEditing] = useState<Cluster | null>(null);
  const [open, setOpen] = useState(false);
  const [busy, setBusy] = useState<Record<number, string>>({});
  const [rowResult, setRowResult] = useState<Record<number, TestResult>>({});
  const [actionError, setActionError] = useState<unknown>(null);
  const [clusters, projects, departments] = data ?? [[], [], []];
  const projectName = (id: number | null) => projects.find((p) => p.id === id)?.name ?? '–';

  async function act(id: number, kind: 'test' | 'collect') {
    setBusy((b) => ({ ...b, [id]: kind }));
    setActionError(null);
    try {
      if (kind === 'test') {
        const r = await api.testCluster(id);
        setRowResult((m) => ({ ...m, [id]: r }));
      } else {
        await api.collect(id);
        await reload();
      }
    } catch (e) {
      setActionError(e);
    } finally {
      setBusy((b) => {
        const { [id]: _, ...rest } = b;
        return rest;
      });
    }
  }

  async function remove(id: number) {
    try {
      await api.deleteCluster(id);
      await reload();
    } catch (e) {
      setActionError(e);
    }
  }

  return (
    <>
      <PageHeader
        title="Clusters"
        subtitle="Druid clusters to collect usage from. Credentials are encrypted at rest and never shown again."
        actions={<Button onClick={() => { setEditing(null); setOpen(true); }}><PlusIcon /> Add cluster</Button>}
      />
      <ErrorCallout error={error || actionError} />
      <Panel>
        {loading && !data ? <Loading /> : clusters.length === 0 ? (
          <Empty>No clusters yet. Add one to start collecting usage.</Empty>
        ) : (
          <div className="table-wrap">
            <Table.Root size="2">
              <Table.Header>
                <Table.Row>
                  <Table.ColumnHeaderCell>Name</Table.ColumnHeaderCell>
                  <Table.ColumnHeaderCell>Router</Table.ColumnHeaderCell>
                  <Table.ColumnHeaderCell>Auth</Table.ColumnHeaderCell>
                  <Table.ColumnHeaderCell>Deployment</Table.ColumnHeaderCell>
                  <Table.ColumnHeaderCell>Pricing</Table.ColumnHeaderCell>
                  <Table.ColumnHeaderCell>Last collection</Table.ColumnHeaderCell>
                  <Table.ColumnHeaderCell />
                </Table.Row>
              </Table.Header>
              <Table.Body>
                {clusters.map((c) => (
                  <Table.Row key={c.id} align="center">
                    <Table.RowHeaderCell>
                      <Button variant="ghost" onClick={() => navigate('inventory', c.id)} style={{ whiteSpace: 'nowrap' }}>{c.name}</Button>
                    </Table.RowHeaderCell>
                    <Table.Cell className="muted" style={{ whiteSpace: 'nowrap' }}>{c.router_url}</Table.Cell>
                    <Table.Cell>
                      <Flex gap="1" align="center" style={{ whiteSpace: 'nowrap' }}>
                        {c.auth_type === 'none' ? <LockOpen1Icon /> : <LockClosedIcon />}
                        {c.auth_type === 'none' ? 'None' : c.auth_type === 'basic' ? `Basic (${c.username})` : 'Bearer'}
                      </Flex>
                    </Table.Cell>
                    <Table.Cell>
                      <Badge variant="soft" color={c.deployment === 'dedicated' ? 'violet' : 'gray'}>
                        {c.deployment === 'dedicated' ? `Dedicated · ${projectName(c.owner_project_id)}` : 'Shared'}
                      </Badge>
                    </Table.Cell>
                    <Table.Cell>
                      {c.pricing_model === 'rates' ? (
                        <Tooltip content={
                          <span>
                            {[
                              c.storage_rate != null && `Storage ${formatRate(c.storage_rate, c.currency, 'GB-month')}`,
                              ...Object.entries(c.storage_tier_rates).map(([t, r]) => `Tier ${t} ${formatRate(r, c.currency, 'GB-month')}`),
                              c.slot_rate != null && `Task slots ${formatRate(c.slot_rate, c.currency, 'slot-month')}`,
                              c.task_hour_rate != null && `Task hours ${formatRate(c.task_hour_rate, c.currency, 'task-hour')}`,
                            ].filter(Boolean).map((line) => <span key={String(line)} style={{ display: 'block' }}>{line}</span>)}
                          </span>
                        }>
                          <Text size="2" style={{ whiteSpace: 'nowrap', borderBottom: '1px dotted var(--gray-9)', cursor: 'help' }}>Unit rates</Text>
                        </Tooltip>
                      ) : (
                        <Text size="2" style={{ whiteSpace: 'nowrap' }}>{c.monthly_cost != null ? `${formatMoney(c.monthly_cost, c.currency)} / month` : '–'}</Text>
                      )}
                    </Table.Cell>
                    <Table.Cell>
                      <Flex direction="column" gap="1" align="start">
                        <CollectionStatus status={c.last_status} at={c.last_collected_at} error={c.last_error} />
                        {rowResult[c.id] && (
                          <Text size="1" color={rowResult[c.id].ok ? 'green' : 'red'}>{rowResult[c.id].message}</Text>
                        )}
                      </Flex>
                    </Table.Cell>
                    <Table.Cell>
                      <Flex gap="3" justify="end" align="center">
                        <Tooltip content="Test connection">
                          <IconButton size="1" variant="soft" loading={busy[c.id] === 'test'} onClick={() => act(c.id, 'test')} aria-label="Test connection"><LightningBoltIcon /></IconButton>
                        </Tooltip>
                        <Tooltip content="Collect now">
                          <IconButton size="1" variant="soft" loading={busy[c.id] === 'collect'} onClick={() => act(c.id, 'collect')} aria-label="Collect now"><ReloadIcon /></IconButton>
                        </Tooltip>
                        <Tooltip content="Edit">
                          <IconButton size="1" variant="ghost" onClick={() => { setEditing(c); setOpen(true); }} aria-label="Edit"><Pencil1Icon /></IconButton>
                        </Tooltip>
                        <AlertDialog.Root>
                          <AlertDialog.Trigger>
                            <IconButton size="1" variant="ghost" color="red" aria-label="Delete"><TrashIcon /></IconButton>
                          </AlertDialog.Trigger>
                          <AlertDialog.Content maxWidth="440px">
                            <AlertDialog.Title>Delete {c.name}?</AlertDialog.Title>
                            <AlertDialog.Description size="2">
                              This removes the connection, its collected usage history and its datasource assignments.
                            </AlertDialog.Description>
                            <Flex gap="3" mt="4" justify="end">
                              <AlertDialog.Cancel><Button variant="soft" color="gray">Cancel</Button></AlertDialog.Cancel>
                              <AlertDialog.Action><Button color="red" onClick={() => remove(c.id)}>Delete</Button></AlertDialog.Action>
                            </Flex>
                          </AlertDialog.Content>
                        </AlertDialog.Root>
                      </Flex>
                    </Table.Cell>
                  </Table.Row>
                ))}
              </Table.Body>
            </Table.Root>
          </div>
        )}
      </Panel>
      <ClusterDialog cluster={editing} projects={projects} departments={departments} open={open} onOpenChange={setOpen} onSaved={reload} />
    </>
  );
}
