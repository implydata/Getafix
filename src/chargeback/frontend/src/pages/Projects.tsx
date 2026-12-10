// Copyright 2026 Imply Data, Inc.
// SPDX-License-Identifier: Apache-2.0
import { Pencil1Icon, PlusIcon, TrashIcon } from '@radix-ui/react-icons';
import { AlertDialog, Badge, Button, Dialog, Flex, Grid, Heading, IconButton, Select, Table, Text, TextArea, TextField } from '@radix-ui/themes';
import { Fragment, type ReactNode, useState } from 'react';
import { api, type Cluster, type Department, type EvaluatedQuota, type MetricDef, type Project, type ProjectInput, type Quota } from '../api';
import { Empty, ErrorCallout, Labels, Loading, PageHeader, Panel, useLoad } from '../components/common';
import { useMetricCatalog } from '../components/metrics';
import { groupProjects } from '../components/ProjectOptions';
import { BYTE_SCALES, formatValue } from '../format';

const ALL = '__all__';
const NONE = '__none__';
const EMPTY: ProjectInput = { name: '', description: null, owner_name: null, owner_email: null, cost_center: null, labels: {}, department_id: null };

type Kind = 'department' | 'project';
type Editing = { kind: Kind; item: Department | Project | null; departmentId?: number | null };

/** Quota row being edited: byte limits are entered as a number plus a unit. */
type DraftQuota = { metric: string; cluster_id: number | null; amount: string; scale: number; warn_pct: string };

function toDraft(q: Quota, unit: MetricDef['unit'] | undefined): DraftQuota {
  if (unit !== 'bytes') return { metric: q.metric, cluster_id: q.cluster_id, amount: String(q.limit_value), scale: 1, warn_pct: String(q.warn_pct) };
  const scale = [...BYTE_SCALES].reverse().find((s) => q.limit_value >= s.factor) ?? BYTE_SCALES[0];
  return { metric: q.metric, cluster_id: q.cluster_id, amount: String(+(q.limit_value / scale.factor).toFixed(3)), scale: scale.factor, warn_pct: String(q.warn_pct) };
}

function Field({ label, children }: { label: string; children: ReactNode }) {
  return (
    <label>
      <Text as="div" size="2" weight="medium" mb="1">{label}</Text>
      {children}
    </label>
  );
}

