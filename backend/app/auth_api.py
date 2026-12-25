"""Local username/password authentication, session cookies, CSRF, and RBAC dependencies."""

from __future__ import annotations

import hmac
import os
from dataclasses import dataclass
from typing import Any, Literal

from fastapi import APIRouter, Depends, HTTPException, Query, Request, Response
from pydantic import BaseModel, ConfigDict, Field

from .auth_store import ALL_APPS, AuthStore, verify_password

AppName = Literal["shop_monitor", "industry_monitor"]
RoleName = Literal["admin", "operator", "viewer"]

SESSION_COOKIES: dict[str, tuple[str, str]] = {
    "local": ("sp_session", "sp_csrf"),
    "shop_monitor": ("sp_session", "sp_csrf"),
    "industry_monitor": ("sp_session", "sp_csrf"),
}


@dataclass(frozen=True)
class AuthConfig:
    auth_enabled: bool = True
    local_login_enabled: bool = True
    cookie_secure: bool = False
    session_ttl_seconds: int = 12 * 3600
    allowed_hosts: tuple[str, ...] = ("localhost", "127.0.0.1", "testserver")
    allowed_origins: tuple[str, ...] = ("localhost", "127.0.0.1")

    @classmethod
    def from_env(cls, *, auth_enabled: bool | None = None) -> AuthConfig:
        def flag(name: str, default: bool) -> bool:
            raw = os.getenv(name)
            if raw is None:
                return default
            return raw.strip().lower() not in ("0", "false", "no", "off", "")

        def csv(name: str, default: tuple[str, ...]) -> tuple[str, ...]:
            raw = os.getenv(name, "").strip()
            if not raw:
                return default
            return tuple(x.strip() for x in raw.split(",") if x.strip()) or default

        return cls(
            auth_enabled=flag("AUTH_ENABLED", False) if auth_enabled is None else auth_enabled,
            local_login_enabled=flag("LOCAL_LOGIN_ENABLED", True),
            cookie_secure=flag("AUTH_COOKIE_SECURE", False),
            allowed_hosts=csv("ALLOWED_HOSTS", ("localhost", "127.0.0.1", "testserver")),
            allowed_origins=csv("ALLOWED_ORIGINS", ("localhost", "127.0.0.1")),
        )


@dataclass
class AuthContext:
    user: dict[str, Any]
    session: dict[str, Any]
    cookie_key: str
    csrf_cookie_name: str


def set_session_cookies(
    response: Response,
    config: AuthConfig,
    cookie_key: str,
    session_id: str,
    csrf_token: str,
    max_age: int,
) -> None:
    sess_name, csrf_name = SESSION_COOKIES[cookie_key]
    response.set_cookie(
        key=sess_name,
        value=session_id,
        httponly=True,
        samesite="lax",
        secure=config.cookie_secure,
        path="/",
        max_age=max_age,
    )
    response.set_cookie(
        key=csrf_name,
        value=csrf_token,
        httponly=False,
        samesite="lax",
        secure=config.cookie_secure,
        path="/",
        max_age=max_age,
    )


def clear_session_cookies(response: Response, config: AuthConfig, cookie_key: str) -> None:
    sess_name, csrf_name = SESSION_COOKIES[cookie_key]
    for name in (sess_name, csrf_name):
        response.delete_cookie(
            key=name,
            path="/",
            samesite="lax",
            secure=config.cookie_secure,
        )


def _client_ip(req: Request) -> str:
    if os.getenv("TRUST_PROXY_HEADERS", "0").strip() == "1":
        fwd = req.headers.get("x-forwarded-for", "").split(",")[0].strip()
        if fwd:
            return fwd
    return req.client.host if req.client else "unknown"


