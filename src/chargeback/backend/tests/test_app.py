# Copyright 2026 Imply Data, Inc.
# SPDX-License-Identifier: Apache-2.0

from __future__ import annotations

from datetime import date

from getafix_chargeback.collector import parse_supervisor


def make_cluster(client, **overrides):
    body = {"name": "shared", "router_url": "http://router:8888", "auth_type": "none",
            "monthly_cost": 1000, "allocation_metric": "replicated_storage_bytes", **overrides}
    r = client.post("/api/clusters", json=body)
    assert r.status_code == 201, r.text
    return r.json()


def make_project(client, name):
    r = client.post("/api/projects", json={"name": name, "owner_name": "Owner", "cost_center": "CC-1"})
    assert r.status_code == 201, r.text
    return r.json()


def test_parse_supervisor_variants():
    assert parse_supervisor({"id": "a", "spec": {"type": "kafka", "dataSchema": {"dataSource": "x"},
                                                 "ioConfig": {"taskCount": 3, "replicas": 2}}}) == ("a", "x", 6, False)
    assert parse_supervisor({"id": "c", "spec": {"type": "autocompact", "spec": {}}})[2] == 0
    assert parse_supervisor({"spec": {}}) is None


def test_credentials_are_encrypted_and_never_returned(client, druid):
    c = make_cluster(client, auth_type="basic", username="admin", secret="hunter2")
    assert c["has_secret"] is True
    assert "secret" not in c and "hunter2" not in str(c)

    from getafix_chargeback.db import new_session
    from getafix_chargeback.models import Cluster
    with new_session() as s:
        stored = s.get(Cluster, c["id"]).secret_encrypted
    assert stored and "hunter2" not in stored

    r = client.post(f"/api/clusters/{c['id']}/test")
    assert r.json()["ok"] is True
    assert druid.calls[0][2]["auth"] == ("admin", "hunter2")

    # Updating without a secret keeps it; switching to bearer requires a new token.
    body = {**c, "secret": None}
    assert client.put(f"/api/clusters/{c['id']}", json=body).json()["has_secret"] is True
    r = client.put(f"/api/clusters/{c['id']}", json={**body, "auth_type": "bearer"})
    assert r.status_code == 422
    r = client.put(f"/api/clusters/{c['id']}", json={**body, "auth_type": "bearer", "secret": "tok"})
    assert r.status_code == 200
    druid.calls.clear()
    client.post(f"/api/clusters/{c['id']}/test")
    assert druid.calls[0][2]["headers"]["Authorization"] == "Bearer tok"


def test_unauthenticated_test_before_save(client, druid):
    r = client.post("/api/clusters/test", json={"router_url": "http://r:8888"})
    assert r.json() == {"ok": True, "version": "34.0.0", "message": "Connected to Druid 34.0.0"}
    assert druid.calls[0][2]["auth"] is None


