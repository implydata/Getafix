// Copyright 2026 Imply Data, Inc.
// SPDX-License-Identifier: Apache-2.0
import { Select } from '@radix-ui/themes';
import type { Department, Project } from '../api';

/** Groups projects by department, departments alphabetically, projects without one last. */
export function groupProjects(projects: Project[], departments: Department[]) {
  const groups = departments
    .map((d) => ({ department: d as Department | null, projects: projects.filter((p) => p.department_id === d.id) }))
    .filter((g) => g.projects.length > 0);
  const loose = projects.filter((p) => p.department_id == null || !departments.some((d) => d.id === p.department_id));
  if (loose.length) groups.push({ department: null, projects: loose });
  return groups;
}

/** <Select.Item>s for every project, under a label per department. */
export function ProjectOptions({ projects, departments }: { projects: Project[]; departments: Department[] }) {
  const groups = groupProjects(projects, departments);
  const labelled = groups.some((g) => g.department);
  return (
    <>
      {groups.map((g) => (
        <Select.Group key={g.department?.id ?? 'none'}>
          {labelled && <Select.Label>{g.department?.name ?? 'No department'}</Select.Label>}
          {g.projects.map((p) => (
            <Select.Item key={p.id} value={String(p.id)}>{p.name}</Select.Item>
          ))}
        </Select.Group>
      ))}
    </>
  );
}
