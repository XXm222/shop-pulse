"""Collector configuration and strictly local 0600 credential storage."""

from __future__ import annotations

import json
import os
import socket
from dataclasses import asdict, dataclass, field
from pathlib import Path
from typing import Any

COLLECTOR_DIR = Path(__file__).resolve().parent
DEFAULT_CONFIG_PATH = COLLECTOR_DIR / "config.json"
DEFAULT_SECRETS_PATH = COLLECTOR_DIR / "secrets.local.json"
DEFAULT_RUNTIME_DIR = COLLECTOR_DIR / "runtime"


@dataclass
class ScheduleConfig:
    timezone: str = "Asia/Shanghai"
    start_hour: int = 8
    cutoff_hhmm: str = "2355"
    poll_interval_seconds: int = 600
    heartbeat_interval_seconds: int = 60
    auto_open_window: bool = True
    max_concurrency: int = 2
    shop_stagger_seconds: int = 15


@dataclass
class ChatConfig:
    enabled: bool = True
    lookback_days: int = 1
    batch_size_per_run: int = 20
    partial_poll_interval_seconds: int = 180
    upload_chunk_size: int = 50


@dataclass
class ShopConfig:
    shop_key: str
    platform: str  # "pdd" | "tmall" | "taobao" | "douyin" | "jd"
    name: str
    shop_id: str = ""
    team: str = "默认组"
    bit_seq: int = 0
    bit_name: str = ""
    credential_ref: str = ""
    enabled: bool = True
    auto_open_window: bool | None = None
    chat_enabled: bool = True


@dataclass
class IndustryChannelConfig:
    enabled: bool = True
    bit_seq: int = 0
    bit_name: str = ""
    credential_ref: str = ""
    auto_open_window: bool | None = None


@dataclass
class IndustryConfig:
    enabled: bool = True
    channels: dict[str, IndustryChannelConfig] = field(
        default_factory=lambda: {
            "淘天": IndustryChannelConfig(enabled=False, bit_seq=2, bit_name="天猫-01", credential_ref="industry_taotian"),
            "抖音": IndustryChannelConfig(enabled=False, bit_seq=3, bit_name="抖音-01", credential_ref="industry_douyin"),
            "京东": IndustryChannelConfig(enabled=False, bit_seq=4, bit_name="京东-01", credential_ref="industry_jd"),
        }
    )


@dataclass
class MobileIndustryConfig:
    """Real-device Android ADB industry collector (4 platforms, staggered daily schedule)."""

    enabled: bool = False
    start_hour: int = 10
    serial: str = ""
    platforms: list[str] = field(default_factory=lambda: ["pdd", "douyin", "taobao", "jd"])
    keywords: list[str] = field(default_factory=list)
    keyword_limit: int = 7
    search_limit: int = 20
    detail_limit: int = 2
    max_reviews: int = 16
    capture_thumbs: bool = True


@dataclass
class ApiIntelProviderConfig:
    enabled: bool = False
    daily_limit: int = 300
    base_url: str = ""
    model: str = ""


API_INTEL_CATALOG: tuple[dict[str, Any], ...] = (
    {
        "key": "volc",
        "name": "火山豆包联网搜索",
        "short": "豆",
        "kind": "search_ai",
        "platforms": ["京东评价", "淘宝评价", "小红书", "什么值得买", "知乎", "1688", "海外电商"],
        "default_daily_limit": 300,
        "default_base_url": "https://open.feedcoopapi.com/search_api/web_search",
        "default_model": "",
        "needs_secret": False,
        "env_key": "VOLC_SEARCH_API_KEY",
        "env_secret": "",
        "pricing_note": "按量计费 · 公开网页检索与中差评站点聚合",
    },
    {
        "key": "deepseek",
        "name": "DeepSeek 检索与精析",
        "short": "DS",
        "kind": "search_ai",
        "platforms": ["原文校验", "竞品痛点抽取", "结构化摘要"],
        "default_daily_limit": 400,
        "default_base_url": "https://api.deepseek.com",
        "default_model": "deepseek-chat",
        "needs_secret": False,
        "env_key": "DEEPSEEK_API_KEY",
        "env_secret": "",
        "pricing_note": "按 Token 计费 · 去重审核与用户痛点结构化抽取",
    },
    {
        "key": "tikhub",
        "name": "TikHub 社媒电商 API",
        "short": "TH",
        "kind": "ecommerce_api",
        "platforms": ["抖音", "小红书", "TikTok"],
        "default_daily_limit": 120,
        "default_base_url": "https://api.tikhub.io/api/v1",
        "default_model": "",
        "needs_secret": False,
        "env_key": "TIKHUB_API_KEY",
        "env_secret": "",
        "pricing_note": "纯按量 $0.001~$0.01/次 · 无月租，适合社媒种草与笔记检索",
    },
    {
        "key": "onebound",
        "name": "万邦 OneBound 电商 API",
        "short": "万",
        "kind": "ecommerce_api",
        "platforms": ["淘宝", "天猫", "京东", "1688", "拼多多(单购)"],
        "default_daily_limit": 100,
        "default_base_url": "https://api-gw.onebound.cn",
        "default_model": "",
        "needs_secret": True,
        "env_key": "ONEBOUND_API_KEY",
        "env_secret": "ONEBOUND_API_SECRET",
        "pricing_note": "Token / 年租套餐 · 商品详情与评价标准接口",
    },
)


