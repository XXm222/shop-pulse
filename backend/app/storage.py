"""Local dataset and versioned, atomic issue transitions."""

import json
import sqlite3
from contextlib import closing
from datetime import UTC, datetime
from pathlib import Path
from typing import Any

from fastapi import HTTPException
from pydantic import BaseModel, ConfigDict, Field

from .shop_ingest import (
    ShopDailyReportPayload,
    SkuCatalogItem,
    assemble_day_dataset,
    ensure_shop_tables,
    get_or_register_shop,
    seed_registry_from_static,
    sync_workflow_alerts,
)


class Transition(BaseModel):
    model_config = ConfigDict(extra="forbid", str_strip_whitespace=True)
    version: int = Field(ge=0)
    action: str = Field(pattern="^(assign|submit|approve|return|reopen)$")
    owner: str = Field(min_length=1, max_length=40)
    note: str = Field(default="", max_length=500)
    verify: str = Field(default="", max_length=500)


FLOW = {
    (0, "assign"): 1,
    (1, "submit"): 2,
    (2, "approve"): 3,
    (2, "return"): 1,
    (3, "reopen"): 1,
}


class Store:
    def __init__(self, path: Path, data_dir: Path):
        self.path, self.data_dir = path, data_dir
        self.datasets: dict[tuple[str, str], dict[str, Any]] = {}
        self._static_datasets: dict[tuple[str, str], dict[str, Any]] = {}

    def connect(self):
        db = sqlite3.connect(self.path, timeout=6)
        db.row_factory = sqlite3.Row
        return db

    def initialize(self):
        self.path.parent.mkdir(parents=True, exist_ok=True)
        with closing(self.connect()) as db, db:
            db.execute("""CREATE TABLE IF NOT EXISTS workflow(
                mode TEXT NOT NULL, day TEXT NOT NULL, task TEXT NOT NULL,
                version INTEGER NOT NULL, payload TEXT NOT NULL,
                PRIMARY KEY(mode,day,task))""")
            ensure_shop_tables(db)
            for file in sorted(self.data_dir.glob("*.json")):
                data = json.loads(file.read_text(encoding="utf-8"))
                key = (data["mode"], data["day"])
                if key in self._static_datasets:
                    raise ValueError(f"Duplicate mode/date: {key}")
                ids = {s["idx"] for s in data["shops"]}
                if len(ids) != len(data["shops"]) or len(
                    {r["id"] for r in data["alerts"]}
                ) != len(data["alerts"]):
                    raise ValueError(f"Duplicate shop or issue in {file.name}")
                self._static_datasets[key] = data
                self.datasets[key] = data
                for task in data["alerts"]:
                    if task["shop"] not in ids:
                        raise ValueError("Invalid task shop")
                    db.execute(
                        "INSERT OR IGNORE INTO workflow VALUES (?,?,?,0,?)",
                        (*key, task["id"], json.dumps(task, ensure_ascii=False)),
                    )
            seed_registry_from_static(db, self._static_datasets)
            # Load any persisted dynamic daily reports into memory
            days = [
                r["day"]
                for r in db.execute(
                    "SELECT DISTINCT day FROM shop_daily_reports ORDER BY day ASC"
                ).fetchall()
            ]
            for day in days:
                assembled = assemble_day_dataset(db, day)
                if assembled:
                    self.datasets[("real", day)] = assembled

    def list_datasets(self) -> list[dict[str, Any]]:
        return [
            {"mode": mode, "day": day, "shops": len(d["shops"])}
            for (mode, day), d in sorted(self.datasets.items())
        ]

    def upsert_shop_report(self, payload: dict[str, Any] | ShopDailyReportPayload, node_id: str) -> dict[str, Any]:
        model = (
            payload
            if isinstance(payload, ShopDailyReportPayload)
            else ShopDailyReportPayload.model_validate(payload)
        )
        day_str = model.day.isoformat()
        now = datetime.now(UTC).isoformat(timespec="seconds")
        body = model.model_dump(mode="json")
        with closing(self.connect()) as db, db:
            db.execute("BEGIN IMMEDIATE")
            idx = get_or_register_shop(
                db,
                shop_key=model.shop_key,
                platform=model.platform,
                name=model.name,
                shop_id=model.shop_id,
                team=model.team,
                day=day_str,
            )
            existing = db.execute(
                "SELECT version FROM shop_daily_reports WHERE day=? AND shop_key=?",
                (day_str, model.shop_key),
            ).fetchone()
            version = (int(existing["version"]) + 1) if existing else 1
            db.execute(
                """INSERT INTO shop_daily_reports(day, shop_key, node_id, state, payload, version, received_at)
                   VALUES (?,?,?,?,?,?,?)
                   ON CONFLICT(day, shop_key) DO UPDATE SET
                     node_id=excluded.node_id,
                     state=excluded.state,
                     payload=excluded.payload,
                     version=excluded.version,
                     received_at=excluded.received_at""",
                (
                    day_str,
                    model.shop_key,
                    node_id,
                    model.state,
                    json.dumps(body, ensure_ascii=False),
                    version,
                    now,
                ),
            )
            # Re-assemble affected day and any subsequent days within the 7-day trend window
            affected_days = [
                r["day"]
                for r in db.execute(
                    "SELECT DISTINCT day FROM shop_daily_reports WHERE day >= ? ORDER BY day ASC",
                    (day_str,),
                ).fetchall()
            ]
            assembled_current = None
            for d_str in affected_days:
                assembled = assemble_day_dataset(db, d_str)
                if assembled:
                    if d_str == day_str:
                        assembled_current = assembled
                        shop_states = {s["idx"]: s["state"] for s in assembled["shops"]}
                        sync_workflow_alerts(db, "real", d_str, assembled["alerts"], shop_states)
                    self.datasets[("real", d_str)] = assembled
        return {
            "ok": True,
            "day": day_str,
            "shop_key": model.shop_key,
            "shop_idx": idx,
            "version": version,
            "assembled_shops": len(assembled_current["shops"]) if assembled_current else 0,
        }

    def upsert_collector_node(self, node_id: str, payload: dict[str, Any]) -> None:
        now = datetime.now(UTC).isoformat(timespec="seconds")
        with closing(self.connect()) as db, db:
            db.execute(
                """INSERT INTO collector_nodes(node_id, payload, last_seen_at)
                   VALUES (?,?,?)
                   ON CONFLICT(node_id) DO UPDATE SET
                     payload=excluded.payload,
                     last_seen_at=excluded.last_seen_at""",
                (node_id, json.dumps(payload, ensure_ascii=False), now),
            )

    def list_sku_catalog(self) -> list[dict[str, Any]]:
        with closing(self.connect()) as db:
            rows = db.execute(
                "SELECT platform, product_id, family_code, family_name, unit_cost, shipping_cost, fee_rate, stock, listed_days, updated_at FROM sku_catalog ORDER BY platform, product_id"
            ).fetchall()
        return [dict(r) for r in rows]

    def upsert_sku_catalog(self, items: list[SkuCatalogItem]) -> dict[str, Any]:
        now = datetime.now(UTC).isoformat(timespec="seconds")
        with closing(self.connect()) as db, db:
            db.execute("BEGIN IMMEDIATE")
            for item in items:
                db.execute(
                    """INSERT INTO sku_catalog(platform, product_id, family_code, family_name, unit_cost, shipping_cost, fee_rate, stock, listed_days, updated_at)
                       VALUES (?,?,?,?,?,?,?,?,?,?)
                       ON CONFLICT(platform, product_id) DO UPDATE SET
                         family_code=excluded.family_code,
                         family_name=excluded.family_name,
                         unit_cost=excluded.unit_cost,
                         shipping_cost=excluded.shipping_cost,
                         fee_rate=excluded.fee_rate,
                         stock=excluded.stock,
                         listed_days=excluded.listed_days,
                         updated_at=excluded.updated_at""",
                    (
                        item.platform,
                        item.product_id,
                        item.family_code,
                        item.family_name,
                        item.unit_cost,
                        item.shipping_cost,
                        item.fee_rate,
                        item.stock,
                        item.listed_days,
                        now,
                    ),
                )
            # Refresh assembled datasets so cost/profit/family take effect immediately
            days = [
                r["day"]
                for r in db.execute(
                    "SELECT DISTINCT day FROM shop_daily_reports ORDER BY day ASC"
                ).fetchall()
            ]
            for d_str in days:
                assembled = assemble_day_dataset(db, d_str)
                if assembled:
                    self.datasets[("real", d_str)] = assembled
        return {"ok": True, "saved": len(items)}

    def collector_nodes(self) -> list[dict[str, Any]]:
        with closing(self.connect()) as db:
            rows = db.execute(
                "SELECT node_id, payload, last_seen_at FROM collector_nodes ORDER BY last_seen_at DESC"
            ).fetchall()
        out = []
        for r in rows:
            data = json.loads(r["payload"])
            data["node_id"] = r["node_id"]
            data["last_seen_at"] = r["last_seen_at"]
            out.append(data)
        return out

    def dataset(self, mode, day):
        if (mode, day) not in self.datasets:
            raise HTTPException(404, "没有对应日期的数据")
        return self.datasets[mode, day]

    def issues(self, mode, day):
        data = self.dataset(mode, day)
        with closing(self.connect()) as db:
            saved = {
                r["task"]: dict(json.loads(r["payload"]), version=r["version"])
                for r in db.execute(
                    "SELECT * FROM workflow WHERE mode=? AND day=?", (mode, day)
                )
            }
        ordered: list[dict[str, Any]] = []
        seen: set[str] = set()
        for t in data["alerts"]:
            tid = t["id"]
            if tid in saved:
                ordered.append(saved[tid])
                seen.add(tid)
        # Preserve any human-worked (phase > 0) or auto-resolved collection items no longer in active alerts
        for tid, item in saved.items():
            if tid in seen:
                continue
            if item.get("phase", 0) > 0:
                ordered.append(item)
        return ordered

    def transition(self, mode, day, task, change: Transition):
        self.dataset(mode, day)
        key = (mode, day, task)
        with closing(self.connect()) as db, db:
            db.execute("BEGIN IMMEDIATE")
            row = db.execute(
                "SELECT * FROM workflow WHERE mode=? AND day=? AND task=?", key
            ).fetchone()
            if not row:
                raise HTTPException(404, "没有该事项")
            if row["version"] != change.version:
                raise HTTPException(409, "记录已更新，请刷新后重试")
            obj = json.loads(row["payload"])
            old = obj["phase"]
            target = FLOW.get((old, change.action))
            if target is None:
                raise HTTPException(409, "当前状态不允许该操作")
            if old == 1 and not change.note:
                raise HTTPException(422, "请填写处理结果")
            if old == 2 and not change.verify:
                raise HTTPException(422, "请填写复查人及复查结论")
            owner = change.owner
            note = obj["note"] if old == 2 else change.note
            event = {
                "at": datetime.now(UTC).isoformat(timespec="seconds"),
                "owner": owner,
                "previous": old,
                "phase": target,
                "action": change.action,
                "note": note,
                "verify": change.verify if old == 2 else "",
            }
            obj["log"].append(event)
            obj.update(
                phase=target,
                owner=owner,
                note=note,
                verify=change.verify if target == 3 else "",
            )
            db.execute(
                "UPDATE workflow SET version=version+1,payload=? WHERE mode=? AND day=? AND task=?",
                (json.dumps(obj, ensure_ascii=False), *key),
            )
            return dict(obj, version=change.version + 1)
