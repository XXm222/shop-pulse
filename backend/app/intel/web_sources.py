"""Collect and ground public-web evidence for the supported product categories."""

import json
import logging
from concurrent.futures import ThreadPoolExecutor, as_completed
from dataclasses import dataclass
from datetime import datetime
from hashlib import sha256
from ipaddress import ip_address
from pathlib import Path
from typing import Literal
from urllib.parse import parse_qsl, urlencode, urlsplit, urlunsplit

import httpx
from pydantic import BaseModel, Field, SkipValidation, ValidationError

from .cloud import (
    DEEPSEEK_KEY,
    DEEPSEEK_URL,
    VOLC_SEARCH_KEY,
    VOLC_SEARCH_URL,
    ProviderError,
    call,
    check_providers,
    deepseek_json,
    search_json,
)
from .config import TIMEZONE
from .providers import OneboundAdapter, QuotaExceededError, TikHubAdapter

log = logging.getLogger(__name__)
VOLC = "火山豆包搜索"
DEEPSEEK = "DeepSeek 搜索"
VOLC_COUNT = 8
DEEPSEEK_COUNT = 6
SEARCH_WORKERS = 4
MAX_EXCERPTS_PER_PAGE = 3
EvidenceKind = Literal["feedback", "competitor", "industry"]
SourceType = Literal["用户一手体验", "厂商或商家标称", "行业原始发布", "二手转述"]
SOURCE_FOR_KIND = {
    "feedback": "用户一手体验",
    "competitor": "厂商或商家标称",
    "industry": "行业原始发布",
}
VALUE_FOR_KIND = {
    "feedback": "具体使用体验",
    "competitor": "可核对的产品信息",
    "industry": "具体行业动态",
}


@dataclass(frozen=True)
class SearchQuery:
    topic: EvidenceKind
    primary: str
    supplement: str
    sites: tuple[str, ...] = ()
    platform_name: str = ""


SHOP_REVIEW_SITES = {
    "京东": ("club.jd.com", "item.jd.com", "item.m.jd.com"),
    "淘宝/天猫": ("pingjia.taobao.com", "item.taobao.com", "detail.tmall.com"),
    "拼多多": ("mobile.yangkeduo.com", "mobile.pinduoduo.com"),
}
QUERIES = (
    *(
        SearchQuery("feedback", primary, supplement, sites, platform)
        for platform, sites in SHOP_REVIEW_SITES.items()
        for primary, supplement in (
            ("折叠浴桶 买家差评", "折叠泡澡桶 差评 收纳 支架"),
            ("折叠浴桶 买家评价 追评", "折叠泡澡桶 用户评价 问答"),
        )
    ),
    SearchQuery(
        "feedback",
        "折叠浴桶 使用体验 收纳",
        "折叠泡澡桶 实际使用 吐槽",
        ("xiaohongshu.com",),
        "小红书",
    ),
    SearchQuery(
        "feedback",
        "折叠浴桶 使用体验 晒单",
        "折叠泡澡桶 真实使用 收纳",
        ("post.smzdm.com", "post.m.smzdm.com"),
        "什么值得买",
    ),
    SearchQuery(
        "competitor",
        "折叠浴桶 规格 折叠尺寸 支架 产品",
        "folding bathtub compact bath alternatives frame product specifications",
    ),
    SearchQuery(
        "industry",
        "折叠浴桶 新品 行业 品类动态",
        "foldable bathtub new products market trend",
    ),
)
PET_QUERIES = (
    SearchQuery(
        "feedback",
        "猫窝 猫帐篷窝 宠物垫 使用体验 塌陷 清洗",
        "半封闭猫窝 买家晒单 追评 可拆洗 支撑 入口",
        ("post.smzdm.com", "post.m.smzdm.com"),
        "什么值得买",
    ),
    SearchQuery(
        "feedback",
        "半封闭猫窝 买家评价 宠物窝 清洁 入口",
        "猫帐篷窝 使用体验 毛发 清洗 猫不进去",
        ("xiaohongshu.com",),
        "小红书",
    ),
    SearchQuery(
        "feedback",
        "covered cat cave bed pet tent customer reviews opening removable pillow",
        "cat cave tent covered cat bed customer review collapses washing cushion keeps its shape",
        ("chewy.com",),
        "Chewy",
    ),
    SearchQuery(
        "feedback",
        "cat cave bed washable cushion user review pet tent cat reddit",
        "cat bed cave indoor cat user first hand review cleaning opening size cats using bed",
        ("reddit.com",),
        "Reddit",
    ),
    SearchQuery(
        "feedback",
        "covered cat cave pet bed 1 star product review washable mat entry",
        "customer reviews enclosed cat bed cave my cat cleaning cushion too small",
        ("amazon.com", "petco.com"),
        "Amazon / Petco",
    ),
    SearchQuery(
        "competitor",
        "covered cat cave tent bed outdoor portable washable removable cushion dimensions",
        "cat cave hideaway tent pet bed removable interior pad dimensions cover care manufacturer specs",
        ("chewy.com", "petco.com", "petsmart.com"),
    ),
    SearchQuery(
        "competitor",
        "半封闭猫窝 帐篷窝 宠物床窝垫 商品尺寸 面料 洗涤 结构",
        "猫窝 帐篷窝 可拆垫 商品规格 支撑 入口尺寸",
    ),
    SearchQuery(
        "industry",
        "猫窝 宠物休息用品 宠物垫 家居 新品 发布",
        "new indoor cat bed cave pet bedding manufacturer new product release",
    ),
)


