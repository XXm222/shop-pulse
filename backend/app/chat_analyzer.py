"""Generic e-commerce CS reply quality analyzer (rules + optional OpenAI-compatible AI)."""

from __future__ import annotations

import json
import os
import re
from dataclasses import dataclass
from typing import Any
from urllib.error import HTTPError, URLError
from urllib.request import Request, urlopen

from .chat_cleaner import clean_conversation, detect_quick_replies


@dataclass(frozen=True)
class QcRule:
    code: str
    severity: str  # P0 | P1 | P2
    tag: str
    patterns: tuple[str, ...]
    exemptions: tuple[str, ...]
    why: str
    recommended_reply: str
    rectification: str


RULES: tuple[QcRule, ...] = (
    QcRule(
        code="QR-002",
        severity="P0",
        tag="外部推诿/裸转",
        patterns=("找平台", "找官方", "找快递", "自己联系物流", "不归我管", "不归客服管", "您自己处理", "自己去联系"),
        exemptions=("我帮您", "为您", "核实", "反馈", "登记", "协助", "跟进"),
        why="客服直接把问题甩给平台、物流或买家自己，未先承接并给出明确跟进路径。",
        recommended_reply="理解您的着急，我先帮您核实当前进度并登记反馈，稍后有结果第一时间同步您处理方案。",
        rectification="统一首接负责话术：严禁裸转外部方，必须先安抚并说明核实与反馈时限。",
    ),
    QcRule(
        code="QR-003",
        severity="P0",
        tag="态度不当/不当引导",
        patterns=("爱要不要", "您看下其他家", "去别家", "别买了", "不买算了", "关我什么事", "态度就是这样"),
        exemptions=(),
        why="出现明显贬损、冷漠或将买家直接引向其他商家的表达，严重影响店铺口碑与转化。",
        recommended_reply="非常抱歉给您带来不好的体验，您的诉求我已记录，现在就帮您确认可行的解决办法。",
        rectification="纳入当周重点复盘一对一沟通，强化情绪安抚与禁止引导流失红线。",
    ),
    QcRule(
        code="QR-001",
        severity="P1",
        tag="裸拒/无效拒绝",
        patterns=("没有权限", "处理不了", "申请不了", "无法备注", "不支持", "我也不清楚", "这边管不了", "没办法"),
        exemptions=("会帮您", "为您", "核实", "反馈", "登记", "专员", "稍后", "方案", "替代"),
        why="客服表达无法处理，但没有说明原因、替代方案或转交跟进路径。",
        recommended_reply="抱歉目前这个操作需要专员进一步核对，我先为您登记原因并提交加急处理，确认后第一时间回复您。",
        rectification="补充常见受限场景（改址/补发/价保/售后）的升级转交与替代方案卡。",
    ),
    QcRule(
        code="QR-005",
        severity="P1",
        tag="情绪升级/投诉风险",
        patterns=("投诉", "差评", "12315", "工商", "骗人", "假货", "垃圾", "一直没解决", "等了好几天", "怎么还不处理"),
        exemptions=(),
        why="买家已出现明显不满、投诉或差评风险信号，需要优先介入闭环。",
        recommended_reply="非常理解您的心情，确实让您久等了。我已把您的问题标为加急并亲自跟进，预计【X小时内】给您明确回复。",
        rectification="配置投诉/差评预警词二次复核，确保每条升级单有专人闭环回访。",
    ),
)

CURT_REPLIES = {"好的", "好", "嗯", "嗯嗯", "哦", "噢", "行", "知道了", "收到", "亲"}
QUESTION_MARKERS = ("?", "？", "吗", "呢", "怎么", "什么时候", "多久", "多大", "尺寸", "发货", "退货", "退款", "补发", "便宜", "优惠")

SEVERITY_RANK = {"P0": 3, "P1": 2, "P2": 1, "ok": 0}


def _ai_env() -> tuple[str, str, str]:
    base_url = (os.getenv("CHAT_AI_API_URL") or os.getenv("QC_AI_BASE_URL") or "").strip().rstrip("/")
    api_key = (os.getenv("CHAT_AI_API_KEY") or os.getenv("QC_AI_API_KEY") or "").strip()
    model = (os.getenv("CHAT_AI_MODEL") or os.getenv("QC_AI_MODEL") or "").strip()
    return base_url, api_key, model


def ai_configured() -> bool:
    return all(_ai_env())


def _pick_higher_severity(a: str, b: str) -> str:
    return a if SEVERITY_RANK.get(a, 0) >= SEVERITY_RANK.get(b, 0) else b


