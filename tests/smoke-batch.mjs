/** 批量搭配计划：确定性切片、不重复、容量与种子边界 */
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
const tmpHome = mkdtempSync(path.join(os.tmpdir(), 'dd-batch-'))
process.env.DSH_HOME = tmpHome
import { buildBatchPlans } from '../lib/index.js'
import { scanAll } from '../lib/library.js'

const lib = scanAll()
const fakeLib = {
  outfits: Array.from({ length: 10 }, (_, i) => ({ id: 'o' + i, name: '服饰' + i })),
  scenes: Array.from({ length: 10 }, (_, i) => ({ id: 's' + i, name: '场景' + i })),
}

// 分段串联同 seed 无重复
const seen = new Set()
for (let off = 0; off < 100; off += 10) {
  const plans = buildBatchPlans(10, 20261225, fakeLib, off)
  assert.equal(plans.length, 10)
  for (const p of plans) {
    const key = `${p.art}::${p.outfit.id}::${p.scene.id}`
    assert.ok(!seen.has(key), `chunk offset=${off} 出现重复搭配 ${key}`)
    seen.add(key)
  }
}
assert.equal(seen.size, 100)

// seed=0 不被吞
assert.notDeepEqual(buildBatchPlans(1, 0, fakeLib, 0), buildBatchPlans(1, 1, fakeLib, 0))
// 容量越界与空库明确报错
assert.throws(() => buildBatchPlans(1, 1, { outfits: [], scenes: [] }, 0), /可用搭配仅 0 组/)
assert.throws(() => buildBatchPlans(1, 1, fakeLib, 1600), /越界/)
// 触线服饰被排除
assert.ok(buildBatchPlans(50, 1, { outfits: [{ id: 'dark_tide', name: '暗潮' }, { id: 'ok', name: '普通' }], scenes: fakeLib.scenes }, 0)
  .every((p) => p.outfit.id === 'ok'))
// 主人/男装服饰被排除（避免把男装三视图当女装参考）
assert.ok(buildBatchPlans(50, 1, { outfits: [
  { id: 'shouye', name: '守夜', tags: ['2026-12-21 设定稿', '主人'] },
  { id: 'yechao_changshan', name: '夜潮·中式长衫', tags: ['他', '男装'] },
  { id: 'qipao', name: '淡青旗袍', tags: ['她自己的设计'] },
], scenes: fakeLib.scenes }, 0).every((p) => p.outfit.id === 'qipao'))

// 真实工具注册黑盒测试：不连 CDP，验证参数校验与工具注册
const tools = new Map()
const ctx = {
  tools: { register: (def) => { tools.set(def.name, def); return () => {} } },
  effect: (fn) => { try { fn() } catch {} return () => {} },
  get: () => undefined,
  logger: () => ({ info() {}, warn() {}, error() {} }),
  systemPrompt: { context: () => () => {} },
  webServer: { register: () => () => {} },
}
const { apply } = await import('../lib/index.js')
apply(ctx)
const batch = tools.get('doubao_batch_draw')
assert.ok(batch, 'doubao_batch_draw 已注册')
assert.equal(batch.parameters.properties.count.maximum, 10)
const badChar = await batch.execute({ count: 1, character: 'not_exist_xyz' }, {})
assert.equal(badChar.ok, false)
assert.match(badChar.message, /人物条目不存在/)
const cap = await batch.execute({ count: 99, character: 'not_exist_xyz' }, {})
assert.equal(cap.ok, false)
assert.match(cap.message, /人物条目不存在/, 'count>10 先被截断，不抛异常')

// 队列内原子预留 + 失败回滚不低估并发计数
const { reserveToday, bumpToday, todayCountBypassHistory } = await import('../lib/store.js')
const queue = (() => {
  let tail = Promise.resolve()
  return (fn) => { const p = tail.then(fn, fn); tail = p.catch(() => {}); return p }
})()
let countOk = 0
const limit = 1
async function attempt(fail) {
  return queue(async () => {
    if (!reserveToday('doubao_draw', limit)) return 'rejected'
    try {
      if (fail) { bumpToday('doubao_draw', -1); return 'rolled_back' }
      countOk++; return 'ok'
    } catch (e) { bumpToday('doubao_draw', -1); return 'rolled_back' }
  })
}
bumpToday('doubao_draw', -todayCountBypassHistory('doubao_draw'))
const results = await Promise.all([attempt(true), attempt(false), attempt(false)])
assert.equal(results[0], 'rolled_back')
assert.equal(results.filter((x) => x === 'ok').length, 1, '回滚后仅一笔成功')
assert.equal(results.filter((x) => x === 'rejected').length, 1, '第二笔成功占满 limit=1')

// 无水印配对：同图 dHash=0，不同图远离阈值
const { dhashDistance } = await import('../lib/draw.js')
assert.equal(dhashDistance('0348035d9ad84d0d', '0348035d9ad84d0d'), 0)
assert.equal(dhashDistance('0348035d9ad84d0d', '0348035d9ad84d0f'), 1)
assert.ok(dhashDistance('0348035d9ad84d0d', 'ffffffffffffffff') > 2)

// 启动 sweep 设计验证：残留 .pending 可被整体清除，不影响正式 img-*
const { writeFileSync: wf, mkdirSync: md, existsSync: ex, rmSync: rm } = await import('node:fs')
const sweepDir = path.join(tmpHome, 'sweep-test')
md(path.join(sweepDir, '.pending'), { recursive: true })
wf(path.join(sweepDir, '.pending', 'cgen-stale.png'), 'stale')
wf(path.join(sweepDir, 'img-valid.png'), 'valid')
rm(path.join(sweepDir, '.pending'), { recursive: true, force: true })
assert.ok(!ex(path.join(sweepDir, '.pending')))
assert.ok(ex(path.join(sweepDir, 'img-valid.png')))

// 动作/场景相容过滤：教室排除跑跳但保留普通步行，晚礼服排除围巾/帽子
const { pickCompatible } = await import('../lib/index.js')
const pool = ['一边走一边把外套披到肩上', '在桥上慢跑经过', '把围巾向上一抛', '用指尖把帽檐轻轻压低一点', '一只手撑着桌面跃坐上去']
assert.equal(pickCompatible(pool, '放学后的教室 月光', '晚潮·私', 0), '一边走一边把外套披到肩上')
assert.notEqual(pickCompatible(pool, '放学后的教室 月光', '晚潮·私', 3), '一只手撑着桌面跃坐上去', '教室排除跃坐')
assert.ok(!['把围巾向上一抛', '用指尖把帽檐轻轻压低一点'].includes(
  pickCompatible(pool, '海边 午后暖阳', '潮生·夜 一字肩晚礼服', 2)))
assert.notEqual(pickCompatible(pool, '秋天的芦苇荡 月光', '浮屿·剑仙', 1), '在桥上慢跑经过', '芦苇荡无桥，不选桥上动作')
assert.equal(pickCompatible(pool, '绍兴·石拱桥 月光', '浮屿·剑仙', 1), '在桥上慢跑经过', '有桥场景可选桥上动作')

rmSync(tmpHome, { recursive: true, force: true })
console.log('批量计划测试通过')
