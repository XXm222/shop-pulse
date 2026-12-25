"""Public R&D evidence only. Project details and artwork stay behind the separate admin gate."""
import json
import subprocess
import threading
from datetime import date

from fastapi import APIRouter, Depends, HTTPException, Request
from fastapi.responses import FileResponse

from .intel import local_store
from .auth_api import require_industry_read, require_industry_write

router = APIRouter(prefix="/api/industry/intelligence", tags=["行业情报"])
LOCK = threading.Lock()
FILE = "industry.json"
HEADERS = {"Cache-Control": "private, no-store"}


@router.get("", summary="读取行业情报与用户痛点", dependencies=[Depends(require_industry_read)])
def intelligence(request: Request):
    path = request.app.state.rd_dir / FILE
    if not path.is_file():
        raise HTTPException(404, "行业情报尚未同步，请由管理员同步研发资料")
    return FileResponse(path, media_type="application/json", headers=HEADERS)


def save_snapshot(data):
    as_of = date.fromisoformat(data["asOf"][:10])
    fields = {"dates", "line", "kind", "source", "country", "title", "text", "url", "pains", "words"}
    rows = data["rows"]
    if not isinstance(rows, list) or not rows:
        raise ValueError("行业情报为空")
    for row in rows:
        if (set(row) != fields or row["kind"] not in ("industry", "feedback", "competitor")
                or not row["text"] or not row["url"].startswith(("https://", "http://"))
                or row["source"].startswith(("演示", "示例"))
                or not row["dates"] or any(not 0 <= (as_of - date.fromisoformat(d)).days < 90 for d in row["dates"])):
            raise ValueError("行业情报记录不完整")
    local_store.WORK.mkdir(mode=0o700, parents=True, exist_ok=True)
    local_store.write(local_store.WORK / FILE, json.dumps({"asOf": data["asOf"], "rows": rows}, ensure_ascii=False).encode())
    return {"asOf": data["asOf"], "count": len(rows)}


@router.post("/sync", summary="检查本地行业情报快照状态")
def refresh(request: Request, ctx=Depends(require_industry_write)):
    auth_enabled = bool(getattr(getattr(request.app.state, "auth_config", None), "auth_enabled", True))
    if auth_enabled and (not ctx or ctx.user["role"] != "admin"):
        raise HTTPException(403, "仅管理员可以同步行业情报")
    path = request.app.state.rd_dir / FILE
    if not path.is_file():
        raise HTTPException(503, "尚未生成本地行业情报快照，请先在采集管理页启动采集")
    data = json.loads(path.read_text(encoding="utf-8"))
    return {"asOf": data.get("asOf", ""), "count": len(data.get("rows") or [])}
