// Copyright 2026 Imply Data, Inc.
// SPDX-License-Identifier: Apache-2.0
import { MagnifyingGlassIcon, Pencil1Icon, PlusIcon, ReloadIcon, TrashIcon } from '@radix-ui/react-icons';
import { Badge, Button, Checkbox, Dialog, Flex, IconButton, Select, Table, Tabs, Text, TextArea, TextField, Tooltip } from '@radix-ui/themes';
import { useMemo, useState } from 'react';
import { api, type Department, type EntityType, type InventoryEntity, type Project } from '../api';
import { navigate } from '../App';
import { CollectionStatus, Empty, ErrorCallout, Labels, Loading, PageHeader, Panel, useLoad } from '../components/common';
import { ProjectOptions } from '../components/ProjectOptions';
import { formatBytes, formatNumber } from '../format';

const NONE = '__none__';

type Column = { label: string; render: (e: InventoryEntity) => string };
const COLUMNS: Record<EntityType, Column[]> = {
  datasource: [
    { label: 'Storage', render: (e) => formatBytes(e.metrics.storage_bytes) },
    { label: 'Replicated', render: (e) => formatBytes(e.metrics.replicated_storage_bytes) },
    { label: 'Segments', render: (e) => formatNumber(e.metrics.segment_count) },
    { label: 'Rows', render: (e) => formatNumber(e.metrics.row_count) },
    { label: 'Ingest slots', render: (e) => formatNumber(e.metrics.ingest_task_slots ?? 0) },
    { label: 'Task h (24h)', render: (e) => formatNumber(e.metrics.task_hours_24h ?? 0, 1) },
  ],
  supervisor: [
    { label: 'Task slots', render: (e) => formatNumber(e.metrics.ingest_task_slots) },
    { label: 'State', render: (e) => (e.metrics.suspended ? 'Suspended' : 'Running') },
  ],
  service: [
    { label: 'Servers', render: (e) => formatNumber(e.metrics.server_count) },
    { label: 'Storage used', render: (e) => (e.metrics.storage_capacity_bytes ? formatBytes(e.metrics.storage_used_bytes) : '–') },
    { label: 'Storage capacity', render: (e) => (e.metrics.storage_capacity_bytes ? formatBytes(e.metrics.storage_capacity_bytes) : '–') },
    { label: 'Task slots', render: (e) => (e.metrics.task_slot_capacity != null ? `${formatNumber(e.metrics.task_slots_used)} / ${formatNumber(e.metrics.task_slot_capacity)}` : '–') },
  ],
};

const LABELS_RE = /^\s*([^=\s]+)\s*=\s*(.*?)\s*$/;

