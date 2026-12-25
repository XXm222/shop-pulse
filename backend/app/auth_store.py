"""SQLite persistence for local authentication, sessions, and audit logs."""

from __future__ import annotations

import base64
import hashlib
import hmac
import json
import os
import re
import secrets
import sqlite3
import threading
import time
from contextlib import closing
from datetime import UTC, datetime, timedelta
from pathlib import Path
from typing import Any

ALL_APPS = ("shop_monitor", "industry_monitor")
VALID_ROLES = ("admin", "operator", "viewer")
SCRYPT_N = 2**14
SCRYPT_R = 8
SCRYPT_P = 1
SCRYPT_DKLEN = 32


def now_iso() -> str:
    return datetime.now(UTC).isoformat(timespec="seconds")


def parse_iso(ts: str) -> datetime:
    dt = datetime.fromisoformat(ts)
    return dt if dt.tzinfo else dt.replace(tzinfo=UTC)


def hash_password(password: str) -> str:
    salt = secrets.token_bytes(16)
    derived = hashlib.scrypt(
        password.encode("utf-8"),
        salt=salt,
        n=SCRYPT_N,
        r=SCRYPT_R,
        p=SCRYPT_P,
        dklen=SCRYPT_DKLEN,
    )
    return "scrypt$%s$%s" % (
        base64.b64encode(salt).decode("ascii"),
        base64.b64encode(derived).decode("ascii"),
    )


def verify_password(password: str, stored: str | None) -> bool:
    if not stored or not stored.startswith("scrypt$"):
        return False
    parts = stored.split("$")
    if len(parts) != 3:
        return False
    try:
        salt = base64.b64decode(parts[1])
        expected = base64.b64decode(parts[2])
    except Exception:
        return False
    derived = hashlib.scrypt(
        password.encode("utf-8"),
        salt=salt,
        n=SCRYPT_N,
        r=SCRYPT_R,
        p=SCRYPT_P,
        dklen=len(expected),
    )
    return hmac.compare_digest(derived, expected)


def validate_password_strength(password: str) -> None:
    if (
        len(password) < 8
        or len(password) > 128
        or not re.search(r"[A-Za-z]", password)
        or not re.search(r"[0-9]", password)
    ):
        raise ValueError("密码长度须为 8 至 128 位，且同时包含字母和数字")


class LoginRateLimiter:
    """In-memory per-(client, username) failure tracker: 5 failures in 5m locks for 5m."""

    def __init__(self, max_failures: int = 5, window_seconds: int = 300, lock_seconds: int = 300):
        self.max_failures = max_failures
        self.window_seconds = window_seconds
        self.lock_seconds = lock_seconds
        self._lock = threading.Lock()
        self._failures: dict[str, list[float]] = {}
        self._locked_until: dict[str, float] = {}

    def check_locked_seconds(self, key: str) -> int:
        now = time.monotonic()
        with self._lock:
            if len(self._failures) > 1024 or len(self._locked_until) > 1024:
                self._failures = {
                    k: [t for t in v if now - t <= self.window_seconds]
                    for k, v in self._failures.items()
                }
                self._failures = {k: v for k, v in self._failures.items() if v}
                self._locked_until = {k: u for k, u in self._locked_until.items() if u > now}
            until = self._locked_until.get(key, 0.0)
            if until > now:
                return max(1, int(until - now))
            if key in self._locked_until:
                del self._locked_until[key]
            return 0

    def record_failure(self, key: str) -> int:
        now = time.monotonic()
        with self._lock:
            recent = [t for t in self._failures.get(key, []) if now - t <= self.window_seconds]
            recent.append(now)
            self._failures[key] = recent
            if len(recent) >= self.max_failures:
                self._locked_until[key] = now + self.lock_seconds
                self._failures[key] = []
                return self.lock_seconds
            return 0

    def clear(self, key: str) -> None:
        with self._lock:
            self._failures.pop(key, None)
            self._locked_until.pop(key, None)