class EvidenceExcerpt(BaseModel):
    id: str
    kind: EvidenceKind
    source_type: SourceType
    product_relation: Literal["目标品类", "同场景替代品", "无关或不明"]
    design_value: Literal[
        "具体使用体验", "可核对的产品信息", "具体行业动态", "无实质信息"
    ]
    quote: str = Field(min_length=8, max_length=360)
    feedback_type: (
        Literal["差评", "商品评价", "追评", "商品问答", "社区体验"] | None
    ) = None


class PageReview(BaseModel):
    id: str
    role: Literal[
        "商品与评价页",
        "用户原创体验",
        "厂商原始资料",
        "行业原始发布",
        "导购或内容汇编",
        "转载",
        "来源不明",
    ]


class EvidenceReview(BaseModel):
    # Keep the model's output schema and validate each excerpt independently.
    pages: list[PageReview]
    records: list[SkipValidation[EvidenceExcerpt]]
    conflicts: list[EvidenceKind]


PAGE_ROLES = {
    "feedback": {"商品与评价页", "用户原创体验"},
    "competitor": {"商品与评价页", "厂商原始资料"},
    "industry": {"行业原始发布", "厂商原始资料"},
}


def editorial_page(url, title, kind=None):
    address = urlsplit(url)
    host = address.hostname or ""
    title = (title or "").casefold()
    if any(
        marker in title
        for marker in (
            "选购指南",
            "购买指南",
            "口碑汇总",
            "差评汇总",
            "好评帖",
            "好物推荐",
            "buying guide",
            "buyer's guide",
            "buyer’s guide",
            "affiliate picks",
        )
    ):
        return True
    if host in {"mgoods.taobao.com", "goods.taobao.com", "shuma.taobao.com"}:
        return True
    if host == "dir.jd.com" and address.path.startswith(("/guide/", "/wiki/")):
        return True
    if host.removeprefix("www.") == "aliexpress.com" and address.path.startswith(
        "/s/wiki-ssr/article/"
    ):
        return True
    if host.endswith(".woot.com") and "amazon ratings and reviews" in title:
        return True
    if kind == "industry" and host in {"post.smzdm.com", "post.m.smzdm.com"}:
        return True
    return (
        kind == "feedback"
        and host.endswith(".sohu.com")
        and address.path.startswith("/a/")
    )


def public_url(value):
    if (
        not isinstance(value, str)
        or len(value) > 4096
        or any(char.isspace() or ord(char) < 32 or char == "\\" for char in value)
    ):
        return None
    try:
        url = urlsplit(value)
        host = (url.hostname or "").rstrip(".")
        default_port = {"http": 80, "https": 443}.get(url.scheme)
        if (
            not default_port
            or url.username is not None
            or url.port not in (None, default_port)
        ):
            return None
        if not host or host.endswith(
            (".localhost", ".local", ".internal", ".home.arpa")
        ):
            return None
        try:
            if not ip_address(host).is_global:
                return None
        except ValueError:
            if "." not in host or not host.rsplit(".", 1)[-1].isalpha():
                return None
        query = [
            (key, val)
            for key, val in parse_qsl(url.query, keep_blank_values=True)
            if not key.lower().startswith("utm_")
            and key.lower() not in {"fbclid", "gclid"}
        ]
        authority = f"[{host}]" if ":" in host else host
        return urlunsplit(
            (url.scheme, authority, url.path or "/", urlencode(query), "")
        )
    except ValueError:
        return None


def clean(value, limit):
    return " ".join(value.split())[:limit] if isinstance(value, str) else ""


def web_record_id(url, text):
    # The archive uses the same key for historical URL-only IDs.
    return "web-" + sha256(f"{url}\x1f{text}".encode()).hexdigest()[:24]