function MetadataDialog({
  entity, projects, departments, open, onOpenChange, onSave,
}: {
  entity: InventoryEntity | null;
  projects: Project[];
  departments: Department[];
  open: boolean;
  onOpenChange: (o: boolean) => void;
  onSave: (project_id: number | null, labels: Record<string, string>, notes: string | null) => Promise<void>;
}) {
  const [project, setProject] = useState<string>(NONE);
  const [labels, setLabels] = useState('');
  const [notes, setNotes] = useState('');
  const [error, setError] = useState<unknown>(null);
  const [lastOpen, setLastOpen] = useState(false);
  if (open !== lastOpen) {
    setLastOpen(open);
    if (open && entity) {
      setProject(entity.project_id?.toString() ?? NONE);
      setLabels(Object.entries(entity.labels).map(([k, v]) => `${k}=${v}`).join('\n'));
      setNotes(entity.notes ?? '');
      setError(null);
    }
  }

  async function save() {
    const parsed: Record<string, string> = {};
    for (const line of labels.split('\n').filter((l) => l.trim())) {
      const m = LABELS_RE.exec(line);
      if (!m) {
        setError(new Error(`Labels must be key=value, one per line ("${line.trim()}")`));
        return;
      }
      parsed[m[1]] = m[2];
    }
    try {
      await onSave(project === NONE ? null : Number(project), parsed, notes.trim() || null);
      onOpenChange(false);
    } catch (e) {
      setError(e);
    }
  }

  return (
    <Dialog.Root open={open} onOpenChange={onOpenChange}>
      <Dialog.Content maxWidth="480px">
        <Dialog.Title>{entity?.entity_name}</Dialog.Title>
        <Dialog.Description size="2" color="gray" mb="4">
          Metadata for this {entity?.entity_type}. Labels appear in reports and exports.
        </Dialog.Description>
        <ErrorCallout error={error} />
        <Flex direction="column" gap="3">
          <label>
            <Text as="div" size="2" weight="medium" mb="1">Project</Text>
            <Select.Root value={project} onValueChange={setProject}>
              <Select.Trigger style={{ width: '100%' }} />
              <Select.Content>
                <Select.Item value={NONE}>Inherit / unassigned</Select.Item>
                <ProjectOptions projects={projects} departments={departments} />
              </Select.Content>
            </Select.Root>
          </label>
          <label>
            <Text as="div" size="2" weight="medium" mb="1">Labels</Text>
            <TextArea value={labels} onChange={(e) => setLabels(e.target.value)} rows={3} placeholder={'env=prod\nteam=growth'} style={{ fontFamily: 'var(--code-font-family)' }} />
          </label>
          <label>
            <Text as="div" size="2" weight="medium" mb="1">Notes</Text>
            <TextArea value={notes} onChange={(e) => setNotes(e.target.value)} rows={3} />
          </label>
        </Flex>
        <Flex gap="3" mt="5" justify="end">
          <Dialog.Close><Button variant="soft" color="gray">Cancel</Button></Dialog.Close>
          <Button onClick={save}>Save</Button>
        </Flex>
      </Dialog.Content>
    </Dialog.Root>
  );
}