function OwnerDialog({
  editing, departments, clusters, onClose, onSaved,
}: {
  editing: Editing | null;
  departments: Department[];
  clusters: Cluster[];
  onClose: () => void;
  onSaved: () => void;
}) {
  const { defs, byKey } = useMetricCatalog();
  const [form, setForm] = useState<ProjectInput>(EMPTY);
  const [labels, setLabels] = useState('');
  const [quotas, setQuotas] = useState<DraftQuota[]>([]);
  const [error, setError] = useState<unknown>(null);
  const [saving, setSaving] = useState(false);
  const [last, setLast] = useState<Editing | null>(null);
  const kind = editing?.kind ?? 'project';
  const item = editing?.item ?? null;
  const noun = kind === 'department' ? 'department' : 'project';

  // Reset the form each time the dialog opens.
  if (editing !== last) {
    setLast(editing);
    if (editing) {
      const base = item ? { ...EMPTY, ...item } : { ...EMPTY, department_id: editing.departmentId ?? null };
      setForm(base);
      setLabels(Object.entries(item?.labels ?? {}).map(([k, v]) => `${k}=${v}`).join(', '));
      setQuotas([]);
      setError(null);
      if (item) {
        const load = kind === 'department' ? api.departmentQuotas(item.id) : api.quotas(item.id);
        load.then((qs) => setQuotas(qs.map((q) => toDraft(q, byKey.get(q.metric)?.unit)))).catch(setError);
      }
    }
  }

  const set = <K extends keyof ProjectInput>(k: K, v: ProjectInput[K]) => setForm((f) => ({ ...f, [k]: v }));
  const setQuota = (i: number, patch: Partial<DraftQuota>) => setQuotas((qs) => qs.map((q, j) => (i === j ? { ...q, ...patch } : q)));
  const quotable = defs?.project.filter((m) => m.quotable) ?? [];

  async function save() {
    setSaving(true);
    setError(null);
    try {
      const parsedLabels: Record<string, string> = {};
      for (const pair of labels.split(',').map((s) => s.trim()).filter(Boolean)) {
        const [k, ...rest] = pair.split('=');
        if (!k || !rest.length) throw new Error(`Labels must be key=value pairs separated by commas ("${pair}")`);
        parsedLabels[k.trim()] = rest.join('=').trim();
      }
      const quotaBody: Quota[] = quotas.map((q) => {
        const amount = Number(q.amount);
        if (q.amount === '' || !Number.isFinite(amount) || amount < 0) throw new Error(`Enter a limit for ${byKey.get(q.metric)?.label ?? q.metric}`);
        return { metric: q.metric, cluster_id: q.cluster_id, limit_value: amount * q.scale, warn_pct: Number(q.warn_pct) || 80 };
      });
      if (kind === 'department') {
        const { department_id: _, ...body } = { ...form, labels: parsedLabels };
        const saved = item ? await api.updateDepartment(item.id, body) : await api.createDepartment(body);
        await api.setDepartmentQuotas(saved.id, quotaBody);
      } else {
        const body = { ...form, labels: parsedLabels };
        const saved = item ? await api.updateProject(item.id, body) : await api.createProject(body);
        await api.setQuotas(saved.id, quotaBody);
      }
      onSaved();
      onClose();
    } catch (e) {
      setError(e);
    } finally {
      setSaving(false);
    }
  }

  return (
    <Dialog.Root open={editing != null} onOpenChange={(o) => !o && onClose()}>
      <Dialog.Content maxWidth="720px">
        <Dialog.Title>{item ? `Edit ${item.name}` : `New ${noun}`}</Dialog.Title>
        <Dialog.Description size="2" color="gray" mb="4">
          {kind === 'department'
            ? 'A department groups projects. Its usage is the sum of its projects, and its quotas limit that sum.'
            : 'A project is a stakeholder or team. Assign datasources to it in Inventory, or make it the owner of a dedicated cluster.'}
        </Dialog.Description>
        <ErrorCallout error={error} />
        <Flex direction="column" gap="3">
          <Grid columns="2" gap="3">
            <Field label="Name"><TextField.Root value={form.name} onChange={(e) => set('name', e.target.value)} /></Field>
            {kind === 'project' ? (
              <Field label="Department">
                <Select.Root value={form.department_id?.toString() ?? NONE} onValueChange={(v) => set('department_id', v === NONE ? null : Number(v))}>
                  <Select.Trigger style={{ width: '100%' }} />
                  <Select.Content>
                    <Select.Item value={NONE}>No department</Select.Item>
                    {departments.map((d) => <Select.Item key={d.id} value={String(d.id)}>{d.name}</Select.Item>)}
                  </Select.Content>
                </Select.Root>
              </Field>
            ) : (
              <Field label="Cost centre"><TextField.Root value={form.cost_center ?? ''} onChange={(e) => set('cost_center', e.target.value || null)} /></Field>
            )}
            <Field label="Owner"><TextField.Root value={form.owner_name ?? ''} onChange={(e) => set('owner_name', e.target.value || null)} /></Field>
            <Field label="Owner email"><TextField.Root type="email" value={form.owner_email ?? ''} onChange={(e) => set('owner_email', e.target.value || null)} /></Field>
            {kind === 'project' && (
              <Field label="Cost centre"><TextField.Root value={form.cost_center ?? ''} onChange={(e) => set('cost_center', e.target.value || null)} /></Field>
            )}
          </Grid>
          <Field label="Labels"><TextField.Root value={labels} onChange={(e) => setLabels(e.target.value)} placeholder="region=emea, tier=gold" /></Field>
          <Field label="Description"><TextArea value={form.description ?? ''} onChange={(e) => set('description', e.target.value || null)} rows={2} /></Field>

          <Flex justify="between" align="center" mt="2">
            <Heading size="3">{kind === 'department' ? 'Department quotas' : 'Quotas'}</Heading>
            <Button size="1" variant="soft" onClick={() => setQuotas((qs) => [...qs, { metric: 'replicated_storage_bytes', cluster_id: null, amount: '', scale: BYTE_SCALES[1].factor, warn_pct: '80' }])}>
              <PlusIcon /> Add quota
            </Button>
          </Flex>
          {quotas.length === 0 ? (
            <Text size="2" color="gray">No limits. Usage is still reported.</Text>
          ) : (
            <Table.Root size="1">
              <Table.Header>
                <Table.Row>
                  <Table.ColumnHeaderCell>Metric</Table.ColumnHeaderCell>
                  <Table.ColumnHeaderCell>Scope</Table.ColumnHeaderCell>
                  <Table.ColumnHeaderCell>Limit</Table.ColumnHeaderCell>
                  <Table.ColumnHeaderCell>Warn at %</Table.ColumnHeaderCell>
                  <Table.ColumnHeaderCell />
                </Table.Row>
              </Table.Header>
              <Table.Body>
                {quotas.map((q, i) => {
                  const unit = byKey.get(q.metric)?.unit;
                  return (
                    <Table.Row key={i} align="center">
                      <Table.Cell>
                        <Select.Root size="1" value={q.metric} onValueChange={(v) => setQuota(i, { metric: v, scale: byKey.get(v)?.unit === 'bytes' ? BYTE_SCALES[1].factor : 1 })}>
                          <Select.Trigger />
                          <Select.Content>{quotable.map((m) => <Select.Item key={m.key} value={m.key}>{m.label}</Select.Item>)}</Select.Content>
                        </Select.Root>
                      </Table.Cell>
                      <Table.Cell>
                        <Select.Root size="1" value={q.cluster_id?.toString() ?? ALL} onValueChange={(v) => setQuota(i, { cluster_id: v === ALL ? null : Number(v) })}>
                          <Select.Trigger />
                          <Select.Content>
                            <Select.Item value={ALL}>All clusters</Select.Item>
                            {clusters.map((c) => <Select.Item key={c.id} value={String(c.id)}>{c.name}</Select.Item>)}
                          </Select.Content>
                        </Select.Root>
                      </Table.Cell>
                      <Table.Cell>
                        <Flex gap="1">
                          <TextField.Root size="1" type="number" min="0" value={q.amount} onChange={(e) => setQuota(i, { amount: e.target.value })} style={{ width: 90 }} />
                          {unit === 'bytes' ? (
                            <Select.Root size="1" value={String(q.scale)} onValueChange={(v) => setQuota(i, { scale: Number(v) })}>
                              <Select.Trigger />
                              <Select.Content>{BYTE_SCALES.map((s) => <Select.Item key={s.label} value={String(s.factor)}>{s.label}</Select.Item>)}</Select.Content>
                            </Select.Root>
                          ) : <Text size="1" color="gray" style={{ alignSelf: 'center' }}>{unit}</Text>}
                        </Flex>
                      </Table.Cell>
                      <Table.Cell>
                        <TextField.Root size="1" type="number" min="1" max="100" value={q.warn_pct} onChange={(e) => setQuota(i, { warn_pct: e.target.value })} style={{ width: 64 }} />
                      </Table.Cell>
                      <Table.Cell>
                        <IconButton size="1" variant="ghost" color="red" aria-label="Remove quota" onClick={() => setQuotas((qs) => qs.filter((_, j) => j !== i))}><TrashIcon /></IconButton>
                      </Table.Cell>
                    </Table.Row>
                  );
                })}
              </Table.Body>
            </Table.Root>
          )}
        </Flex>
        <Flex gap="3" mt="5" justify="end">
          <Dialog.Close><Button variant="soft" color="gray">Cancel</Button></Dialog.Close>
          <Button onClick={save} loading={saving} disabled={!form.name}>{item ? 'Save' : `Create ${noun}`}</Button>
        </Flex>
      </Dialog.Content>
    </Dialog.Root>
  );
}