def resolve_auth_context(
    req: Request,
    *,
    app: AppName | None = None,
    require_csrf: bool = False,
    is_write: bool = False,
    allow_disabled_local: bool = False,
    allow_must_change_password: bool = False,
) -> AuthContext:
    store: AuthStore = req.app.state.auth_store
    config: AuthConfig = req.app.state.auth_config

    if not config.local_login_enabled and not allow_disabled_local:
        raise HTTPException(401, "请先登录")

    sess_name, csrf_name = SESSION_COOKIES["local"]
    sid = req.cookies.get(sess_name)
    if not sid:
        raise HTTPException(401, "请先登录")

    sess = store.get_active_session(sid)
    if not sess or sess["auth_source"] != "local":
        raise HTTPException(401, "请先登录")

    user = store.get_user(sess["local_user_ref"])
    if not user or user["status"] != "active":
        store.revoke_session(sess["session_id"], reason="user_inactive")
        raise HTTPException(401, "请先登录")

    matched = AuthContext(
        user=user,
        session=sess,
        cookie_key="local",
        csrf_cookie_name=csrf_name,
    )
    if require_csrf:
        header_token = req.headers.get("x-csrftoken", "").strip()
        if not header_token or not hmac.compare_digest(header_token, matched.session["csrf_token"]):
            raise HTTPException(403, "CSRF 校验失败，请刷新页面后重试")
    if not allow_must_change_password and user.get("must_change_password"):
        raise HTTPException(403, "首次登录请先修改初始密码")
    return matched


def effective_role(user: dict[str, Any], app: AppName) -> str:
    app_role = user.get("app_roles", {}).get(app)
    if app_role:
        return app_role
    return user["role"]


def enforce_app_access(req: Request, app: AppName, *, write: bool = False) -> AuthContext | None:
    config: AuthConfig = req.app.state.auth_config
    if not config.auth_enabled:
        return None
    ctx = resolve_auth_context(req, app=app, require_csrf=write, is_write=write)
    if ctx.user.get("must_change_password"):
        raise HTTPException(403, "首次登录请先修改初始密码")
    if app not in ctx.user["allowed_apps"]:
        raise HTTPException(403, f"当前账号无权访问 {app}")
    if write and effective_role(ctx.user, app) not in ("admin", "operator"):
        raise HTTPException(403, "当前账号为只读权限，禁止写入操作")
    return ctx


def require_shop_read(req: Request):
    return enforce_app_access(req, "shop_monitor", write=False)


def require_shop_write(req: Request):
    return enforce_app_access(req, "shop_monitor", write=True)


def require_industry_read(req: Request):
    return enforce_app_access(req, "industry_monitor", write=False)


def require_industry_write(req: Request):
    return enforce_app_access(req, "industry_monitor", write=True)


def require_admin(req: Request, app: AppName | None = Query(default=None)) -> AuthContext:
    ctx = resolve_auth_context(
        req, app=app, require_csrf=(req.method != "GET"), is_write=(req.method != "GET")
    )
    if ctx.user["role"] != "admin":
        raise HTTPException(403, "仅系统管理员可执行该操作")
    return ctx


class StrictBody(BaseModel):
    model_config = ConfigDict(extra="forbid", str_strip_whitespace=True)


class LoginRequest(StrictBody):
    username: str = Field(min_length=1, max_length=64)
    password: str = Field(min_length=1, max_length=128)


class ChangePasswordRequest(StrictBody):
    old_password: str = Field(min_length=1, max_length=128)
    new_password: str = Field(min_length=8, max_length=128)


class CreateUserRequest(StrictBody):
    username: str = Field(min_length=2, max_length=64, pattern=r"^[A-Za-z0-9._-]+$")
    display_name: str = Field(min_length=1, max_length=64)
    password: str = Field(min_length=8, max_length=128)
    role: RoleName = "operator"
    allowed_apps: list[AppName] = Field(default_factory=lambda: list(ALL_APPS))
    app_roles: dict[AppName, RoleName] = Field(default_factory=dict)
    must_change_password: bool = True


