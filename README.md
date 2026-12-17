<div align="center">

# TeleAgent 星辰超级智能体 for magpie

### 天翼 AI 账号登录、请求签名、动态模型目录、积分余额与自动续期。

[![version](https://img.shields.io/badge/version-0.9.1-111111)](CHANGELOG.md)
[![license](https://img.shields.io/badge/license-MIT-111111)](LICENSE)

<sub>私人仓库 · 仅限受邀成员使用 · 基于 <code>baijiu666/magpie-TeleAgent</code> 0.8.1 · 维护 <a href="https://github.com/Zey0829">Zey0829</a></sub>

</div>

---

> 非官方插件，与中国电信 / 天翼 AI 没有隶属关系。

把 [TeleAgent（星辰超级智能体）](https://www.teleai.com.cn/product/teleagent) 接进 magpie。插件 id：`teleagent`，模型显示为 `teleagent/<公开模型 id>`。

## 是否支持 DeepSeek V4.1 Flash 1214

**不支持指定。** 上游 `/api/v1/model-options` 只暴露档位别名，没有「别名 → 底层模型」映射；网关接受任意 `model` 字符串并回落到默认后端，因此不能把某个别名或回退结果标成 DeepSeek V4.1 Flash 1214。插件只显示官方档位与明确自报/目录下发的名称，不伪造底层版本。

## 模型目录

| 公开模型 id | 显示名 | 备注 |
|---|---|---|
| `chat-pro` | Chat Pro · 智能 | 文本 + 图片 |
| `chat-flagship` | Chat Flagship · 旗舰 | 仅文本 |
| `chat-flash` | Chat Flash · 极速 | 文本 + 图片 |
| `xing4.1-preview` | Xing 4.1 Preview | 账号目录下发 |
| `qwen4-max` | Qwen4 Max | 账号目录下发 |
| `kimi-k3.1-pro` | Kimi K3.1 Pro | 上游 raw id `kimi-k3.1-pro-a`，对外隐藏 A 后缀 |

- 登录后读取 `/api/v1/model-options`，失败退回缓存再退回 6 条兜底表；未知模型保留上游 `display_name`。
- 公开 id 与显示名字母数字对齐；请求体中的公开 id 在发出前映射回上游 raw id。
- JSON / SSE 响应 `model` 回显只改写等价别名（含 `teleagent/` 前缀），真实换模型与未知标签透传。

## 功能

- **登录**：天翼账号浏览器登录（临时 Chrome/Edge，CDP 读 `operationToken`）；从本机桌面端导入（Windows / macOS / Linux，只读一次）；支持桌面 device meta 读取。
- **签名与续期**：`superagent-auth-v1` 请求签名；按 token TTL 一半提前续期，合并并发续期，优先采纳桌面端新 token。
- **请求处理**：清洗上游不接受的字段；`max_tokens` 封顶；`reasoning_effort` 支持 `low / high / max`；单轮 10 分钟超时。
- **积分与签到**：用量页显示积分；`checkin` 按账号去重，已完成返回 `done`，只有上游确认到账才提示积分到账。
- **稳定性**：429 按 `Retry-After` / `retry-after-ms` / HTTP 日期解析冷却，冷却期内本地返回 429 与 `Retry-After`，不继续打上游；2xx/3xx 清除冷却。业务 429、502 HTML 登录页不再误判为登录失效；用量两个接口都失败才报错且不缓存失败。
- **错误码**：签名/套餐问题保留 `X-Magpie-Sign-In: kept`，不误杀账号；详见 [ERROR-CODES.md](ERROR-CODES.md)。

## 安装

```bash
magpie plugin add github:magpie-provider-Zey/magpie-teleagent
```

本地验证：

```bash
npm test
npm run check
```

## 验证与来源

- 2026-12-17：`node --test` 52 项通过（含公开模型、回显归一、SSE 字节透传、429 冷却、签到去重、错误分类与 device-meta）。
- 底层模型身份见 [docs/MODEL-IDENTITY.md](docs/MODEL-IDENTITY.md)；模型实验室仅作行为记录，不等同于可指定底层版本。
- 上游基线：`baijiu666/magpie-TeleAgent` 0.8.1；改动见 [CHANGELOG.md](CHANGELOG.md)。

## 许可

MIT