def analyze_conversation_rules(conv: dict[str, Any], quick_replies: set[str] | None = None) -> dict[str, Any]:
    """Run deterministic generic CS quality rules on a cleaned conversation."""
    cleaned_msgs = conv.get("cleaned_messages") or []
    effective = [m for m in cleaned_msgs if not m.get("is_noise")]
    quick_set = quick_replies or set()

    for m in effective:
        if m["role"] in ("agent", "robot") and m["text"] in quick_set:
            m["is_quick_reply"] = True

    risk_level = "ok"
    tags: list[str] = []
    evidence_ids: list[str] = []
    whys: list[str] = []
    mistakes: list[str] = []
    rec_replies: list[str] = []
    rectifications: list[str] = []
    buyer_quote = ""
    agent_quote = ""

    def _add_issue(sev: str, tag: str, why: str, mistake: str, rec: str, rect: str, msg_id: str | None = None):
        nonlocal risk_level
        risk_level = _pick_higher_severity(risk_level, sev)
        if tag not in tags:
            tags.append(tag)
        if why and why not in whys:
            whys.append(why)
        if mistake and mistake not in mistakes:
            mistakes.append(mistake)
        if rec and rec not in rec_replies:
            rec_replies.append(rec)
        if rect and rect not in rectifications:
            rectifications.append(rect)
        if msg_id and msg_id not in evidence_ids:
            evidence_ids.append(msg_id)

    for idx, msg in enumerate(effective):
        text = msg["text"]
        role = msg["role"]
        mid = msg["msg_id"]

        # Check rules on agent messages
        if role == "agent":
            for rule in RULES:
                if rule.code == "QR-005":
                    continue
                if any(p in text for p in rule.patterns):
                    window = " ".join(m["text"] for m in effective[max(0, idx - 1) : min(len(effective), idx + 3)])
                    if rule.exemptions and any(ex in window for ex in rule.exemptions):
                        continue
                    _add_issue(rule.severity, rule.tag, rule.why, f"客服原话「{text[:60]}」", rule.recommended_reply, rule.rectification, mid)
                    if not agent_quote:
                        agent_quote = text[:160]
                    if not buyer_quote:
                        prev_b = next((m["text"] for m in reversed(effective[:idx]) if m["role"] == "buyer"), "")
                        buyer_quote = prev_b[:160]

            # Detect curt / perfunctory reply right after a real buyer question
            if text in CURT_REPLIES and idx > 0 and effective[idx - 1]["role"] == "buyer":
                prev_text = effective[idx - 1]["text"]
                has_followup = idx + 1 < len(effective) and effective[idx + 1]["role"] == "agent"
                if any(q in prev_text for q in QUESTION_MARKERS) and len(prev_text) >= 5 and not has_followup:
                    _add_issue(
                        "P2",
                        "敷衍/机械回复",
                        "买家提出具体问题后，客服仅用单字/短词敷衍收尾，未给出实质解答。",
                        f"面对提问「{prev_text[:40]}」仅回复「{text}」",
                        "先复述客户关注点并直接给出明确结论；若需查询请告知大概回复时间。",
                        "复盘简短回复习惯，要求提问类消息禁止以单字「好的/嗯/哦」直接结束。",
                        mid,
                    )
                    if not buyer_quote:
                        buyer_quote = prev_text[:160]
                    if not agent_quote:
                        agent_quote = text[:160]

        # Check escalation risk on buyer messages
        if role == "buyer":
            esc_rule = next(r for r in RULES if r.code == "QR-005")
            if any(p in text for p in esc_rule.patterns):
                _add_issue(esc_rule.severity, esc_rule.tag, esc_rule.why, "买家出现投诉/差评/久等未解决信号", esc_rule.recommended_reply, esc_rule.rectification, mid)
                if not buyer_quote:
                    buyer_quote = text[:160]

    # Check tail unanswered buyer question
    if conv.get("tail_unanswered") and effective:
        last_b = effective[-1]
        if len(last_b["text"]) >= 5 and any(q in last_b["text"] for q in QUESTION_MARKERS):
            _add_issue(
                "P2",
                "疑似漏回/未收口",
                "会话末尾以买家提问结束，当前记录内未见客服继续跟进答复。",
                f"买家最后提问「{last_b['text'][:50]}」未见后续回复",
                "亲，刚才看到您咨询的问题这边马上帮您核实，确认后立刻回复您哦。",
                "检查班次交接与未回会话提醒，确保提问类消息闭环收口。",
                last_b["msg_id"],
            )
            if not buyer_quote:
                buyer_quote = last_b["text"][:160]

    summary = " / ".join(tags) if tags else "未命中明显规则风险"
    return {
        "conversation_pk": conv["id"],
        "risk_level": risk_level,
        "issue_tags": tags,
        "summary": summary,
        "why_problem": "；".join(whys) if whys else "",
        "agent_mistakes": "；".join(mistakes) if mistakes else "",
        "recommended_reply": rec_replies[0] if rec_replies else "",
        "rectification_action": rectifications[0] if rectifications else "",
        "buyer_quote": buyer_quote,
        "agent_quote": agent_quote,
        "evidence_msg_ids": evidence_ids,
        "engine": "rules",
    }


