"""Tests for scripts/audit_opensource.py."""

from __future__ import annotations

import importlib.util
import json
from pathlib import Path


def _load_audit():
    spec = importlib.util.spec_from_file_location(
        "audit_opensource", Path(__file__).parent / "audit_opensource.py"
    )
    assert spec is not None and spec.loader is not None
    mod = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(mod)
    return mod


def test_audit_script_catches_generic_secrets_files_and_extra_rules(tmp_path: Path):
    mod = _load_audit()
    (tmp_path / "README.md").write_text("# ShopPulse\nClean text.\n", encoding="utf-8")
    assert mod.audit_repo(tmp_path) == []

    fake_key = "sk-" + "A" * 28
    fake_gh = "ghp_" + "B" * 24
    fake_pg = "imp" + "ort psycopg"
    (tmp_path / "leak.py").write_text(
        f'{fake_pg}\nAPI_KEY = "{fake_key}"\nGH = "{fake_gh}"\nCUSTOM = "INTERNAL_ONLY_MARK"\n',
        encoding="utf-8",
    )
    (tmp_path / ".env").write_text("SECRET=1", encoding="utf-8")
    (tmp_path / ".env.local").write_text("SECRET=2", encoding="utf-8")
    (tmp_path / "cert.pem").write_text("key", encoding="utf-8")
    dist_dir = tmp_path / "collector" / "ui" / "dist"
    dist_dir.mkdir(parents=True)
    (dist_dir / "index.html").write_text(f"<script>{fake_key}</script>", encoding="utf-8")

    rules_file = tmp_path.parent / "custom_rules.json"
    rules_file.write_text(
        json.dumps([{"label": "custom_mark", "pattern": "INTERNAL_ONLY_MARK"}]),
        encoding="utf-8",
    )
    extra = mod.load_extra_patterns(rules_file)

    issues = mod.audit_repo(tmp_path, extra_patterns=extra)
    assert any("postgres_driver" in x for x in issues)
    assert any("openai_secret_key" in x and "leak.py" in x for x in issues)
    assert any("github_token" in x for x in issues)
    assert any("custom_mark" in x for x in issues)
    assert any(".env" in x for x in issues)
    assert any(".env.local" in x for x in issues)
    assert any("cert.pem" in x for x in issues)
    assert any("collector/ui/dist/index.html" in x for x in issues)
