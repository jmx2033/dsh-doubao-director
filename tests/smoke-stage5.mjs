/**
 * 阶段 6+ 冒烟测试：生成记录（history.jsonl）+ 设置页新 HTTP 路由（/history/delete、/history/retry、/file）。
 * 不启动豆包、不做真实生成。
 */
import assert from 'node:assert/strict'
import { mkdtempSync, mkdirSync, rmSync, writeFileSync, readFileSync } from 'node:fs'
import { setTimeout as delay } from 'node:timers/promises'
import os from 'node:os'
import path from 'node:path'

const tmp = mkdtempSync(path.join(os.tmpdir(), 'doubao-director-stage5-'))
process.env.DSH_HOME = tmp
const store = await import('../lib/store.js')
store.__setRootForTest(tmp)
store.ensureDirs()

// ---- history.jsonl ----
const rec1 = store.appendHistory({ tool: 'doubao_make_video', ok: true, prompt: 'p1', files: ['a.mp4'], seconds: 5 })
store.appendHistory({ tool: 'doubao_draw', ok: false, prompt: 'p2', error: 'boom', status: 'timeout' })
assert.ok(rec1 && rec1.id, 'appendHistory 应返回带 id 的记录')
const list = store.readHistory(10)
assert.equal(list.length, 2)
assert.equal(list[0].prompt, 'p2', '新的在前')
assert.equal(store.findHistory(rec1.id).prompt, 'p1')
assert.equal(store.todayCount('doubao_make_video'), 0, '配额独立计数，不随 history 增加')
// 独立 usage.json 配额计数 + 删记录不重置
store.bumpToday('doubao_make_video', 1)
store.bumpToday('doubao_draw', 1)
assert.equal(store.todayCount('doubao_make_video'), 1)
assert.equal(store.todayCount('doubao_draw'), 1)
store.deleteHistory(rec1.id)
assert.equal(store.readHistory(10).length, 1)
assert.equal(store.todayCount('doubao_make_video'), 1, '删 history 不重置今日配额')
store.bumpToday('doubao_make_video', -1) // 复位，下面 /state 用
// usage.json 损坏 → fail-closed（抛错，不当作 0）
writeFileSync(store.usagePath(), 'not-json')
assert.throws(() => store.todayCountBypassHistory('doubao_make_video'), /损坏/)
writeFileSync(store.usagePath(), JSON.stringify({ '2026-12-22': { doubao_make_video: -1 } }))
assert.throws(() => store.todayCountBypassHistory('doubao_make_video'), /损坏/)
rmSync(store.usagePath())

// ---- HTTP 新路由 ----
const { shouldFallback } = await import('../lib/index.js')
const cfgOn = { fallbackEnabled: true, workbuddyKey: 'sk-x' }
assert.equal(shouldFallback({ ok: false, error: 'CDP 失败' }, cfgOn), true, 'CDP 失败允许兜底')
assert.equal(shouldFallback({ ok: false, gateRejected: true, message: '冷却中' }, cfgOn), false, 'gate 拒绝禁止兜底绕过冷却/上限')
assert.equal(shouldFallback({ ok: false, gateRejected: true, message: '用量损坏' }, cfgOn), false, 'usage fail-closed 禁止兜底绕过')
assert.equal(shouldFallback({ ok: false, error: 'x' }, { fallbackEnabled: false, workbuddyKey: 'sk-x' }), false)
assert.equal(shouldFallback({ ok: false, error: 'x' }, { fallbackEnabled: true, workbuddyKey: '' }), false)

const { createHandler, API_PREFIX } = await import('../lib/http.js')
let retried = null
let retryResult = { ok: true }
let throwOnRetry = null
let appendErrors = []
const handler = createHandler({
  retry: (r) => { retried = r; if (throwOnRetry) throw throwOnRetry; return retryResult },
  appendError: (r, e) => appendErrors.push({ id: r.id, err: e }),
})

function call(method, route, body, headers = {}) {
  return new Promise((resolve) => {
    const listeners = {}
    const req = {
      method, url: API_PREFIX + route, headers,
      on(ev, fn) { listeners[ev] = fn; return req },
    }
    const res = {
      status: 0, headers: null, text: '', chunks: [],
      writeHead(s, h) { this.status = s; this.headers = h },
      end(b) { this.text = String(b || ''); resolve(this) },
      on() {}, once() {}, emit() {}, write(c) { this.chunks.push(c) }, pipe() {},
    }
    Promise.resolve().then(() => {
      if (body !== undefined) {
        listeners.data?.(Buffer.from(JSON.stringify(body)))
      }
      listeners.end?.()
    })
    handler(req, res)
  })
}

store.updateConfig({ cdpPort: 1 })