class UpdateUserRequest(StrictBody):
    version: int = Field(ge=1)
    display_name: str | None = Field(default=None, min_length=1, max_length=64)
    role: RoleName | None = None
    allowed_apps: list[AppName] | None = None
    app_roles: dict[AppName, RoleName] | None = None
    status: Literal["active", "disabled"] | None = None
    reset_password: str | None = Field(default=None, min_length=8, max_length=128)


def _me_payload(ctx: AuthContext) -> dict[str, Any]:
    u = ctx.user
    return {
        "local_user_ref": u["local_user_ref"],
        "username": u["username"],
        "display_name": u["display_name"],
        "role": u["role"],
        "app_roles": u["app_roles"],
        "allowed_apps": u["allowed_apps"],
        "auth_source": ctx.session["auth_source"],
        "application": ctx.session["application"],
        "must_change_password": u["must_change_password"],
        "csrf_token": ctx.session["csrf_token"],
        "csrf_cookie_name": ctx.csrf_cookie_name,
    }


router = APIRouter(prefix="/api/auth", tags=["身份认证与账号"])


@router.get("/config", summary="获取认证模式配置")
def auth_config(req: Request, app: AppName | None = Query(default=None)):
    cfg: AuthConfig = req.app.state.auth_config
    authenticated = False
    if cfg.auth_enabled:
        try:
            resolve_auth_context(
                req,
                app=app,
                require_csrf=False,
                is_write=False,
                allow_must_change_password=True,
            )
            authenticated = True
        except HTTPException:
            authenticated = False
    return {
        "auth_enabled": cfg.auth_enabled,
        "local_login_enabled": cfg.local_login_enabled,
        "sso_enabled": False,
        "authenticated": authenticated,
        "sso_apps": [],
    }


@router.post("/login", summary="本地账号密码登录")
def login(body: LoginRequest, req: Request, response: Response):
    cfg: AuthConfig = req.app.state.auth_config
    store: AuthStore = req.app.state.auth_store
    if not cfg.local_login_enabled:
        raise HTTPException(403, "当前环境已关闭本地账号密码登录")

    limiter_key = f"{_client_ip(req)}:{body.username.lower()}"
    wait = store.limiter.check_locked_seconds(limiter_key)
    if wait > 0:
        raise HTTPException(429, f"登录失败次数过多，请 {wait} 秒后再试")

    user = store.get_user_by_username(body.username)
    if not user or not verify_password(body.password, user["password_hash"]):
        locked = store.limiter.record_failure(limiter_key)
        store.audit("auth.login_failed", detail={"username": body.username, "locked_seconds": locked})
        if locked:
            raise HTTPException(429, f"登录失败次数过多，请 {locked} 秒后再试")
        raise HTTPException(401, "账号或密码错误")

    if user["status"] != "active":
        store.audit("auth.login_blocked_disabled", actor_ref=user["local_user_ref"])
        raise HTTPException(403, "账号已停用，请联系管理员")

    if not user["allowed_apps"]:
        store.audit("auth.login_blocked_no_apps", actor_ref=user["local_user_ref"])
        raise HTTPException(403, "当前账号未分配可用模块权限，请联系管理员")

    store.limiter.clear(limiter_key)
    sess = store.create_session(
        user["local_user_ref"],
        auth_source="local",
        application="shop_monitor",
        ttl_seconds=cfg.session_ttl_seconds,
    )
    set_session_cookies(
        response,
        cfg,
        "local",
        sess["session_id"],
        sess["csrf_token"],
        cfg.session_ttl_seconds,
    )
    store.audit("auth.login_local", actor_ref=user["local_user_ref"], application="shop_monitor")
    return _me_payload(
        AuthContext(
            user=user,
            session=sess,
            cookie_key="local",
            csrf_cookie_name=SESSION_COOKIES["local"][1],
        )
    )