export function InventoryPage({ clusterId }: { clusterId?: number }) {
  const base = useLoad(() => Promise.all([api.clusters(), api.projects(), api.departments()]));
  const [clusters, projects, departments] = base.data ?? [[], [], []];
  const selected = clusterId ?? clusters[0]?.id;
  const inv = useLoad(() => (selected ? api.inventory(selected) : Promise.resolve(null)), [selected]);

  const [tab, setTab] = useState<EntityType>('datasource');
  const [query, setQuery] = useState('');
  const [checked, setChecked] = useState<Set<string>>(new Set());
  const [bulkProject, setBulkProject] = useState<string>(NONE);
  const [editing, setEditing] = useState<InventoryEntity | null>(null);
  const [actionError, setActionError] = useState<unknown>(null);
  const [collecting, setCollecting] = useState(false);

  const cluster = clusters.find((c) => c.id === selected);
  const projectName = (id: number | null) => projects.find((p) => p.id === id)?.name;

  const rows = useMemo(() => {
    const q = query.trim().toLowerCase();
    return (inv.data?.entities ?? []).filter(
      (e) => e.entity_type === tab && (!q || e.entity_name.toLowerCase().includes(q) || (e.parent_name ?? '').toLowerCase().includes(q)
        || (projectName(e.effective_project_id) ?? '').toLowerCase().includes(q)),
    );
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [inv.data, tab, query, projects]);

  const counts = useMemo(() => {
    const c: Record<string, number> = {};
    inv.data?.entities.forEach((e) => (c[e.entity_type] = (c[e.entity_type] ?? 0) + 1));
    return c;
  }, [inv.data]);

  async function run(fn: () => Promise<unknown>) {
    setActionError(null);
    try {
      await fn();
      await inv.reload();
    } catch (e) {
      setActionError(e);
    }
  }

  const assign = (e: InventoryEntity, project_id: number | null) =>
    run(() => api.putEntity(selected!, { entity_type: e.entity_type, entity_name: e.entity_name, project_id, labels: e.labels, notes: e.notes }));

  const bulk = () =>
    run(async () => {
      await api.bulkAssign(selected!, tab, [...checked], bulkProject === NONE ? null : Number(bulkProject));
      setChecked(new Set());
    });

  const collect = () => {
    setCollecting(true);
    void run(() => api.collect(selected!)).finally(() => setCollecting(false));
  };

  const allChecked = rows.length > 0 && rows.every((r) => checked.has(r.entity_name));
  const toggleAll = () => setChecked(allChecked ? new Set() : new Set(rows.map((r) => r.entity_name)));
  const toggle = (name: string) =>
    setChecked((s) => {
      const n = new Set(s);
      if (n.has(name)) n.delete(name);
      else n.add(name);
      return n;
    });

  const inheritHint =
    tab === 'supervisor' ? 'Inherited from datasource' : cluster?.deployment === 'dedicated' ? 'Inherited from cluster owner' : '';

  if (base.loading && !base.data) return <Loading />;
  if (!clusters.length) {
    return (
      <>
        <PageHeader title="Inventory" />
        <Panel><Empty>Add a cluster first. <Button variant="ghost" onClick={() => navigate('clusters')}>Go to clusters</Button></Empty></Panel>
      </>
    );
  }

  return (
    <>
      <PageHeader
        title="Inventory"
        subtitle="Assign datasources, supervisors and services to projects, and attach labels and notes."
        actions={
          <>
            <Select.Root value={String(selected)} onValueChange={(v) => { setChecked(new Set()); navigate('inventory', v); }}>
              <Select.Trigger variant="soft" />
              <Select.Content>
                {clusters.map((c) => <Select.Item key={c.id} value={String(c.id)}>{c.name}</Select.Item>)}
              </Select.Content>
            </Select.Root>
            <Button variant="soft" onClick={collect} loading={collecting}><ReloadIcon /> Collect now</Button>
          </>
        }
      />
      <ErrorCallout error={base.error || inv.error || actionError} />
      <Panel
        title={
          <Flex align="center" gap="3">
            <Tabs.Root value={tab} onValueChange={(v) => { setTab(v as EntityType); setChecked(new Set()); }}>
              <Tabs.List size="2">
                <Tabs.Trigger value="datasource">Datasources <Badge ml="2" variant="soft" color="gray">{counts.datasource ?? 0}</Badge></Tabs.Trigger>
                <Tabs.Trigger value="supervisor">Supervisors <Badge ml="2" variant="soft" color="gray">{counts.supervisor ?? 0}</Badge></Tabs.Trigger>
                <Tabs.Trigger value="service">Services <Badge ml="2" variant="soft" color="gray">{counts.service ?? 0}</Badge></Tabs.Trigger>
              </Tabs.List>
            </Tabs.Root>
          </Flex>
        }
        actions={inv.data?.snapshot && <CollectionStatus status={inv.data.snapshot.status} at={inv.data.snapshot.collected_at} error={inv.data.snapshot.error} />}
      >
        <Flex gap="3" mb="3" align="center" wrap="wrap">
          <TextField.Root placeholder="Filter by name or project" value={query} onChange={(e) => setQuery(e.target.value)} style={{ width: 280 }}>
            <TextField.Slot><MagnifyingGlassIcon /></TextField.Slot>
          </TextField.Root>
          {checked.size > 0 && (
            <Flex gap="2" align="center">
              <Text size="2" color="gray">{checked.size} selected →</Text>
              <Select.Root value={bulkProject} onValueChange={setBulkProject}>
                <Select.Trigger />
                <Select.Content>
                  <Select.Item value={NONE}>Inherit / unassigned</Select.Item>
                  <ProjectOptions projects={projects} departments={departments} />
                </Select.Content>
              </Select.Root>
              <Button onClick={bulk}>Assign</Button>
            </Flex>
          )}
          {!projects.length && (
            <Button variant="ghost" onClick={() => navigate('projects')}><PlusIcon /> Create a project to assign to</Button>
          )}
        </Flex>

        {inv.loading && !inv.data ? <Loading /> : !inv.data?.snapshot && !rows.length ? (
          <Empty>Nothing collected from {cluster?.name} yet. Use Collect now.</Empty>
        ) : !rows.length ? (
          <Empty>No {tab}s match.</Empty>
        ) : (
          <div className="table-wrap">
            <Table.Root size="1">
              <Table.Header>
                <Table.Row>
                  <Table.ColumnHeaderCell width="32px"><Checkbox checked={allChecked} onCheckedChange={toggleAll} aria-label="Select all" /></Table.ColumnHeaderCell>
                  <Table.ColumnHeaderCell>Name</Table.ColumnHeaderCell>
                  {tab === 'supervisor' && <Table.ColumnHeaderCell>Datasource</Table.ColumnHeaderCell>}
                  {COLUMNS[tab].map((c) => <Table.ColumnHeaderCell key={c.label} className="num">{c.label}</Table.ColumnHeaderCell>)}
                  <Table.ColumnHeaderCell width="200px">Project</Table.ColumnHeaderCell>
                  <Table.ColumnHeaderCell>Labels</Table.ColumnHeaderCell>
                  <Table.ColumnHeaderCell width="40px" />
                </Table.Row>
              </Table.Header>
              <Table.Body>
                {rows.map((e) => {
                  const inherited = e.project_id == null && e.effective_project_id != null;
                  return (
                    <Table.Row key={e.entity_name} align="center">
                      <Table.Cell><Checkbox checked={checked.has(e.entity_name)} onCheckedChange={() => toggle(e.entity_name)} aria-label={`Select ${e.entity_name}`} /></Table.Cell>
                      <Table.RowHeaderCell>
                        <Flex gap="2" align="center">
                          <Text weight="medium">{e.entity_name}</Text>
                          {!e.present && <Tooltip content="Not seen in the latest collection"><Badge color="gray" variant="outline">Missing</Badge></Tooltip>}
                          {e.notes && <Tooltip content={e.notes}><Badge color="gray" variant="soft">Note</Badge></Tooltip>}
                        </Flex>
                      </Table.RowHeaderCell>
                      {tab === 'supervisor' && <Table.Cell className="muted">{e.parent_name ?? '–'}</Table.Cell>}
                      {COLUMNS[tab].map((c) => <Table.Cell key={c.label} className="num">{c.render(e)}</Table.Cell>)}
                      <Table.Cell>
                        <Select.Root size="1" value={e.project_id?.toString() ?? NONE} onValueChange={(v) => assign(e, v === NONE ? null : Number(v))}>
                          <Select.Trigger variant="ghost" color="gray" style={{ width: '100%', color: 'var(--gray-12)' }}>
                            {e.project_id != null ? projectName(e.project_id) : inherited ? (
                              <Tooltip content={inheritHint}><span className="inherited">{projectName(e.effective_project_id)}</span></Tooltip>
                            ) : <span className="inherited">Unassigned</span>}
                          </Select.Trigger>
                          <Select.Content>
                            <Select.Item value={NONE}>{inheritHint ? 'Inherit' : 'Unassigned'}</Select.Item>
                            <ProjectOptions projects={projects} departments={departments} />
                          </Select.Content>
                        </Select.Root>
                      </Table.Cell>
                      <Table.Cell><Labels labels={e.labels} /></Table.Cell>
                      <Table.Cell>
                        <Flex gap="1">
                          <IconButton size="1" variant="ghost" aria-label="Edit metadata" onClick={() => setEditing(e)}><Pencil1Icon /></IconButton>
                          {!e.present && (
                            <Tooltip content="Forget this entity's metadata">
                              <IconButton size="1" variant="ghost" color="red" aria-label="Forget" onClick={() => run(() => api.deleteEntity(selected!, e.entity_type, e.entity_name))}>
                                <TrashIcon />
                              </IconButton>
                            </Tooltip>
                          )}
                        </Flex>
                      </Table.Cell>
                    </Table.Row>
                  );
                })}
              </Table.Body>
            </Table.Root>
          </div>
        )}
      </Panel>
      <MetadataDialog
        entity={editing}
        projects={projects}
        departments={departments}
        open={editing != null}
        onOpenChange={(o) => !o && setEditing(null)}
        onSave={async (project_id, labels, notes) => {
          await api.putEntity(selected!, { entity_type: editing!.entity_type, entity_name: editing!.entity_name, project_id, labels, notes });
          await inv.reload();
        }}
      />
    </>
  );
}