def test_collect_attribute_quota_and_chargeback(client, druid):
    cluster = make_cluster(client)
    analytics = make_project(client, "analytics")
    marketing = make_project(client, "marketing")

    snap = client.post(f"/api/clusters/{cluster['id']}/collect").json()
    assert snap["status"] == "ok"

    cid = cluster["id"]
    client.post(f"/api/clusters/{cid}/entities/bulk",
                json={"entity_type": "datasource", "entity_names": ["clicks"], "project_id": marketing["id"]})
    client.put(f"/api/clusters/{cid}/entities",
               json={"entity_type": "datasource", "entity_name": "wikipedia",
                     "project_id": analytics["id"], "labels": {"team": "data"}, "notes": "public data"})
    # A supervisor can be charged to a different project than its datasource.
    client.put(f"/api/clusters/{cid}/entities",
               json={"entity_type": "supervisor", "entity_name": "clicks-backfill",
                     "project_id": analytics["id"]})

    inv = client.get(f"/api/clusters/{cid}/inventory").json()
    rows = {(e["entity_type"], e["entity_name"]): e for e in inv["entities"]}
    assert rows[("datasource", "wikipedia")]["labels"] == {"team": "data"}
    assert rows[("supervisor", "clicks")]["effective_project_id"] == marketing["id"]
    assert rows[("supervisor", "clicks-backfill")]["effective_project_id"] == analytics["id"]
    assert rows[("datasource", "orphan")]["effective_project_id"] is None

    client.put(f"/api/projects/{marketing['id']}/quotas", json=[
        {"metric": "replicated_storage_bytes", "limit_value": 5000, "warn_pct": 80},
        {"metric": "ingest_task_slots", "cluster_id": cid, "limit_value": 10},
    ])

    summary = client.get("/api/usage/summary").json()
    projects = {p["name"]: p for p in summary["projects"]}
    m = projects["marketing"]
    assert m["totals"]["replicated_storage_bytes"] == 6000
    assert m["totals"]["ingest_task_slots"] == 4
    assert m["totals"]["running_tasks"] == 5
    assert m["totals"]["task_hours_24h"] == 2
    a = projects["analytics"]
    assert a["totals"]["ingest_task_slots"] == 1  # backfill only; paused supervisor reserves none
    assert projects["Unassigned"]["totals"]["storage_bytes"] == 2000
    quotas = {q["metric"]: q for q in m["quotas"]}
    assert quotas["replicated_storage_bytes"]["status"] == "exceeded"
    assert quotas["ingest_task_slots"]["status"] == "ok"
    cap = summary["clusters"][0]["capacity"]
    assert cap["storage_capacity_bytes"] == 100_000 and cap["task_slot_capacity"] == 8

    report = client.get("/api/chargeback", params={"month": date.today().strftime("%Y-%m")}).json()
    costs = {r["project_name"]: r["cost"] for r in report["rows"]}
    # replicated storage 2000 / 6000 / 2000 of 10000
    assert costs == {"analytics": 200.0, "marketing": 600.0, "Unassigned": 200.0}

    csv = client.get("/api/chargeback.csv").text.splitlines()
    assert csv[0].startswith("month,cluster,department,project")
    assert len(csv) == 4


def test_dedicated_cluster_charged_to_owner(client, druid):
    owner = make_project(client, "production-team")
    cluster = make_cluster(client, name="production", deployment="dedicated",
                           owner_project_id=owner["id"], monthly_cost=5000)
    client.post(f"/api/clusters/{cluster['id']}/collect")
    report = client.get("/api/chargeback").json()
    owner_rows = [r for r in report["rows"] if r["project_id"] == owner["id"]]
    assert owner_rows[0]["cost"] == 5000
    summary = client.get("/api/usage/summary").json()
    assert {p["name"] for p in summary["projects"]} == {"production-team"}


def test_partial_and_failed_collections(client, druid):
    cluster = make_cluster(client)
    druid.fail.add("supervisor")
    snap = client.post(f"/api/clusters/{cluster['id']}/collect").json()
    assert snap["status"] == "partial" and "supervisors" in snap["error"]

    druid.fail.add("sys.segments")
    snap = client.post(f"/api/clusters/{cluster['id']}/collect").json()
    assert snap["status"] == "error"
    # The failed run does not hide the last good data.
    inv = client.get(f"/api/clusters/{cluster['id']}/inventory").json()
    assert inv["snapshot"]["status"] == "partial"
    assert client.get(f"/api/clusters/{cluster['id']}").json()["last_status"] == "error"


def test_validation(client, druid):
    assert client.post("/api/clusters", json={"name": "x", "router_url": "router:8888"}).status_code == 422
    assert client.post("/api/clusters", json={"name": "x", "router_url": "http://r",
                                              "auth_type": "basic"}).status_code == 422
    make_cluster(client)
    assert client.post("/api/clusters", json={"name": "shared", "router_url": "http://r"}).status_code == 409
    p = make_project(client, "p")
    r = client.put(f"/api/projects/{p['id']}/quotas", json=[{"metric": "nope", "limit_value": 1}])
    assert r.status_code == 422
    assert client.get("/api/chargeback", params={"month": "2026-13"}).status_code == 422


