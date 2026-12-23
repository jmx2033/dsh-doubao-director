/**
 * 阶段 3 客户端冒烟测试：验证 lib/client.js 的 __ModuleLoader__ bundle 结构，
 * 能加载出模块、apply(ctx) 正确注册 settings.section + settings.section.icon slot（不渲染 React）。
 */
import assert from 'node:assert/strict'

// 假 window.__ModuleLoader__
let loaded = null
globalThis.window = {
  __ModuleLoader__: {
    load(cfg) { loaded = cfg },
  },
}

await import('../lib/client.js')
assert.ok(loaded, 'client.js 应调用 __ModuleLoader__.load')
assert.equal(loaded.id, 'dsh-doubao-director')

const fakeReact = {
  createElement(type, props) { return { type, props } },
  useState(init) { return [init, () => {}] },
  useEffect() {},
}
const mod = loaded.factory((name) => {
  if (name === 'react') return fakeReact
  throw new Error('unexpected require: ' + name)
})
assert.equal(mod.name, 'doubao-director')
assert.deepEqual(mod.inject, ['slots'])

const injected = []
const registers = []
const ctx = {
  slots: {
    inject(name, cb) { injected.push(name); return cb() },
    register(desc, comp) { registers.push({ desc, comp }); return () => {} },
  },
}
mod.apply(ctx)

assert.ok(injected.includes('settings.section'), '应注入 settings.section slot')
assert.ok(injected.includes('settings.section.icon'), '应注入 settings.section.icon slot')

const sec = registers.find((r) => r.desc.name === 'settings.section')
assert.ok(sec, '应注册设置页')
assert.equal(sec.desc.id, 'doubao-director')
assert.equal(sec.desc.order, 48)
assert.equal(typeof sec.desc.label, 'function')
assert.equal(sec.desc.label(), '豆包导演')
assert.equal(typeof sec.comp, 'function')

const icon = registers.find((r) => r.desc.name === 'settings.section.icon')
assert.ok(icon, '应注册侧栏菜单图标')
assert.equal(icon.desc.id, 'doubao-director', 'icon id 必须等于 settings.section 的 id')
assert.equal(typeof icon.comp, 'function')
const svg = icon.comp({ size: 16, active: false })
assert.equal(svg.type, 'svg')
assert.equal(svg.props.width, 16)
assert.equal(svg.props.viewBox, '0 0 64 64')

assert.ok(injected.includes('tool.call.toolview'), '应注入 tool.call.toolview slot')
const card = registers.find((r) => r.desc.name === 'tool.call.toolview')
assert.ok(card, '应注册聊天视频卡片')
assert.equal(card.desc.key, 'doubao_make_video', '卡片 key 要对上工具名')
assert.equal(typeof card.comp, 'function')
function renderCard(props) {
  let el = card.comp(props)
  if (el && typeof el.type === 'function') el = el.type(el.props) // 外层 h(VideoCard, props)
  return el
}
const vnode = renderCard({ block: { kind: 'result', meta: { ok: true, path: 'C:\\x\\v.mp4', seconds: 5, provider: 'doubao-cdp' } } })
assert.equal(vnode.props.className, 'ddv-card')
const waiting = renderCard({ block: {} })
assert.equal(waiting.props.className, 'ddv-card')
const failed = renderCard({ block: { kind: 'result', isError: true, meta: { ok: false, message: '失败' } } })
assert.equal(failed.props.className, 'ddv-card')

console.log('阶段 3 客户端冒烟测试通过：bundle 结构、settings.section + settings.section.icon + tool.call.toolview 注册均正常')