def search(service, key, query: SearchQuery, *, ledger_root: Path | None = None):
    if service == VOLC:
        filters: dict[str, bool | str] = {"NeedContent": True, "NeedUrl": True}
        if query.sites:
            filters["Sites"] = "|".join(query.sites)
        result = search_json(
            VOLC_SEARCH_URL,
            key,
            {
                "Query": query.primary,
                "SearchType": "web",
                "Count": VOLC_COUNT,
                "Filter": filters,
            },
            service,
            ledger_root=ledger_root,
        )
        metadata = result.get("ResponseMetadata") or {}
        if not isinstance(metadata, dict) or metadata.get("Error"):
            raise ProviderError("火山豆包搜索返回错误，请检查搜索权限和额度。")
        body = result.get("Result")
        rows = body.get("WebResults", []) if isinstance(body, dict) else None
        limit = VOLC_COUNT
    else:
        terms = query.supplement
        if query.sites:
            terms += " " + " OR ".join(f"site:{site}" for site in query.sites)
        result = search_json(
            DEEPSEEK_URL + "/v1/tools/search",
            key,
            {"query": terms, "count": DEEPSEEK_COUNT, "need_content": True},
            service,
            ledger_root=ledger_root,
        )
        rows = result.get("results")
        limit = DEEPSEEK_COUNT
    if not isinstance(rows, list):
        raise ProviderError(f"{service}未返回有效搜索结果。")
    return rows[:limit]


def archive_candidates(archive, rows, service, query: SearchQuery, captured):
    new_urls = []
    for row in rows:
        if not isinstance(row, dict):
            continue
        url = public_url(row.get("Url") if service == VOLC else row.get("url"))
        if not url:
            continue
        host = urlsplit(url).hostname or ""
        if query.sites and not any(
            host == site or host.endswith("." + site) for site in query.sites
        ):
            continue
        title = clean(row.get("Title") if service == VOLC else row.get("title"), 220)
        if editorial_page(url, title, query.topic):
            continue
        content = clean(
            row.get("Content") if service == VOLC else row.get("content"), 4500
        )
        entry = archive.setdefault(
            url,
            {
                "id": "web-" + sha256(url.encode()).hexdigest()[:24],
                "url": url,
                "title": title,
                "source": host,
                "platform": host,
                "platform_name": "",
                "observed": captured.date().isoformat(),
                "collected_at": captured.isoformat(),
                "published_at": clean(
                    row.get("PublishTime") if service == VOLC else row.get("date"), 45
                ),
                "search_providers": [],
                "topics": [],
                "bodies": [],
            },
        )
        if content and content not in entry["bodies"] and len(entry["bodies"]) < 2:
            entry["bodies"].append(content)
        if query.platform_name:
            entry["platform_name"] = query.platform_name
        entry["search_providers"] = list(
            dict.fromkeys([*entry["search_providers"], service])
        )
        entry["topics"] = list(dict.fromkeys([*entry["topics"], query.topic]))
        new_urls.append(url)
    return list(dict.fromkeys(new_urls))


def assess(archive, product, *, template, ledger_root: Path | None = None):
    candidates = [r for r in archive.values() if r["bodies"]]
    excerpts = {}
    conflicts = set()
    batch_size = 8
    for start in range(0, len(candidates), batch_size):
        batch = candidates[start : start + batch_size]
        notes = deepseek_json(
            template.replace("【目标品类】", product, 1),
            json.dumps(
                [
                    {
                        **{k: r[k] for k in ("id", "title", "url", "topics")},
                        "content": "\n\n".join(r["bodies"]),
                    }
                    for r in batch
                ],
                ensure_ascii=False,
            ),
            EvidenceReview,
            max_tokens=5000,
            ledger_root=ledger_root,
        )
        by_id = {r["id"]: r for r in batch}
        roles = {}
        for page in notes.pages:
            roles.setdefault(page.id, set()).add(page.role)
        for raw_note in notes.records:
            try:
                note = EvidenceExcerpt.model_validate(raw_note)
            except ValidationError:
                continue
            record = by_id.get(note.id)
            quote = clean(note.quote, 360)
            if (
                not record
                or len(quote) < 8
                or not any(quote in body for body in record["bodies"])
            ):
                continue
            page_roles = roles.get(note.id, set())
            if len(page_roles) != 1 or editorial_page(
                record["url"], record["title"], note.kind
            ):
                continue
            role = next(iter(page_roles))
            if role not in PAGE_ROLES[note.kind] and not (
                role == "转载" and note.source_type == "二手转述"
            ):
                continue
            record["page_role"] = role
            if (
                note.product_relation == "无关或不明"
                or note.design_value != VALUE_FOR_KIND[note.kind]
            ):
                continue
            if note.source_type not in (SOURCE_FOR_KIND[note.kind], "二手转述"):
                continue
            if (
                note.kind == "feedback"
                and note.source_type == SOURCE_FOR_KIND["feedback"]
                and "feedback" not in record["topics"]
            ):
                continue
            page = excerpts.setdefault(note.id, {})
            if quote in page:
                if (
                    page[quote].source_type == "二手转述"
                    and note.source_type == SOURCE_FOR_KIND[note.kind]
                ):
                    page[quote] = note.model_copy(update={"quote": quote})
            elif len(page) < MAX_EXCERPTS_PER_PAGE:
                page[quote] = note.model_copy(update={"quote": quote})
        conflicts.update(notes.conflicts)
    return excerpts, conflicts


