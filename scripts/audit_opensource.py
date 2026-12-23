#!/usr/bin/env python3
"""Generic open-source hygiene & secret-leak audit script for ShopPulse.

Run before committing or opening a PR:
    python scripts/audit_opensource.py
Optional local blocklist (kept outside the public repository):
    python scripts/audit_opensource.py --extra-rules /path/to/private-rules.json

Exits 0 when clean, 1 if any forbidden file, private key/token, or extra rule matches.
"""

from __future__ import annotations

import argparse
import json
import re
import sys
from pathlib import Path

SKIP_DIRS = {
    ".git",
    "node_modules",
    ".venv",
    "venv",
    "__pycache__",
    ".pytest_cache",
    ".ruff_cache",
}

SKIP_REL_PREFIXES = (
    "frontend/dist/",
)

FORBIDDEN_FILENAMES = {
    ".env",
    ".env.local",
    "secrets.local.json",
    "config.json",
    "real.json",
}

FORBIDDEN_EXTENSIONS = {
    ".sqlite",
    ".sqlite3",
    ".sqlite3-wal",
    ".sqlite3-shm",
    ".db",
    ".app",
    ".pem",
    ".key",
}

TEXT_EXTENSIONS = {
    ".py",
    ".ts",
    ".tsx",
    ".js",
    ".mjs",
    ".cjs",
    ".json",
    ".md",
    ".yml",
    ".yaml",
    ".toml",
    ".txt",
    ".html",
    ".css",
    ".sh",
    ".command",
    ".swift",
    ".sql",
    ".example",
}

# Built-in generic hygiene rules only (no organization-specific strings).
BUILTIN_PATTERNS: list[tuple[str, re.Pattern[str]]] = [
    ("private_key_block", re.compile(r"-----BEGIN [A-Z ]*PRIVATE KEY-----")),
    ("github_token", re.compile(r"\bgh[po]_[A-Za-z0-9]{20,}\b")),
    ("openai_secret_key", re.compile(r"\bsk-[A-Za-z0-9]{24,}\b")),
    ("postgres_driver", re.compile(r"\bimport\s+psycopg\b|\bfrom\s+psycopg\b")),
]


def _is_text_file(path: Path) -> bool:
    if path.name in {"Dockerfile", "LICENSE", ".gitignore", ".dockerignore", ".env.example"}:
        return True
    return path.suffix.lower() in TEXT_EXTENSIONS


def load_extra_patterns(rules_path: Path | None) -> list[tuple[str, re.Pattern[str]]]:
    if rules_path is None:
        return []
    raw = json.loads(rules_path.read_text(encoding="utf-8"))
    out: list[tuple[str, re.Pattern[str]]] = []
    for entry in raw:
        label = str(entry["label"])
        flags = re.IGNORECASE if entry.get("ignore_case") else 0
        out.append((label, re.compile(str(entry["pattern"]), flags)))
    return out


def audit_repo(
    root: Path,
    extra_patterns: list[tuple[str, re.Pattern[str]]] | None = None,
) -> list[str]:
    root = root.resolve()
    patterns = list(BUILTIN_PATTERNS) + list(extra_patterns or [])
    violations: list[str] = []

    for path in sorted(root.rglob("*")):
        rel_parts = path.relative_to(root).parts
        if any(part in SKIP_DIRS for part in rel_parts):
            continue
        rel = "/".join(rel_parts)
        if any(rel.startswith(p) for p in SKIP_REL_PREFIXES):
            continue

        if path.name in FORBIDDEN_FILENAMES:
            violations.append(f"FORBIDDEN_FILE: {rel}")
            continue
        if path.suffix.lower() in FORBIDDEN_EXTENSIONS or path.name.endswith((".sqlite3-wal", ".sqlite3-shm")):
            violations.append(f"FORBIDDEN_EXT: {rel}")
            continue

        if not path.is_file() or not _is_text_file(path):
            continue

        try:
            content = path.read_text(encoding="utf-8")
        except UnicodeDecodeError:
            continue

        for label, pattern in patterns:
            for m in pattern.finditer(content):
                line_no = content.count("\n", 0, m.start()) + 1
                violations.append(f"FORBIDDEN_TEXT[{label}]: {rel}:{line_no}")

    return violations


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description="ShopPulse open-source hygiene & secret scanner")
    parser.add_argument("target", nargs="?", default=None, help="Directory to scan (defaults to repo root)")
    parser.add_argument("--extra-rules", type=Path, default=None, help="Optional local JSON rules file")
    args = parser.parse_args(argv)

    repo_root = Path(args.target).resolve() if args.target else Path(__file__).resolve().parents[1]
    extra = load_extra_patterns(args.extra_rules)
    violations = audit_repo(repo_root, extra_patterns=extra)
    if violations:
        print(f"AUDIT FAILED: {len(violations)} violation(s) found:")
        for v in violations:
            print(f"  - {v}")
        return 1
    print(f"AUDIT PASSED: 0 violations in {repo_root}")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
