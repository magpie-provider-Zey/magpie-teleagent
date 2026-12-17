<div align="center">

<img src="assets/icon.svg" width="104" alt="TeleAgent">

# TeleAgent 星辰超级智能体 for magpie

### 天翼 AI 账号登录、superagent-auth-v1 签名、6 模型目录、思考档位、积分余额、每日签到与自动续期。

[![version](https://img.shields.io/badge/version-0.9.1-111111)](CHANGELOG.md)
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
- `context_limit` 实测恒 `null`，上下文窗口按桌面端 `preset-context.json` 读取，默认 400K；输出上限 65,536。
- 模型条目 `api.id` 保留上游 raw id；请求体里的公开 id 发出前映射回 raw id；JSON/SSE 响应里的等价回显（公开 id、raw id、显示名、`teleagent/` 前缀）统一改回公开 id，真实换模型和未知标签透传。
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
- 思考档位：`reasoning_effort` 只接受 `low / high / max`；`medium / minimal / none / auto` 会被上游拒绝；插件可由设置传入默认档位，请求显式值优先。
- 单轮超时 10 分钟（600 秒）；流式 SSE 原生透传，非流式空响应自动重试一次（复用同一条消息/会话 id，但重新签名 nonce）。
- 响应回显归一：JSON 与 SSE 都只改写等价别名；未知模型或真实切换模型原样透传。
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
npm test          # 52 项测试
npm run check     # 所有源码语法检查
```

## 错误处理与已知限制

- 不支持的端点返回 501，不用 404（404 会被宿主当成模型不存在只搁置模型）。
- 模型级错误不使用 401；401 仅用于真正登录失效，避免误摘账号。
- 上游账号被禁用时返回 `401 session_expired` 并保留原文；这属于账号状态，不是插件错误。
- 底层模型版本不可证明；`chat-pro` / `chat-flagship` / `chat-flash` 不宣称未证实的 GLM 版本。
- 目录 `context_limit` 不可用，上下文窗口来自本机桌面端预置配置，换机器后可能不同。
- 无法可靠指定 DeepSeek V4.1 Flash 1214 或其他底层模型；任意 model 字符串的“能跑通”不能证明模型存在。

## 验证记录与来源

- 2026-12-17：`node --test` 52/52 通过；`npm run check` 通过；安装目录测试同样通过。覆盖 6 模型公开 id/显示名、`kimi-k3.1-pro` → raw `kimi-k3.1-pro-a` 映射、JSON/SSE 回显、SSE 逐字节透传、429 冷却、签到去重、错误映射、device-meta 路径与请求签名。
- 上游行为来源：本机官方客户端 `app.asar` 与真机实测；模型身份调查见 [docs/MODEL-IDENTITY.md](docs/MODEL-IDENTITY.md)，桌面端请求记录见 [docs/DESKTOP-REQUESTS.md](docs/DESKTOP-REQUESTS.md)。
- 上游基线：`baijiu666/magpie-TeleAgent` 0.8.1；改动见 [CHANGELOG.md](CHANGELOG.md)。

## 许可

MIT
