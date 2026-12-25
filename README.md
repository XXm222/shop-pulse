<p align="center">
  <a href="https://github.com/XXm222/shop-pulse"><img src="docs/assets/shop-pulse-banner.svg" width="100%" alt="ShopPulse · 多平台电商经营监控与客服质检 · 拼多多 / 淘宝 / 天猫 / 抖店 / 京东多店日报自动采集与客服质检"></a>
</p>

<p align="center">
  <a href="LICENSE"><img alt="MIT License" src="https://img.shields.io/badge/License-MIT-00777a?style=flat-square"></a>
  <a href="Dockerfile"><img alt="Docker Ready" src="https://img.shields.io/badge/Docker-Compose%20Ready-2496ED?style=flat-square&logo=docker&logoColor=white"></a>
  <img alt="Python 3.11+" src="https://img.shields.io/badge/Python-3.11%2B-3776AB?style=flat-square&logo=python&logoColor=white">
  <img alt="React 19 + Ant Design" src="https://img.shields.io/badge/React%2019-Ant%20Design%206-1677FF?style=flat-square&logo=react&logoColor=white">
  <img alt="MCP Streamable HTTP" src="https://img.shields.io/badge/MCP-5%20Read--Only%20Tools-00777a?style=flat-square">
  <img alt="SQLite Zero-DB" src="https://img.shields.io/badge/Storage-Pure%20SQLite-003B57?style=flat-square&logo=sqlite&logoColor=white">
</p>

<p align="center">
  <a href="#效果预览">效果预览</a> · <a href="#版本对比">版本对比</a> · <a href="#平台与采集覆盖">平台适配</a> · <a href="#5-分钟快速上手">快速上手</a> · <a href="#集成与开发">MCP 接入</a> · <a href="#请作者喝杯咖啡">请喝咖啡</a> · <a href="#开源许可与合作咨询">定制与联系</a>
</p>

**ShopPulse** 是一套面向多平台电商团队的自托管**多店经营监控 + 客服聊天质检 + 行业竞品监控（支持 PC BitBrowser 与 Android 真机 ADB 四平台采集）**系统，已适配 **拼多多、淘宝 / 天猫、抖店 / 抖音商城、京东**。店铺监控与行业离线演示仅依赖 **SQLite**，一条 Docker 命令即可在云主机或本机启动体验；连接可选 PostgreSQL（`INDUSTRY_DSN`）即可解锁持久化行业竞品库、跨品类搜索排名与真机中差评追踪，**所有平台账号密码 100% 留在本机，不上传服务器**。

<p align="center"><sub>开源标准版遵循 <a href="LICENSE">MIT License</a> · 内置 50 店虚拟演示数据与 5 平台行业演示 · 支持多店经营、客服质检、行业监控与真机 ADB 采集</sub></p>

## 效果预览

<img src="docs/assets/dashboard-preview.webp" width="100%" alt="ShopPulse 多店经营监控总览看板演示：成交归因、公司损益、客服回复质检、平台趋势、店铺健康象限、推广效率、退款分析与异常跟进">
<p align="center"><sub>多店经营监控总览（内置 50 家虚拟店铺演示数据 · 开箱即用，支持一键切换实采快照）</sub></p>

<img src="docs/assets/collector-preview.webp" width="100%" alt="ShopPulse 本地多店采集器控制台：Ant Design 界面、BitBrowser 窗口绑定、单启用开关联动店铺日报与客服聊天采集">
<p align="center"><sub>本地采集器控制台（运行于运营电脑 <code>127.0.0.1:8006</code> · 绑定 BitBrowser 窗口，单「启用」开关自动联动日报与关联客服聊天）</sub></p>

## 为什么做 ShopPulse

多店铺电商团队每天都要在拼多多、千牛、抖店、京麦之间来回切后台抄数、翻差评、抽查客服聊天，市面上的 SaaS 要么按店高价收费，要么要把商家子账号交到第三方云端。**ShopPulse 把「本地采集」和「云端看板」彻底拆开：**