def default_api_intel_providers() -> dict[str, ApiIntelProviderConfig]:
    return {
        item["key"]: ApiIntelProviderConfig(
            enabled=False,
            daily_limit=int(item["default_daily_limit"]),
            base_url=str(item["default_base_url"]),
            model=str(item["default_model"]),
        )
        for item in API_INTEL_CATALOG
    }


@dataclass
class CollectorConfig:
    node_id: str = field(default_factory=lambda: f"node-{socket.gethostname().split('.')[0]}")
    server_url: str = "http://127.0.0.1:8005"
    bit_api_url: str = "http://127.0.0.1:54345"
    schedule: ScheduleConfig = field(default_factory=ScheduleConfig)
    industry: IndustryConfig = field(default_factory=IndustryConfig)
    mobile_industry: MobileIndustryConfig = field(default_factory=MobileIndustryConfig)
    api_intel: dict[str, ApiIntelProviderConfig] = field(default_factory=default_api_intel_providers)
    chat: ChatConfig = field(default_factory=ChatConfig)
    shops: list[ShopConfig] = field(default_factory=list)

    def to_dict(self) -> dict[str, Any]:
        return {
            "node_id": self.node_id,
            "server_url": self.server_url.rstrip("/"),
            "bit_api_url": self.bit_api_url.rstrip("/"),
            "schedule": asdict(self.schedule),
            "industry": {
                "enabled": self.industry.enabled,
                "channels": {k: asdict(v) for k, v in self.industry.channels.items()},
            },
            "mobile_industry": asdict(self.mobile_industry),
            "api_intel": {k: asdict(v) for k, v in self.api_intel.items()},
            "chat": asdict(self.chat),
            "shops": [asdict(s) for s in self.shops],
        }

    @classmethod
    def from_dict(cls, raw: dict[str, Any]) -> CollectorConfig:
        sched_raw = raw.get("schedule") or {}
        sched = ScheduleConfig(
            timezone=str(sched_raw.get("timezone", "Asia/Shanghai")),
            start_hour=int(sched_raw.get("start_hour", 8)),
            cutoff_hhmm=str(sched_raw.get("cutoff_hhmm", "2355")),
            poll_interval_seconds=max(30, int(sched_raw.get("poll_interval_seconds", 600))),
            heartbeat_interval_seconds=max(15, int(sched_raw.get("heartbeat_interval_seconds", 60))),
            auto_open_window=bool(sched_raw.get("auto_open_window", True)),
            max_concurrency=max(1, min(6, int(sched_raw.get("max_concurrency", 2)))),
            shop_stagger_seconds=max(0, min(300, int(sched_raw.get("shop_stagger_seconds", 15)))),
        )
        chat_raw = raw.get("chat") or {}
        chat = ChatConfig(
            enabled=bool(chat_raw.get("enabled", True)),
            lookback_days=max(1, min(30, int(chat_raw.get("lookback_days", 1)))),
            batch_size_per_run=max(1, min(200, int(chat_raw.get("batch_size_per_run", 20)))),
            partial_poll_interval_seconds=max(30, min(3600, int(chat_raw.get("partial_poll_interval_seconds", 180)))),
            upload_chunk_size=max(1, min(200, int(chat_raw.get("upload_chunk_size", 50)))),
        )
        shops = [
            ShopConfig(
                shop_key=str(s["shop_key"]).strip(),
                platform=str(s["platform"]).strip().lower(),
                name=str(s["name"]).strip(),
                shop_id=str(s.get("shop_id", "")).strip(),
                team=str(s.get("team", "默认组")).strip(),
                bit_seq=int(s.get("bit_seq", 0)),
                bit_name=str(s.get("bit_name", "")).strip(),
                credential_ref=str(s.get("credential_ref", "")).strip(),
                enabled=bool(s.get("enabled", True)),
                auto_open_window=s.get("auto_open_window"),
                chat_enabled=bool(s.get("chat_enabled", True)),
            )
            for s in (raw.get("shops") or [])
            if s.get("shop_key") and s.get("name")
        ]
        ind_raw = raw.get("industry") or {}
        default_ind = IndustryConfig()
        channels: dict[str, IndustryChannelConfig] = {}
        raw_channels = ind_raw.get("channels") or {}
        for name, default_ch in default_ind.channels.items():
            c_raw = raw_channels.get(name) or {}
            channels[name] = IndustryChannelConfig(
                enabled=bool(c_raw.get("enabled", default_ch.enabled)),
                bit_seq=int(c_raw.get("bit_seq", default_ch.bit_seq)),
                bit_name=str(c_raw.get("bit_name", default_ch.bit_name)).strip(),
                credential_ref=str(c_raw.get("credential_ref", default_ch.credential_ref)).strip(),
                auto_open_window=c_raw.get("auto_open_window", default_ch.auto_open_window),
            )
        ind = IndustryConfig(
            enabled=bool(ind_raw.get("enabled", True)),
            channels=channels,
        )
        mob_raw = raw.get("mobile_industry") or {}
        default_mob = MobileIndustryConfig()
        raw_plats = mob_raw.get("platforms")
        plats = (
            [str(p).strip().lower() for p in raw_plats if str(p).strip().lower() in ("pdd", "douyin", "taobao", "jd")]
            if isinstance(raw_plats, list)
            else list(default_mob.platforms)
        )
        raw_kws = mob_raw.get("keywords")
        kws = (
            [str(k).strip() for k in raw_kws if str(k).strip()]
            if isinstance(raw_kws, list)
            else list(default_mob.keywords)
        )
        mob = MobileIndustryConfig(
            enabled=bool(mob_raw.get("enabled", default_mob.enabled)),
            start_hour=max(0, min(23, int(mob_raw.get("start_hour", default_mob.start_hour)))),
            serial=str(mob_raw.get("serial", default_mob.serial)).strip(),
            platforms=plats or list(default_mob.platforms),
            keywords=kws,
            keyword_limit=max(1, min(50, int(mob_raw.get("keyword_limit", default_mob.keyword_limit)))),
            search_limit=max(5, min(60, int(mob_raw.get("search_limit", default_mob.search_limit)))),
            detail_limit=max(0, min(10, int(mob_raw.get("detail_limit", default_mob.detail_limit)))),
            max_reviews=max(0, min(40, int(mob_raw.get("max_reviews", default_mob.max_reviews)))),
            capture_thumbs=bool(mob_raw.get("capture_thumbs", default_mob.capture_thumbs)),
        )
        api_intel_raw = raw.get("api_intel") or {}
        api_intel = default_api_intel_providers()
        for key, default_p in list(api_intel.items()):
            p_raw = api_intel_raw.get(key)
            if isinstance(p_raw, dict):
                api_intel[key] = ApiIntelProviderConfig(
                    enabled=bool(p_raw.get("enabled", default_p.enabled)),
                    daily_limit=max(0, min(100000, int(p_raw.get("daily_limit", default_p.daily_limit)))),
                    base_url=str(p_raw.get("base_url", default_p.base_url) or "").strip(),
                    model=str(p_raw.get("model", default_p.model) or "").strip(),
                )
        default_cfg = cls()
        return cls(
            node_id=str(raw.get("node_id") or default_cfg.node_id).strip(),
            server_url=str(raw.get("server_url") or default_cfg.server_url).strip().rstrip("/"),
            bit_api_url=str(raw.get("bit_api_url") or default_cfg.bit_api_url).strip().rstrip("/"),
            schedule=sched,
            industry=ind,
            mobile_industry=mob,
            api_intel=api_intel,
            chat=chat,
            shops=shops,
        )