def batch_clean_and_analyze(conversations: list[dict[str, Any]]) -> list[dict[str, Any]]:
    cleaned = [clean_conversation(c) for c in conversations]
    quick_replies = detect_quick_replies(cleaned)
    return [analyze_conversation_rules(c, quick_replies) for c in cleaned]


def analyze_conversation_ai(conv: dict[str, Any]) -> dict[str, Any]:
    """Call OpenAI-compatible LLM to diagnose subtle '乱回复 / 答非所问' and build a coaching card."""
    base_url, api_key, model = _ai_env()
    if not (base_url and api_key and model):
        raise RuntimeError("未配置大模型接口（CHAT_AI_API_URL / CHAT_AI_API_KEY / CHAT_AI_MODEL），当前仅支持规则分析")

    cleaned = clean_conversation(conv)
    lines = []
    for m in cleaned["cleaned_messages"]:
        if m["is_noise"]:
            continue
        role_zh = {"buyer": "买家", "agent": "客服", "robot": "机器人"}.get(m["role"], "未知")
        lines.append(f"[{m['msg_id']}] {role_zh}({m['sender'] or role_zh}): {m['text'][:300]}")
    transcript = "\n".join(lines[-60:]) or "(无有效文本消息)"

    prompt = (
        "你是电商客服质检专家。请阅读以下客服会话，重点检查客服是否存在"
        "「乱回复、答非所问、裸拒推诿、敷衍机械、承诺不当、未接住情绪」等问题。\n"
        "请只返回严格 JSON 对象（不要 Markdown），字段如下：\n"
        '{"risk_level":"P0|P1|P2|ok","issue_tags":["..."],"summary":"一句话定性",'
        '"why_problem":"为什么是问题","agent_mistakes":"客服具体错在哪",'
        '"recommended_reply":"建议的标准回复话术","rectification_action":"团队/个人整改建议",'
        '"buyer_quote":"关键买家原话","agent_quote":"关键客服原话","evidence_msg_ids":["msg_id"]}\n\n'
        f"店铺：{conv.get('shop_name')} ({conv.get('platform')})\n会话记录：\n{transcript}"
    )

    body = json.dumps(
        {
            "model": model,
            "temperature": 0.1,
            "messages": [
                {"role": "system", "content": "输出严格 JSON，不要解释文字或 Markdown 代码块。"},
                {"role": "user", "content": prompt},
            ],
        },
        ensure_ascii=False,
    ).encode("utf-8")

    endpoint = base_url if base_url.endswith("/chat/completions") else f"{base_url}/chat/completions"
    req = Request(
        endpoint,
        data=body,
        headers={
            "Content-Type": "application/json",
            "Authorization": f"Bearer {api_key}",
        },
        method="POST",
    )
    try:
        with urlopen(req, timeout=45) as resp:
            raw = json.loads(resp.read().decode("utf-8"))
    except (HTTPError, URLError, ValueError) as exc:
        raise RuntimeError(f"大模型调用失败：{exc}") from exc

    content = str(raw["choices"][0]["message"]["content"] or "").strip()
    if content.startswith("```"):
        content = re.sub(r"^```(?:json)?\s*|\s*```$", "", content, flags=re.IGNORECASE).strip()
    parsed = json.loads(content)
    sev = str(parsed.get("risk_level") or "ok").strip()
    if sev not in SEVERITY_RANK:
        sev = "ok"
    return {
        "conversation_pk": conv["id"],
        "risk_level": sev,
        "issue_tags": [str(x) for x in (parsed.get("issue_tags") or []) if str(x).strip()][:8],
        "summary": str(parsed.get("summary") or "")[:200],
        "why_problem": str(parsed.get("why_problem") or "")[:800],
        "agent_mistakes": str(parsed.get("agent_mistakes") or "")[:800],
        "recommended_reply": str(parsed.get("recommended_reply") or "")[:800],
        "rectification_action": str(parsed.get("rectification_action") or "")[:800],
        "buyer_quote": str(parsed.get("buyer_quote") or "")[:300],
        "agent_quote": str(parsed.get("agent_quote") or "")[:300],
        "evidence_msg_ids": [str(x) for x in (parsed.get("evidence_msg_ids") or []) if str(x).strip()][:20],
        "engine": "ai",
    }