@router.get("/me", summary="获取当前登录用户信息")
def me(req: Request, app: AppName | None = Query(default=None)):
    ctx = resolve_auth_context(
        req,
        app=app,
        require_csrf=False,
        is_write=False,
        allow_must_change_password=True,
    )
    return _me_payload(ctx)


@router.post("/logout", summary="安全退出当前会话")
def logout(req: Request, response: Response, app: AppName | None = Query(default=None)):
    cfg: AuthConfig = req.app.state.auth_config
    store: AuthStore = req.app.state.auth_store
    ctx = resolve_auth_context(
        req,
        app=app,
        require_csrf=True,
        is_write=False,
        allow_disabled_local=True,
        allow_must_change_password=True,
    )
    store.revoke_session(ctx.session["session_id"], reason="user_logout")
    clear_session_cookies(response, cfg, ctx.cookie_key)
    store.audit(
        "auth.logout",
        actor_ref=ctx.user["local_user_ref"],
        application=ctx.session["application"],
    )
    return {"ok": True}


@router.post("/change-password", summary="修改当前账号登录密码")
def change_password(body: ChangePasswordRequest, req: Request):
    store: AuthStore = req.app.state.auth_store
    ctx = resolve_auth_context(
        req,
        app=None,
        require_csrf=True,
        is_write=True,
        allow_must_change_password=True,
    )
    try:
        store.change_password(
            ctx.user["local_user_ref"],
            body.old_password,
            body.new_password,
            keep_session_id=ctx.session["session_id"],
        )
    except PermissionError as exc:
        raise HTTPException(400, str(exc)) from exc
    except ValueError as exc:
        raise HTTPException(422, str(exc)) from exc
    except LookupError as exc:
        raise HTTPException(404, str(exc)) from exc
    return {"ok": True}


@router.get("/users", summary="查询本地账号列表（仅管理员）")
def list_users(req: Request, _admin: AuthContext = Depends(require_admin)):
    return req.app.state.auth_store.list_users()


@router.post("/users", summary="创建本地业务账号（仅管理员）")
def create_user(
    body: CreateUserRequest,
    req: Request,
    admin: AuthContext = Depends(require_admin),
):
    store: AuthStore = req.app.state.auth_store
    try:
        user = store.create_user(
            username=body.username,
            display_name=body.display_name,
            password=body.password,
            role=body.role,
            allowed_apps=list(body.allowed_apps),
            app_roles=dict(body.app_roles),
            must_change_password=body.must_change_password,
            actor_ref=admin.user["local_user_ref"],
        )
    except KeyError as exc:
        raise HTTPException(409, str(exc)) from exc
    except ValueError as exc:
        raise HTTPException(422, str(exc)) from exc
    return store.public_user(user)


@router.patch("/users/{local_user_ref}", summary="更新账号角色、权限或启停状态（仅管理员）")
def update_user(
    local_user_ref: str,
    body: UpdateUserRequest,
    req: Request,
    admin: AuthContext = Depends(require_admin),
):
    store: AuthStore = req.app.state.auth_store
    if local_user_ref == admin.user["local_user_ref"] and body.status == "disabled":
        raise HTTPException(409, "不能停用当前登录的管理员账号")
    try:
        user = store.update_user(
            local_user_ref,
            version=body.version,
            display_name=body.display_name,
            role=body.role,
            app_roles=dict(body.app_roles) if body.app_roles is not None else None,
            allowed_apps=list(body.allowed_apps) if body.allowed_apps is not None else None,
            status=body.status,
            reset_password=body.reset_password,
            actor_ref=admin.user["local_user_ref"],
        )
    except LookupError as exc:
        raise HTTPException(404, str(exc)) from exc
    except RuntimeError as exc:
        raise HTTPException(409, "账号数据已变更，请刷新后重试") from exc
    except ValueError as exc:
        raise HTTPException(422, str(exc)) from exc
    return store.public_user(user)