def test_localhost_hint_inside_container(monkeypatch):
    from getafix_chargeback import druid

    monkeypatch.setattr(druid.os.path, "exists", lambda p: p == "/.dockerenv")
    assert "host.docker.internal" in druid._container_hint("http://localhost:8888/status")
    assert druid._container_hint("http://router.example.com:8888/status") == ""
    monkeypatch.setattr(druid.os.path, "exists", lambda p: False)
    assert druid._container_hint("http://localhost:8888/status") == ""


def test_departments_roll_up_usage_quotas_and_cost(client, druid):
    cluster = make_cluster(client)
    cid = cluster["id"]
    r = client.post("/api/departments", json={"name": "Commercial", "cost_center": "D-1"})
    assert r.status_code == 201, r.text
    dept = r.json()
    assert client.post("/api/departments", json={"name": "Commercial"}).status_code == 409

    marketing = client.post("/api/projects", json={"name": "marketing", "department_id": dept["id"]}).json()
    sales = client.post("/api/projects", json={"name": "sales", "department_id": dept["id"]}).json()
    research = make_project(client, "research")  # no department
    assert marketing["department_id"] == dept["id"]
    assert client.post("/api/projects", json={"name": "x", "department_id": 999}).status_code == 422

    client.post(f"/api/clusters/{cid}/collect")
    client.post(f"/api/clusters/{cid}/entities/bulk",
                json={"entity_type": "datasource", "entity_names": ["clicks"], "project_id": marketing["id"]})
    client.post(f"/api/clusters/{cid}/entities/bulk",
                json={"entity_type": "datasource", "entity_names": ["wikipedia"], "project_id": sales["id"]})
    client.post(f"/api/clusters/{cid}/entities/bulk",
                json={"entity_type": "datasource", "entity_names": ["orphan"], "project_id": research["id"]})

    r = client.put(f"/api/departments/{dept['id']}/quotas", json=[
        {"metric": "replicated_storage_bytes", "limit_value": 10_000, "warn_pct": 75},
        {"metric": "segment_count", "cluster_id": cid, "limit_value": 100},
    ])
    assert r.status_code == 200 and r.json()[0]["department_id"] == dept["id"]

    summary = client.get("/api/usage/summary").json()
    d = summary["departments"][0]
    assert sorted(d["project_ids"]) == sorted([marketing["id"], sales["id"]])
    assert d["totals"]["replicated_storage_bytes"] == 8000  # 6000 + 2000
    assert d["by_cluster"][str(cid)]["segment_count"] == 40
    quotas = {q["metric"]: q for q in d["quotas"]}
    assert quotas["replicated_storage_bytes"]["status"] == "warning"  # 80% >= 75%
    assert quotas["segment_count"]["status"] == "ok"
    projects = {p["name"]: p for p in summary["projects"]}
    assert projects["research"]["department_id"] is None

    report = client.get("/api/chargeback").json()
    by_project = {r["project_name"]: r for r in report["rows"]}
    assert by_project["marketing"]["department_name"] == "Commercial"
    assert by_project["research"]["department_name"] is None
    csv = client.get("/api/chargeback.csv").text.splitlines()
    assert csv[0].split(",")[:4] == ["month", "cluster", "department", "project"]
    assert any(",Commercial,marketing," in line for line in csv)

    # Deleting the department keeps its projects.
    assert client.delete(f"/api/departments/{dept['id']}").status_code == 204
    projects = {p["name"]: p for p in client.get("/api/projects").json()}
    assert projects["marketing"]["department_id"] is None
    assert client.get("/api/usage/summary").json()["departments"] == []


def test_deleting_project_unassigns_entities_and_cluster_owner(client, druid):
    owner = make_project(client, "owner")
    cluster = make_cluster(client, deployment="dedicated", owner_project_id=owner["id"])
    client.put(f"/api/clusters/{cluster['id']}/entities",
               json={"entity_type": "datasource", "entity_name": "clicks", "project_id": owner["id"]})
    assert client.delete(f"/api/projects/{owner['id']}").status_code == 204
    assert client.get(f"/api/clusters/{cluster['id']}").json()["owner_project_id"] is None
    inv = client.get(f"/api/clusters/{cluster['id']}/inventory").json()
    assert [e["project_id"] for e in inv["entities"]] == [None]


