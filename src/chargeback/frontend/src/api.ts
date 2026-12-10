// Copyright 2026 Imply Data, Inc.
// SPDX-License-Identifier: Apache-2.0

export type AuthType = 'none' | 'basic' | 'bearer';
export type Deployment = 'shared' | 'dedicated';
export type PricingModel = 'allocate' | 'rates';
export type EntityType = 'datasource' | 'supervisor' | 'service';
export type Metrics = Record<string, number>;

export interface Cluster {
  id: number;
  name: string;
  description: string | null;
  router_url: string;
  auth_type: AuthType;
  username: string | null;
  has_secret: boolean;
  verify_tls: boolean;
  ca_bundle_path: string | null;
  deployment: Deployment;
  owner_project_id: number | null;
  monthly_cost: number | null;
  currency: string;
  allocation_metric: string;
  pricing_model: PricingModel;
  storage_rate: number | null;
  storage_rate_metric: 'storage_bytes' | 'replicated_storage_bytes';
  storage_tier_rates: Record<string, number>;
  slot_rate: number | null;
  task_hour_rate: number | null;
  created_at: string;
  last_collected_at: string | null;
  last_status: string | null;
  last_error: string | null;
}

export type ClusterInput = Omit<
  Cluster,
  'id' | 'has_secret' | 'created_at' | 'last_collected_at' | 'last_status' | 'last_error'
> & { secret?: string | null };

export interface Department {
  id: number;
  name: string;
  description: string | null;
  owner_name: string | null;
  owner_email: string | null;
  cost_center: string | null;
  labels: Record<string, string>;
  created_at: string;
}
export type DepartmentInput = Omit<Department, 'id' | 'created_at'>;

export interface Project extends Department {
  department_id: number | null;
}
export type ProjectInput = Omit<Project, 'id' | 'created_at'>;

export interface Quota {
  id?: number;
  metric: string;
  cluster_id: number | null;
  limit_value: number;
  warn_pct: number;
}

export interface MetricDef {
  key: string;
  label: string;
  unit: 'bytes' | 'count' | 'slots' | 'hours';
  description: string;
  quotable: boolean;
  allocatable: boolean;
}

export interface TestResult {
  ok: boolean;
  version: string | null;
  message: string;
}

export type QuotaStatus = 'ok' | 'warning' | 'exceeded';

export interface Summary {
  clusters: {
    id: number;
    name: string;
    deployment: Deployment;
    owner_project_id: number | null;
    collected_at: string | null;
    status: string | null;
    last_status: string | null;
    last_error: string | null;
    capacity: Metrics;
  }[];
  departments: (UsageOwner & { id: number; project_ids: number[] })[];
  projects: (UsageOwner & { id: number | null; department_id: number | null })[];
}

export interface EvaluatedQuota extends Quota {
  id: number;
  usage: number;
  pct: number | null;
  status: QuotaStatus;
}

interface UsageOwner {
  name: string;
  owner_name: string | null;
  cost_center: string | null;
  totals: Metrics;
  by_cluster: Record<string, Metrics>;
  quotas: EvaluatedQuota[];
}

export interface InventoryEntity {
  entity_type: EntityType;
  entity_name: string;
  parent_name: string | null;
  metrics: Metrics;
  present: boolean;
  project_id: number | null;
  effective_project_id: number | null;
  labels: Record<string, string>;
  notes: string | null;
}

export interface Inventory {
  snapshot: { id: number; collected_at: string; status: string; error: string | null } | null;
  entities: InventoryEntity[];
}

export interface TierCost {
  tier: string;
  gb: number;
  rate: number | null;
  cost: number | null;
}

export interface ChargebackReport {
  month: string;
  projected: boolean;
  days_in_month: number;
  clusters: {
    id: number;
    name: string;
    deployment: Deployment;
    monthly_cost: number | null;
    currency: string;
    allocation_metric: string;
    pricing_model: PricingModel;
    storage_rate: number | null;
    storage_rate_metric: string;
    storage_tier_rates: Record<string, number>;
    slot_rate: number | null;
    task_hour_rate: number | null;
    total_cost: number | null;
    snapshot_count: number;
    method: 'owner' | 'share' | 'rates';
  }[];
  rows: {
    cluster_id: number;
    cluster_name: string;
    project_id: number | null;
    project_name: string;
    department_id: number | null;
    department_name: string | null;
    avg_value: number;
    share: number;
    storage_gb: number;
    task_slots: number;
    task_hours: number;
    storage_cost: number | null;
    slot_cost: number | null;
    task_cost: number | null;
    storage_by_tier: TierCost[] | null;
    cost: number | null;
    currency: string;
  }[];
}