@dataclass
class SecretsStore:
    collector_api_token: str = ""
    credentials: dict[str, dict[str, str]] = field(default_factory=dict)
    api_keys: dict[str, dict[str, str]] = field(default_factory=dict)

    def to_dict(self) -> dict[str, Any]:
        return {
            "collector_api_token": self.collector_api_token,
            "credentials": self.credentials,
            "api_keys": self.api_keys,
        }

    @classmethod
    def from_dict(cls, raw: dict[str, Any]) -> SecretsStore:
        creds: dict[str, dict[str, str]] = {}
        for ref, pair in (raw.get("credentials") or {}).items():
            if isinstance(pair, dict):
                creds[str(ref)] = {
                    "account": str(pair.get("account", "")),
                    "password": str(pair.get("password", "")),
                }
        api_keys: dict[str, dict[str, str]] = {}
        for k, pair in (raw.get("api_keys") or {}).items():
            if isinstance(pair, dict):
                api_keys[str(k)] = {
                    "api_key": str(pair.get("api_key", "")).strip(),
                    "api_secret": str(pair.get("api_secret", "")).strip(),
                }
        return cls(
            collector_api_token=str(raw.get("collector_api_token", "")).strip(),
            credentials=creds,
            api_keys=api_keys,
        )


def default_starter_config() -> CollectorConfig:
    return CollectorConfig(
        shops=[
            ShopConfig(
                shop_key="pdd:demo_shop_1",
                platform="pdd",
                name="澄川家居拼多多店",
                shop_id="DEMO-PDD-01",
                team="默认组",
                bit_seq=1,
                bit_name="拼多多-01",
                credential_ref="pdd_1",
                enabled=False,
                chat_enabled=False,
            ),
            ShopConfig(
                shop_key="tmall:demo_shop_2",
                platform="tmall",
                name="青石家居天猫旗舰店",
                shop_id="",
                team="默认组",
                bit_seq=2,
                bit_name="天猫-01",
                credential_ref="tmall_2",
                enabled=False,
                chat_enabled=False,
            ),
            ShopConfig(
                shop_key="douyin:demo_shop_3",
                platform="douyin",
                name="七澜家居抖店旗舰店",
                shop_id="DEMO-DY-01",
                team="默认组",
                bit_seq=3,
                bit_name="抖音-01",
                credential_ref="douyin_3",
                enabled=False,
                chat_enabled=False,
            ),
        ]
    )


