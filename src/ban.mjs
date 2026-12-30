// 账号封禁状态：只记账号键、时间与上游原话，不存令牌。
// 宿主看到 403 account_inactive 会把账号休息 2 小时；这里再留 6 小时记录，
// 让 usage 卡片在休息结束后仍显示封禁说明，直到一次聊天成功才清除。

import { mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs"
import { homedir } from "node:os"
import { dirname, join } from "node:path"

export const BANNED_HOLD_MS = 6 * 3600_000
const KEEP_MS = BANNED_HOLD_MS + 15 * 60_000
const MAX_SAID = 160

export function magpieConfigDir(env = process.env) {
  const xdg = String(env.XDG_CONFIG_HOME ?? "").trim()
  if (xdg) return join(xdg, "magpie")
  return join(String(env.HOME ?? env.USERPROFILE ?? homedir()), ".config", "magpie")
}

export function banStatePath(env = process.env) {
  const override = String(env.MAGPIE_TELEAGENT_BAN_STATE ?? "").trim()
  if (override) return override
  return join(magpieConfigDir(env), "teleagent-banned.json")
}

function emptyState() {
  return { version: 1, bans: {} }
}

export function loadBanState(file = banStatePath()) {
  try {
    const raw = JSON.parse(readFileSync(file, "utf8"))
    if (raw && typeof raw === "object" && raw.bans && typeof raw.bans === "object" && !Array.isArray(raw.bans)) {
      return { version: 1, bans: { ...raw.bans } }
    }
  } catch {}
  return emptyState()
}

function prune(state, now) {
  for (const [key, row] of Object.entries(state.bans)) {
    if (!row || typeof row !== "object") {
      delete state.bans[key]
      continue
    }
    const at = Number(row.at) || 0
    const until = Number(row.until) || 0
    if (until <= 0) {
      if (now - at > KEEP_MS) delete state.bans[key]
    } else if (now - until > KEEP_MS) {
      delete state.bans[key]
    }
  }
}

export function saveBanState(state, file = banStatePath(), now = Date.now()) {
  prune(state, now)
  mkdirSync(dirname(file), { recursive: true, mode: 0o700 })
  const tmp = `${file}.${process.pid}.${now}.tmp`
  writeFileSync(tmp, JSON.stringify(state), { encoding: "utf8", mode: 0o600 })
  renameSync(tmp, file)
}

/** 记录一次上游封禁；返回写入的记录 */
export function noteBan(account, said = "", { now = Date.now(), holdMs = BANNED_HOLD_MS, file } = {}) {
  const key = String(account ?? "").trim()
  if (!key) return null
  const path = file ?? banStatePath()
  const state = loadBanState(path)
  const row = {
    at: now,
    until: now + holdMs,
    said: String(said ?? "").trim().replace(/\s+/gu, " ").slice(0, MAX_SAID) || "current user is banned",
  }
  state.bans[key] = row
  saveBanState(state, path, now)
  return row
}

/** 账号当前是否在封禁记录期内；返回记录或 null */
export function bannedFor(account, { now = Date.now(), file } = {}) {
  const key = String(account ?? "").trim()
  if (!key) return null
  const state = loadBanState(file ?? banStatePath())
  const row = state.bans[key]
  if (!row || typeof row !== "object") return null
  if (!(Number(row.until) > now)) return null
  return row
}

/** 一次聊天成功后清除封禁记录；返回是否真的清掉了一条 */
export function clearBan(account, { now = Date.now(), file } = {}) {
  const key = String(account ?? "").trim()
  if (!key) return false
  const path = file ?? banStatePath()
  const state = loadBanState(path)
  const row = state.bans[key]
  if (!row || !(Number(row.until) > now)) return false
  state.bans[key] = { at: now, until: 0, cleared: true }
  saveBanState(state, path, now)
  return true
}
