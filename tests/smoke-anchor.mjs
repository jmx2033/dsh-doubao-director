/**
 * 新增文本判定单测（2026-12-23）：确认/完成轮询只看「提交前页面尾部」之后的新文本。
 * 锚点不在尾文里时必须返回空 → 继续等，绝不回退整段尾文去匹配历史「视频已生成」。
 */
import assert from 'node:assert/strict'

const { textAfterAnchor, newTextSince } = await import('../lib/video.js')

assert.equal(textAfterAnchor('旧的历史 视频已生成 很多内容', 'anchor-x'), '', '锚点不在时应返回空')
assert.equal(textAfterAnchor('aaa anchor-x bbb', 'anchor-x'), 'anchor-x bbb')
assert.equal(textAfterAnchor('a anchor-x 1 anchor-x 2', 'anchor-x'), 'anchor-x 2', '取最后一次出现（最新那条）')
assert.equal(textAfterAnchor('abc', ''), 'abc', '无锚点时才用整段')
assert.equal(textAfterAnchor('', 'x'), '', '空文本不抛错')

// 本轮新增文本判定：重复 prompt / 历史同名消息不误命中
assert.equal(newTextSince('历史 视频已生成', '历史 视频已生成'), '', '无新增应为空')
assert.equal(newTextSince('历史 视频已生成', '历史 视频已生成新指令 确认方案'), '新指令 确认方案')
assert.equal(newTextSince('', '全部新内容'), '全部新内容')
assert.equal(newTextSince('abc', 'cabc'), '', '锚不在 tail 中应继续等（返回空），不误把整段当新增')
assert.equal(newTextSince('重复指令 视频已生成', '重复指令 视频已生成新指令 是否按以上参数开始生成视频'), '新指令 是否按以上参数开始生成视频')
// 滚动窗口场景：全文 4200+ 字符，before 与 tail 都取后 4000 字符（窗口左端确实右移，旧 LCP 算法在此会误把整段当新增）
const full = '0123456789'.repeat(420) + '历史 视频已生成 是否按以上参数开始生成视频'
const longBefore = full.slice(-4000)
const appended = '新指令 '.repeat(20) + '确认方案'
const longTail = (full + appended).slice(-4000)
assert.ok(longBefore.length === 4000 && longTail.length === 4000)
assert.ok(longBefore.slice(0, 8) !== longTail.slice(0, 8), '窗口左端确实右移（旧 LCP 会归零）')
assert.equal(newTextSince(longBefore, longTail), appended, '滚动窗口下仍只取本轮新增')
assert.equal(newTextSince(longBefore, longBefore), '', '无新增应为空')

console.log('锚点与新增文本测试通过：缺失锚点返回空、滚动窗口/重复前缀不误命中历史')