export interface Snapshot {
  id: number;
  status: string;
  error: string | null;
  collected_at: string;
  duration_ms: number;
}

async function request<T>(method: string, path: string, body?: unknown): Promise<T> {
  const res = await fetch(path, {
    method,
    headers: body === undefined ? undefined : { 'Content-Type': 'application/json' },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  if (!res.ok) {
    let message = `${res.status} ${res.statusText}`;
    try {
      const data = await res.json();
      if (typeof data.detail === 'string') message = data.detail;
      else if (Array.isArray(data.detail)) {
        message = data.detail
          .map((d: { loc?: string[]; msg: string }) => `${d.loc?.slice(1).join('.') ?? ''}: ${d.msg}`)
          .join('; ');
      }
    } catch {
      /* not JSON */
    }
    throw new Error(message);
  }
  return res.status === 204 ? (undefined as T) : res.json();
}

export const api = {
  health: () => request<{ ok: boolean; version: string; database: string; snapshots: number }>('GET', '/api/health'),
  metrics: () => request<{ project: MetricDef[]; cluster: MetricDef[] }>('GET', '/api/metrics'),

  clusters: () => request<Cluster[]>('GET', '/api/clusters'),
  createCluster: (c: ClusterInput) => request<Cluster>('POST', '/api/clusters', c),
  updateCluster: (id: number, c: ClusterInput) => request<Cluster>('PUT', `/api/clusters/${id}`, c),
  deleteCluster: (id: number) => request<void>('DELETE', `/api/clusters/${id}`),
  testConnection: (c: Partial<ClusterInput>, clusterId?: number) =>
    request<TestResult>('POST', `/api/clusters/test${clusterId ? `?cluster_id=${clusterId}` : ''}`, c),
  testCluster: (id: number) => request<TestResult>('POST', `/api/clusters/${id}/test`),
  collect: (id: number) => request<Snapshot>('POST', `/api/clusters/${id}/collect`),
  inventory: (id: number) => request<Inventory>('GET', `/api/clusters/${id}/inventory`),
  putEntity: (
    id: number,
    e: { entity_type: EntityType; entity_name: string; project_id: number | null; labels: Record<string, string>; notes: string | null },
  ) => request<{ ok: boolean }>('PUT', `/api/clusters/${id}/entities`, e),
  deleteEntity: (id: number, entity_type: EntityType, name: string) =>
    request<void>('DELETE', `/api/clusters/${id}/entities/${entity_type}/${encodeURIComponent(name)}`),
  bulkAssign: (id: number, entity_type: EntityType, entity_names: string[], project_id: number | null) =>
    request<{ ok: boolean }>('POST', `/api/clusters/${id}/entities/bulk`, { entity_type, entity_names, project_id }),

  departments: () => request<Department[]>('GET', '/api/departments'),
  createDepartment: (d: DepartmentInput) => request<Department>('POST', '/api/departments', d),
  updateDepartment: (id: number, d: DepartmentInput) => request<Department>('PUT', `/api/departments/${id}`, d),
  deleteDepartment: (id: number) => request<void>('DELETE', `/api/departments/${id}`),
  departmentQuotas: (id: number) => request<Quota[]>('GET', `/api/departments/${id}/quotas`),
  setDepartmentQuotas: (id: number, q: Quota[]) => request<Quota[]>('PUT', `/api/departments/${id}/quotas`, q),

  projects: () => request<Project[]>('GET', '/api/projects'),
  createProject: (p: ProjectInput) => request<Project>('POST', '/api/projects', p),
  updateProject: (id: number, p: ProjectInput) => request<Project>('PUT', `/api/projects/${id}`, p),
  deleteProject: (id: number) => request<void>('DELETE', `/api/projects/${id}`),
  quotas: (id: number) => request<Quota[]>('GET', `/api/projects/${id}/quotas`),
  setQuotas: (id: number, q: Quota[]) => request<Quota[]>('PUT', `/api/projects/${id}/quotas`, q),

  summary: () => request<Summary>('GET', '/api/usage/summary'),
  chargeback: (month: string) => request<ChargebackReport>('GET', `/api/chargeback?month=${month}`),
};