class WebSearchSource:
    def collect(
        self,
        *,
        warnings,
        targeted_queries,
        product_scope,
        template,
        ledger_root: Path | None = None,
        max_workers: int = SEARCH_WORKERS,
    ):
        product = product_scope
        queries = list(targeted_queries)
        providers = check_providers()
        deepseek_key = DEEPSEEK_KEY if providers["deepseek"] else None
        if not deepseek_key:
            raise ProviderError("DeepSeek 未配置，当前批次无法校验网页证据。")
        captured = datetime.now(TIMEZONE)
        today_str = captured.date().isoformat()
        archive = {}
        errors = []
        successful = 0

        def fetch_query(service, key, query):
            try:
                rows = search(service, key, query, ledger_root=ledger_root)
                return query, rows, None
            except (ProviderError, QuotaExceededError, httpx.HTTPError) as exc:
                return query, None, exc

        def record_query_result(service, query, rows, exc):
            nonlocal successful
            if exc is not None:
                errors.append(exc)
                if warnings is not None:
                    warnings.append(
                        f"{service} · {query.platform_name or query.primary}"
                    )
                log.warning(
                    "%s 的 %s 查询失败 (%s)",
                    service,
                    "/".join(query.sites) or query.topic,
                    getattr(exc, "status_code", None) or type(exc).__name__,
                )
                return []
            successful += 1
            return archive_candidates(archive, rows, service, query, captured)

        def gather_parallel(service, key, batch_queries):
            results: dict[SearchQuery, list[str]] = {}
            if not batch_queries:
                return results
            workers = max(1, min(max_workers, len(batch_queries)))
            if workers == 1:
                for q in batch_queries:
                    _, rows, exc = fetch_query(service, key, q)
                    results[q] = record_query_result(service, q, rows, exc)
                return results
            ordered_raw: dict[SearchQuery, tuple[list | None, Exception | None]] = {}
            with ThreadPoolExecutor(max_workers=workers) as pool:
                fut_map = {
                    pool.submit(fetch_query, service, key, q): q for q in batch_queries
                }
                for fut in as_completed(fut_map):
                    q, rows, exc = fut.result()
                    ordered_raw[q] = (rows, exc)
            # Merge in original query order for deterministic archive dedup
            for q in batch_queries:
                rows, exc = ordered_raw[q]
                results[q] = record_query_result(service, q, rows, exc)
            return results

        volc_key = VOLC_SEARCH_KEY if providers["volc"] else None
        primary_urls = (
            gather_parallel(VOLC, volc_key, queries) if volc_key else {}
        )

        # Optional pluggable e-commerce API enrichment (activates only when API keys are set)
        if ledger_root is not None:
            tikhub = TikHubAdapter(ledger_root, today_str)
            if tikhub.available:
                fb_q = next((q for q in queries if q.topic == "feedback"), None)
                if fb_q:
                    try:
                        xhs_rows = tikhub.search_xiaohongshu_notes(fb_q.primary, limit=6)
                        if xhs_rows:
                            successful += 1
                            archive_candidates(archive, xhs_rows, "TikHub 小红书", fb_q, captured)
                    except (QuotaExceededError, httpx.HTTPError, ValueError) as exc:
                        if warnings is not None:
                            warnings.append(f"TikHub · {type(exc).__name__}")
            onebound = OneboundAdapter(ledger_root, today_str)
            if onebound.available:
                comp_q = next((q for q in queries if q.topic == "competitor"), None)
                if comp_q:
                    for plat in ("taobao", "jd"):
                        try:
                            ob_rows = onebound.search_items(plat, comp_q.primary, limit=6)
                            if ob_rows:
                                successful += 1
                                archive_candidates(archive, ob_rows, f"万邦 {plat}", comp_q, captured)
                        except (QuotaExceededError, httpx.HTTPError, ValueError) as exc:
                            if warnings is not None:
                                warnings.append(f"万邦({plat}) · {type(exc).__name__}")

        excerpts, conflicts = assess(
            archive, product, template=template, ledger_root=ledger_root
        )
        assessed_pages = {
            url: (tuple(item["topics"]), tuple(item["bodies"]))
            for url, item in archive.items()
            if item["bodies"]
        }
        need_supplement = []
        for query in queries:
            urls = primary_urls.get(query, [])
            covered = any(
                note.kind == query.topic
                and note.source_type == SOURCE_FOR_KIND[query.topic]
                for url in urls
                for note in excerpts.get(archive[url]["id"], {}).values()
            )
            if covered and len(urls) >= 2 and query.topic not in conflicts:
                continue
            need_supplement.append(query)

        extra_map = gather_parallel(DEEPSEEK, deepseek_key, need_supplement)
        fetched = set()
        for query in need_supplement:
            urls = primary_urls.get(query, [])
            extra_urls = extra_map.get(query, [])
            missing = next(
                (
                    url
                    for url in [*extra_urls, *urls]
                    if not archive[url]["bodies"] and url not in fetched
                ),
                None,
            )
            if missing:
                fetched.add(missing)
                try:
                    page = search_json(
                        DEEPSEEK_URL + "/v1/tools/fetch",
                        deepseek_key,
                        {"url": missing},
                        "DeepSeek 网页抓取",
                        ledger_root=ledger_root,
                    )
                    if body := clean(page.get("content"), 4500):
                        archive[missing]["bodies"].append(body)
                except (ProviderError, QuotaExceededError, httpx.HTTPError) as exc:
                    if warnings is not None:
                        warnings.append(f"网页正文 · {archive[missing]['source']}")
                    log.warning(
                        "DeepSeek 未取回 %s 的正文 (%s)",
                        archive[missing]["source"],
                        type(exc).__name__,
                    )
        changed = {
            url: item
            for url, item in archive.items()
            if assessed_pages.get(url) != (tuple(item["topics"]), tuple(item["bodies"]))
        }
        if changed:
            extra_excerpts, extra_conflicts = assess(
                changed, product, template=template, ledger_root=ledger_root
            )
            for item in changed.values():
                excerpts.pop(item["id"], None)
            excerpts.update(extra_excerpts)
            conflicts.update(extra_conflicts)
        if not successful and errors:
            raise errors[-1]
        return self._records(archive, excerpts, conflicts)

    @staticmethod
    def _records(archive, excerpts, conflicts):
        unique = {}
        for item in archive.values():
            page_notes = excerpts.get(item["id"], {})
            for note in page_notes.values():
                text = note.quote
                observed = note.source_type == SOURCE_FOR_KIND[note.kind]
                candidate = {
                    **{k: v for k, v in item.items() if k not in {"bodies", "topics"}},
                    "id": web_record_id(item["url"], text),
                    "kind": note.kind,
                    "text": text,
                    "provenance": "observed" if observed else "unverified",
                    "source_type": note.source_type,
                    "product_relation": note.product_relation,
                    "design_value": note.design_value,
                    "alternate_urls": [],
                    "search_conflicts": sorted(conflicts.intersection(item["topics"])),
                }
                if observed and note.kind == "feedback" and note.feedback_type:
                    candidate["feedback_type"] = note.feedback_type
                # Exact feedback can be syndicated; seller specs on different pages may be for different products.
                key = (
                    ("feedback", text)
                    if note.kind == "feedback"
                    else (item["url"], text)
                )
                prior = unique.get(key)
                if not prior:
                    unique[key] = candidate
                    continue
                primary, other = (
                    (candidate, prior)
                    if observed and prior["provenance"] != "observed"
                    else (prior, candidate)
                )
                primary["alternate_urls"] = [
                    url
                    for url in dict.fromkeys(
                        [
                            *primary["alternate_urls"],
                            other["url"],
                            *other["alternate_urls"],
                        ]
                    )
                    if url != primary["url"]
                ]
                primary["search_providers"] = list(
                    dict.fromkeys(
                        prior["search_providers"] + candidate["search_providers"]
                    )
                )
                primary["search_conflicts"] = sorted(
                    set(prior["search_conflicts"]) | set(candidate["search_conflicts"])
                )
                unique[key] = primary
        # A syndicated quote can supply an alternate URL for its primary source.
        # Without that primary source it does not enter the archive.
        return [
            record for record in unique.values() if record["provenance"] == "observed"
        ]
