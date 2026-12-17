# CHANGELOG

## 0.9.1 — 2026-12-17

- 公开模型 id `kimi-k3.1-pro` 对应上游 raw `kimi-k3.1-pro-a`，显示名 `Kimi K3.1 Pro`，不再显露 A 后缀；请求发出前映射回 raw，响应回显归一为公开 id。
- 模型条目 `api.id` 保留上游 raw id；目录与兜底表键统一为公开 id。
- 验证：`node --test` 52 项通过；`npm run check` 通过。

## 0.9.0 — 2026-12-17

- 模型目录扩到 6 条：新增 `xing4.1-preview`、`qwen4-max`、`kimi-k3.1-pro-a`，显示名统一为公开名称，不再露 raw 标签。
- 请求体公开 id 映射回上游 raw id；JSON / SSE 响应 `model` 回显只归一等价别名（含 `teleagent/` 前缀），真实换模型与未知标签透传；SSE 无改写时逐字节透传。
- 429 冷却：解析 `Retry-After` / `retry-after-ms` / HTTP 日期，冷却期内本地返回 429，不继续打上游；2xx/3xx 清除。
- 稳定性：业务 429、502 HTML 登录页不再误判登录失效；用量两个接口都失败才报错且不缓存；签到按账号合并并发，已完成返回 `done`；device-meta 兼容用户目录与旧路径。
- 明确不支持指定 DeepSeek V4.1 Flash 1214（上游只暴露档位别名，无底层模型映射）。
- 验证：`node --test` 52 项通过；`npm run check` 通过。

## 0.8.1 — 2026-12-01

- 浏览器登录收尾在 Windows 上用 `taskkill /T /F` 结束整棵浏览器进程树，渲染进程不再占住临时 profile。
- 续期不再每次探测本机桌面端：只在 token 临近到期或续期确实需要新 token 时探测，结果短时复用，Windows 不再每次起 PowerShell/DPAPI。
- 「从本机 TeleAgent 客户端导入」改为点开后才读取，打开即放弃不再起 PowerShell。
- 用量「积分」窗口的 `used` 限定在 0-100。
- 非流式空响应重试复用同一条消息/会话 id 与签名 nonce。

## 0.8.1 — 本地补丁（Magpie 侧）

- 模型显示名改为实测底模名，`id` / `api.id` / `api.url` 保持不变：
  - `chat-pro`：智能 → 智能（聚合路由）
  - `chat-flagship`：旗舰 → GLM-4.6 · 旗舰
  - `chat-flash`：极速 → GLM（版本未确认） · 极速
- `provider.mjs` 新增 `DISPLAY_NAMES`，`fallbackModels()` 与 `catalog.normalizeModel()` 统一取用；未知模型仍沿用上游 `display_name`。
- 新增 `tests/model-names.mjs`，锁住三个模型 ID 与显示名行为。
- `browser.mjs`：child 进程退出不再直接判「窗口已关闭」——Chromium 会先起一个 13ms 退出的 launcher，真正的浏览器还端着同一个 `--user-data-dir` 在跑。改为「CDP 不应答 + 按 profile 扫进程为 0」才判死。
- `browser.mjs`：cookie 只认 `operationToken` 等旧键名会在上游改名时干等；补「同域按名字像 token / 值像 JWT」兜底，`readToken` 同时扫 localStorage。
- 上游的 `killBrowserTree`（`taskkill /T /F`）保留，并与按 profile 精确清理叠加使用。

命名依据：本地网关实测（自述 + 无系统提示 + token 指纹 + 响应 id 形态），详见测试注释与本次取证报告。
