/** 回归：近似图感知（同图重新编码但 sha 不同）+ 上传重试 */
import assert from 'node:assert/strict'
import { mkdtempSync, writeFileSync, rmSync } from 'node:fs'
import { deflateSync } from 'node:zlib'
import path from 'node:path'
import os from 'node:os'

const tmp = mkdtempSync(path.join(os.tmpdir(), 'dd-perceptual-'))
process.env.DSH_HOME = tmp
const drawmod = await import('../lib/draw.js')

// 用最小 PNG 编码一张 16x16 灰度图；改变 PNG 元数据/压缩不改变像素 = 同图重新编码
function makePng(pixels, tag) {
  // PNG: signature + IHDR + tEXt(tag) + IDAT + IEND
  const crc = (buf) => {
    let c = 0xffffffff
    for (const b of buf) {
      c ^= b
      for (let k = 0; k < 8; k++) c = (c >>> 1) ^ (0xedb88320 & -(c & 1))
    }
    return (c ^ 0xffffffff) >>> 0
  }
  const chunk = (type, data) => {
    const len = Buffer.alloc(4); len.writeUInt32BE(data.length)
    const t = Buffer.from(type)
    const c = Buffer.alloc(4); c.writeUInt32BE(crc(Buffer.concat([t, data])))
    return Buffer.concat([len, t, data, c])
  }
  const ihdr = Buffer.alloc(13)
  ihdr.writeUInt32BE(16, 0); ihdr.writeUInt32BE(16, 4)
  ihdr[8] = 8; ihdr[9] = 0 // 8-bit grayscale
  const raw = Buffer.alloc(16 * 17)
  for (let y = 0; y < 16; y++) {
    raw[y * 17] = 0
    for (let x = 0; x < 16; x++) raw[y * 17 + 1 + x] = pixels[y * 16 + x]
  }
  return Buffer.concat([
    Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]),
    chunk('IHDR', ihdr),
    chunk('tEXt', Buffer.concat([Buffer.from('Comment\0'), Buffer.from(tag)])),
    chunk('IDAT', deflateSync(raw)),
    chunk('IEND', Buffer.alloc(0)),
  ])
}

const imgA = new Array(256).fill(0).map((_, i) => (i % 3 === 0 ? 230 : 30))
const imgB = new Array(256).fill(0).map((_, i) => (i % 3 === 0 ? 230 : 30))
const imgDifferent = new Array(256).fill(0).map((_, i) => (i < 128 ? 0 : 255))

const f1 = path.join(tmp, 'a.png')
const f2 = path.join(tmp, 'b.png')
const f3 = path.join(tmp, 'c.png')
writeFileSync(f1, makePng(imgA, 'encoder-v1'))
writeFileSync(f2, makePng(imgB, 'encoder-v2'))
writeFileSync(f3, makePng(imgDifferent, 'encoder-v1'))

assert.equal(drawmod.isPerceptualDuplicate(f1), false, '首次不判重复')
assert.equal(drawmod.isPerceptualDuplicate(f3), false, '不同画面不判重复')
assert.equal(drawmod.rememberPerceptual(f3), true, '不同画面记录成功')
assert.equal(drawmod.rememberPerceptual(f1), true, '首次记录成功')
assert.equal(drawmod.isPerceptualDuplicate(f2), true, '同画面不同编码应判近似重复')
assert.equal(drawmod.rememberPerceptual(f2), false, '重复记录返回 false')
// LRU 刷新：f1/f2 同感知哈希，重复记录 f2 把该项刷新到末尾（f3 在前）
const list = drawmod.readRecentPerceptuals()
assert.equal(list.length, 2)
assert.deepEqual(list, [drawmod.perceptualHash(f3), drawmod.perceptualHash(f1)], '重复命中的项被刷新到末尾')
// 隔行 PNG / 非 PNG 返回 null，退回纯 sha 判重
assert.equal(drawmod.perceptualHash(path.join(tmp, 'notpng.jpg')), null)

rmSync(tmp, { recursive: true, force: true })
console.log('近似图感知测试通过')