// /state 带 history + today
let r = await call('GET', '/state')
assert.equal(r.status, 200)
let j = JSON.parse(r.text)
assert.ok(Array.isArray(j.history), 'state 应带 history')
assert.ok(j.history.length >= 1)
assert.ok(j.status.today, 'state 应带 today')
assert.equal(typeof j.status.today.video, 'number')

// /history/retry 未知 id → 404
r = await call('POST', '/history/retry', { id: 'nope' })
assert.equal(r.status, 404)

// /history/retry 命中 → 调 retry 钩子，立即返回 started
const oneId = j.history[0].id
r = await call('POST', '/history/retry', { id: oneId })
assert.equal(r.status, 200)
assert.equal(JSON.parse(r.text).started, true)
assert.ok(retried && retried.id === oneId, 'retry 钩子拿到对应记录')
// 先等第一个 retry（快速 resolve）结束，释放 retrying Set
await delay(30)
// retry 正常 resolve {ok:false} 由执行侧 doDraw/doVideo 自己写 history，HTTP 不再补记（避免重复两条）
retryResult = { ok: false, message: '插件已关闭' }
r = await call('POST', '/history/retry', { id: oneId })
assert.equal(r.status, 200)
await delay(30)
assert.equal(appendErrors.length, 0, 'retry 返回 ok:false 不应重复 appendError')
await delay(30)
// retry 抛异常（未走执行侧记录路径）仍由 HTTP 补记一条
retryResult = null
throwOnRetry = new Error('意外异常')
r = await call('POST', '/history/retry', { id: oneId })
assert.equal(r.status, 200)
await delay(30)
assert.equal(appendErrors.length, 1, '异常抛出应补记一条')
assert.match(appendErrors[0].err, /意外异常/)
throwOnRetry = null
await delay(30)
// 同一 id 正在重试时返回 409（用慢 retry 验证去重）
let releaseSlow
const slow = new Promise((resolve) => { releaseSlow = resolve })
const handlerSlow = createHandler({ retry: () => slow })
const callSlow = (method, route, body) => new Promise((resolve) => {
  const listeners = {}
  const req = { method, url: API_PREFIX + route, headers: {}, on(ev, fn) { listeners[ev] = fn; return req } }
  const res = { status: 0, text: '', writeHead(s) { this.status = s }, end(b) { this.text = String(b || ''); resolve(this) } }
  Promise.resolve().then(() => { listeners.data?.(Buffer.from(JSON.stringify(body))); listeners.end?.() })
  handlerSlow(req, res)
})
{
  const a1 = await callSlow('POST', '/history/retry', { id: oneId })
  assert.equal(a1.status, 200)
  const r2 = await callSlow('POST', '/history/retry', { id: oneId })
  assert.equal(r2.status, 409, '同一 id 重试中应 409')
  releaseSlow({ ok: true })
  await delay(20) // 等 finally 清 retrying
}

// /history/delete → 删除 + 返回 today
r = await call('POST', '/history/delete', { id: oneId })
assert.equal(r.status, 200)
assert.equal(store.readHistory(10).length, 0)
assert.ok(JSON.parse(r.text).today, '删除返回 today')

// /file 提供输出文件（含严格 Range）
writeFileSync(path.join(store.outputsRoot(), 'demo.mp4'), Buffer.from('0123456789'))
r = await call('GET', '/file?name=demo.mp4')
assert.equal(r.status, 200)
assert.equal(r.headers['content-type'], 'video/mp4')
r = await call('GET', '/file?name=demo.mp4', undefined, { range: 'bytes=2-4' })
assert.equal(r.status, 206, '单段 Range 应 206')
assert.equal(r.headers['content-range'], 'bytes 2-4/10')
r = await call('GET', '/file?name=demo.mp4', undefined, { range: 'bytes=-3' })
assert.equal(r.status, 206, '后缀 Range 应 206')
assert.equal(r.headers['content-range'], 'bytes 7-9/10')
r = await call('GET', '/file?name=demo.mp4', undefined, { range: 'bytes=20-30' })
assert.equal(r.status, 416, '越界 Range 应 416')
r = await call('GET', '/file?name=demo.mp4', undefined, { range: 'bytes=0-1,3-4' })
assert.equal(r.status, 416, '多段 Range 应 416')
r = await call('GET', '/file?name=demo.mp4', undefined, { range: 'items=0-2' })
assert.equal(r.status, 416, '非法 Range 应 416')

// /file 目录穿越 → 404
r = await call('GET', '/file?name=' + encodeURIComponent('../config.json'))
assert.equal(r.status, 404)
r = await call('GET', '/file?name=not-exist.mp4')
assert.equal(r.status, 404)

rmSync(tmp, { recursive: true, force: true })
console.log('阶段 6+ 冒烟测试通过：history 读写/删除、独立 usage 配额（删记录不重置）、/state history+today、/history/retry 钩子、/file 严格 Range 与目录穿越防护 均正常')
