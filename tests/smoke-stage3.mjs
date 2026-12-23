/**
 * 阶段 3 冒烟测试：设置页 HTTP 接口（/api/doubao-director/state、/config）。
 * 用临时目录隔离；不连真豆包（cdpPort 指向不存在端口）。
 */
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'

const tmp = mkdtempSync(path.join(os.tmpdir(), 'doubao-director-stage3-'))
process.env.DSH_HOME = tmp
const store = await import('../lib/store.js')
store.__setRootForTest(tmp)
const { createHandler, API_PREFIX } = await import('../lib/http.js')
const handler = createHandler()

// 极简 req/res 桩
function call(method, route, body) {
  return new Promise((resolve) => {
    const listeners = {}
    const req = {
      method, url: API_PREFIX + route,
      on(ev, fn) { listeners[ev] = fn; return req },
    }
    const res = {
      status: 0, headers: null, text: '',
      writeHead(s, h) { this.status = s; this.headers = h },
      end(b) { this.text = String(b); resolve(this) },
    }
    Promise.resolve().then(async () => {
      if (body !== undefined) {
        listeners.data?.(Buffer.from(JSON.stringify(body)))
        listeners.end?.()
      } else {
        listeners.end?.()
      }
    })
    handler(req, res)
  })
}

// 1. GET /state
let r = await call('GET', '/state')
assert.equal(r.status, 200)
let j = JSON.parse(r.text)
assert.equal(j.config.cdpPort, 9225, '默认端口')
assert.equal(j.config.prefer, 'studio-first')
assert.equal(j.config.idleCloseMs, 60000)
assert.equal(j.config.videoAspect, '16:9', '视频比例默认 16:9')
// 用拒绝端口验证离线（不能依赖 9225，真实豆包可能正在跑）
store.updateConfig({ cdpPort: 1 })
{
  const rs = await call('GET', '/state')
  const js = JSON.parse(rs.text)
  assert.equal(js.status.cdpAlive, false, '不存在的端口应显示离线')
}
store.updateConfig({ cdpPort: 9225 })
assert.equal(j.status.owned, false)
assert.equal(j.status.activeCalls, 0)
assert.ok(j.options.prefer.includes('studio-first'))

// 2. POST /config 保存部分字段
r = await call('POST', '/config', { cdpPort: 9333, idleCloseMs: 30000, prefer: 'doubao-first', appExe: 'D:\\x\\Doubao.exe' })
assert.equal(r.status, 200)
j = JSON.parse(r.text)
assert.equal(j.config.cdpPort, 9333)
assert.equal(j.config.idleCloseMs, 30000)
assert.equal(j.config.prefer, 'doubao-first')
assert.equal(store.getConfig().cdpPort, 9333, '配置已落盘')

// 3. workbuddyKey 留空 = 不改
store.updateConfig({ workbuddyKey: 'sk-test-1234' })
r = await call('POST', '/config', { workbuddyKey: '', cdpPort: 9225 })
j = JSON.parse(r.text)
assert.equal(store.getConfig().workbuddyKey, 'sk-test-1234', '留空不改 key')
assert.equal(j.config.workbuddyKey, '****1234', '回显只给掩码')

// 4. clearKey 清空
r = await call('POST', '/config', { clearKey: true })
assert.equal(store.getConfig().workbuddyKey, '', 'clearKey 清空')

// 4b. 非字符串 workbuddyKey（null/数字/对象）不能绕过 clearKey 清空既有 key
store.updateConfig({ workbuddyKey: 'sk-keep-5678' })
for (const bad of [null, 12345, { a: 1 }]) {
  r = await call('POST', '/config', { workbuddyKey: bad, cdpPort: 9225 })
  assert.equal(r.status, 200)
  assert.equal(store.getConfig().workbuddyKey, 'sk-keep-5678', `workbuddyKey=${JSON.stringify(bad)} 不应清空既有 key`)
}

// 5. 未知路由 404
r = await call('GET', '/nope')
assert.equal(r.status, 404)

rmSync(tmp, { recursive: true, force: true })
console.log('阶段 3 冒烟测试通过：/state 读配置+状态、/config 保存/掩码/clearKey、未知路由 均正常')
