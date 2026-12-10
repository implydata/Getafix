# Getafix

Tools for understanding how Apache Druid clusters are used.

| Tool | What it answers |
| --- | --- |
| [Chargeback](#chargeback) | How much of each cluster does each department and project use, against what quotas, and what does it cost? |
| [BrokerLogParser](#brokerlogparser) | Which queries run against which datasources, how they filter and group, and how long they take? |

## Chargeback

[`src/chargeback`](src/chargeback) is a web app that connects to one or more Druid clusters, collects usage on a
schedule, and reports it per department and project:

- **Dedicated and shared clusters**: a dedicated cluster belongs to one owner; on a shared cluster, datasources,
  supervisors and services are assigned to projects.
- **Quotas**: limits on storage, task slots and other metrics per project or department, with warnings.
- **Cost**: split a cluster's monthly cost by usage, or charge unit rates for storage (optionally per tier), task
  slots and task hours. Monthly reports with CSV export.

It stores its metadata in PostgreSQL or MySQL and connects to Druid with no authentication, basic auth or a bearer
token. It runs with Docker Compose or locally.

![Chargeback overview](src/chargeback/docs/screenshots/overview.png)

See the [Chargeback README](src/chargeback/README.md) for setup, configuration and how usage and cost are
calculated.

## BrokerLogParser

[`src/python/processors/BrokerLogParser.py`](src/python/processors/BrokerLogParser.py) turns Druid Broker request
logs into CSV files you can ingest back into Druid for analysis: one row per native query, plus a separate file of
SQL queries. Each row has the query type, datasource, time range and recency, filters, grouping dimensions,
aggregations, duration, bytes, success and error, and user.

It reads plain or `.gz` logs, single files or whole directories (in parallel), and handles both the older and newer
request log layouts. It needs only Python 3, with no extra packages.

```
./BrokerLogParser.py -i broker.log -o broker.csv     # SQL queries go to broker_sql.csv
./BrokerLogParser.py -i logs/ -o parsed/             # one CSV per log file, in parallel
```

See the [BrokerLogParser README](src/python/processors/README.md) for all options and output columns.
[`PivotResources`](src/python/processors/PivotResources) has a data cube and dashboard for exploring the results in
Imply Pivot.
