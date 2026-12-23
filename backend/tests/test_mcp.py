"""Tests for ShopPulse 5-tool read-only MCP server."""

from __future__ import annotations

import asyncio
from pathlib import Path

from app.main import create_app


def test_mcp_exposes_only_five_shop_tools(tmp_path: Path):
    app = create_app(database=tmp_path / "shop.sqlite3", auth_enabled=False, mcp_api_token="mcp-tok")
    tools = asyncio.run(app.state.mcp_server.list_tools())
    names = {t.name for t in tools}
    assert names == {
        "describe_data_catalog",
        "list_shop_datasets",
        "get_shop_dashboard",
        "search_shop_records",
        "query_raw_shop_data",
    }
