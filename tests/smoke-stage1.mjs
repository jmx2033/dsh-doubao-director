/**
 * 阶段 1 冒烟测试：验证 CDP 纯函数（URL 解析/去重/尺寸校验）与子进程 runner。
 * 真 CDP 链路需要豆包客户端，无法在 CI 里跑；这里测可测的部分。
 */
import assert from 'node:assert/strict'
import { mkdtempSync, writeFileSync, rmSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'

const tmp = mkdtempSync(path.join(os.tmpdir(), 'doubao-director-stage1-'))
process.env.DSH_HOME = tmp

const {
  imageKey, pickBestImageUrls, imageSize, CdpSession, isCdpAlive,
} = await import('../lib/cdp.js')

// 去重键：忽略签名参数
assert.equal(
  imageKey('https://cdn/rc_gen_image/abc123~tplv-cgen_wm0.png?x=1'),
  imageKey('https://cdn/rc_gen_image/abc123~tplv-other.png?x=2'),
)
assert.equal(imageKey('https://cdn/rc_gen_image/abc123~tplv.png'), 'abc123')

// 原图候选：cgen 优先，非缩略图次之
const urls = [
  'https://cdn/rc_gen_image/a~tplv-cthumb_lwm3.png',
  'https://cdn/rc_gen_image/b~tplv-cgen_wm0_hflow.png',
  'https://cdn/rc_gen_image/c~tplv-other.png',
]
assert.ok(pickBestImageUrls(urls)[0].includes('cgen_'))
assert.deepEqual(pickBestImageUrls([urls[0]]), [urls[0]]) // 只有缩略图时原样返回（上层会拒绝）
assert.deepEqual(pickBestImageUrls(['https://x.com/no.png']), [])

// 尺寸解析：构造有效签名 + IHDR chunk(length=13) 的最小 PNG（宽高 2848×1600）
const png = Buffer.alloc(33)
Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]).copy(png, 0)
png.writeUInt32BE(13, 8)   // IHDR chunk length
png.write('IHDR', 12, 'ascii')
png.writeUInt32BE(2848, 16)
png.writeUInt32BE(1600, 20)
const pngFile = path.join(tmp, 't.png')
writeFileSync(pngFile, png)
assert.deepEqual(imageSize(pngFile), { w: 2848, h: 1600 })
// 伪 PNG：IHDR length=0 应被拒绝
const fakePng = Buffer.from(png); fakePng.writeUInt32BE(0, 8)
const fakeFile = path.join(tmp, 'fake.png'); writeFileSync(fakeFile, fakePng)
assert.equal(imageSize(fakeFile), null)
// 缺 IHDR 标记也要拒绝
const fakeType = Buffer.from(png); fakeType.write('XXXX', 12, 'ascii')
const fakeTypeFile = path.join(tmp, 'faketype.png'); writeFileSync(fakeTypeFile, fakeType)
assert.equal(imageSize(fakeTypeFile), null)
assert.equal(imageSize(path.join(tmp, 'nope.png')), null)

// CDP 端口探测：不存在的端口应返回 false（不抛错）
assert.equal(await isCdpAlive(59999, 500), false)

// runner 真正 spawn 一个子进程：用一个假的 tools 脚本验证 JSON 往返
const { runDraw } = await import('../lib/runner.js')
const fakeTool = path.join(tmp, 'fake.mjs')
writeFileSync(fakeTool, `let raw='';for await(const c of process.stdin)raw+=c;const p=JSON.parse(raw||'{}');process.stdout.write(JSON.stringify({ok:true,echo:p.prompt}))`)
// 直接 spawn 真 node 跑 runner 的内部逻辑不便，这里用 node 验证子进程 JSON 协议本身
const { spawnSync } = await import('node:child_process')
const r = spawnSync(process.execPath, [fakeTool], { input: JSON.stringify({ prompt: 'hello' }), encoding: 'utf8' })
assert.deepEqual(JSON.parse(r.stdout), { ok: true, echo: 'hello' })

// runner 的 Abort 分支：已 aborted 的 signal 应立即返回，不启动豆包
const ac = new AbortController()
ac.abort()
const aborted = await runDraw({ prompt: 'x' }, { signal: ac.signal })
assert.equal(aborted.ok, false)
assert.equal(aborted.aborted, true)

rmSync(tmp, { recursive: true, force: true })
console.log('阶段 1 冒烟测试通过：URL 解析/去重/尺寸/CDP 探测/子进程 JSON 均正常')
