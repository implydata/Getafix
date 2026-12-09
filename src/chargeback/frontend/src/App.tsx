// Copyright 2026 Imply Data, Inc.
// SPDX-License-Identifier: Apache-2.0
import {
  BarChartIcon,
  ComponentInstanceIcon,
  DashboardIcon,
  IdCardIcon,
  StackIcon,
} from '@radix-ui/react-icons';
import { type ReactNode, useEffect, useState } from 'react';
import { api } from './api';
import { ChargebackPage } from './pages/Chargeback';
import { ClustersPage } from './pages/Clusters';
import { InventoryPage } from './pages/Inventory';
import { OverviewPage } from './pages/Overview';
import { ProjectsPage } from './pages/Projects';

type Route = { page: string; param?: string };

function parseHash(): Route {
  const [page = 'overview', param] = window.location.hash.replace(/^#\/?/, '').split('/');
  return { page: page || 'overview', param };
}

export function navigate(page: string, param?: string | number) {
  window.location.hash = `/${page}${param != null ? `/${param}` : ''}`;
}

const NAV: { group: { page: string; label: string; icon: ReactNode }[] }[] = [
  { group: [{ page: 'overview', label: 'Overview', icon: <DashboardIcon /> }] },
  {
    group: [
      { page: 'clusters', label: 'Clusters', icon: <StackIcon /> },
      { page: 'inventory', label: 'Inventory', icon: <ComponentInstanceIcon /> },
      { page: 'projects', label: 'Departments', icon: <IdCardIcon /> },
    ],
  },
  { group: [{ page: 'chargeback', label: 'Chargeback', icon: <BarChartIcon /> }] },
];

export function App() {
  const [route, setRoute] = useState<Route>(parseHash);
  const [health, setHealth] = useState<{ version: string; database: string } | null>(null);

  useEffect(() => {
    const onHash = () => setRoute(parseHash());
    window.addEventListener('hashchange', onHash);
    api.health().then(setHealth).catch(() => setHealth(null));
    return () => window.removeEventListener('hashchange', onHash);
  }, []);

  let page: ReactNode;
  switch (route.page) {
    case 'clusters':
      page = <ClustersPage />;
      break;
    case 'inventory':
      page = <InventoryPage clusterId={route.param ? Number(route.param) : undefined} />;
      break;
    case 'projects':
      page = <ProjectsPage />;
      break;
    case 'chargeback':
      page = <ChargebackPage />;
      break;
    default:
      page = <OverviewPage />;
  }

  return (
    <div className="shell">
      <nav className="nav" aria-label="Main">
        <div className="nav-brand">
          <img className="nav-brand-mark" src="/getafix-logo.png" alt="Getafix logo" />
          <span className="nav-brand-text">
            <span className="nav-brand-product">Getafix</span>
            Chargeback
          </span>
        </div>
        {NAV.map((section, i) => (
          <div key={i}>
            {i > 0 && <div className="nav-rule" />}
            {section.group.map((item) => (
              <a
                key={item.page}
                className="nav-item"
                href={`#/${item.page}`}
                aria-current={route.page === item.page ? 'page' : undefined}
              >
                {item.icon}
                {item.label}
              </a>
            ))}
          </div>
        ))}
        <div className="nav-footer">
          Getafix Chargeback {health?.version ?? ''}
          <br />
          {health ? `Metadata: ${health.database}` : 'API unreachable'}
        </div>
      </nav>
      <main className="main">{page}</main>
    </div>
  );
}
