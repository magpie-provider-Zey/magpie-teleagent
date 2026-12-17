<div align="center">

<img src="assets/icon.svg" width="104" alt="TeleAgent">

# TeleAgent 星辰超级智能体 for magpie

### 天翼 AI 账号登录、superagent-auth-v1 签名、6 模型目录、思考档位、积分余额、每日签到与自动续期。

[![version](https://img.shields.io/badge/version-0.9.2-111111)](CHANGELOG.md)
[![models](https://img.shields.io/badge/models-6-6ea8fe)](#模型目录)
[![license](https://img.shields.io/badge/license-MIT-111111)](LICENSE)

<sub>私人仓库 · 仅限受邀成员使用 · 基于 <code>baijiu666/magpie-TeleAgent</code> 0.8.1 · 维护 <a href="https://github.com/Zey0829">Zey0829</a></sub>

</div>

---

> 非官方插件，与中国电信 / 天翼 AI 没有隶属关系。

把 [TeleAgent（星辰超级智能体）](https://www.teleai.com.cn/product/teleagent) 接进 magpie。插件 id：`teleagent`，模型显示为 `teleagent/<公开模型 id>`。运行期通过官方 SAPI `/superCowork/sapi` 协议请求，签名与请求体按官方客户端实现。

## 是否支持 DeepSeek V4.1 Flash 1214

**不支持指定。** 上游 `GET /api/v1/model-options` 只暴露档位别名，没有“别名 → 底层模型”的映射；网关接受任意 `model` 字符串并回落到默认后端，因此不能把某个别名或回退结果标成 DeepSeek V4.1 Flash 1214。插件只显示官方档位与账号目录下发的名称，不伪造底层模型版本。相关调查见 [docs/MODEL-IDENTITY.md](docs/MODEL-IDENTITY.md)。

## 模型目录

登录后读取 `/api/v1/model-options?language=zh-CN`，目录失败时退回缓存，再退回 6 条兜底表。公开 id 与显示名字母数字对齐，避免 magpie 在名称旁打印 raw id。

| 公开模型 id | 显示名 | 倍率 | 图片输入 | 备注 |
|---|---|---|---|---|
| `chat-pro` | Chat Pro · 智能 | x0.6 | 是 | 默认模型；底层版本不可证明 |
| `chat-flagship` | Chat Flagship · 旗舰 | x1.0 | 否 | 底层版本不可证明 |
| `chat-flash` | Chat Flash · 极速 | x0.2 | 是 | 底层版本不可证明 |
| `xing4.1-preview` | Xing 4.1 Preview | — | 否 | 账号目录下发 |
| `qwen4-max` | Qwen4 Max | x2.1 | 否 | 账号目录下发 |
| `kimi-k3.1-pro` | Kimi K3.1 Pro | x4.3 | 否 | 上游 raw id `kimi-k3.1-pro-a`，对外隐藏 A 后缀 |

- 目录返回未知模型时保留上游 `display_name`；已知别名使用本地显示名。
- 倍率取目录 `points_multiplier`（正数才写 `rate`）；`xing4.1-preview` 兜底表不带倍率（—），登录后以上游目录为准，未提供或为 0 时不臆断为免费。
- **上下文窗口**：只采用目录返回的正数 `context_limit`（兼容 `context_length` / `max_input_tokens` / `context_window` / `max_context_tokens`）；目录 `context_limit` 实测恒 `null`，此时不写 `limit.context`，也不用未证实的 400K 预置窗口兜底。
- **满 1M 统一显示 1M**：真实上下文 >= 1,000,000 的模型，`limit.context` 统一写 `1,000,000`（上游返回 1,048,576 也归一为 1,000,000），不写上下文 tag，由 magpie 前端画 `1M` 徽章。
- **不满 1M 写 K 值 tag**：保留真实 `limit.context`，模型 `tag` 写 `Math.round(context/1000)+"K"`（如 `400K`、`259K`、`116K`、`40K`）；条目已有其他 tag 时合并（`400K · 原tag`），已有同值 K tag 不重复拼接；超过 16 字先试紧凑形式（`400K·原tag`），仍超长再截断原 tag 且不拆代理对。
- **输出上限**：只采用目录返回的正数 `max_output_tokens` / `max_tokens` / `max_completion_tokens` / `output_limit`；没有真实值时省略 `limit.output`，不固定写 65,536。
- **账号可用性过滤**：目录接口用账号 token 请求；条目若显式带 `visible=false`、`enabled=false`、`enable=false`、`available=false`、`access=false`、`hidden/disabled/unavailable`、`status=disabled/hidden/...` 或套餐白名单（`plans` / `allowed_plans` / `required_plan` 等）则据此过滤，字段名大小写 / 下划线 / 字符串布尔都兼容；过滤结果为空时只放宽账号/套餐门槛，显式 hidden/disabled/status 仍不列出（静态兜底也剔除）；明确禁用/不可用的模型请求在 loader 本地 400 拒绝（`model_not_found`），不发上游。目录缓存键含账号标识与套餐元数据（`plan` / `planCode` / `plan_code` 等），换账号不串目录。
- 模型条目 `api.id` 保留上游 raw id；请求体里的公开 id 发出前映射回 raw id；JSON / SSE 响应的 `model` 无条件改写为请求的公开 id（未知 raw id 与真实换模型也改写，不泄漏 raw id，`usage` 不改动）；聊天完成响应缺 `model` 或 `model` 非字符串时补写请求公开 id，错误对象不补写；响应 `content-type` 缺失或异常（如 `text/plain`）时：流式请求嗅探首块，JSON 按 JSON 改写、像 SSE 按 SSE 改写、纯文本原样透传（不追加换行）；非流式按文本安全嗅探 JSON / SSE 帧。多行 `data:` 合并改写后不多出空行。
- `/models` 本地端点不打上游，直接返回目录缓存或兜底表。

## 登录与账号

`magpie plugin login teleagent` 提供两种方式：

1. **天翼账号浏览器登录**：插件启动临时 Chrome/Edge，用 CDP 读取 `operationToken`，不复制用户数据目录；登录页由官方入口完成。
2. **从本机 TeleAgent 客户端导入**：只读一次；Windows 读取 DPAPI 加密的客户端记录，macOS 使用钥匙串 / safeStorage，Linux 使用 libsecret / local-key；支持新旧客户端文件路径与 `device-meta.json`（用户目录优先，兼容旧根目录路径）。

Token 与续期：

- 续期端点 `POST /cowork/auth/token-refresh`（空 body）；按 token TTL 的一半提前续期（上限 24 小时、最少 1 分钟），默认按 7 天估算。
- 优先采纳本机桌面端已经续期的新 token，避免轮转把桌面端顶掉；续期结果写回账号库。
- Token 状态按 `expires` 判断；到期前检查并使用 `auth.refresh`；并发请求共享续期结果。

## 请求链路与协议适配

- 基础地址：`https://agent.teleai.com.cn/superCowork/sapi`；模型 API：`/api/v1`；推理端点：`/api/v1/chat/completions`。
- 推理请求带 `superagent-auth-v1` 签名：包含 `X-Token`、签名版本、时间戳、随机 nonce 与平台身份；每次重试重新生成 nonce 与时间戳。业务端点只使用 `X-Token`，不带 `Authorization`。
- 请求体只保留上游接受的字段：`model`、`messages`、`stream`、`temperature`、`top_p`、`max_tokens`、`tools`、`tool_choice`、`reasoning_effort`；`max_completion_tokens` 改名为 `max_tokens`，超过 65,536 会封顶。
- 思考档位：`reasoning_effort` 只接受 `low / high / max`；`medium / minimal / none / auto` 会被上游拒绝；插件可由设置传入默认档位，请求显式值优先。模型条目不额外声明 `reasoning` / `variants`。
- 单轮超时 10 分钟（600 秒）；流式 SSE 原生透传，非流式空响应自动重试一次（复用同一条消息/会话 id，但重新签名 nonce）。
- 响应回显归一：JSON 与 SSE 的响应 `model` 无条件改写为请求的公开 id（未知 raw id 与真实换模型也改写，`usage` 不改动）；缺 `model` 或 `model` 非字符串的聊天完成响应补写请求公开 id，错误对象不补写；纯文本原样透传；改写后移除旧的 `content-length` / `content-encoding` 头。
- 429 冷却：解析上游 `Retry-After`、`retry-after-ms` 或 HTTP 日期，冷却期内本地返回 429 + `Retry-After`，不再打上游；2xx/3xx 清除冷却。
- 上游 HTML 错误页、业务 429、502 等不再误判为登录失效；非 401 错误按状态码映射并保留上游 message。

## 积分、签到与用量

- 账号卡片和 `magpie quota` 显示 TeleAgent 积分；用量接口读取账号中心积分与明细，两个接口都失败才报错且不缓存失败。
- 每日签到走 `auth.checkin`：读取 `GET /user/portal/companyStore/v3/checkDayTask` 等活动信息并提交领取；同一账号并发签到合并为一次，已完成返回 `done`；只有上游确认才报告领取成功，否则只报“签到成功”不编积分。
- 登录态过期只认上游 401/明确错误码；签名错误（`40301` / `40104` / `40101`）带 `X-Magpie-Sign-In: kept`，不会把账号误标成失效。
- 错误码词表见 [ERROR-CODES.md](ERROR-CODES.md)。

## 安装与测试

```bash
magpie plugin add github:magpie-provider-Zey/magpie-teleagent
```

本地验证：

```bash
npm test          # 72 项测试
npm run check     # 所有源码语法检查
```

## 错误处理与已知限制

- 不支持的端点返回 501，不用 404（404 会被宿主当成模型不存在只搁置模型）。
- 模型级错误不使用 401；401 仅用于真正登录失效，避免误摘账号。
- 上游账号被禁用时返回 `401 session_expired` 并保留原文；这属于账号状态，不是插件错误。
- 底层模型版本不可证明；`chat-pro` / `chat-flagship` / `chat-flash` 不宣称未证实的 GLM 版本。
- 目录 `context_limit` 实测恒 `null`；没有上游真实值时省略 `limit.context` / `limit.output`，不写 K tag，不用未证实的 400K 预置值兜底。
- 账号可用性：已核实的 `/api/v1/model-options` 字段只有 `model` / `display_name` / `is_default` / `points_multiplier` / `context_limit` / `description`，没有已证实的账号权限字段或“套餐 → 模型”白名单映射；显式隐藏/禁用/无权限字段和套餐白名单字段过滤只在条目确实带这些字段时生效，账号侧从账号对象与 `metadata` 读取 `plan`、`planCode`/`plan_code`、`planName`/`plan_name`、`planDisplayName`/`plan_display_name`、`tier`（大小写与下划线/连字符不敏感；登录时写入 `metadata.plan` 与 `metadata.planCode`）。这些字段在真实上游目录里未观察到样本，测试用构造样本覆盖；无法在本地判断免费版是否会对高倍率模型返回 403。目录本身带账号 token 请求，按账号与套餐元数据缓存。
- 无法可靠指定 DeepSeek V4.1 Flash 1214 或其他底层模型；任意 model 字符串的“能跑通”不能证明模型存在。

## 验证记录与来源

- 2026-12-18：`node --test` 72/72 通过；`npm run check` 通过。覆盖：仅上游真实值写 `limit.context` / `limit.output`（无值省略，不用 400K/65,536 兜底）、满 1M 归一 1,000,000 且不写 tag、1,048,576 归一、tag 同值不重复/紧凑形式/≤16 字/代理对安全、账号显式字段（含 `presentation` 嵌套的 `isVisible`/`is_visible`/`isEnabled`/`status` 别名）与 `plan`/`planCode`/`plan_code`/`planName`/`plan_display_name`/`tier` 元数据过滤及空结果只放宽套餐门槛（显式禁用不列出）、禁用模型 loader 本地 400（chatHits=0）、响应 `model` 无条件改写（含真实换模型与未知 raw id，`usage` 不改动）、聊天完成响应缺 `model`/非字符串补写且错误对象不补写、流式请求非 SSE JSON 嗅探（缺失/`text/plain`）、嗅探仅把含 JSON data 事件或 `data: [DONE]` 的 body 当 SSE（纯文本 `id:`/`:`/`event:`/`retry:` 原样透传不追加换行）、多行 SSE data 不改出空行、异常 content-type 与旧压缩/长度头清理。
- 2026-12-17：`node --test` 52/52 通过；`npm run check` 通过；安装目录测试同样通过。覆盖 6 模型公开 id/显示名、`kimi-k3.1-pro` → raw `kimi-k3.1-pro-a` 映射、JSON/SSE 回显、SSE 逐字节透传、429 冷却、签到去重、错误映射、device-meta 路径与请求签名。
- 上游行为来源：本机官方客户端 `app.asar` 与真机实测；模型身份调查见 [docs/MODEL-IDENTITY.md](docs/MODEL-IDENTITY.md)，桌面端请求记录见 [docs/DESKTOP-REQUESTS.md](docs/DESKTOP-REQUESTS.md)。
- 上游基线：`baijiu666/magpie-TeleAgent` 0.8.1；改动见 [CHANGELOG.md](CHANGELOG.md)。

## 许可

MIT