class AuthStore:
    def __init__(self, path: Path):
        self.path = Path(path)
        self.limiter = LoginRateLimiter()

    def connect(self) -> sqlite3.Connection:
        db = sqlite3.connect(self.path, timeout=6)
        db.row_factory = sqlite3.Row
        return db

    def initialize(
        self,
        default_admin_user: str | None = None,
        default_admin_password: str | None = None,
    ) -> None:
        self.path.parent.mkdir(parents=True, exist_ok=True)
        with closing(self.connect()) as db, db:
            db.executescript(
                """
                CREATE TABLE IF NOT EXISTS auth_users (
                    local_user_ref TEXT PRIMARY KEY,
                    username TEXT UNIQUE NOT NULL,
                    display_name TEXT NOT NULL,
                    password_hash TEXT,
                    role TEXT NOT NULL,
                    app_roles TEXT NOT NULL DEFAULT '{}',
                    allowed_apps TEXT NOT NULL,
                    status TEXT NOT NULL DEFAULT 'active',
                    must_change_password INTEGER NOT NULL DEFAULT 0,
                    version INTEGER NOT NULL DEFAULT 1,
                    created_at TEXT NOT NULL,
                    updated_at TEXT NOT NULL
                );
                CREATE TABLE IF NOT EXISTS auth_sessions (
                    session_id TEXT PRIMARY KEY,
                    local_user_ref TEXT NOT NULL,
                    auth_source TEXT NOT NULL,
                    application TEXT NOT NULL,
                    csrf_token TEXT NOT NULL,
                    expires_at TEXT NOT NULL,
                    revoked_at TEXT,
                    revoke_reason TEXT,
                    created_at TEXT NOT NULL
                );
                CREATE INDEX IF NOT EXISTS idx_sessions_user ON auth_sessions(local_user_ref);
                CREATE TABLE IF NOT EXISTS auth_audit_logs (
                    id INTEGER PRIMARY KEY AUTOINCREMENT,
                    request_id TEXT,
                    event_type TEXT NOT NULL,
                    actor_ref TEXT,
                    application TEXT,
                    detail_json TEXT NOT NULL,
                    created_at TEXT NOT NULL
                );
                """
            )
            count = db.execute("SELECT COUNT(*) FROM auth_users").fetchone()[0]
            if count == 0:
                admin_user = (
                    default_admin_user
                    or os.getenv("AUTH_DEFAULT_ADMIN_USER", "admin")
                ).strip() or "admin"
                env_pw = (
                    default_admin_password
                    if default_admin_password is not None
                    else os.getenv("AUTH_DEFAULT_ADMIN_PASSWORD")
                )
                must_change = 0 if env_pw else 1
                raw_pw = env_pw or "Admin@123456"
                ts = now_iso()
                db.execute(
                    """
                    INSERT INTO auth_users (
                        local_user_ref, username, display_name, password_hash, role,
                        app_roles, allowed_apps, status,
                        must_change_password, version, created_at, updated_at
                    ) VALUES (?, ?, ?, ?, 'admin', '{}', ?, 'active', ?, 1, ?, ?)
                    """,
                    (
                        "u_admin",
                        admin_user,
                        "系统管理员",
                        hash_password(raw_pw),
                        json.dumps(list(ALL_APPS)),
                        must_change,
                        ts,
                        ts,
                    ),
                )

    def _row_to_user(self, row: sqlite3.Row | None) -> dict[str, Any] | None:
        if not row:
            return None
        return {
            "local_user_ref": row["local_user_ref"],
            "username": row["username"],
            "display_name": row["display_name"],
            "password_hash": row["password_hash"],
            "role": row["role"],
            "app_roles": json.loads(row["app_roles"] or "{}"),
            "allowed_apps": json.loads(row["allowed_apps"] or "[]"),
            "status": row["status"],
            "must_change_password": bool(row["must_change_password"]),
            "version": row["version"],
            "created_at": row["created_at"],
            "updated_at": row["updated_at"],
        }

    def public_user(self, user: dict[str, Any]) -> dict[str, Any]:
        return {
            "local_user_ref": user["local_user_ref"],
            "username": user["username"],
            "display_name": user["display_name"],
            "role": user["role"],
            "app_roles": user["app_roles"],
            "allowed_apps": user["allowed_apps"],
            "status": user["status"],
            "must_change_password": user["must_change_password"],
            "has_password": bool(user.get("password_hash")),
            "version": user["version"],
            "created_at": user["created_at"],
            "updated_at": user["updated_at"],
        }

    def audit(
        self,
        event_type: str,
        *,
        actor_ref: str | None = None,
        application: str | None = None,
        request_id: str | None = None,
        detail: dict[str, Any] | None = None,
        db: sqlite3.Connection | None = None,
    ) -> None:
        payload = json.dumps(detail or {}, ensure_ascii=False)
        if db is not None:
            db.execute(
                """
                INSERT INTO auth_audit_logs (request_id, event_type, actor_ref, application, detail_json, created_at)
                VALUES (?, ?, ?, ?, ?, ?)
                """,
                (request_id, event_type, actor_ref, application, payload, now_iso()),
            )
            return
        with closing(self.connect()) as conn, conn:
            conn.execute(
                """
                INSERT INTO auth_audit_logs (request_id, event_type, actor_ref, application, detail_json, created_at)
                VALUES (?, ?, ?, ?, ?, ?)
                """,
                (request_id, event_type, actor_ref, application, payload, now_iso()),
            )

    def get_user(self, local_user_ref: str) -> dict[str, Any] | None:
        with closing(self.connect()) as db:
            return self._row_to_user(
                db.execute(
                    "SELECT * FROM auth_users WHERE local_user_ref = ?", (local_user_ref,)
                ).fetchone()
            )

    def get_user_by_username(self, username: str) -> dict[str, Any] | None:
        with closing(self.connect()) as db:
            return self._row_to_user(
                db.execute("SELECT * FROM auth_users WHERE username = ?", (username,)).fetchone()
            )

    def list_users(self) -> list[dict[str, Any]]:
        with closing(self.connect()) as db:
            return [
                self.public_user(self._row_to_user(r))  # type: ignore[arg-type]
                for r in db.execute("SELECT * FROM auth_users ORDER BY created_at, local_user_ref")
            ]

    def create_user(
        self,
        *,
        username: str,
        display_name: str,
        password: str | None,
        role: str = "operator",
        allowed_apps: list[str] | None = None,
        app_roles: dict[str, str] | None = None,
        must_change_password: bool = False,
        actor_ref: str | None = None,
    ) -> dict[str, Any]:
        if role not in VALID_ROLES:
            raise ValueError("角色无效")
        apps = [a for a in (allowed_apps if allowed_apps is not None else list(ALL_APPS)) if a in ALL_APPS]
        roles_map = {k: v for k, v in (app_roles or {}).items() if k in ALL_APPS and v in VALID_ROLES}
        pw_hash = None
        if password is not None:
            validate_password_strength(password)
            pw_hash = hash_password(password)
        ref = "u_" + secrets.token_hex(6)
        ts = now_iso()
        with closing(self.connect()) as db, db:
            try:
                db.execute(
                    """
                    INSERT INTO auth_users (
                        local_user_ref, username, display_name, password_hash, role,
                        app_roles, allowed_apps, status,
                        must_change_password, version, created_at, updated_at
                    ) VALUES (?, ?, ?, ?, ?, ?, ?, 'active', ?, 1, ?, ?)
                    """,
                    (
                        ref,
                        username,
                        display_name,
                        pw_hash,
                        role,
                        json.dumps(roles_map, ensure_ascii=False),
                        json.dumps(apps),
                        1 if must_change_password else 0,
                        ts,
                        ts,
                    ),
                )
            except sqlite3.IntegrityError as exc:
                raise KeyError("用户名已存在") from exc
            self.audit(
                "user.created",
                actor_ref=actor_ref,
                detail={"local_user_ref": ref, "role": role, "allowed_apps": apps},
                db=db,
            )
        return self.get_user(ref)  # type: ignore[return-value]

    def update_user(
        self,
        local_user_ref: str,
        *,
        version: int,
        display_name: str | None = None,
        role: str | None = None,
        app_roles: dict[str, str] | None = None,
        allowed_apps: list[str] | None = None,
        status: str | None = None,
        reset_password: str | None = None,
        actor_ref: str | None = None,
    ) -> dict[str, Any]:
        with closing(self.connect()) as db, db:
            db.execute("BEGIN IMMEDIATE")
            row = db.execute(
                "SELECT * FROM auth_users WHERE local_user_ref = ?", (local_user_ref,)
            ).fetchone()
            user = self._row_to_user(row)
            if not user:
                raise LookupError("用户不存在")
            if user["version"] != version:
                raise RuntimeError("VERSION_CONFLICT")
            new_role = role if role is not None else user["role"]
            if new_role not in VALID_ROLES:
                raise ValueError("角色无效")
            new_status = status if status is not None else user["status"]
            if new_status not in ("active", "disabled"):
                raise ValueError("状态无效")
            new_apps = (
                [a for a in allowed_apps if a in ALL_APPS]
                if allowed_apps is not None
                else user["allowed_apps"]
            )
            new_app_roles = (
                {k: v for k, v in app_roles.items() if k in ALL_APPS and v in VALID_ROLES}
                if app_roles is not None
                else user["app_roles"]
            )
            new_pw_hash = user["password_hash"]
            new_must_change = 1 if user["must_change_password"] else 0
            if reset_password is not None:
                validate_password_strength(reset_password)
                new_pw_hash = hash_password(reset_password)
                new_must_change = 1
            ts = now_iso()
            db.execute(
                """
                UPDATE auth_users
                SET display_name = ?, password_hash = ?, role = ?, app_roles = ?,
                    allowed_apps = ?, status = ?,
                    must_change_password = ?, version = version + 1, updated_at = ?
                WHERE local_user_ref = ?
                """,
                (
                    display_name if display_name is not None else user["display_name"],
                    new_pw_hash,
                    new_role,
                    json.dumps(new_app_roles, ensure_ascii=False),
                    json.dumps(new_apps),
                    new_status,
                    new_must_change,
                    ts,
                    local_user_ref,
                ),
            )
            if new_status == "disabled":
                db.execute(
                    "UPDATE auth_sessions SET revoked_at = ?, revoke_reason = 'user_disabled' WHERE local_user_ref = ? AND revoked_at IS NULL",
                    (ts, local_user_ref),
                )
            elif reset_password is not None:
                db.execute(
                    "UPDATE auth_sessions SET revoked_at = ?, revoke_reason = 'password_reset' WHERE local_user_ref = ? AND auth_source = 'local' AND revoked_at IS NULL",
                    (ts, local_user_ref),
                )
            self.audit(
                "user.updated",
                actor_ref=actor_ref,
                detail={
                    "local_user_ref": local_user_ref,
                    "status": new_status,
                    "role": new_role,
                    "allowed_apps": new_apps,
                    "password_reset": reset_password is not None,
                },
                db=db,
            )
        return self.get_user(local_user_ref)  # type: ignore[return-value]

    def change_password(
        self,
        local_user_ref: str,
        old_password: str,
        new_password: str,
        *,
        keep_session_id: str | None = None,
    ) -> None:
        validate_password_strength(new_password)
        with closing(self.connect()) as db, db:
            db.execute("BEGIN IMMEDIATE")
            user = self._row_to_user(
                db.execute(
                    "SELECT * FROM auth_users WHERE local_user_ref = ?", (local_user_ref,)
                ).fetchone()
            )
            if not user or user["status"] != "active":
                raise LookupError("用户不存在或已停用")
            if not verify_password(old_password, user["password_hash"]):
                raise PermissionError("原密码不正确")
            ts = now_iso()
            db.execute(
                """
                UPDATE auth_users
                SET password_hash = ?, must_change_password = 0, version = version + 1, updated_at = ?
                WHERE local_user_ref = ?
                """,
                (hash_password(new_password), ts, local_user_ref),
            )
            if keep_session_id:
                db.execute(
                    """
                    UPDATE auth_sessions
                    SET revoked_at = ?, revoke_reason = 'password_changed'
                    WHERE local_user_ref = ? AND session_id <> ? AND revoked_at IS NULL
                    """,
                    (ts, local_user_ref, keep_session_id),
                )
            else:
                db.execute(
                    """
                    UPDATE auth_sessions
                    SET revoked_at = ?, revoke_reason = 'password_changed'
                    WHERE local_user_ref = ? AND revoked_at IS NULL
                    """,
                    (ts, local_user_ref),
                )
            self.audit("user.password_changed", actor_ref=local_user_ref, db=db)

    def create_session(
        self,
        local_user_ref: str,
        *,
        auth_source: str = "local",
        application: str = "shop_monitor",
        ttl_seconds: int = 12 * 3600,
    ) -> dict[str, Any]:
        session_id = secrets.token_urlsafe(32)
        csrf_token = secrets.token_urlsafe(24)
        now = datetime.now(UTC)
        created = now.isoformat(timespec="seconds")
        expires = (now + timedelta(seconds=ttl_seconds)).isoformat(timespec="seconds")
        with closing(self.connect()) as db, db:
            db.execute(
                """
                INSERT INTO auth_sessions (
                    session_id, local_user_ref, auth_source, application,
                    csrf_token, expires_at, revoked_at, revoke_reason, created_at
                ) VALUES (?, ?, ?, ?, ?, ?, NULL, NULL, ?)
                """,
                (
                    session_id,
                    local_user_ref,
                    auth_source,
                    application,
                    csrf_token,
                    expires,
                    created,
                ),
            )
        return {
            "session_id": session_id,
            "local_user_ref": local_user_ref,
            "auth_source": auth_source,
            "application": application,
            "csrf_token": csrf_token,
            "expires_at": expires,
            "created_at": created,
        }

    def get_active_session(self, session_id: str | None) -> dict[str, Any] | None:
        if not session_id:
            return None
        with closing(self.connect()) as db:
            row = db.execute(
                "SELECT * FROM auth_sessions WHERE session_id = ? AND revoked_at IS NULL",
                (session_id,),
            ).fetchone()
            if not row:
                return None
            if parse_iso(row["expires_at"]) <= datetime.now(UTC):
                return None
            return dict(row)

    def revoke_session(self, session_id: str, reason: str = "logout") -> None:
        with closing(self.connect()) as db, db:
            db.execute(
                "UPDATE auth_sessions SET revoked_at = ?, revoke_reason = ? WHERE session_id = ? AND revoked_at IS NULL",
                (now_iso(), reason, session_id),
            )
