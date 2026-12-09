# Getafix Chargeback

Usage, quotas and cost showback for Apache Druid clusters.

Apache Druid has no built-in notion of tenants, quotas or chargeback. This app supplies that layer outside Druid:
it connects to one or more clusters, collects usage on a schedule, lets you attach ownership metadata to
datasources, supervisors and services, and reports usage against limits and cost per stakeholder.

- **Dedicated clusters**: mark the cluster *dedicated* and choose an owner project. All usage and cost go to the owner.
- **Shared clusters**: group datasources into *projects*. Each project gets usage totals, quotas and a share of the cluster cost.
- **Departments**: optionally group projects into *departments*. A department's usage and cost are the sum of its
  projects, and department quotas limit that sum (for example a storage budget shared by a business unit's teams).

## Screenshots

| Overview | Chargeback |
| --- | --- |
| ![Overview: cluster capacity, quotas and usage by department and project](docs/screenshots/overview.png) | ![Chargeback: monthly cost per department and project](docs/screenshots/chargeback.png) |
| **Inventory** | **Departments & projects** |
| ![Inventory: assign datasources to projects, with labels and notes](docs/screenshots/inventory.png) | ![Departments and their projects, with quotas](docs/screenshots/departments.png) |
| **Clusters** | **Cluster connection** |
| ![Clusters with authentication, deployment and cost](docs/screenshots/clusters.png) | ![Editing a cluster connection](docs/screenshots/cluster-dialog.png) |

Screenshots use generated sample data.

## What is collected

Each collection reads only system tables and read-only APIs through the Router:

| Source | Metrics |
| --- | --- |
| `sys.segments` (published, not overshadowed) | storage, replicated storage, segments, rows per datasource |
| `/druid/indexer/v1/supervisor?full` | reserved task slots per supervisor (`taskCount × replicas`, 0 when suspended) |
| `sys.tasks` | running tasks, task hours completed in the last 24h per datasource |
| `sys.servers` | servers, used and max size per service type and tier |
| `/druid/indexer/v1/workers` | task slot capacity and usage per worker category |

If an optional source fails (for example the user cannot read supervisors), the snapshot is stored as *partial*
and the reason is shown. Query load per project is not collected yet (see Roadmap).

The Druid user needs `READ` on the datasources (`DATASOURCE` `.*`), `STATE` and `CONFIG`, so it can see every
segment, task and supervisor. If `druid.sql.planner.authorizeSystemTablesDirectly=true`, it also needs `READ` on
the `SYSTEM_TABLE` resources it queries.

## Attribution rules

| Entity | Belongs to |
| --- | --- |
| datasource | its own assignment, else the owner of a dedicated cluster, else *Unassigned* |
| supervisor | its own assignment, else its datasource's project (so ingestion can be charged separately) |
| service / tier | its own assignment, else the owner of a dedicated cluster (shown in inventory) |

## Chargeback

Each cluster has an optional monthly cost and an allocation metric (replicated storage by default). For a month,
each project's share is its average share of that metric across the month's successful collections, and its
cost is `monthly cost × share`. A dedicated cluster with an owner is charged entirely to that owner. Export to CSV
from the Chargeback page or `GET /api/chargeback.csv?month=YYYY-MM`. Reports and the CSV include each project's department.

## Running it

### Docker Compose

```bash
export CHARGEBACK_SECRET_KEY=$(openssl rand -hex 32)
docker compose --profile postgres up --build   # or: --profile mysql
```

Open <http://localhost:8000>.

The app runs in a container, so `localhost` there is the container. To connect to a Druid running on the same
machine, use `http://host.docker.internal:8888` as the Router URL.

### Locally

Requires Python 3.10+ and Node 20+.

```bash
# Backend: pick the driver extra for your metadata store
cd backend
python -m venv .venv && . .venv/bin/activate
pip install -e '.[postgres]'          # or '.[mysql]'
cp ../.env.example .env               # set CHARGEBACK_DB_* and CHARGEBACK_SECRET_KEY
getafix-chargeback --port 8000

# Frontend (dev server with hot reload, proxies /api to :8000)
cd ../frontend
npm install
npm run dev                            # http://localhost:5173
```

`npm run build` writes `frontend/dist`, which the backend serves at `/` when present.

### Configuration

All settings are environment variables (or `backend/.env`); see [`.env.example`](.env.example).

| Variable | Default | |
| --- | --- | --- |
| `CHARGEBACK_DB_TYPE` | `postgres` | `postgres`, `mysql` or `sqlite` (development only) |
| `CHARGEBACK_DB_HOST` / `_PORT` / `_USER` / `_PASSWORD` / `_NAME` | `localhost` / 5432 or 3306 / `chargeback` / – / `chargeback` | |
| `CHARGEBACK_DB_URL` | – | full SQLAlchemy URL; overrides the above |
| `CHARGEBACK_SECRET_KEY` | – | encrypts stored Druid credentials. If unset, a key is generated in `~/.getafix/chargeback.key` |
| `CHARGEBACK_COLLECT_INTERVAL_MINUTES` | `60` | `0` disables scheduled collection |
| `CHARGEBACK_DRUID_TIMEOUT_SECONDS` | `60` | |

Tables are created on startup (`cb_*` prefix), so the app can share a schema. Use an empty database or schema.
Columns added in later versions are applied automatically at startup (see `migrations.py`).

### Druid connections

Clusters are reached through the Router URL with one of:

- **None**: no authentication
- **Basic**: username and password (Druid basic security, or a proxy that accepts it)
- **Bearer token**: `Authorization: Bearer …` (OIDC/JWT-fronted clusters and gateways)

TLS verification can be disabled per cluster, or pointed at a custom CA bundle. Passwords and tokens are
encrypted at rest (Fernet) and are never returned by the API.

## Tests

```bash
cd backend && pip install -e '.[dev,postgres,mysql]'
pytest                                                                   # SQLite
CHARGEBACK_DB_URL=postgresql+psycopg://user:pw@localhost/chargeback pytest
CHARGEBACK_DB_URL=mysql+pymysql://user:pw@localhost/chargeback pytest
```

The tests replace the Druid HTTP layer with a fake cluster, so no Druid is needed.

## Roadmap

- Query load per project (query count and time per datasource from broker request logs or metrics; Getafix's
  `BrokerLogParser` is a natural source)
- Usage trends per project over time
- Notifications when a quota passes its warning threshold
- Schema migrations (Alembic) once the data model settles
- Kerberos authentication, matching `ClusterAPICollector.py`

## License

Apache License 2.0. See [LICENSE](LICENSE).