def test_upgrade_adds_department_column_to_existing_database(tmp_path):
    from sqlalchemy import create_engine, inspect, text

    from getafix_chargeback import migrations, models  # noqa: F401
    from getafix_chargeback.db import Base

    engine = create_engine(f"sqlite:///{tmp_path / 'old.db'}")
    with engine.begin() as conn:  # cb_project as created by 0.1.0
        conn.execute(text("CREATE TABLE cb_project (id INTEGER PRIMARY KEY, name VARCHAR(128) UNIQUE, "
                          "description TEXT, owner_name VARCHAR(255), owner_email VARCHAR(255), "
                          "cost_center VARCHAR(128), labels JSON, created_at DATETIME)"))
        conn.execute(text("INSERT INTO cb_project (name, labels) VALUES ('legacy', '{}')"))
    Base.metadata.create_all(engine)
    migrations.upgrade(engine)
    migrations.upgrade(engine)  # idempotent
    assert "department_id" in {c["name"] for c in inspect(engine).get_columns("cb_project")}
    with engine.connect() as conn:
        assert conn.execute(text("SELECT name, department_id FROM cb_project")).all() == [("legacy", None)]


def test_unit_rate_pricing(client, druid):
    import calendar

    GB = 1024**3
    # Rates mode needs at least one rate.
    r = client.post("/api/clusters", json={"name": "x", "router_url": "http://r", "pricing_model": "rates"})
    assert r.status_code == 422
    cluster = make_cluster(client, pricing_model="rates", monthly_cost=None,
                           storage_rate=0.5, storage_rate_metric="replicated_storage_bytes",
                           slot_rate=40, task_hour_rate=0.25)
    assert (cluster["storage_rate"], cluster["slot_rate"], cluster["task_hour_rate"]) == (0.5, 40, 0.25)
    cid = cluster["id"]
    marketing = make_project(client, "marketing")
    client.post(f"/api/clusters/{cid}/collect")
    client.post(f"/api/clusters/{cid}/entities/bulk",
                json={"entity_type": "datasource", "entity_names": ["clicks"], "project_id": marketing["id"]})

    month = date.today().strftime("%Y-%m")
    report = client.get("/api/chargeback", params={"month": month}).json()
    days = calendar.monthrange(date.today().year, date.today().month)[1]
    assert report["projected"] is True and report["days_in_month"] == days
    c = report["clusters"][0]
    assert c["method"] == "rates" and c["pricing_model"] == "rates"

    row = {r["project_name"]: r for r in report["rows"]}["marketing"]
    # clicks: 6000 replicated bytes, 4 + 1 reserved slots, 2 task hours per day
    assert row["storage_gb"] == 6000 / GB
    assert row["storage_cost"] == round(6000 / GB * 0.5, 2)
    assert row["task_slots"] == 5 and row["slot_cost"] == 200.0
    assert row["task_hours"] == 2 * days and row["task_cost"] == round(2 * days * 0.25, 2)
    assert row["cost"] == round(row["storage_cost"] + 200.0 + row["task_cost"], 2)
    assert c["total_cost"] == round(sum(r["cost"] for r in report["rows"]), 2)
    assert abs(sum(r["share"] for r in report["rows"]) - 1) < 1e-9

    # Only the rates that are set are charged.
    client.put(f"/api/clusters/{cid}", json={**cluster, "storage_rate": None, "task_hour_rate": None})
    row = {r["project_name"]: r for r in client.get("/api/chargeback").json()["rows"]}["marketing"]
    assert (row["storage_cost"], row["slot_cost"], row["task_cost"], row["cost"]) == (None, 200.0, None, 200.0)

    csv = client.get("/api/chargeback.csv").text.splitlines()
    header = csv[0].split(",")
    assert header[:5] == ["month", "cluster", "department", "project", "pricing_model"]
    assert {"storage_cost", "slot_cost", "task_cost", "cost"} <= set(header)
    line = next(l.split(",") for l in csv[1:] if ",marketing," in l)
    assert line[header.index("pricing_model")] == "rates" and line[header.index("slot_cost")] == "200.00"


