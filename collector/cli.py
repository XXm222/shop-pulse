"""Command-line entrypoint for the standalone local collector."""

from __future__ import annotations

import argparse
import getpass
import json
import sys
import webbrowser

from .config import (
    DEFAULT_CONFIG_PATH,
    DEFAULT_SECRETS_PATH,
    ShopConfig,
    load_config,
    load_secrets,
    save_config,
    save_secrets,
)
from .scheduler import CollectorEngine
from .web_ui import create_console_server


def _cmd_configure() -> None:
    cfg = load_config(DEFAULT_CONFIG_PATH)
    secrets = load_secrets(DEFAULT_SECRETS_PATH)
    print("=== ShopPulse 本地采集器 · 交互式配置 ===")
    srv = input(f"服务器地址 [{cfg.server_url}]: ").strip()
    if srv:
        cfg.server_url = srv.rstrip("/")
    node = input(f"本机节点 ID [{cfg.node_id}]: ").strip()
    if node:
        cfg.node_id = node
    tok = getpass.getpass("COLLECTOR_API_TOKEN (留空保持不变): ").strip()
    if tok:
        secrets.collector_api_token = tok
    save_config(DEFAULT_CONFIG_PATH, cfg)
    save_secrets(DEFAULT_SECRETS_PATH, secrets)

    while True:
        print("\n当前已配置店铺：")
        for i, s in enumerate(cfg.shops, 1):
            has_pwd = bool(secrets.credentials.get(s.credential_ref, {}).get("password"))
            print(f"  {i}. [{s.platform}] {s.name} ({s.shop_key}) · Bit {s.bit_seq} · 账密:{'已绑定' if has_pwd else '未绑定'}")
        choice = input("\n输入 a 新增/修改店铺，q 保存退出: ").strip().lower()
        if choice != "a":
            break
        platform = input("平台 (pdd/tmall/douyin/jd/taobao): ").strip().lower()
        shop_key = input("店铺唯一键 (例如 tmall:shop02): ").strip()
        name = input("店铺名称: ").strip()
        shop_id = input("官方店号 (可留空): ").strip()
        team = input("运营组 [默认组]: ").strip() or "默认组"
        bit_seq = int(input("Bit 浏览器编号 (数字): ").strip())
        bit_name = input("Bit 环境名称 (可选): ").strip()
        acc = input("登录账号 (留空不修改): ").strip()
        pwd = getpass.getpass("登录密码 (留空不修改): ").strip()
        cred_ref = "".join(c if c.isalnum() or c in "_-" else "_" for c in shop_key)
        entry = ShopConfig(
            shop_key=shop_key,
            platform=platform,
            name=name,
            shop_id=shop_id,
            team=team,
            bit_seq=bit_seq,
            bit_name=bit_name,
            credential_ref=cred_ref,
        )
        cfg.shops = [entry if s.shop_key == shop_key else s for s in cfg.shops]
        if not any(s.shop_key == shop_key for s in cfg.shops):
            cfg.shops.append(entry)
        save_config(DEFAULT_CONFIG_PATH, cfg)
        if acc or pwd:
            cur = secrets.credentials.get(cred_ref, {"account": "", "password": ""})
            if acc:
                cur["account"] = acc
            if pwd:
                cur["password"] = pwd
            secrets.credentials[cred_ref] = cur
            save_secrets(DEFAULT_SECRETS_PATH, secrets)
        print("已保存。")


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(prog="collector", description="ShopPulse 多店与行业本地采集器")
    sub = parser.add_subparsers(dest="command", required=True)

    p_daemon = sub.add_parser("daemon", help="启动本地定时采集与本地网页控制台")
    p_daemon.add_argument("--port", type=int, default=8006)
    p_daemon.add_argument("--paused", action="store_true", help="启动控制台但暂停自动采集")
    p_daemon.add_argument("--open", action="store_true", help="自动打开浏览器控制台")

    p_run = sub.add_parser("run-once", help="手动执行一轮采集并上传")
    p_run.add_argument("--shops", action="store_true", help="仅采集店铺")
    p_run.add_argument("--industry", action="store_true", help="仅采集行业")
    p_run.add_argument("--chats", action="store_true", help="仅采集客服聊天记录")
    p_run.add_argument("--day", default=None, help="指定业务日 (YYYY-MM-DD，默认昨日，支持店铺历史补采与客服聊天)")
    p_run.add_argument("--shop", default=None, help="仅采集指定 shop_key")
    p_run.add_argument("--force", action="store_true", help="忽略当日已上传标记强制重跑/续传")
    p_run.add_argument("--reset-checkpoint", action="store_true", help="清空本地聊天检查点后从头重采")

    sub.add_parser("flush-outbox", help="重发发件箱积压数据")
    sub.add_parser("status", help="打印当前状态 JSON")
    sub.add_parser("configure", help="交互式配置服务器、店铺与本地账密")

    args = parser.parse_args(argv)

    if args.command == "configure":
        _cmd_configure()
        return 0

    engine = CollectorEngine()
    if args.command == "status":
        print(json.dumps(engine.status_snapshot(), ensure_ascii=False, indent=2))
        return 0

    if args.command == "flush-outbox":
        cfg, secrets = engine.current_config_and_secrets()
        res = engine.make_client(cfg, secrets).flush_outbox()
        print(json.dumps(res, ensure_ascii=False, indent=2))
        return 0

    if args.command == "run-once":
        if args.chats:
            res = engine.run_chats_once(
                day=args.day,
                shop_key=args.shop,
                force=args.force,
                reset_checkpoint=args.reset_checkpoint,
                manual=True,
            )
            print(json.dumps(res, ensure_ascii=False, indent=2))
            return 0 if res.get("ok") else 1
        run_shops = args.shops or (not args.shops and not args.industry) or bool(args.shop)
        run_industry = args.industry or (not args.shops and not args.industry)
        if args.shop or args.day:
            run_industry = False
        res = engine.run_once(
            run_shops=run_shops,
            run_industry=run_industry,
            shop_key=args.shop,
            day=args.day,
            force=args.force,
            manual=True,
        )
        print(json.dumps(res, ensure_ascii=False, indent=2))
        return 0 if res.get("ok") else 1

    if args.command == "daemon":
        # Persist starter config if first run
        if not DEFAULT_CONFIG_PATH.exists():
            save_config(DEFAULT_CONFIG_PATH, load_config(DEFAULT_CONFIG_PATH))
        engine.start(start_paused=args.paused)
        server = create_console_server(engine, host="127.0.0.1", port=args.port)
        url = f"http://127.0.0.1:{args.port}/"
        engine.log("info", f"本地采集器控制台已就绪：{url}")
        print(f"ShopPulse 本地采集器控制台  {url}", flush=True)
        if args.open:
            webbrowser.open(url)
        try:
            server.serve_forever()
        except KeyboardInterrupt:
            pass
        finally:
            engine.stop()
            server.shutdown()
            server.server_close()
        return 0

    return 1


if __name__ == "__main__":
    sys.exit(main())
