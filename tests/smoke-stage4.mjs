/**
 * 阶段 4 冒烟测试：WorkBuddy 视频兜底（预算 ≤3 硬上限 / reserve → commit / release / 网关交互）。
 * 用本地假 HTTP 网关（http.createServer），不连真网关、不花真实额度。
 */
import assert from 'node:assert/strict'
import { mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import http from 'node:http'

const tmp = mkdtempSync(path.join(os.tmpdir(), 'doubao-director-stage4-'))
process.env.DSH_HOME = tmp
const store = await import('../lib/store.js')
store.__setRootForTest(tmp)
const { generateWorkbuddyVideo, reserveBudget, releaseBudget, commitBudget, budgetStatus } = await import('../lib/workbuddy.js')

// ---- 假 WorkBuddy 网关 ----
const calls = { submit: 0, poll: 0, content: 0, bodies: [] }
let failTask = false
let hangPoll = false
const server = http.createServer((req, res) => {
  const chunks = []
  req.on('data', (c) => chunks.push(c))
  req.on('end', () => {
    const url = req.url || ''
    const json = (s, o) => { res.writeHead(s, { 'content-type': 'application/json' }); res.end(JSON.stringify(o)) }
    if (req.method === 'POST' && url === '/v1/videos/generations') {
      calls.submit++
      assert.equal(req.headers.authorization, 'Bearer k1')
      calls.bodies.push(JSON.parse(Buffer.concat(chunks).toString() || '{}'))
      return json(200, { id: 'task-' + calls.submit, task_id: 'task-' + calls.submit, status: 'queued' })
    }
    if (req.method === 'GET' && /^\/v1\/videos\/[^/]+$/.test(url)) {
      calls.poll++
      if (hangPoll) return // 模拟挂起不响应
      if (failTask) return json(200, { status: 'failed', error: { message: 'boom' } })
      return json(200, { status: 'completed', model: 'cn:minimax-video-h3', data: [{ url: `${baseUrl}/direct` }] })
    }
    if (req.method === 'GET' && /^\/v1\/videos\/[^/]+\/content$/.test(url)) {
      calls.content++
      res.writeHead(200, { 'content-type': 'video/mp4' })
      res.end(Buffer.from('FAKE-MP4-BYTES'))
      return
    }
    json(404, { error: 'no route' })
  })
})
await new Promise((r) => server.listen(0, '127.0.0.1', r))
const baseUrl = `http://127.0.0.1:${server.address().port}`
const outDir = path.join(tmp, 'out')
mkdirSync(outDir, { recursive: true })

const cfg2 = { workbuddyKey: 'k1', fallbackBudget: 2, fallbackEnabled: true }

// 1. 成功：提交 → 轮询 → content 下载；带首帧参考图（data URL）；预算 used=1
const ref = path.join(tmp, 'ref.png'); writeFileSync(ref, Buffer.from([0x89, 0x50, 0x4e, 0x47]))
const r1 = await generateWorkbuddyVideo({ cfg: cfg2, prompt: '雪人挥手', refImages: [ref], outDir, baseUrl, pollMs: 20, timeoutMs: 5000 })
assert.equal(r1.ok, true)
assert.equal(r1.provider, 'workbuddy')
assert.equal(r1.files.length, 1)
assert.equal(readFileSync(r1.files[0], 'utf8'), 'FAKE-MP4-BYTES', '应下载 content 字节')
assert.equal(calls.submit, 1); assert.equal(calls.content, 1)
const b1 = calls.bodies[0]
assert.equal(b1.model, 'cn:minimax-video-h3'); assert.equal(b1.seconds, 4); assert.equal(b1.wait, false)
assert.match(b1.image, /^data:image\/png;base64,/, '参考图应以 data URL 传 image')
assert.equal(budgetStatus().used, 1, '成功后预算记 1')

// 2. 第二次成功 → used=2
const r2 = await generateWorkbuddyVideo({ cfg: cfg2, prompt: '猫', outDir, baseUrl, pollMs: 20, timeoutMs: 5000 })
assert.equal(r2.ok, true); assert.equal(budgetStatus().used, 2)

// 3. 预算用完（budget=2 已用 2）→ 拒绝且不发请求、不消耗
const tasksBefore = calls.submit
await assert.rejects(() => generateWorkbuddyVideo({ cfg: cfg2, prompt: 'x', outDir, baseUrl, pollMs: 20, timeoutMs: 5000 }), /预算已用完/)
assert.equal(calls.submit, tasksBefore, '预算尽时不应发请求')
assert.equal(budgetStatus().used, 2)

// 4. 任务 failed：已外发 → 预算也算用掉（budget=3）
failTask = true
await assert.rejects(() => generateWorkbuddyVideo({ cfg: { ...cfg2, fallbackBudget: 3 }, prompt: 'x', outDir, baseUrl, pollMs: 20, timeoutMs: 5000 }), /视频生成失败/)
assert.equal(budgetStatus().used, 3, '失败的任务也消耗预算')
failTask = false

// 5. 没有 key → 报错，不消耗预算（release）
const usedBefore = budgetStatus().used
await assert.rejects(() => generateWorkbuddyVideo({ cfg: { ...cfg2, workbuddyKey: '' }, prompt: 'x', outDir, baseUrl }), /API Key/)
assert.equal(budgetStatus().used, usedBefore)

// 6. 预算硬上限：fallbackBudget 传 99 也夹到 3
const capRes = reserveBudget(99)
assert.equal(capRes.ok, false, 'used=3 已达硬上限 3')
// 7. reserve → release 不消耗（确认未外发）
writeFileSync(store.workbuddyBudgetPath(), JSON.stringify({ used: 0, reserved: 0 }))
const rsv = reserveBudget(1)
assert.equal(rsv.ok, true); assert.equal(budgetStatus().reserved, 1)
releaseBudget(); assert.equal(budgetStatus().reserved, 0); assert.equal(budgetStatus().used, 0)
const rsv2 = reserveBudget(1); assert.equal(rsv2.ok, true)
commitBudget(); assert.equal(budgetStatus().used, 1); assert.equal(budgetStatus().reserved, 0)

// 8. 预取消 signal：不发请求、不耗额（release）
writeFileSync(store.workbuddyBudgetPath(), JSON.stringify({ used: 0, reserved: 0 }))
const ac = new AbortController(); ac.abort()
const beforeSubmit = calls.submit
await assert.rejects(() => generateWorkbuddyVideo({ cfg: { ...cfg2, fallbackBudget: 3 }, prompt: 'x', outDir, baseUrl, signal: ac.signal, pollMs: 20, timeoutMs: 5000 }), /已取消/)
assert.equal(calls.submit, beforeSubmit, '预取消不应发请求')
assert.deepEqual({ used: budgetStatus().used, reserved: budgetStatus().reserved }, { used: 0, reserved: 0 }, '预取消不耗额')

// 9. 挂起 fetch 被 timeoutMs 中止（已外发，仍计额）
writeFileSync(store.workbuddyBudgetPath(), JSON.stringify({ used: 0, reserved: 0 }))
hangPoll = true
const t0 = Date.now()
await assert.rejects(() => generateWorkbuddyVideo({ cfg: { ...cfg2, fallbackBudget: 3 }, prompt: 'x', outDir, baseUrl, pollMs: 20, timeoutMs: 300 }), /超时/)
assert.ok(Date.now() - t0 < 2500, '应被 timeoutMs 中止而不是挂死')
hangPoll = false
assert.equal(budgetStatus().used, 1, '已外发超时仍计额')

// 10. 预算文件损坏 → fail-closed（不当作 0 超发）
writeFileSync(store.workbuddyBudgetPath(), 'not-json')
const bs = budgetStatus()
assert.ok(bs.error && /损坏/.test(bs.error), 'budgetStatus 暴露损坏错误')
assert.throws(() => reserveBudget(3), /损坏/, '损坏预算文件拒绝 reserve（不超发）')
// 10b. 合法 JSON 但字段类型非法（null/false/'' 等不能被 Number() 当成 0）
for (const bad of [{ used: null, reserved: 0 }, { used: false, reserved: 0 }, { used: '', reserved: 0 }, { used: 1.5, reserved: 0 }, { used: -1, reserved: 0 }]) {
  writeFileSync(store.workbuddyBudgetPath(), JSON.stringify(bad))
  assert.throws(() => reserveBudget(3), /非负整数/, '字段非法应拒绝 reserve：' + JSON.stringify(bad))
}
writeFileSync(store.workbuddyBudgetPath(), JSON.stringify({ used: 3, reserved: 0 }))

server.closeAllConnections?.()
server.close()
rmSync(tmp, { recursive: true, force: true })
console.log('阶段 4 冒烟测试通过：WorkBuddy 兜底提交/轮询/下载、data URL 参考图、预算 ≤3 硬上限、reserve/commit/release、预取消不计额、超时中止、损坏 fail-closed 均正常')
