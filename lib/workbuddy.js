/**
 * dsh-doubao-director —— WorkBuddy 视频兜底（阶段 4）。
 *
 * 豆包 CDP 不可用/失败时的最后兜底：WorkBuddy 网关（127.0.0.1:7863）的 OpenAI 兼容视频接口，
 * 模型 cn:minimax-video-h3（约 100~124s / 4s / 768P）。兜底预算跨阶段累计 ≤ 3 次（硬上限）：
 * 状态存 workbuddy-budget.json（used/reserved），reserve → 外发即 commit（无论成败都算用掉），
 * 确认未外发（含 signal 预取消）才 release。预算文件加文件锁 + 原子替换 + 损坏 fail-closed。
 *
 * 只 import node: 内置模块与同目录文件。
 */
import { chmodSync, closeSync, mkdirSync, openSync, readFileSync, renameSync, statSync, unlinkSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import { FALLBACK_BUDGET_MAX, workbuddyBudgetPath } from './store.js'

export const WORKBUDDY_BASE = 'http://127.0.0.1:7863'
export const WORKBUDDY_VIDEO_MODEL = 'cn:minimax-video-h3'

const sleep = (ms) => new Promise((r) => setTimeout(r, ms))
const sleepBuf = new Int32Array(new SharedArrayBuffer(4))
const sleepSync = (ms) => { Atomics.wait(sleepBuf, 0, 0, ms) }

function newId() {
  const d = new Date()
  const stamp = `${String(d.getFullYear()).slice(2)}${String(d.getMonth() + 1).padStart(2, '0')}${String(d.getDate()).padStart(2, '0')}-${String(d.getHours()).padStart(2, '0')}${String(d.getMinutes()).padStart(2, '0')}${String(d.getSeconds()).padStart(2, '0')}`
  return `vid-${stamp}-${Math.random().toString(36).slice(2, 8)}`
}

// ---- 兜底预算（跨重启累计，硬上限 FALLBACK_BUDGET_MAX=3）----------------------

/** 读预算文件；文件不存在视为 0；损坏/字段非法 → 抛错（fail-closed，不当作 0 超发）。 */
function readBudgetFile(file = workbuddyBudgetPath()) {
  let text
  try { text = readFileSync(file, 'utf8') } catch (e) {
    if (e?.code === 'ENOENT') return { used: 0, reserved: 0 }
    throw new Error('读取 WorkBuddy 预算文件失败：' + (e?.message || e))
  }
  let j
  try { j = JSON.parse(text) } catch { throw new Error('WorkBuddy 预算文件损坏（workbuddy-budget.json 不是合法 JSON）') }
  const used = j?.used
  const reserved = j?.reserved
  // 严格类型：必须是非负安全整数（null/false/'' 等不能被 Number() 悄悄当成 0）
  const valid = (n) => typeof n === 'number' && Number.isSafeInteger(n) && n >= 0
  if (!valid(used) || !valid(reserved)) {
    throw new Error('WorkBuddy 预算文件损坏（used/reserved 必须是非负整数）')
  }
  return { used, reserved }
}

export function readBudget() { return readBudgetFile() }

function writeBudgetFile(file, b) {
  const tmp = `${file}.${process.pid}.tmp`
  writeFileSync(tmp, JSON.stringify({ used: b.used, reserved: b.reserved, at: new Date().toISOString() }, null, 2), { encoding: 'utf8', mode: 0o600 })
  try { chmodSync(tmp, 0o600) } catch {}
  renameSync(tmp, file) // 原子替换，避免半截 JSON
}

/** 在文件锁（wx 原子创建）内读改写预算；fn 返回 { next?: {used,reserved}, ... }。 */
function updateBudget(fn) {
  const file = workbuddyBudgetPath()
  mkdirSync(path.dirname(file), { recursive: true })
  const lock = `${file}.lock`
  const deadline = Date.now() + 5000
  let fd = null
  for (;;) {
    try { fd = openSync(lock, 'wx'); break } catch (e) {
      if (e?.code !== 'EEXIST') throw e
      try { if (Date.now() - statSync(lock).mtimeMs > 10000) { unlinkSync(lock); continue } } catch {}
      if (Date.now() > deadline) throw new Error('WorkBuddy 预算文件被占用（稍后再试）')
      sleepSync(10)
    }
  }
  try {
    const b = readBudgetFile(file)
    const r = fn(b)
    if (r && r.next) writeBudgetFile(file, r.next)
    if (r && 'next' in r) delete r.next
    return r || {}
  } finally {
    try { closeSync(fd) } catch {}
    try { unlinkSync(lock) } catch {}
  }
}

/** 预留一次兜底额度；cap 被夹在 0..FALLBACK_BUDGET_MAX。 */
export function reserveBudget(limit) {
  const cap = Math.max(0, Math.min(Number(limit) || 0, FALLBACK_BUDGET_MAX))
  return updateBudget((b) => {
    if (b.used + b.reserved + 1 > cap) return { ok: false, used: b.used, reserved: b.reserved, cap }
    return { ok: true, used: b.used, reserved: b.reserved + 1, cap, next: { used: b.used, reserved: b.reserved + 1 } }
  })
}

/** 确认未外发：撤销预留。 */
export function releaseBudget() {
  updateBudget((b) => (b.reserved > 0 ? { next: { used: b.used, reserved: b.reserved - 1 } } : null))
}

/** 已外发：预留转已用（无论 HTTP 错误 / 任务失败 / 超时都算用掉）。 */
export function commitBudget() {
  updateBudget((b) => ({ next: { used: b.used + 1, reserved: Math.max(0, b.reserved - 1) } }))
}

export function budgetStatus() {
  try {
    const b = readBudget()
    return { used: b.used, reserved: b.reserved, max: FALLBACK_BUDGET_MAX }
  } catch (e) {
    return { used: null, reserved: null, max: FALLBACK_BUDGET_MAX, error: String(e?.message || e) }
  }
}

// ---- 网关调用 ---------------------------------------------------------------

/** 组合外部 signal 与单次请求超时（超时/取消都能中止挂起的 fetch）。 */
function timeoutSignal(signal, timeoutMs) {
  const ac = new AbortController()
  const onAbort = () => ac.abort(new Error('已取消'))
  if (signal) {
    if (signal.aborted) ac.abort(new Error('已取消'))
    else signal.addEventListener('abort', onAbort, { once: true })
  }
  const timer = timeoutMs > 0 ? setTimeout(() => ac.abort(new Error('请求超时')), timeoutMs) : null
  return {
    signal: ac.signal,
    done() {
      if (timer) clearTimeout(timer)
      if (signal) signal.removeEventListener('abort', onAbort)
    },
  }
}

async function fetchJson(url, init = {}, signal, timeoutMs = 0) {
  const t = timeoutSignal(signal, timeoutMs)
  try {
    const r = await fetch(url, { ...init, signal: t.signal })
    const text = await r.text()
    let data = null
    try { data = text ? JSON.parse(text) : null } catch {}
    if (!r.ok) {
      const msg = data?.error?.message || (typeof data?.error === 'string' ? data.error : '') || data?.message || text.slice(0, 200)
      throw new Error(`WorkBuddy HTTP ${r.status}${msg ? '：' + msg : ''}`)
    }
    return data
  } catch (e) {
    if (t.signal.aborted) throw new Error(e?.message || '请求已中止')
    throw e
  } finally { t.done() }
}

async function fetchBytes(url, init = {}, signal, timeoutMs = 0) {
  const t = timeoutSignal(signal, timeoutMs)
  try {
    const r = await fetch(url, { ...init, signal: t.signal })
    if (!r.ok) throw new Error(`HTTP ${r.status}`)
    return Buffer.from(await r.arrayBuffer())
  } catch (e) {
    if (t.signal.aborted) throw new Error(e?.message || '请求已中止')
    throw e
  } finally { t.done() }
}

function mimeOf(file) {
  const e = path.extname(file).toLowerCase()
  return e === '.png' ? 'image/png' : e === '.webp' ? 'image/webp' : e === '.gif' ? 'image/gif' : 'image/jpeg'
}

/** 本地参考图 → data URL（网关 image 参数文档只写公网/签名 URL，阶段 4 实测 data URL 是否支持）。 */
function localImageDataUrl(file) {
  return `data:${mimeOf(file)};base64,${readFileSync(file).toString('base64')}`
}

/**
 * 用 WorkBuddy 网关生成视频（文生视频 / 首帧图生视频）。
 * 预算：进入即 reserve；确认外发（POST 发出前）即 commit；外发前的错误（含 signal 预取消）release。
 * @returns {Promise<{ok:true, files:string[], urls:string[], seconds:number, provider:'workbuddy', model:string}>}
 */
export async function generateWorkbuddyVideo({ cfg, prompt, refImages = [], outDir, timeoutMs = 420000, signal, baseUrl = WORKBUDDY_BASE, seconds = 4, pollMs = 5000 } = {}) {
  const apiKey = String(cfg?.workbuddyKey || '').trim()
  if (!apiKey) throw new Error('未配置 WorkBuddy API Key（设置 → 豆包导演）')
  if (signal?.aborted) throw new Error('已取消') // 预取消：不 reserve、不耗额
  const cap = Math.min(Number(cfg?.fallbackBudget) || 0, FALLBACK_BUDGET_MAX)
  const reserved = reserveBudget(cap)
  if (!reserved.ok) throw new Error(`WorkBuddy 兜底预算已用完（已用 ${reserved.used}/${cap}，硬上限 ${FALLBACK_BUDGET_MAX}）`)

  let sent = false
  try {
    const body = { model: WORKBUDDY_VIDEO_MODEL, prompt: String(prompt), seconds, wait: false, watermark: false }
    if (refImages.length) body.image = localImageDataUrl(refImages[0]) // 首帧图生视频（阶段 4 实测）

    if (signal?.aborted) throw new Error('已取消') // 组装参数期间被取消：还没发，release
    sent = true // 从这里开始算「已外发」：网关可能已经收到请求
    const started = Date.now()
    const deadline = started + Math.max(1000, timeoutMs)
    const remain = () => Math.max(1, deadline - Date.now())

    const submit = await fetchJson(`${baseUrl}/v1/videos/generations`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${apiKey}`, 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
    }, signal, remain())
    const taskId = submit?.task_id || submit?.id || ''
    if (!taskId) throw new Error('WorkBuddy 提交未返回 task_id：' + JSON.stringify(submit).slice(0, 200))

    let done = null
    while (Date.now() < deadline) {
      if (signal?.aborted) throw new Error('已取消')
      await sleep(Math.max(50, Math.min(pollMs, deadline - Date.now())))
      const r = await fetchJson(`${baseUrl}/v1/videos/${encodeURIComponent(taskId)}`, {
        headers: { Authorization: `Bearer ${apiKey}` },
      }, signal, remain())
      if (r?.status === 'completed') { done = r; break }
      if (r?.status === 'failed') throw new Error('WorkBuddy 视频生成失败：' + (r.error?.message || JSON.stringify(r.error || '')).slice(0, 200))
    }
    if (!done) throw new Error('WorkBuddy 视频生成超时')

    mkdirSync(outDir, { recursive: true })
    const file = path.join(outDir, `${newId()}.mp4`)
    // 优先用 content 端点取成品字节；失败再回退 completed 里的直链
    let url = ''
    try {
      const buf = await fetchBytes(`${baseUrl}/v1/videos/${encodeURIComponent(taskId)}/content`, {
        headers: { Authorization: `Bearer ${apiKey}` },
      }, signal, remain())
      writeFileSync(file, buf)
    } catch (e) {
      const direct = done?.data?.[0]?.url || done?.videos?.[0]?.url || ''
      if (!direct) throw new Error('取 WorkBuddy 视频成品失败：' + (e?.message || e))
      url = direct
      const buf = await fetchBytes(direct, {}, signal, remain())
      writeFileSync(file, buf)
    }
    return {
      ok: true,
      files: [file],
      urls: [url || done?.data?.[0]?.url || ''],
      seconds: Math.round((Date.now() - started) / 100) / 10,
      provider: 'workbuddy',
      model: done?.model || WORKBUDDY_VIDEO_MODEL,
    }
  } finally {
    if (sent) commitBudget()
    else releaseBudget()
  }
}
