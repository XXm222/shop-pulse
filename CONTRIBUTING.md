# Contributing to ShopPulse

欢迎提交 Issue 和 Pull Request！在提交代码前请确认以下事项：

1. **保持纯 SQLite 架构**：核心服务不得引入外部数据库强依赖（如 PostgreSQL / Redis）。
2. **严守合规底线**：不接受任何绕过验证码、滑块、短信/扫码校验或破解平台加密字体的 PR。
3. **运行测试与防泄漏审计**：
   ```bash
   # 前端类型检查与构建
   cd frontend && npm run build && cd ..
   node collector/ui/build.mjs

   # Python & Node 单元测试
   PYTHONPATH=.:backend pytest scripts/test_audit_opensource.py backend/tests collector/tests -q
   node --test collector/chats/adapters/adapters.test.mjs

   # 敏感信息与模块边界审计（必须 0 违规）
   python scripts/audit_opensource.py
   ```
4. **切勿提交本地配置或运行数据**：`collector/config.json`、`collector/secrets.local.json`、`.env`、`*.sqlite3`、`runtime/` 均已加入 `.gitignore`。
