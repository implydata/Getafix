// Copyright 2026 Imply Data, Inc.
// SPDX-License-Identifier: Apache-2.0
import { CheckCircledIcon, CrossCircledIcon, LockClosedIcon, LockOpen1Icon, Pencil1Icon, PlusIcon, ReloadIcon, TrashIcon } from '@radix-ui/react-icons';
import { AlertDialog, Badge, Button, Callout, Checkbox, Dialog, Flex, Grid, IconButton, SegmentedControl, Select, Table, Text, TextArea, TextField, Tooltip } from '@radix-ui/themes';
import { type ReactNode, useState } from 'react';
import { api, type Cluster, type ClusterInput, type Department, type Project, type TestResult } from '../api';
import { navigate } from '../App';
import { CollectionStatus, Empty, ErrorCallout, Loading, PageHeader, Panel, useLoad } from '../components/common';
import { useMetricCatalog } from '../components/metrics';
import { ProjectOptions } from '../components/ProjectOptions';
import { formatMoney } from '../format';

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
};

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

  // Reset the form each time the dialog opens.
  if (open !== lastOpen) {
    setLastOpen(open);
    if (open) {
      setForm(cluster ? { ...cluster, secret: null } : EMPTY);
      setError(null);
      setTest(null);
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
      const body = { ...form, secret: form.secret || null };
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
          <Grid columns="3" gap="3">
            <Field label="Monthly cost">
              <TextField.Root type="number" min="0" value={form.monthly_cost ?? ''} onChange={(e) => set('monthly_cost', e.target.value === '' ? null : Number(e.target.value))} placeholder="Optional" />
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
                  <Table.ColumnHeaderCell className="num">Monthly cost</Table.ColumnHeaderCell>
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
                    <Table.Cell className="num">{formatMoney(c.monthly_cost, c.currency)}</Table.Cell>
                    <Table.Cell>
                      <Flex direction="column" gap="1" align="start">
                        <CollectionStatus status={c.last_status} at={c.last_collected_at} error={c.last_error} />
                        {rowResult[c.id] && (
                          <Text size="1" color={rowResult[c.id].ok ? 'green' : 'red'}>{rowResult[c.id].message}</Text>
                        )}
                      </Flex>
                    </Table.Cell>
                    <Table.Cell>
                      <Flex gap="2" justify="end">
                        <Button size="1" variant="soft" loading={busy[c.id] === 'test'} onClick={() => act(c.id, 'test')}>Test</Button>
                        <Button size="1" variant="soft" loading={busy[c.id] === 'collect'} onClick={() => act(c.id, 'collect')}>
                          <ReloadIcon /> Collect
                        </Button>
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