- **经营问题一眼定位**：全店成交 / 净额 / 推广消耗 / ROI / 退款率 / 差评汇总，自动拆解「访客 × 转化 × 客单」三因子归因、店铺健康四象限、零净成交推广预警与跨平台同款矩阵。
- **客服聊天自动质检**：采集拼多多、千牛、抖店飞鸽昨日客服会话，自动清洗系统卡片与机器人噪声，入库即触发 P0 / P1 / P2 规则质检，支持主管复核整改与可选大模型（OpenAI 兼容接口）深度精析。
- **本机安全隔离 + 防风控**：账密与同步 Token 以 `0600` 权限仅存本机；跨平台并发、同平台串行随机错峰 + 429 熔断保护；登录失效仅尝试标准账密重登，**遇到滑块 / 验证码 / 短信 / 扫码立即停下待人工处理**，绝不绕过人机校验。
- **行业与竞品监控（已开源）**：支持五平台行业总览（内置离线演示）、搜索排名（综合 + 销量双排序）、竞品库与中差评痛点沉淀；内置 **API 情报检索与配额治理**（火山豆包联网搜索 + DeepSeek 结构化精析 + 可选 TikHub / OneBound 通道）以及 **Android 真机 ADB 四平台错峰采集**（拼多多 / 抖音商城 / 淘宝天猫 / 京东，二次贝塞尔弧线拟人滑动、随机防风控冷却、纯中差评过滤与 WebP 主图自动裁剪）。
- **原生 AI / MCP 通道**：内置 Streamable HTTP 只读 MCP 服务，可接入 Cursor、Dify、Claude 等外部 AI Agent 直接问经营日报、查异常店铺和明细。

## 版本对比

本仓库提供完整的 **MIT 开源标准版** 源码与 Docker 部署配置，可直接免费用于个人或企业自建。如需企业 ERP 对接、生产/研发看板或专属平台定制适配，也提供商业定制与私有部署服务。

| 能力维度 | 开源标准版（本仓库 · MIT） | 企业定制 / 私有扩展服务 |
| --- | --- | --- |
| **多店经营监控** | 经营总览（含历史日期切换）、口碑、店铺、商品、推广、退款、异常闭环、50 店演示 | 支持对接聚水潭 / ERP 真实货品成本、毛利核算与自定义经营口径 |
| **本地多店采集器** | 拼多多 / 天猫 / 淘宝 / 抖店 / 京东日报采集 + BitBrowser 多窗调度 | 支持新增快手、小红书、微信小店、亚马逊等平台或专属类目适配 |
| **客服聊天与质检** | 拼多多 / 千牛 / 抖店会话采集、规则初筛、复核闭环、可选 AI 精析 | 定制企业话术质检规则库、批量 AI 质检编排、飞书 / 企微实时告警 |
| **行业与竞品监控** | **已内置**：行业总览（含 5 平台离线演示）、竞品库、双排序搜索排名、中差评采集、PC + Android 真机 ADB 四平台采集 | 定制专属垂直类目模型、跨部门新品研发与供应链生产协同看板 |
| **认证与集成** | 本地账号密码 + RBAC（管理员 / 运营 / 只读）+ 5 个只读 MCP 工具 | 企业 OA / OIDC SSO 单点登录、多部门数据隔离与定制 MCP 工具 |
| **部署架构** | 默认纯 SQLite 一键启动；配置 `INDUSTRY_DSN` 即可启用 PostgreSQL 行业持久化库 | 私有化部署调优、高并发集群与长期维护支持 |

## 平台与采集覆盖

下表列出当前本地采集器已内置的平台适配器与数据范围：

| 平台 | 经营日报采集 | 客服聊天采集 | 采集方式与说明 |
| --- | --- | --- | --- |
| **拼多多** | 交易 / 商品经营 / 推广（含全店托管 & 稳定成本）/ 退款 / 评分 / 评价 | 已支持（商家后台会话） | 被动 CDP 网络 JSON 优先；`vision.swift` 为可选 macOS 本地像素识图辅助，不涉及字体文件破解 |
| **天猫 / 淘宝** | 生意参谋 / 千牛交易、流量、商品、推广、退款、DSR 评分与评价 | 已支持（千牛客服） | 走 BitBrowser 本地窗口 CDP + 千牛标准接口；天猫/淘宝同属阿里风控域自动串行错峰 |
| **抖店（抖音）** | 抖音罗盘核心指标、整店 ROI、商品、渠道构成、评分、佣金与评价 | 已支持（飞鸽客服） | 支持主账号 / 邮箱子账号多店切换卡片自动匹配；飞鸽需子账号具备聊天记录查看权限 |
| **京东** | 京麦昨日核心经营、访客、推广、退款与店铺星级 | 规划中 | 适配京麦商家后台，可按需扩展商品与评价明细 |

> [!NOTE]
> 采集器严格遵循平台合规边界：仅采集你已登录授权的自有店铺数据，不包含任何验证码破解、滑块绕过或 `.woff`/`.ttf` 字体文件逆向逻辑。

