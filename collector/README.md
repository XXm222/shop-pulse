# ShopPulse 本地多店与客服聊天采集器

独立运行在本地电脑（macOS / Windows）上的多平台电商采集器，配合 [BitBrowser（比特浏览器）](https://www.bitbrowser.cn/) 本地接口完成：

- **5 平台每日经营日报采集**：拼多多、天猫、淘宝、抖店、京东（基于 Playwright CDP 网络 JSON 优先抓取，同平台自动串行错峰与风控熔断）。
- **3 平台客服聊天采集**：拼多多商家后台、千牛（天猫/淘宝）、抖店飞鸽（幂等分片上传，入库后服务端自动执行规则质检）。
- **单「启用」开关联动**：在本地 Ant Design 控制台启用某家店铺后，自动定时采集该店经营日报与关联客服聊天；手动点「采全店」或单店「补采」也会连带采客服聊天。
- **本机凭据安全隔离**：账号密码与 `COLLECTOR_API_TOKEN` 仅以 `0600` 权限保存在本机 `collector/secrets.local.json`，绝不上传服务器；登录失效时仅尝试一次标准账密登录，遇到滑块、验证码、短信或扫码验证立即停下提示人工处理，不包含任何反爬破解或验证码绕过逻辑。

## 快速开始

```bash
# 1. 安装依赖（建议使用 Python 3.11+ 与 Node 20+）
pip install -r collector/requirements.txt
npm --prefix collector install

# 2. 启动本地控制台（默认暂停定时，方便先配置服务器与店铺）
python -m collector daemon --port 8006 --paused --open
```

打开 `http://127.0.0.1:8006/`，在「同步与定时」填入远端 ShopPulse 服务器地址与 `COLLECTOR_API_TOKEN`，再在「店铺与浏览器」绑定 BitBrowser 窗口编号并启用即可。

## 命令行用法

```bash
# 交互式配置
python -m collector configure

# 手动跑一轮已启用店铺的日报 + 关联客服聊天
python -m collector run-once

# 仅跑指定店铺昨日客服聊天
python -m collector run-once --chats --shop pdd:demo_shop_1 --day 2026-12-20

# 重发离线发件箱积压数据
python -m collector flush-outbox
```

## 关于拼多多可选本地视觉 OCR（仅 macOS）

拼多多部分页面以自定义视觉渲染呈现数字，适配器内置了可选的 `collector/shops/adapters/pdd/vision.swift`（调用 macOS 系统原生 Apple Vision 读取渲染像素，不涉及 `.woff`/`.ttf` 字体文件破解）。在非 macOS 环境或未启用 `PDD_VISION` 时，该能力自动跳过，核心交易数据仍由被动 CDP 网络 JSON 采集。
