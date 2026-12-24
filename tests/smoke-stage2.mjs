/**
 * 阶段 2 冒烟测试：宿主侧内存串行 + 豆包 lease（只关插件自己拉起的）。
 * 用测试钩子注入假 ensure/kill/CIM/owned，不连真 CDP、不杀真进程。
 */
import assert from 'node:assert/strict'

const rt = await import('../lib/runtime.js')
const {
  __setRuntimeHooksForTest, __setOwnedForTest, withDoubao, isOwnedByPlugin,
  activeCount, closeIfIdle, dispose, enable,
} = rt

// --- 测试 1：全局串行队列 ---
let ensureCalls = 0
__setRuntimeHooksForTest({ ensure: async () => { ensureCalls++ } })
const order = []
let running = 0
let maxRunning = 0
const task = (name, ms, fail = false) => withDoubao({ cdpPort: 1, appExe: 'x' }, async () => {
  running++; maxRunning = Math.max(maxRunning, running); order.push(name + ':start')
  await new Promise((r) => setTimeout(r, ms))
  order.push(name + ':end'); running--
  if (fail) throw new Error('intentional')
  return name
})
const results = await Promise.allSettled([task('a', 50), task('b', 20, true), task('c', 10)])
assert.equal(results[0].value, 'a')
assert.equal(results[1].status, 'rejected', '失败任务应 reject')
assert.equal(results[2].value, 'c', '前一个失败后队列仍继续')
assert.equal(maxRunning, 1, '严格串行')
assert.equal(activeCount(), 0, '结束后活跃归零')

// --- 测试 2：无 owned 不关 ---
__setRuntimeHooksForTest({
  ensure: async () => {},
  procCreationDate: () => '2026-01-01T00:00:00Z',
  kill: () => { throw new Error('不应 kill（无 owned）') },
})
__setOwnedForTest(null, '')
assert.equal(isOwnedByPlugin(), false)
assert.equal(closeIfIdle(1000), false, '无 owned 不关')

// --- 测试 3：owned + 未到期不关 / 超期且 PID 未变 → 关 ---
let killed = []
__setRuntimeHooksForTest({
  ensure: async () => {},
  procCreationDate: () => '2026-01-01T00:00:00Z', // 创建时间未变
  kill: (pid) => { killed.push(pid); return true },
})
__setOwnedForTest(12345, '2026-01-01T00:00:00Z', 0) // 刚启动
assert.equal(isOwnedByPlugin(), true)
assert.equal(closeIfIdle(60000), false, '未到期不关')
assert.equal(killed.length, 0)

__setOwnedForTest(12345, '2026-01-01T00:00:00Z', 120000) // 2 分钟前
assert.equal(closeIfIdle(60000), true, '超期+PID未变→关')
assert.deepEqual(killed, [12345], '杀了记录的 pid')
assert.equal(isOwnedByPlugin(), false, '关后清 owned')

// --- 测试 4：PID 复用（创建时间变化）→ 不杀，但清 owned ---
killed = []
__setRuntimeHooksForTest({
  ensure: async () => {},
  procCreationDate: () => '2026-06-01T00:00:00Z', // 变了 = PID 复用
  kill: (pid) => { killed.push(pid); return true },
})
__setOwnedForTest(12345, '2026-01-01T00:00:00Z', 120000)
assert.equal(closeIfIdle(60000), false, 'PID复用不关')
assert.equal(killed.length, 0, 'PID复用绝不杀')
assert.equal(isOwnedByPlugin(), false, 'PID复用清 owned')

// --- 测试 4b：kill 失败保留 owned ---
killed = []
__setRuntimeHooksForTest({
  ensure: async () => {},
  procCreationDate: () => '2026-01-01T00:00:00Z',
  kill: () => false, // 杀失败
})
__setOwnedForTest(12345, '2026-01-01T00:00:00Z', 120000)
assert.equal(closeIfIdle(60000), false, '杀失败返回 false')
assert.equal(isOwnedByPlugin(), true, '杀失败保留 owned 下次重试')