## 请作者喝杯咖啡

如果 **ShopPulse** 帮你的店铺省下了每天抄数和抽检客服的时间，欢迎点个 **Star ⭐**，也可以请作者喝杯咖啡，支持项目持续适配更多平台与功能：

<p align="center">
  <img src="docs/assets/alipay-coffee.jpg" width="210" alt="支付宝赞赏码 · 请作者喝杯咖啡">
  <br>
  <sub>打开支付宝扫一扫，请作者喝杯咖啡 ☕（完全自愿，感谢支持！）</sub>
</p>

## 5 分钟快速上手

### 第一步：Docker 一键启动本机演示（体验 50 店模拟数据）

```bash
git clone https://github.com/XXm222/shop-pulse.git
cd shop-pulse
cp .env.example .env
docker compose up -d --build
```

> [!NOTE]
> 为防止误将免登录演示环境暴露到公网，`docker-compose.yml` 默认仅绑定本机回环地址 **`127.0.0.1:8005`**，且 `.env.example` 中的 `COLLECTOR_API_TOKEN` 默认留空（采集上传接口默认关闭）。

启动后直接打开浏览器（默认 `AUTH_ENABLED=0` 仅限本机体验）：
- **多店经营监控看板**：`http://127.0.0.1:8005/`
- **客服质检工作台**：`http://127.0.0.1:8005/chats`
- **交互式 API 文档**：`http://127.0.0.1:8005/api-docs`（Swagger UI：`/docs`）

### 第二步：公网 / 生产安全配置

正式对外部署前，请务必在 `.env` 中开启鉴权并生成随机强密钥（建议前置 Nginx / Caddy HTTPS 反向代理）：

```env
AUTH_ENABLED=1
AUTH_COOKIE_SECURE=1
AUTH_DEFAULT_ADMIN_USER=admin
AUTH_DEFAULT_ADMIN_PASSWORD=请替换为强密码
COLLECTOR_API_TOKEN=请使用_openssl_rand_-hex_32_生成长密钥
ALLOWED_HOSTS=localhost,127.0.0.1,你的域名
```

> [!TIP]
> 若未设置 `AUTH_DEFAULT_ADMIN_PASSWORD`，系统会初始化默认管理员 `admin` / `Admin@123456`，并在后端对**全部业务接口与管理员接口**统一强制要求首次修改密码，改密前无法查询数据或创建新账号。

### 第三步：在运营电脑启动本地采集器

