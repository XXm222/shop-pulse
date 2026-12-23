"""Isolated SQLite storage for customer service chat collection (chat_qc.sqlite3)."""

from __future__ import annotations

import hashlib
import json
import sqlite3
import threading
from datetime import UTC, datetime
from pathlib import Path
from typing import Any, Literal

from pydantic import BaseModel, ConfigDict, Field

ChatPlatform = Literal["pdd", "tmall", "taobao", "douyin", "jd"]
ChatRole = Literal["buyer", "agent", "robot", "system", "unknown"]
ChatContentType = Literal["text", "image", "card", "system", "other"]
ChatCollectionStatus = Literal[
    "completed",
    "partial",
    "empty_unverified",
    "awaiting_verification",
    "error",
]


def _now_iso() -> str:
    return datetime.now(UTC).isoformat(timespec="seconds")


def _parse_iso(value: str | None) -> datetime | None:
    if not value:
        return None
    raw = str(value).strip()
    if raw.endswith("Z"):
        raw = raw[:-1] + "+00:00"
    try:
        dt = datetime.fromisoformat(raw)
        if dt.tzinfo is None:
            dt = dt.replace(tzinfo=UTC)
        return dt.astimezone(UTC)
    except ValueError:
        return None


def conversation_pk_for(shop_key: str, business_day: str, conversation_id: str) -> str:
    digest = hashlib.sha256(f"{shop_key}|{business_day}|{conversation_id}".encode("utf-8")).hexdigest()
    return digest[:32]


class ChatMessagePayload(BaseModel):
    model_config = ConfigDict(extra="ignore")

    msg_id: str = Field(min_length=1, max_length=160)
    send_time: str = Field(default="", max_length=64)
    send_ts_ms: int | None = None
    sender: str = Field(default="", max_length=160)
    raw_role: ChatRole = "unknown"
    content_type: ChatContentType = "text"
    content: str = Field(default="", max_length=20000)
    display_text: str = Field(default="", max_length=20000)
    image_urls: list[str] = Field(default_factory=list, max_length=20)
    raw_payload: dict[str, Any] = Field(default_factory=dict)


class ChatConversationPayload(BaseModel):
    model_config = ConfigDict(extra="ignore")

    conversation_id: str = Field(min_length=1, max_length=160)
    buyer_key: str = Field(default="", max_length=160)
    buyer_nick: str = Field(default="", max_length=160)
    agent_nicks: list[str] = Field(default_factory=list, max_length=32)
    started_at: str = Field(default="", max_length=64)
    ended_at: str = Field(default="", max_length=64)
    messages: list[ChatMessagePayload] = Field(default_factory=list, max_length=5000)


class ChatSessionsUploadPayload(BaseModel):
    model_config = ConfigDict(extra="ignore", str_strip_whitespace=True)

    node_id: str = Field(default="default-node", min_length=1, max_length=80)
    shop_key: str = Field(min_length=1, max_length=120)
    platform: ChatPlatform
    shop_name: str = Field(min_length=1, max_length=160)
    business_day: str = Field(pattern=r"^\d{4}-\d{2}-\d{2}$")
    run_ts: str = Field(default_factory=_now_iso, max_length=64)
    chunk_index: int = Field(default=1, ge=1)
    chunk_total: int = Field(default=1, ge=1)
    collection_status: ChatCollectionStatus = "partial"
    source_conversation_count: int | None = Field(default=None, ge=0)
    incomplete_reason: str = Field(default="", max_length=400)
    conversations: list[ChatConversationPayload] = Field(default_factory=list, max_length=200)


