/**
 * 参考图画幅归一化测试（2026-12-22 实测修）：3:2 生图会导致豆包按参考图定 3:2 → 图生视频不支持。
 * 用 ffmpeg 造临时图验证：3:2 → 加边成 16:9；已是支持画幅的不动。
 * 注意：沙箱里 ffmpeg 只能写工作区内，所以 TEMP 指到 D:\dsh-plugins 下的临时目录。
 */
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { spawnSync } from 'node:child_process'
import os from 'node:os'
import path from 'node:path'

const tmp = mkdtempSync(path.join('D:\\dsh-plugins', '.diag-aspect-'))
process.env.TEMP = tmp
process.env.TMP = tmp
process.env.DSH_HOME = tmp
const store = await import('../lib/store.js')
store.__setRootForTest(tmp)
const ffmpeg = store.getConfig().ffmpeg

function make(file, size) {
  const r = spawnSync(ffmpeg, ['-y', '-f', 'lavfi', '-i', `color=c=blue:s=${size}`, '-frames:v', '1', '-update', '1', file], { windowsHide: true, timeout: 30000 })
  return r.status === 0
}
assert.ok(os.tmpdir().startsWith('D:\\dsh-plugins'), 'os.tmpdir 应指向工作区临时目录')
const src32 = path.join(tmp, 'three-two.jpg')
if (!make(src32, '1536x1024')) { console.log('跳过画幅测试：ffmpeg 不可用'); rmSync(tmp, { recursive: true, force: true }); process.exit(0) }

const { normalizeRefAspect } = await import('../lib/video.js')
const { imageSize } = await import('../lib/cdp.js')

const out = normalizeRefAspect([src32])
assert.notEqual(out[0], src32, '3:2 应归一化到临时文件')
const sz = imageSize(out[0])
assert.equal(sz.w, 1280, '横图归一化 16:9 宽 1280')
assert.equal(sz.h, 720, '横图归一化 16:9 高 720')

const wide = path.join(tmp, 'wide.jpg')
make(wide, '1280x720')
assert.equal(normalizeRefAspect([wide])[0], wide, '16:9 保持原图')

const portrait = path.join(tmp, 'portrait.jpg')
make(portrait, '1000x1500') // 2:3 → 9:16
const p = normalizeRefAspect([portrait])
const psz = imageSize(p[0])
assert.equal(psz.w, 720); assert.equal(psz.h, 1280)

// 指定 videoAspect=9:16 时，横图也应对齐到 9:16（用户设的比例优先）
const o916 = normalizeRefAspect([wide], { videoAspect: '9:16' })
assert.notEqual(o916[0], wide, '指定 9:16 时 16:9 横图也应归一化')
const s916 = imageSize(o916[0])
assert.equal(s916.w, 720); assert.equal(s916.h, 1280)
assert.equal(normalizeRefAspect([wide], { videoAspect: '16:9' })[0], wide, '指定 16:9 时横图不动')

// onTemp 在生成时即回调（中途异常也能清理已生成临时图）
const temps = []
normalizeRefAspect([src32], { onTemp: (p) => temps.push(p) })
assert.equal(temps.length, 1)

// ffmpeg 失败时：抛错，且不留下临时图（失败的候选当场 unlink，不登记 onTemp）
const tempsFail = []
const goodFfmpeg = store.getConfig().ffmpeg
store.updateConfig({ ffmpeg: 'D:\\no-such\\ffmpeg.exe' })
try {
  assert.throws(() => normalizeRefAspect([src32], { onTemp: (p) => tempsFail.push(p) }), /归一化失败/)
} finally {
  store.updateConfig({ ffmpeg: goodFfmpeg })
}
assert.equal(tempsFail.length, 0, '失败路径不留临时文件、不登记')

rmSync(tmp, { recursive: true, force: true })
console.log('画幅归一化测试通过：3:2 → 16:9、2:3 → 9:16、16:9 保持原图')
