"""FastAPI application for ShopPulse multi-shop monitoring and customer-service QC."""

import os
from contextlib import asynccontextmanager
from datetime import date
from pathlib import Path
from typing import Literal

from fastapi import Depends, FastAPI, Query
from fastapi.middleware.gzip import GZipMiddleware
from fastapi.responses import FileResponse
from fastapi.staticfiles import StaticFiles
from starlette.middleware.trustedhost import TrustedHostMiddleware

from .analysis import dashboard
from .auth_api import (
    AuthConfig,
    require_industry_read,
    require_shop_read,
    require_shop_write,
    router as auth_router,
)
from .auth_store import AuthStore
from .chat_store import ChatStore
from .collector_api import collector_router
from .industry_collection import router as collection_router
from .industry_db import load
from .industry_demo import make_demo
from .industry_intel import router as intel_router
from .intel import local_store
from .library import router as library_router
from .mcp_server import build_mcp_server
from .storage import Store, Transition

ROOT = Path(__file__).resolve().parents[1]
Mode = Literal["real", "demo"]


def create_app(
    database: Path | None = None,
    data_dir: Path | None = None,
    *,
    auth_enabled: bool | None = None,
    auth_config: AuthConfig | None = None,
    mcp_api_token: str | None = None,
    collector_api_token: str | None = None,
):
    db_path = database or Path(os.getenv("SHOP_DB", ROOT / "runtime" / "shop.sqlite3"))
    store = Store(db_path, data_dir or ROOT / "data")
    store.initialize()

    if database is not None:
        chat_db_path = database.parent / "chat_qc.sqlite3"
    else:
        chat_db_path = Path(os.getenv("CHAT_QC_DB", ROOT / "runtime" / "chat_qc.sqlite3"))
    chat_store = ChatStore(chat_db_path)
    chat_store.initialize()

    cfg = auth_config or AuthConfig.from_env(auth_enabled=auth_enabled)
    auth_store = AuthStore(db_path)
    auth_store.initialize()

    mcp_server, mcp_lifespan, mcp_route = build_mcp_server(
        store, auth_store, ROOT, api_token=mcp_api_token
    )
    resolved_collector_token = (
        collector_api_token
        if collector_api_token is not None
        else os.getenv("COLLECTOR_API_TOKEN", "").strip()
    )

    @asynccontextmanager
    async def combined_lifespan(app: FastAPI):
        async with mcp_lifespan():
            yield

    api = FastAPI(
        lifespan=combined_lifespan,
        title="ShopPulse 多平台电商监控、客服质检与行业监控",
        version="0.2.0",
        docs_url="/docs",
        redoc_url=None,
    )
    api.state.auth_config = cfg
    api.state.auth_store = auth_store
    api.state.store = store
    api.state.chat_store = chat_store
    api.state.collector_api_token = resolved_collector_token
    api.state.allowed_origins = cfg.allowed_origins
    api.state.mcp_server = mcp_server
    api.state.db_path_override = database is not None
    api.state.rd_dir = db_path.parent / "industry-intel" if database is not None else local_store.WORK
    api.state.intel_active = False

    api.include_router(auth_router)
    api.include_router(library_router)
    api.include_router(collector_router)
    api.include_router(intel_router)
    api.include_router(collection_router)
    api.router.routes.append(mcp_route)
    api.add_middleware(GZipMiddleware, minimum_size=1500)
    api.add_middleware(
        TrustedHostMiddleware,
        allowed_hosts=list(cfg.allowed_hosts) or ["localhost", "127.0.0.1", "testserver"],
    )

    @api.get("/api/health", tags=["系统基础"], summary="服务健康检查")
    def health():
        return {"status": "ok", "service": "shop-pulse"}

    @api.get(
        "/api/industry/demo",
        tags=["行业监控"],
        summary="获取行业五平台离线演示数据",
        dependencies=[Depends(require_industry_read)],
    )
    def industry_demo(category: Literal["bath", "foot", "baby"] = "bath"):
        return make_demo(category)

    @api.get(
        "/api/industry/overview",
        tags=["行业监控"],
        summary="获取行业分析首轮快照（无本地快照时自动回退演示数据）",
        dependencies=[Depends(require_industry_read)],
    )
    def industry_overview():
        snap = ROOT / "industry" / "overview.json"
        if snap.is_file():
            return load(snap)
        return make_demo("bath")

    @api.get(
        "/api/datasets",
        tags=["系统基础"],
        summary="获取可用店铺数据集与业务日期列表",
        dependencies=[Depends(require_shop_read)],
    )
    def datasets():
        return store.list_datasets()

    @api.get(
        "/api/{mode}/{day}/dashboard",
        tags=["店铺监控"],
        summary="获取店铺监控经营总览与多维明细",
        dependencies=[Depends(require_shop_read)],
    )
    def get_dashboard(
        mode: Mode,
        day: date,
        platform: str = Query("", max_length=40),
        team: str = Query("", max_length=40),
    ):
        return dashboard(store, mode, day.isoformat(), platform, team)

    @api.get(
        "/api/{mode}/{day}/issues",
        tags=["店铺监控"],
        summary="获取异常待办事项列表",
        dependencies=[Depends(require_shop_read)],
    )
    def issues(mode: Mode, day: date):
        return store.issues(mode, day.isoformat())

    @api.post(
        "/api/{mode}/{day}/issues/{issue_id}/transitions",
        tags=["店铺监控"],
        summary="流转异常待办处理阶段（指派 / 提交 / 复查 / 退回 / 重开）",
        dependencies=[Depends(require_shop_write)],
    )
    def transition(mode: Mode, day: date, issue_id: str, change: Transition):
        return store.transition(mode, day.isoformat(), issue_id, change)

    dist = ROOT.parent / "frontend" / "dist"
    if (dist / "index.html").exists():

        def page():
            return FileResponse(
                dist / "index.html", headers={"Cache-Control": "no-cache"}
            )

        for route in (
            "login",
            "api-docs",
            "industry",
            "reputation",
            "stores",
            "products",
            "ads",
            "refunds",
            "chats",
            "tasks",
            "data",
        ):
            api.add_api_route(
                f"/{route}", page, methods=["GET", "HEAD"], include_in_schema=False
            )
        api.mount("/", StaticFiles(directory=dist, html=True), name="frontend")
    return api