def test_upgrade_adds_pricing_columns(tmp_path):
    from sqlalchemy import create_engine, inspect, text

    from getafix_chargeback import migrations, models  # noqa: F401
    from getafix_chargeback.db import Base

    engine = create_engine(f"sqlite:///{tmp_path / 'old.db'}")
    Base.metadata.create_all(engine)
    with engine.begin() as conn:  # make cb_cluster look like it did before pricing models
        for col in ("pricing_model", "storage_rate", "storage_rate_metric", "storage_tier_rates", "slot_rate",
                    "task_hour_rate"):
            conn.execute(text(f"ALTER TABLE cb_cluster DROP COLUMN {col}"))
        conn.execute(text("INSERT INTO cb_cluster (name, router_url, auth_type, verify_tls, deployment, currency, "
                          "allocation_metric, created_at) VALUES ('old', 'http://r', 'none', 1, 'shared', 'USD', "
                          "'storage_bytes', CURRENT_TIMESTAMP)"))
    migrations.upgrade(engine)
    migrations.upgrade(engine)
    with engine.connect() as conn:
        assert conn.execute(text("SELECT pricing_model, storage_rate_metric, slot_rate FROM cb_cluster")).one() == \
            ("allocate", "replicated_storage_bytes", None)


def test_storage_priced_per_tier(client, druid):
    GB = 1024**3
    # Tier rates alone are enough for unit-rate pricing; "warm" has no rate of its own.
    cluster = make_cluster(client, pricing_model="rates", monthly_cost=None, storage_rate=None,
                           storage_tier_rates={"hot": 2.0, " ": 9.0})
    assert cluster["storage_tier_rates"] == {"hot": 2.0}  # blank tier names dropped
    cid = cluster["id"]
    marketing = make_project(client, "marketing")
    client.post(f"/api/clusters/{cid}/collect")
    client.post(f"/api/clusters/{cid}/entities/bulk",
                json={"entity_type": "datasource", "entity_names": ["clicks"], "project_id": marketing["id"]})

    inv = client.get(f"/api/clusters/{cid}/inventory").json()
    clicks = next(e for e in inv["entities"] if e["entity_name"] == "clicks")
    assert clicks["metrics"]["tier_bytes:hot"] == 4000 and clicks["metrics"]["tier_bytes:cold"] == 2000

    row = {r["project_name"]: r for r in client.get("/api/chargeback").json()["rows"]}["marketing"]
    tiers = {t["tier"]: t for t in row["storage_by_tier"]}
    assert tiers["hot"]["rate"] == 2.0 and tiers["hot"]["cost"] == round(4000 / GB * 2.0, 2)
    assert tiers["cold"]["rate"] is None and tiers["cold"]["cost"] is None  # no rate, no default
    assert row["storage_gb"] == 6000 / GB
    assert row["storage_cost"] == round(4000 / GB * 2.0, 2)

    # A default storage rate prices the tiers without their own rate.
    client.put(f"/api/clusters/{cid}", json={**cluster, "storage_rate": 0.5})
    row = {r["project_name"]: r for r in client.get("/api/chargeback").json()["rows"]}["marketing"]
    tiers = {t["tier"]: t for t in row["storage_by_tier"]}
    assert tiers["cold"]["rate"] == 0.5
    assert row["storage_cost"] == round(4000 / GB * 2.0 + 2000 / GB * 0.5, 2)
    line = next(l for l in client.get("/api/chargeback.csv").text.splitlines() if ",marketing," in l)
    assert "cold=" in line and "hot=" in line


def test_tier_query_failure_is_partial(client, druid):
    cluster = make_cluster(client)
    druid.fail.add("sys.server_segments")
    snap = client.post(f"/api/clusters/{cluster['id']}/collect").json()
    assert snap["status"] == "partial" and "storage by tier" in snap["error"]