function DeleteButton({ title, description, onConfirm }: { title: string; description: string; onConfirm: () => void }) {
  return (
    <AlertDialog.Root>
      <AlertDialog.Trigger><IconButton size="1" variant="ghost" color="red" aria-label="Delete"><TrashIcon /></IconButton></AlertDialog.Trigger>
      <AlertDialog.Content maxWidth="440px">
        <AlertDialog.Title>{title}</AlertDialog.Title>
        <AlertDialog.Description size="2">{description}</AlertDialog.Description>
        <Flex gap="3" mt="4" justify="end">
          <AlertDialog.Cancel><Button variant="soft" color="gray">Cancel</Button></AlertDialog.Cancel>
          <AlertDialog.Action><Button color="red" onClick={onConfirm}>Delete</Button></AlertDialog.Action>
        </Flex>
      </AlertDialog.Content>
    </AlertDialog.Root>
  );
}

export function ProjectsPage() {
  const { data, error, loading, reload } = useLoad(() => Promise.all([api.departments(), api.projects(), api.clusters(), api.summary()]));
  const { byKey } = useMetricCatalog();
  const [editing, setEditing] = useState<Editing | null>(null);
  const [actionError, setActionError] = useState<unknown>(null);
  const [departments, projects, clusters, summary] = data ?? [[], [], [], null];

  const quotaList = (qs: EvaluatedQuota[] | undefined) => {
    if (!qs?.length) return <Text color="gray">–</Text>;
    return (
      <Flex direction="column" gap="1">
        {qs.map((q) => {
          const def = byKey.get(q.metric);
          return (
            <Text key={q.id} size="1">
              {def?.label ?? q.metric}: {formatValue(def?.unit, q.limit_value)}
              {q.cluster_id != null && <Text color="gray"> on {clusters.find((c) => c.id === q.cluster_id)?.name}</Text>}
            </Text>
          );
        })}
      </Flex>
    );
  };

  async function run(fn: () => Promise<unknown>) {
    setActionError(null);
    try {
      await fn();
      await reload();
    } catch (e) {
      setActionError(e);
    }
  }

  const groups = groupProjects(projects, departments);
  // Departments with no projects yet still get a row.
  departments.filter((d) => !groups.some((g) => g.department?.id === d.id)).forEach((d) => {
    const at = groups.findIndex((g) => g.department == null);
    groups.splice(at < 0 ? groups.length : at, 0, { department: d, projects: [] });
  });

  return (
    <>
      <PageHeader
        title="Departments & projects"
        subtitle="Usage and cost are attributed to projects and roll up to their department."
        actions={
          <>
            <Button variant="soft" onClick={() => setEditing({ kind: 'department', item: null })}><PlusIcon /> New department</Button>
            <Button onClick={() => setEditing({ kind: 'project', item: null })}><PlusIcon /> New project</Button>
          </>
        }
      />
      <ErrorCallout error={error || actionError} />
      <Panel>
        {loading && !data ? <Loading /> : projects.length === 0 && departments.length === 0 ? (
          <Empty>No departments or projects yet. Create a department for each business unit, then projects for its teams.</Empty>
        ) : (
          <Table.Root size="2">
            <Table.Header>
              <Table.Row>
                <Table.ColumnHeaderCell>Name</Table.ColumnHeaderCell>
                <Table.ColumnHeaderCell>Owner</Table.ColumnHeaderCell>
                <Table.ColumnHeaderCell>Cost centre</Table.ColumnHeaderCell>
                <Table.ColumnHeaderCell>Labels</Table.ColumnHeaderCell>
                <Table.ColumnHeaderCell>Quotas</Table.ColumnHeaderCell>
                <Table.ColumnHeaderCell />
              </Table.Row>
            </Table.Header>
            <Table.Body>
              {groups.map((g) => {
                const d = g.department;
                return (
                  <Fragment key={d?.id ?? 'none'}>
                    <Table.Row align="center" style={{ background: 'var(--gray-a2)' }}>
                      <Table.RowHeaderCell>
                        <Flex gap="2" align="center">
                          <Text weight="bold">{d?.name ?? 'No department'}</Text>
                          {d && <Badge variant="soft" color="gray">{g.projects.length} {g.projects.length === 1 ? 'project' : 'projects'}</Badge>}
                        </Flex>
                        {d?.description && <Text as="div" size="1" color="gray">{d.description}</Text>}
                      </Table.RowHeaderCell>
                      <Table.Cell>
                        {d?.owner_name ?? (d ? '–' : '')}
                        {d?.owner_email && <Text as="div" size="1" color="gray">{d.owner_email}</Text>}
                      </Table.Cell>
                      <Table.Cell>{d ? d.cost_center ?? '–' : ''}</Table.Cell>
                      <Table.Cell>{d && <Labels labels={d.labels} />}</Table.Cell>
                      <Table.Cell>{d && quotaList(summary?.departments.find((x) => x.id === d.id)?.quotas)}</Table.Cell>
                      <Table.Cell>
                        {d && (
                          <Flex gap="2" justify="end">
                            <IconButton size="1" variant="ghost" aria-label={`Add project to ${d.name}`} onClick={() => setEditing({ kind: 'project', item: null, departmentId: d.id })}><PlusIcon /></IconButton>
                            <IconButton size="1" variant="ghost" aria-label="Edit" onClick={() => setEditing({ kind: 'department', item: d })}><Pencil1Icon /></IconButton>
                            <DeleteButton title={`Delete ${d.name}?`} description="Its department quotas are deleted. Its projects are kept, without a department." onConfirm={() => run(() => api.deleteDepartment(d.id))} />
                          </Flex>
                        )}
                      </Table.Cell>
                    </Table.Row>
                    {g.projects.map((p) => (
                      <Table.Row key={p.id} align="center">
                        <Table.RowHeaderCell style={{ paddingLeft: 28 }}>
                          <Text weight="medium">{p.name}</Text>
                          {p.description && <Text as="div" size="1" color="gray">{p.description}</Text>}
                        </Table.RowHeaderCell>
                        <Table.Cell>
                          {p.owner_name ?? '–'}
                          {p.owner_email && <Text as="div" size="1" color="gray">{p.owner_email}</Text>}
                        </Table.Cell>
                        <Table.Cell>{p.cost_center ?? '–'}</Table.Cell>
                        <Table.Cell><Labels labels={p.labels} /></Table.Cell>
                        <Table.Cell>{quotaList(summary?.projects.find((x) => x.id === p.id)?.quotas)}</Table.Cell>
                        <Table.Cell>
                          <Flex gap="2" justify="end">
                            <IconButton size="1" variant="ghost" aria-label="Edit" onClick={() => setEditing({ kind: 'project', item: p })}><Pencil1Icon /></IconButton>
                            <DeleteButton title={`Delete ${p.name}?`} description="Its quotas are deleted and anything assigned to it becomes unassigned." onConfirm={() => run(() => api.deleteProject(p.id))} />
                          </Flex>
                        </Table.Cell>
                      </Table.Row>
                    ))}
                  </Fragment>
                );
              })}
            </Table.Body>
          </Table.Root>
        )}
      </Panel>
      <OwnerDialog editing={editing} departments={departments} clusters={clusters} onClose={() => setEditing(null)} onSaved={reload} />
    </>
  );
}
