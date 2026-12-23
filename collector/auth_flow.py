"""Re-login attempt guard: prevents password lockout loops and respects manual verification pauses."""

from __future__ import annotations

import threading
from dataclasses import dataclass
from datetime import UTC, datetime


@dataclass
class AuthRecord:
    day: str
    state: str  # "ok" | "needs_manual_verify" | "auth_failed" | "needs_manual_login"
    message: str
    updated_at: str


class AuthGuard:
    """Tracks per-credential auth failures and manual verification holds."""

    def __init__(self) -> None:
        self._lock = threading.Lock()
        self._records: dict[str, AuthRecord] = {}

    def can_attempt(self, day: str, credential_ref: str, *, manual_override: bool = False) -> bool:
        if not credential_ref:
            return True
        with self._lock:
            rec = self._records.get(credential_ref)
            if not rec:
                return True
            if rec.state == "auth_failed":
                return False
            if rec.state == "needs_manual_verify" and rec.day == day and not manual_override:
                return False
            return True

    def record_outcome(self, day: str, credential_ref: str, state: str, message: str = "") -> None:
        if not credential_ref:
            return
        with self._lock:
            self._records[credential_ref] = AuthRecord(
                day=day,
                state=state,
                message=message,
                updated_at=datetime.now(UTC).isoformat(timespec="seconds"),
            )

    def clear_credential(self, credential_ref: str) -> None:
        with self._lock:
            self._records.pop(credential_ref, None)

    def snapshot(self) -> dict[str, dict[str, str]]:
        with self._lock:
            return {
                ref: {
                    "day": rec.day,
                    "state": rec.state,
                    "message": rec.message,
                    "updated_at": rec.updated_at,
                }
                for ref, rec in self._records.items()
            }