def load_config(path: Path = DEFAULT_CONFIG_PATH) -> CollectorConfig:
    if not path.exists():
        return default_starter_config()
    data = json.loads(path.read_text(encoding="utf-8"))
    return CollectorConfig.from_dict(data)


def save_config(path: Path, cfg: CollectorConfig) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    tmp = path.with_suffix(path.suffix + ".tmp")
    tmp.write_text(json.dumps(cfg.to_dict(), ensure_ascii=False, indent=2) + "\n", encoding="utf-8")
    tmp.replace(path)


def load_secrets(path: Path = DEFAULT_SECRETS_PATH) -> SecretsStore:
    if not path.exists():
        return SecretsStore()
    data = json.loads(path.read_text(encoding="utf-8"))
    return SecretsStore.from_dict(data)


def save_secrets(path: Path, secrets: SecretsStore) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    tmp = path.with_suffix(path.suffix + ".tmp")
    fd = os.open(str(tmp), os.O_WRONLY | os.O_CREAT | os.O_TRUNC, 0o600)
    try:
        os.write(fd, (json.dumps(secrets.to_dict(), ensure_ascii=False, indent=2) + "\n").encode("utf-8"))
    finally:
        os.close(fd)
    os.chmod(tmp, 0o600)
    tmp.replace(path)
    os.chmod(path, 0o600)


def _mask_account(account: str) -> str:
    acc = account.strip()
    if not acc:
        return ""
    if len(acc) <= 4:
        return acc[0] + "***"
    return acc[:3] + "****" + acc[-2:]


def _mask_secret_key(val: str) -> str:
    s = val.strip()
    if not s:
        return ""
    if len(s) >= 10:
        return s[:4] + "****" + s[-4:]
    return "****"


def mask_secrets_for_ui(secrets: SecretsStore) -> dict[str, Any]:
    token = secrets.collector_api_token
    masked_token = _mask_secret_key(token)
    creds_out: dict[str, dict[str, Any]] = {}
    for ref, pair in secrets.credentials.items():
        acc = pair.get("account", "")
        pwd = pair.get("password", "")
        creds_out[ref] = {
            "account_masked": _mask_account(acc),
            "has_account": bool(acc),
            "has_password": bool(pwd),
        }
    api_keys_out: dict[str, dict[str, Any]] = {}
    for item in API_INTEL_CATALOG:
        k = item["key"]
        pair = secrets.api_keys.get(k) or {}
        ak = pair.get("api_key") or os.getenv(item["env_key"], "").strip()
        sec = pair.get("api_secret") or (os.getenv(item["env_secret"], "").strip() if item["env_secret"] else "")
        source = "local" if pair.get("api_key") else ("env" if ak else "")
        api_keys_out[k] = {
            "has_key": bool(ak),
            "key_masked": _mask_secret_key(ak),
            "has_secret": bool(sec),
            "secret_masked": _mask_secret_key(sec),
            "source": source,
        }
    return {
        "has_token": bool(token),
        "token_masked": masked_token,
        "credentials": creds_out,
        "api_keys": api_keys_out,
    }