1. 启动本地 [BitBrowser（比特浏览器）](https://www.bitbrowser.cn/) 并为每家店铺创建独立窗口。
2. 安装采集器依赖并启动本地控制台：
   ```bash
   pip install -r collector/requirements.txt
   npm --prefix collector install
   python -m collector daemon --port 8006 --paused --open
   ```
3. 打开 `http://127.0.0.1:8006/`，在「同步与定时」填入服务器地址与 `COLLECTOR_API_TOKEN`，点击「测试连接」。
4. 在「店铺与浏览器」新增店铺、绑定 Bit 窗口编号（可选录入本机自动重登账密），打开 **「启用」** 开关，即可定时同步经营日报与关联客服聊天（也可点击「采全店」或单店「补采」立即执行）。

更详细的命令行用法与防风控配置见 [collector/README.md](collector/README.md)。

## 集成与开发

<details>
<summary><strong>通过 MCP 接入外部 AI 助手（Cursor / Dify / Claude 等）</strong></summary>

服务端在 `/mcp` 暴露 Streamable HTTP 只读 MCP 接口。在 `.env` 设置 `MCP_API_TOKEN` 后，在你的 MCP 客户端填入如下配置（未设置 Token 时默认仅放行本机访问）：

```json
{
  "mcpServers": {
    "shop-pulse": {
      "type": "streamable-http",
      "url": "http://127.0.0.1:8005/mcp",
      "headers": {
        "Authorization": "Bearer <MCP_API_TOKEN>"
      }
    }
  }
}
```

**已注册 5 个只读工具**（完全隔离账号密码表）：
- `describe_data_catalog`：自发现可用数据集与字段结构
- `list_shop_datasets`：列出 `real` / `demo` 可用业务日与店铺数
- `get_shop_dashboard`：获取经营总览、三因子归因、店铺排行与异常清单
- `search_shop_records`：按关键词、平台、运营组或处理阶段检索店铺 / 商品 / 评价 / 待办
- `query_raw_shop_data`：读取原始数据区块并支持任意字段投影

</details>

<details>
<summary><strong>系统架构与环境变量完整清单</strong></summary>

```mermaid
flowchart LR
    subgraph Local["运营电脑（本地采集器 :8006）"]
        UI["Ant Design 控制台"]
        Engine["调度与防风控错峰引擎"]
        Bit["BitBrowser 多窗口 (CDP)"]
        Secrets["secrets.local.json (0600)"]
        UI --> Engine
        Engine --> Bit
        Secrets -.仅 stdin 传入.-> Engine
    end

    subgraph Server["远端服务器（ShopPulse Web :8005）"]
        API["FastAPI 后端"]
        ShopDB[("shop.sqlite3")]
        ChatDB[("chat_qc.sqlite3")]
        Web["React + Ant Design + ECharts"]
        MCP["只读 MCP (/mcp)"]
        API --> ShopDB
        API --> ChatDB
        Web --> API
        MCP --> ShopDB
    end

    Engine -->|"HTTPS + Bearer Token\n(日报 / SKU / 客服会话)"| API
```

| 环境变量 | 默认值 | 说明 |
| --- | --- | --- |
| `AUTH_ENABLED` | `0` | `0` 免登录体验模拟数据；生产建议设 `1` |
| `AUTH_COOKIE_SECURE` | `0` | HTTPS 部署时设为 `1` |
| `AUTH_DEFAULT_ADMIN_USER` / `PASSWORD` | `admin` / 空 | 首次启动管理员账密（留空则强制首登改密） |
| `ALLOWED_HOSTS` | `localhost,127.0.0.1` | 允许访问的 Host 白名单 |
| `COLLECTOR_API_TOKEN` | 空 | 本地采集器推送鉴权 Bearer Token |
| `MCP_API_TOKEN` | 空 | 外部 AI 客户端访问 `/mcp` 的 Bearer Token |
| `CHAT_AI_API_URL` / `KEY` / `MODEL` | 空 | 可选 OpenAI 兼容大模型配置，用于客服会话 AI 精析 |

</details>

<details>
<summary><strong>本地源码开发、测试与开源脱敏自检</strong></summary>

后端使用 Python 3.11+（FastAPI + SQLite），前端使用 React 19 + TypeScript + Ant Design 6 + ECharts 6 + Vite 7。

```bash
# 1. 安装后端开发依赖
cd backend && python3 -m venv .venv && source .venv/bin/activate
pip install -e ".[dev]"

# 2. 构建 Web 前端与采集器控制台
cd ../frontend && npm install && npm run build
cd .. && node collector/ui/build.mjs

# 3. 启动本地开发服务
AUTH_ENABLED=0 COLLECTOR_API_TOKEN=dev-token \
  backend/.venv/bin/python -m uvicorn app.main:create_app --factory --app-dir backend --host 127.0.0.1 --port 8005
```

运行全部自动化测试与通用密钥/卫生检查：

```bash
PYTHONPATH=.:backend backend/.venv/bin/python -m pytest scripts/test_audit_opensource.py backend/tests collector/tests -q
node --test collector/chats/adapters/adapters.test.mjs
backend/.venv/bin/python scripts/audit_opensource.py
```

</details>

## 开源许可与合作咨询

本项目开源标准版采用 [MIT License](LICENSE)，欢迎 Star、Fork、提 [Issue](https://github.com/XXm222/shop-pulse/issues) 或参与 [贡献](CONTRIBUTING.md)。

如需**企业私有化部署、多平台新适配器定制、行业竞品监控扩展、ERP / 聚水潭成本毛利对接或客服 AI 质检定制**，请说明你的**经营平台、店铺数量与核心需求**：

<p align="center">
  <a href="https://github.com/XXm222/shop-pulse/issues"><img src="docs/assets/contact-wechat.png" width="144" alt="微信咨询二维码一"></a>
  &nbsp;&nbsp;
  <a href="https://github.com/XXm222/shop-pulse/issues"><img src="docs/assets/wechat-secondary.png" width="144" alt="微信咨询二维码二"></a>
  <br>
  <sub>任选一个二维码微信扫码，备注「ShopPulse」</sub><br>
  <a href="mailto:suhmyh@foxmail.com">suhmyh@foxmail.com</a> · <a href="https://github.com/XXm222/shop-pulse/issues/new">提交 Issue / 需求反馈</a>
</p>

> [!IMPORTANT]
> 请遵守各电商平台服务协议及数据隐私合规要求，合理设置采集频率，仅采集您已获授权的自有店铺经营与客服数据。
