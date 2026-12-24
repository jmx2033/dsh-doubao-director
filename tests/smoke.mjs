/**
 * 阶段 0 冒烟测试：用假 ctx 验证插件能装配、两个工具能注册与调用、配置就位。
 * 不依赖真实 DSH 宿主；运行时把数据根目录指到临时目录。
 */
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'

const tmp = mkdtempSync(path.join(os.tmpdir(), 'doubao-director-'))
process.env.DSH_HOME = tmp

const { __setRootForTest, ensureDirs, getConfig, configPath, FALLBACK_BUDGET_MAX } = await import('../lib/store.js')
__setRootForTest(tmp)

const registered = new Map()
const effects = []
const ctx = {
  tools: { register: (def) => { registered.set(def.name, def); return () => {} } },
  effect: (fn) => { effects.push(fn); return () => {} },
  systemPrompt: { context: () => () => {} },
  logger: () => ({ info() {}, warn() {}, error() {} }),
}

const { apply, name, inject, shouldFallback } = await import('../lib/index.js')
apply(ctx)
const fbCfg = { fallbackEnabled: true, workbuddyKey: 'test-key' }
assert.equal(shouldFallback({ ok: false, message: 'CDP 连接失败' }, fbCfg), true, 'CDP 失败允许兜底')
assert.equal(shouldFallback({ ok: false, message: '请先开通订阅后再重新发起' }, fbCfg), false, '订阅限制不烧兜底预算')
assert.equal(shouldFallback({ ok: false, message: '当前免费体验套餐不支持视频创作' }, fbCfg), false, '套餐限制不烧兜底预算')

assert.equal(name, 'doubao-director')
assert.ok(inject.includes('tools'))
assert.ok(registered.has('doubao_draw'), 'doubao_draw 应注册')
assert.ok(registered.has('doubao_make_video'), 'doubao_make_video 应注册')

const draw = registered.get('doubao_draw')
const video = registered.get('doubao_make_video')

// 阶段 1 起 doubao_draw 已接真链路：不在此启动豆包，只验证参数 schema 与空 prompt 守卫
assert.ok(draw.parameters.properties.prompt, 'doubao_draw 应有 prompt 参数')
assert.deepEqual(draw.parameters.required, ['prompt'])
const emptyRes = await draw.execute({}, {})
assert.equal(emptyRes.ok, false)
assert.match(emptyRes.message, /prompt 不能为空/)

// doubao_make_video 已接真链路：不在此启动豆包，只验证参数 schema 与空 prompt 守卫
assert.ok(video.parameters.properties.prompt, 'doubao_make_video 应有 prompt 参数')
assert.deepEqual(video.parameters.required, ['prompt'])
assert.equal(video.parameters.properties.ref_images?.type, 'array', 'doubao_make_video 应有 ref_images 参数')
assert.equal(video.parameters.properties.ref_images?.items?.type, 'string')
const videoEmpty = await video.execute({}, {})
assert.equal(videoEmpty.ok, false)
assert.match(videoEmpty.message, /prompt 不能为空/)

// render 返回 text 块
const blocks = draw.output.render({}, emptyRes)
assert.equal(blocks[0].type, 'text')
const vblocks = video.output.render({}, videoEmpty)
assert.equal(vblocks[0].type, 'text')

ensureDirs()

// 配置边界：预算越界夹取到 3、dailyLimit=0 保留禁用语义、目录落在 DSH_HOME 下
const { resolveConfig, __setRootForTest: setRoot, directorRoot } = await import('../lib/store.js')
assert.equal(resolveConfig({ fallbackBudget: 99 }).fallbackBudget, FALLBACK_BUDGET_MAX)
assert.equal(resolveConfig({ fallbackBudget: -5 }).fallbackBudget, 0)
assert.equal(resolveConfig({ dailyLimit: 0 }).dailyLimit, 0)
assert.equal(resolveConfig({ prefer: 'bogus' }).prefer, 'studio-first') // v5：默认走生图工作室
assert.equal(resolveConfig({ videoAspect: '3:2' }).videoAspect, '16:9') // 不支持的画幅回默认 16:9
assert.equal(resolveConfig({}).videoAspect, '16:9')
assert.equal(resolveConfig({ videoAspect: '9:16' }).videoAspect, '9:16')
assert.equal(resolveConfig({ videoSeconds: 99 }).videoSeconds, 30)
assert.equal(resolveConfig({ videoModel: '  seedance 2.0 ' }).videoModel, 'seedance 2.0')
assert.equal(resolveConfig({ drawAspect: '9:16' }).drawAspect, '9:16')
assert.equal(resolveConfig({ drawAspect: '21:9' }).drawAspect, 'auto')
assert.equal(directorRoot(), tmp)
assert.ok(getConfig().fallbackBudget <= FALLBACK_BUDGET_MAX)

// 重复注册容错：第二次装配时 register 抛错，不应让整个插件失效
const dupCtx = { ...ctx, tools: { register: () => { throw new Error('tool already exists') } } }
assert.doesNotThrow(() => apply(dupCtx))

// config.json 落盘权限：POSIX 上应为 0600；Windows 不实现 unix mode 位（stat().mode & 0o777 恒 0o666），跳过该断言
const { updateConfig } = await import('../lib/store.js')
updateConfig({ workbuddyKey: 'test-key-1234' })
if (process.platform !== 'win32') {
  const { statSync } = await import('node:fs')
  assert.equal(statSync(configPath()).mode & 0o777, 0o600)
}

// 系统提示注入文本：含 doubao_make_video 主动调用说明、无 {{ 双花括号、关闭时为空
const { guideText } = await import('../lib/prompt.js')
const guide = guideText({ enabled: true })
assert.match(guide, /doubao_make_video/)
assert.match(guide, /doubao_draw/)
assert.ok(!guide.includes('{{'), '注入文本不能含 {{（宿主模板变量坑）')
assert.equal(guideText({ enabled: false }), '')

// 生图重复图判重：哈希落盘（跨子进程）+ LRU 上限
const drawmod = await import('../lib/draw.js')
const h1 = 'a'.repeat(64)
const h2 = 'b'.repeat(64)
drawmod.rememberDrawHash(h1)
drawmod.rememberDrawHash(h2)
assert.deepEqual(drawmod.readRecentHashes(), [h1, h2], '哈希落盘可读')
drawmod.rememberDrawHash(h1)
assert.deepEqual(drawmod.readRecentHashes(), [h2, h1], '重复命中刷新 LRU 顺序')
for (let i = 0; i < 45; i++) drawmod.rememberDrawHash(String(i).padStart(64, '0'))
const hashes = drawmod.readRecentHashes()
assert.equal(hashes.length, 40, 'LRU 上限 40')
assert.ok(!hashes.includes(h2), '最旧的被淘汰')

rmSync(tmp, { recursive: true, force: true })
console.log('阶段 0 冒烟测试通过：注册/调用/配置/render 均正常')