// --- 测试 4c：无创建时间凭据 → 保守不杀但清 owned ---
killed = []
__setRuntimeHooksForTest({
  ensure: async () => {},
  procCreationDate: () => '', // CIM 不可用
  kill: (pid) => { killed.push(pid); return true },
})
__setOwnedForTest(12345, '', 120000)
assert.equal(closeIfIdle(60000), false, '无凭据不杀')
assert.equal(killed.length, 0)
assert.equal(isOwnedByPlugin(), false)

// --- 测试 4d：次级凭据（命令行端口标记）→ 认领并允许超期关闭；标记不符绝不杀 ---
killed = []
__setRuntimeHooksForTest({
  ensure: async () => {},
  procCreationDate: () => '',
  procCommandLine: () => 'D:\\Doubao\\app\\Doubao.exe --remote-debugging-port=9225',
  kill: (pid) => { killed.push(pid); return true },
})
__setOwnedForTest(54321, '', 120000, 9225)
assert.equal(isOwnedByPlugin(), true, '端口标记可认领 owned')
assert.equal(closeIfIdle(60000), true, '次级凭据核验通过→超期关')
assert.equal(killed.length, 1)
killed = []
__setRuntimeHooksForTest({
  ensure: async () => {},
  procCreationDate: () => '',
  procCommandLine: () => 'D:\\Doubao\\app\\Doubao.exe --remote-debugging-port=9333',
  kill: (pid) => { killed.push(pid); return true },
})
__setOwnedForTest(54321, '', 120000, 9225)
assert.equal(closeIfIdle(60000), false, '端口标记不符不杀')
assert.equal(killed.length, 0)
// 相邻端口前缀碰撞：9225 不得命中 92250
__setRuntimeHooksForTest({
  ensure: async () => {},
  procCreationDate: () => '',
  procCommandLine: () => 'D:\\Doubao\\app\\Doubao.exe --remote-debugging-port=92250',
  kill: (pid) => { killed.push(pid); return true },
})
__setOwnedForTest(54321, '', 120000, 9225)
assert.equal(closeIfIdle(60000), false, '相邻端口前缀碰撞不杀')
assert.equal(killed.length, 0)

// --- 测试 5：activeCalls>0 时拒绝关闭（即使已超期）---
killed = []
__setOwnedForTest(12345, '2026-01-01T00:00:00Z', 120000) // 已超期
__setRuntimeHooksForTest({
  ensure: async () => {},
  procCreationDate: () => '2026-01-01T00:00:00Z',
  kill: (pid) => { killed.push(pid); return true },
})
// 处于一个 withDoubao 调用中时 activeCalls=1；此时 closeIfIdle 应因 activeCalls 守卫拒绝（而非因未超期）
await withDoubao({ cdpPort: 1, appExe: 'x' }, async () => {
  assert.equal(activeCount(), 1)
  assert.equal(closeIfIdle(60000), false, '有活跃调用即使超期也不关')
  assert.equal(killed.length, 0, 'activeCalls 守卫生效，没杀进程')
})

// --- 测试 6：dispose 后拒绝，enable 后恢复 ---
dispose()
const afterDispose = await withDoubao({ cdpPort: 1, appExe: 'x' }, async () => 'no')
assert.equal(afterDispose.ok, false)
assert.match(afterDispose.error, /已释放/)
enable()
const afterEnable = await withDoubao({ cdpPort: 1, appExe: 'x' }, async () => 'yes')
assert.equal(afterEnable, 'yes', 'enable 后恢复')
dispose() // 收尾

// --- 配置 ---
const store = await import('../lib/store.js')
assert.equal(store.getConfig().idleCloseMs, 60000)
assert.equal(store.resolveConfig({ idleCloseMs: 0 }).idleCloseMs, 0)
assert.equal(store.resolveConfig({ idleCloseMs: 99999999 }).idleCloseMs, 3600000)

console.log('阶段 2 冒烟测试通过：严格串行(失败续跑) + activeCalls + owned 边界 + PID核验 + dispose/enable + 配置 均正常')