class ChatStore:
    """Thread-safe SQLite store isolated from shop.sqlite3."""

    def __init__(self, db_path: Path) -> None:
        self.db_path = Path(db_path)
        self._write_lock = threading.Lock()

    def _connect(self) -> sqlite3.Connection:
        self.db_path.parent.mkdir(parents=True, exist_ok=True)
        conn = sqlite3.connect(str(self.db_path), timeout=30.0)
        conn.row_factory = sqlite3.Row
        conn.execute("PRAGMA journal_mode = WAL")
        conn.execute("PRAGMA synchronous = NORMAL")
        conn.execute("PRAGMA busy_timeout = 30000")
        conn.execute("PRAGMA foreign_keys = ON")
        return conn

    def initialize(self) -> None:
        with self._write_lock:
            with self._connect() as conn:
                conn.executescript(
                    """
                    CREATE TABLE IF NOT EXISTS chat_ingest_runs (
                        shop_key TEXT NOT NULL,
                        business_day TEXT NOT NULL,
                        platform TEXT NOT NULL,
                        shop_name TEXT NOT NULL,
                        node_id TEXT NOT NULL,
                        source_conversation_count INTEGER,
                        ingested_conversation_count INTEGER NOT NULL DEFAULT 0,
                        ingested_message_count INTEGER NOT NULL DEFAULT 0,
                        collection_status TEXT NOT NULL,
                        incomplete_reason TEXT NOT NULL DEFAULT '',
                        run_ts TEXT NOT NULL,
                        updated_at TEXT NOT NULL,
                        PRIMARY KEY (shop_key, business_day)
                    );

                    CREATE TABLE IF NOT EXISTS chat_conversations (
                        id TEXT PRIMARY KEY,
                        shop_key TEXT NOT NULL,
                        platform TEXT NOT NULL,
                        shop_name TEXT NOT NULL,
                        business_day TEXT NOT NULL,
                        conversation_id TEXT NOT NULL,
                        buyer_key TEXT NOT NULL DEFAULT '',
                        buyer_nick TEXT NOT NULL DEFAULT '',
                        agent_nicks_json TEXT NOT NULL DEFAULT '[]',
                        message_count INTEGER NOT NULL DEFAULT 0,
                        started_at TEXT NOT NULL DEFAULT '',
                        ended_at TEXT NOT NULL DEFAULT '',
                        first_ingested_at TEXT NOT NULL,
                        updated_at TEXT NOT NULL,
                        UNIQUE (shop_key, business_day, conversation_id)
                    );

                    CREATE INDEX IF NOT EXISTS idx_chat_conv_shop_day
                        ON chat_conversations (shop_key, business_day);
                    CREATE INDEX IF NOT EXISTS idx_chat_conv_day
                        ON chat_conversations (business_day);

                    CREATE TABLE IF NOT EXISTS chat_messages (
                        conversation_pk TEXT NOT NULL,
                        msg_id TEXT NOT NULL,
                        send_time TEXT NOT NULL DEFAULT '',
                        send_ts_ms INTEGER,
                        sender TEXT NOT NULL DEFAULT '',
                        raw_role TEXT NOT NULL DEFAULT 'unknown',
                        content_type TEXT NOT NULL DEFAULT 'text',
                        content TEXT NOT NULL DEFAULT '',
                        display_text TEXT NOT NULL DEFAULT '',
                        image_urls_json TEXT NOT NULL DEFAULT '[]',
                        raw_payload_json TEXT NOT NULL DEFAULT '{}',
                        PRIMARY KEY (conversation_pk, msg_id),
                        FOREIGN KEY (conversation_pk) REFERENCES chat_conversations (id) ON DELETE CASCADE
                    );

                    CREATE INDEX IF NOT EXISTS idx_chat_msg_ts
                        ON chat_messages (conversation_pk, send_ts_ms);

                    CREATE TABLE IF NOT EXISTS chat_analyses (
                        conversation_pk TEXT PRIMARY KEY,
                        risk_level TEXT NOT NULL DEFAULT 'ok',
                        issue_tags_json TEXT NOT NULL DEFAULT '[]',
                        summary TEXT NOT NULL DEFAULT '',
                        why_problem TEXT NOT NULL DEFAULT '',
                        agent_mistakes TEXT NOT NULL DEFAULT '',
                        recommended_reply TEXT NOT NULL DEFAULT '',
                        rectification_action TEXT NOT NULL DEFAULT '',
                        buyer_quote TEXT NOT NULL DEFAULT '',
                        agent_quote TEXT NOT NULL DEFAULT '',
                        evidence_msg_ids_json TEXT NOT NULL DEFAULT '[]',
                        engine TEXT NOT NULL DEFAULT 'rules',
                        review_status TEXT NOT NULL DEFAULT 'pending',
                        review_note TEXT NOT NULL DEFAULT '',
                        analyzed_at TEXT NOT NULL,
                        updated_at TEXT NOT NULL,
                        FOREIGN KEY (conversation_pk) REFERENCES chat_conversations (id) ON DELETE CASCADE
                    );

                    CREATE INDEX IF NOT EXISTS idx_chat_analyses_risk
                        ON chat_analyses (risk_level, review_status);
                    """
                )
                conn.commit()

    def upsert_sessions(self, payload: ChatSessionsUploadPayload, *, node_id: str | None = None) -> dict[str, Any]:
        now = _now_iso()
        effective_node = (node_id or payload.node_id or "default-node").strip()
        incoming_ts = _parse_iso(payload.run_ts) or _parse_iso(now)
        assert incoming_ts is not None
        incoming_ts_str = incoming_ts.isoformat(timespec="seconds")

        with self._write_lock:
            with self._connect() as conn:
                inserted_messages = 0
                touched_conversations = 0

                for conv in payload.conversations:
                    pk = conversation_pk_for(payload.shop_key, payload.business_day, conv.conversation_id)
                    agents = sorted({a.strip() for a in conv.agent_nicks if str(a).strip()})
                    existing_conv = conn.execute(
                        "SELECT agent_nicks_json, started_at, ended_at, buyer_key, buyer_nick FROM chat_conversations WHERE id = ?",
                        (pk,),
                    ).fetchone()
                    if existing_conv:
                        merged_agents = sorted(
                            set(json.loads(existing_conv["agent_nicks_json"] or "[]")).union(agents)
                        )
                        started_at = existing_conv["started_at"] or conv.started_at
                        if conv.started_at and (not existing_conv["started_at"] or conv.started_at < existing_conv["started_at"]):
                            started_at = conv.started_at
                        ended_at = existing_conv["ended_at"] or conv.ended_at
                        if conv.ended_at and (not existing_conv["ended_at"] or conv.ended_at > existing_conv["ended_at"]):
                            ended_at = conv.ended_at
                        buyer_key = conv.buyer_key or existing_conv["buyer_key"]
                        buyer_nick = conv.buyer_nick or existing_conv["buyer_nick"]
                        conn.execute(
                            """
                            UPDATE chat_conversations
                            SET shop_name = ?, buyer_key = ?, buyer_nick = ?,
                                agent_nicks_json = ?, started_at = ?, ended_at = ?, updated_at = ?
                            WHERE id = ?
                            """,
                            (
                                payload.shop_name,
                                buyer_key,
                                buyer_nick,
                                json.dumps(merged_agents, ensure_ascii=False),
                                started_at,
                                ended_at,
                                now,
                                pk,
                            ),
                        )
                    else:
                        conn.execute(
                            """
                            INSERT INTO chat_conversations (
                                id, shop_key, platform, shop_name, business_day,
                                conversation_id, buyer_key, buyer_nick, agent_nicks_json,
                                message_count, started_at, ended_at, first_ingested_at, updated_at
                            ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 0, ?, ?, ?, ?)
                            """,
                            (
                                pk,
                                payload.shop_key,
                                payload.platform,
                                payload.shop_name,
                                payload.business_day,
                                conv.conversation_id,
                                conv.buyer_key,
                                conv.buyer_nick,
                                json.dumps(agents, ensure_ascii=False),
                                conv.started_at,
                                conv.ended_at,
                                now,
                                now,
                            ),
                        )

                    for msg in conv.messages:
                        cur = conn.execute(
                            """
                            INSERT OR IGNORE INTO chat_messages (
                                conversation_pk, msg_id, send_time, send_ts_ms,
                                sender, raw_role, content_type, content,
                                display_text, image_urls_json, raw_payload_json
                            ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
                            """,
                            (
                                pk,
                                msg.msg_id,
                                msg.send_time,
                                msg.send_ts_ms,
                                msg.sender,
                                msg.raw_role,
                                msg.content_type,
                                msg.content,
                                msg.display_text,
                                json.dumps(msg.image_urls, ensure_ascii=False),
                                json.dumps(msg.raw_payload, ensure_ascii=False),
                            ),
                        )
                        if cur.rowcount > 0:
                            inserted_messages += 1

                    # Recompute message_count from DB truth
                    cnt = conn.execute(
                        "SELECT COUNT(*) AS c FROM chat_messages WHERE conversation_pk = ?",
                        (pk,),
                    ).fetchone()["c"]
                    conn.execute(
                        "UPDATE chat_conversations SET message_count = ?, updated_at = ? WHERE id = ?",
                        (int(cnt), now, pk),
                    )
                    touched_conversations += 1

                # Recompute day-level totals from DB truth
                totals = conn.execute(
                    """
                    SELECT
                        COUNT(*) AS conv_count,
                        COALESCE(SUM(message_count), 0) AS msg_count
                    FROM chat_conversations
                    WHERE shop_key = ? AND business_day = ?
                    """,
                    (payload.shop_key, payload.business_day),
                ).fetchone()
                conv_count = int(totals["conv_count"])
                msg_count = int(totals["msg_count"])

                # Monotonic status guard to prevent out-of-order outbox replays from downgrading completed runs
                existing_run = conn.execute(
                    """
                    SELECT collection_status, run_ts, source_conversation_count, incomplete_reason
                    FROM chat_ingest_runs
                    WHERE shop_key = ? AND business_day = ?
                    """,
                    (payload.shop_key, payload.business_day),
                ).fetchone()

                final_status = payload.collection_status
                final_reason = payload.incomplete_reason
                final_run_ts = incoming_ts_str
                final_source_count = payload.source_conversation_count

                if existing_run:
                    prev_ts = _parse_iso(existing_run["run_ts"])
                    prev_status = str(existing_run["collection_status"])
                    prev_source = existing_run["source_conversation_count"]
                    if prev_ts and incoming_ts < prev_ts:
                        # Older replay: keep newer status, run_ts, and reason
                        final_status = prev_status
                        final_run_ts = existing_run["run_ts"]
                        final_reason = existing_run["incomplete_reason"]
                        if final_source_count is None:
                            final_source_count = prev_source
                    elif prev_status == "completed" and payload.collection_status == "partial" and (
                        prev_ts is None or incoming_ts <= prev_ts
                    ):
                        final_status = "completed"
                        final_reason = ""
                        if final_source_count is None:
                            final_source_count = prev_source
                    elif final_source_count is None:
                        final_source_count = prev_source

                    conn.execute(
                        """
                        UPDATE chat_ingest_runs
                        SET platform = ?, shop_name = ?, node_id = ?,
                            source_conversation_count = ?,
                            ingested_conversation_count = ?,
                            ingested_message_count = ?,
                            collection_status = ?,
                            incomplete_reason = ?,
                            run_ts = ?,
                            updated_at = ?
                        WHERE shop_key = ? AND business_day = ?
                        """,
                        (
                            payload.platform,
                            payload.shop_name,
                            effective_node,
                            final_source_count,
                            conv_count,
                            msg_count,
                            final_status,
                            final_reason,
                            final_run_ts,
                            now,
                            payload.shop_key,
                            payload.business_day,
                        ),
                    )
                else:
                    conn.execute(
                        """
                        INSERT INTO chat_ingest_runs (
                            shop_key, business_day, platform, shop_name, node_id,
                            source_conversation_count, ingested_conversation_count,
                            ingested_message_count, collection_status,
                            incomplete_reason, run_ts, updated_at
                        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
                        """,
                        (
                            payload.shop_key,
                            payload.business_day,
                            payload.platform,
                            payload.shop_name,
                            effective_node,
                            final_source_count,
                            conv_count,
                            msg_count,
                            final_status,
                            final_reason,
                            final_run_ts,
                            now,
                        ),
                    )

                conn.commit()

        return {
            "ok": True,
            "shop_key": payload.shop_key,
            "business_day": payload.business_day,
            "chunk_index": payload.chunk_index,
            "chunk_total": payload.chunk_total,
            "touched_conversations": touched_conversations,
            "inserted_messages": inserted_messages,
            "ingested_conversation_count": conv_count,
            "ingested_message_count": msg_count,
            "collection_status": final_status,
        }

    def list_status(self, *, day: str | None = None) -> list[dict[str, Any]]:
        with self._connect() as conn:
            if day:
                rows = conn.execute(
                    """
                    SELECT * FROM chat_ingest_runs
                    WHERE business_day = ?
                    ORDER BY shop_key ASC
                    """,
                    (day,),
                ).fetchall()
            else:
                rows = conn.execute(
                    """
                    SELECT * FROM chat_ingest_runs
                    ORDER BY business_day DESC, shop_key ASC
                    LIMIT 200
                    """
                ).fetchall()
        return [dict(r) for r in rows]

    def list_sessions(
        self,
        *,
        shop_key: str | None = None,
        day: str | None = None,
        limit: int = 20,
        offset: int = 0,
    ) -> dict[str, Any]:
        clauses: list[str] = []
        params: list[Any] = []
        if shop_key:
            clauses.append("shop_key = ?")
            params.append(shop_key)
        if day:
            clauses.append("business_day = ?")
            params.append(day)
        where = f"WHERE {' AND '.join(clauses)}" if clauses else ""
        safe_limit = max(1, min(int(limit), 200))
        safe_offset = max(0, int(offset))

        with self._connect() as conn:
            total = conn.execute(f"SELECT COUNT(*) AS c FROM chat_conversations {where}", params).fetchone()["c"]
            rows = conn.execute(
                f"""
                SELECT * FROM chat_conversations
                {where}
                ORDER BY ended_at DESC, started_at DESC, conversation_id ASC
                LIMIT ? OFFSET ?
                """,
                [*params, safe_limit, safe_offset],
            ).fetchall()

        items = []
        for r in rows:
            item = dict(r)
            item["agent_nicks"] = json.loads(item.pop("agent_nicks_json", "[]") or "[]")
            items.append(item)
        return {"total": int(total), "limit": safe_limit, "offset": safe_offset, "items": items}

    def get_session(self, conversation_pk: str) -> dict[str, Any] | None:
        with self._connect() as conn:
            conv = conn.execute(
                "SELECT * FROM chat_conversations WHERE id = ?",
                (conversation_pk,),
            ).fetchone()
            if not conv:
                return None
            msgs = conn.execute(
                """
                SELECT * FROM chat_messages
                WHERE conversation_pk = ?
                ORDER BY COALESCE(send_ts_ms, 0) ASC, send_time ASC, msg_id ASC
                """,
                (conversation_pk,),
            ).fetchall()

        result = dict(conv)
        result["agent_nicks"] = json.loads(result.pop("agent_nicks_json", "[]") or "[]")
        messages = []
        for m in msgs:
            d = dict(m)
            d["image_urls"] = json.loads(d.pop("image_urls_json", "[]") or "[]")
            d["raw_payload"] = json.loads(d.pop("raw_payload_json", "{}") or "{}")
            messages.append(d)
        result["messages"] = messages
        with self._connect() as conn:
            arow = conn.execute("SELECT * FROM chat_analyses WHERE conversation_pk = ?", (conversation_pk,)).fetchone()
        if arow:
            a = dict(arow)
            a["issue_tags"] = json.loads(a.pop("issue_tags_json", "[]") or "[]")
            a["evidence_msg_ids"] = json.loads(a.pop("evidence_msg_ids_json", "[]") or "[]")
            result["analysis"] = a
        else:
            result["analysis"] = None
        return result

    def load_conversations_with_messages(
        self,
        *,
        day: str | None = None,
        shop_key: str | None = None,
    ) -> list[dict[str, Any]]:
        clauses: list[str] = []
        params: list[Any] = []
        if day:
            clauses.append("business_day = ?")
            params.append(day)
        if shop_key:
            clauses.append("shop_key = ?")
            params.append(shop_key)
        where = f"WHERE {' AND '.join(clauses)}" if clauses else ""

        with self._connect() as conn:
            convs = conn.execute(f"SELECT * FROM chat_conversations {where}", params).fetchall()
            out: list[dict[str, Any]] = []
            for c in convs:
                item = dict(c)
                item["agent_nicks"] = json.loads(item.pop("agent_nicks_json", "[]") or "[]")
                msgs = conn.execute(
                    """
                    SELECT * FROM chat_messages
                    WHERE conversation_pk = ?
                    ORDER BY COALESCE(send_ts_ms, 0) ASC, send_time ASC, msg_id ASC
                    """,
                    (item["id"],),
                ).fetchall()
                m_list = []
                for m in msgs:
                    md = dict(m)
                    md["image_urls"] = json.loads(md.pop("image_urls_json", "[]") or "[]")
                    md["raw_payload"] = json.loads(md.pop("raw_payload_json", "{}") or "{}")
                    m_list.append(md)
                item["messages"] = m_list
                out.append(item)
        return out

    def upsert_analyses(self, analyses: list[dict[str, Any]], *, preserve_ai: bool = True) -> int:
        now = _now_iso()
        written = 0
        with self._write_lock:
            with self._connect() as conn:
                for a in analyses:
                    pk = a["conversation_pk"]
                    if preserve_ai and a.get("engine") == "rules":
                        existing = conn.execute(
                            "SELECT engine FROM chat_analyses WHERE conversation_pk = ?",
                            (pk,),
                        ).fetchone()
                        if existing and existing["engine"] == "ai":
                            continue
                    conn.execute(
                        """
                        INSERT INTO chat_analyses (
                            conversation_pk, risk_level, issue_tags_json, summary,
                            why_problem, agent_mistakes, recommended_reply,
                            rectification_action, buyer_quote, agent_quote,
                            evidence_msg_ids_json, engine, review_status, review_note,
                            analyzed_at, updated_at
                        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'pending', '', ?, ?)
                        ON CONFLICT (conversation_pk) DO UPDATE SET
                            risk_level = excluded.risk_level,
                            issue_tags_json = excluded.issue_tags_json,
                            summary = excluded.summary,
                            why_problem = excluded.why_problem,
                            agent_mistakes = excluded.agent_mistakes,
                            recommended_reply = excluded.recommended_reply,
                            rectification_action = excluded.rectification_action,
                            buyer_quote = excluded.buyer_quote,
                            agent_quote = excluded.agent_quote,
                            evidence_msg_ids_json = excluded.evidence_msg_ids_json,
                            engine = excluded.engine,
                            analyzed_at = excluded.analyzed_at,
                            updated_at = excluded.updated_at
                        """,
                        (
                            pk,
                            a.get("risk_level", "ok"),
                            json.dumps(a.get("issue_tags") or [], ensure_ascii=False),
                            a.get("summary", ""),
                            a.get("why_problem", ""),
                            a.get("agent_mistakes", ""),
                            a.get("recommended_reply", ""),
                            a.get("rectification_action", ""),
                            a.get("buyer_quote", ""),
                            a.get("agent_quote", ""),
                            json.dumps(a.get("evidence_msg_ids") or [], ensure_ascii=False),
                            a.get("engine", "rules"),
                            now,
                            now,
                        ),
                    )
                    written += 1
                conn.commit()
        return written

    def review_analysis(self, conversation_pk: str, *, status: str, note: str = "") -> dict[str, Any] | None:
        now = _now_iso()
        with self._write_lock:
            with self._connect() as conn:
                existing = conn.execute(
                    "SELECT conversation_pk FROM chat_analyses WHERE conversation_pk = ?",
                    (conversation_pk,),
                ).fetchone()
                if not existing:
                    return None
                conn.execute(
                    "UPDATE chat_analyses SET review_status = ?, review_note = ?, updated_at = ? WHERE conversation_pk = ?",
                    (status, note[:400], now, conversation_pk),
                )
                conn.commit()
                row = conn.execute(
                    "SELECT * FROM chat_analyses WHERE conversation_pk = ?",
                    (conversation_pk,),
                ).fetchone()
        if not row:
            return None
        res = dict(row)
        res["issue_tags"] = json.loads(res.pop("issue_tags_json", "[]") or "[]")
        res["evidence_msg_ids"] = json.loads(res.pop("evidence_msg_ids_json", "[]") or "[]")
        return res

    def overview(self, *, day: str | None = None, shop_key: str | None = None) -> dict[str, Any]:
        clauses: list[str] = []
        params: list[Any] = []
        if day:
            clauses.append("c.business_day = ?")
            params.append(day)
        if shop_key:
            clauses.append("c.shop_key = ?")
            params.append(shop_key)
        where = f"WHERE {' AND '.join(clauses)}" if clauses else ""

        with self._connect() as conn:
            total_convs = conn.execute(f"SELECT COUNT(*) AS c FROM chat_conversations c {where}", params).fetchone()["c"]
            total_msgs = conn.execute(
                f"SELECT COALESCE(SUM(c.message_count), 0) AS m FROM chat_conversations c {where}", params
            ).fetchone()["m"]
            rows = conn.execute(
                f"""
                SELECT c.shop_key, c.shop_name, c.platform, c.business_day, c.agent_nicks_json,
                       a.risk_level, a.issue_tags_json, a.review_status, a.engine
                FROM chat_conversations c
                LEFT JOIN chat_analyses a ON a.conversation_pk = c.id
                {where}
                """,
                params,
            ).fetchall()
            days_rows = conn.execute(
                "SELECT DISTINCT business_day FROM chat_conversations ORDER BY business_day DESC LIMIT 30"
            ).fetchall()
            shops_rows = conn.execute(
                "SELECT DISTINCT shop_key, shop_name, platform FROM chat_conversations ORDER BY shop_key ASC"
            ).fetchall()

        analyzed_count = 0
        risk_counts = {"P0": 0, "P1": 0, "P2": 0, "ok": 0}
        review_counts = {"pending": 0, "confirmed": 0, "false_positive": 0, "resolved": 0}
        tag_counts: dict[str, int] = {}
        shop_stats: dict[str, dict[str, Any]] = {}
        agent_stats: dict[str, dict[str, Any]] = {}

        for r in rows:
            sk = r["shop_key"]
            ss = shop_stats.setdefault(
                sk,
                {
                    "shop_key": sk,
                    "shop_name": r["shop_name"],
                    "platform": r["platform"],
                    "conversations": 0,
                    "risk_count": 0,
                    "p0_count": 0,
                },
            )
            ss["conversations"] += 1

            agents = json.loads(r["agent_nicks_json"] or "[]") or ["未归属"]
            lvl = r["risk_level"]
            if lvl is not None:
                analyzed_count += 1
                risk_counts[lvl] = risk_counts.get(lvl, 0) + 1
                rv = r["review_status"] or "pending"
                if rv != "pending" or lvl in ("P0", "P1", "P2"):
                    review_counts[rv] = review_counts.get(rv, 0) + 1
                if lvl in ("P0", "P1", "P2"):
                    ss["risk_count"] += 1
                    if lvl == "P0":
                        ss["p0_count"] += 1
                for t in json.loads(r["issue_tags_json"] or "[]"):
                    tag_counts[t] = tag_counts.get(t, 0) + 1

            for ag in agents:
                ast = agent_stats.setdefault(ag, {"agent_nick": ag, "conversations": 0, "risk_count": 0, "p0_count": 0})
                ast["conversations"] += 1
                if lvl in ("P0", "P1", "P2"):
                    ast["risk_count"] += 1
                    if lvl == "P0":
                        ast["p0_count"] += 1

        risk_total = risk_counts["P0"] + risk_counts["P1"] + risk_counts["P2"]
        return {
            "total_conversations": int(total_convs),
            "total_messages": int(total_msgs),
            "analyzed_count": analyzed_count,
            "risk_count": risk_total,
            "risk_counts": risk_counts,
            "review_counts": review_counts,
            "top_tags": sorted(
                [{"tag": k, "count": v} for k, v in tag_counts.items()],
                key=lambda x: x["count"],
                reverse=True,
            )[:12],
            "shops": sorted(shop_stats.values(), key=lambda x: x["risk_count"], reverse=True),
            "agents": sorted(agent_stats.values(), key=lambda x: (x["risk_count"], x["p0_count"]), reverse=True)[:15],
            "available_days": [r["business_day"] for r in days_rows],
            "available_shops": [dict(r) for r in shops_rows],
        }

    def list_issues(
        self,
        *,
        day: str | None = None,
        shop_key: str | None = None,
        risk_level: str | None = None,
        review_status: str | None = None,
        tag: str | None = None,
        q: str | None = None,
        only_risk: bool = True,
        limit: int = 30,
        offset: int = 0,
    ) -> dict[str, Any]:
        clauses: list[str] = []
        params: list[Any] = []
        if day:
            clauses.append("c.business_day = ?")
            params.append(day)
        if shop_key:
            clauses.append("c.shop_key = ?")
            params.append(shop_key)
        if q and q.strip():
            columns = ("c.buyer_nick", "c.agent_nicks_json", "c.shop_name", "a.summary", "a.issue_tags_json")
            matches = [f"instr(lower({col}), lower(?)) > 0" for col in columns]
            matches.append("""EXISTS (SELECT 1 FROM chat_messages m WHERE m.conversation_pk=c.id
                            AND instr(lower(coalesce(nullif(m.display_text, ''), m.content)), lower(?)) > 0)""")
            clauses.append("(" + " OR ".join(matches) + ")")
            params.extend([q.strip()] * len(matches))
        if risk_level == "high":
            clauses.append("a.risk_level IN ('P0','P1')")
        elif risk_level:
            clauses.append("a.risk_level = ?")
            params.append(risk_level)
        elif only_risk:
            clauses.append("a.risk_level IN ('P0', 'P1', 'P2')")
        if review_status:
            clauses.append("a.review_status = ?")
            params.append(review_status)
        if tag:
            clauses.append("a.issue_tags_json LIKE ?")
            params.append(f'%"{tag}"%')

        where = f"WHERE {' AND '.join(clauses)}" if clauses else ""
        safe_limit = max(1, min(int(limit), 200))
        safe_offset = max(0, int(offset))

        with self._connect() as conn:
            total = conn.execute(
                f"""
                SELECT COUNT(*) AS c
                FROM chat_conversations c
                LEFT JOIN chat_analyses a ON a.conversation_pk = c.id
                {where}
                """,
                params,
            ).fetchone()["c"]
            rows = conn.execute(
                f"""
                SELECT c.*,
                       a.risk_level, a.issue_tags_json, a.summary, a.why_problem,
                       a.agent_mistakes, a.recommended_reply, a.rectification_action,
                       a.buyer_quote, a.agent_quote, a.evidence_msg_ids_json,
                       a.engine, a.review_status, a.review_note, a.analyzed_at,
                       (SELECT substr(m.display_text,1,160) FROM chat_messages m
                        WHERE m.conversation_pk=c.id AND m.raw_role IN ('buyer','agent')
                        AND m.content_type='text' AND length(trim(m.display_text))>0
                        ORDER BY CASE WHEN m.raw_role='buyer' THEN 0 ELSE 1 END, m.send_ts_ms DESC
                        LIMIT 1) AS preview
                FROM chat_conversations c
                LEFT JOIN chat_analyses a ON a.conversation_pk = c.id
                {where}
                ORDER BY
                    CASE a.risk_level WHEN 'P0' THEN 0 WHEN 'P1' THEN 1 WHEN 'P2' THEN 2 WHEN 'ok' THEN 3 ELSE 4 END ASC,
                    c.ended_at DESC, c.id ASC
                LIMIT ? OFFSET ?
                """,
                [*params, safe_limit, safe_offset],
            ).fetchall()

        items = []
        for r in rows:
            d = dict(r)
            d["agent_nicks"] = json.loads(d.pop("agent_nicks_json", "[]") or "[]")
            d["issue_tags"] = json.loads(d.pop("issue_tags_json", "[]") or "[]")
            d["evidence_msg_ids"] = json.loads(d.pop("evidence_msg_ids_json", "[]") or "[]")
            items.append(d)
        return {"total": int(total), "limit": safe_limit, "offset": safe_offset, "items": items}

