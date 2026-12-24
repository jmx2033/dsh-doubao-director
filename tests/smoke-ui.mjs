/** 本轮回归：输出目录可配置 + owned 持久化/闲置关闭 + /open /file 安全 + 客户端网格卡/三按钮 */
import assert from 'node:assert/strict'
import { existsSync, mkdtempSync, rmSync, writeFileSync, mkdirSync, symlinkSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'

const tmp = mkdtempSync(path.join(os.tmpdir(), 'dd-ui-'))
process.env.DSH_HOME = tmp
const store = await import('../lib/store.js')
store.ensureDirs()
const runtime = await import('../lib/runtime.js')
const http = await import('../lib/http.js')

// 1) 输出目录可配置 + 立即建目录 + images/videos 分目录
assert.equal(store.outputsRoot(), path.join(tmp, 'doubao-director', 'outputs'))
assert.equal(store.outputsImageRoot(), path.join(tmp, 'doubao-director', 'outputs', 'images'))
assert.equal(store.outputsVideoRoot(), path.join(tmp, 'doubao-director', 'outputs', 'videos'))
assert.ok(existsSync(store.outputsImageRoot()) && existsSync(store.outputsVideoRoot()), 'images/videos 分目录已建好')
const custom = path.join(tmp, 'my-outputs')
store.updateConfig({ outputsDir: custom })
assert.equal(store.outputsRoot(), custom)
assert.ok(existsSync(custom), '保存 outputsDir 后立即建好目录')
store.updateConfig({ outputsDir: '' })
assert.equal(store.outputsRoot(), path.join(tmp, 'doubao-director', 'outputs'))

// mock webServer handler
let handler = null
const ctx = {
  tools: { register: () => () => {} },
  effect: (fn) => { try { fn() } catch {} return () => {} },
  get: () => undefined,
  logger: () => ({ info() {}, warn() {}, error() {} }),
  systemPrompt: { context: () => () => {} },
  webServer: { register: (o) => { handler = o.handler; return () => {} } },
}
const { apply } = await import('../lib/index.js')
apply(ctx)
assert.ok(handler, 'HTTP handler 已注册')

function call(method, urlPath, body) {
  return new Promise((resolve, reject) => {
    const payload = body === undefined ? '' : JSON.stringify(body)
    const req = {
      method, url: 'http://127.0.0.1' + urlPath,
      headers: payload ? { 'content-length': String(Buffer.byteLength(payload)) } : {},
      on: (ev, fn) => {
        if (ev === 'data') { if (payload) fn(Buffer.from(payload)) }
        if (ev === 'end') fn()
      },
      destroy: () => {},
    }
    const buffers = []
    const res = {
      writeHead(s, h) { this.status = s; this.headers = h || {} },
      write(c) { buffers.push(Buffer.isBuffer(c) ? c : Buffer.from(String(c))) },
      on() { return this },
      once() { return this },
      emit() { return this },
      end(b) {
        if (b) buffers.push(Buffer.isBuffer(b) ? b : Buffer.from(String(b)))
        resolve({ status: this.status, body: Buffer.concat(buffers).toString('utf8'), headers: this.headers })
      },
    }
    Promise.resolve(handler(req, res, body)).catch(reject)
  })
}

// 2) 自定义 outputsDir 下 /file 正常 + symlink/穿越 404
store.updateConfig({ outputsDir: custom })
const okName = 'test.png'
writeFileSync(path.join(custom, okName), 'hello')
mkdirSync(path.join(custom, 'images'), { recursive: true })
mkdirSync(path.join(custom, 'videos'), { recursive: true })
writeFileSync(path.join(custom, 'images', 'img-a.png'), 'img')
writeFileSync(path.join(custom, 'videos', 'vid-a.mp4'), 'vid')
let r = await call('GET', '/api/doubao-director/file?name=' + okName)
assert.equal(r.status, 200, '历史根目录文件兼容')
r = await call('GET', '/api/doubao-director/file?name=images/img-a.png')
assert.equal(r.status, 200, 'images 分目录可读')
r = await call('GET', '/api/doubao-director/file?name=videos/vid-a.mp4')
assert.equal(r.status, 200, 'videos 分目录可读')
r = await call('GET', '/api/doubao-director/file?name=images/../evil.png')
assert.equal(r.status, 404, '分目录穿越拒绝')
const evil = path.join(custom, 'evil.png')
try { symlinkSync(path.join(tmp, 'outside.png'), evil) } catch {}
r = await call('GET', '/api/doubao-director/file?name=evil.png')
assert.equal(r.status, 404, 'symlink 拒绝')
store.updateConfig({ outputsDir: '' })

// 3) /open 各分支
const libDir = path.join(store.directorRoot(), 'library', 'characters', 'xiaoyu')
mkdirSync(libDir, { recursive: true })
r = await call('POST', '/api/doubao-director/open', { category: 'characters', id: 'xiaoyu' })
assert.equal(r.status, 200)
r = await call('POST', '/api/doubao-director/open', { category: 'characters', id: '../../evil' })
assert.equal(r.status, 404, '条目目录穿越拒绝')
// 先删掉默认 outputs 目录，验证 /open 自带兜底建目录（不能靠 ensureDirs 的假通过）
rmSync(store.outputsRoot(), { recursive: true, force: true })
r = await call('POST', '/api/doubao-director/open', { target: 'outputs' })
assert.equal(r.status, 200, '输出文件夹即使不存在也自动建好')
assert.ok(existsSync(store.outputsRoot()), '/open outputs 真正建好了目录')

// 4) owned 持久化 + closeIfIdle 重启后恢复 + PID 复用防护 + 删盘
const hooks = { procCreationDate: (pid) => pid === 4321 ? '2026-12-23T10:00:00.000Z' : '', kill: (pid) => pid === 4321 }
runtime.__setRuntimeHooksForTest(hooks)
const ownedFile = path.join(store.directorRoot(), 'owned.json')
writeFileSync(ownedFile, JSON.stringify({ pid: 4321, createdAt: '2026-12-23T10:00:00.000Z', at: Date.now() - 120000 }))
assert.equal(runtime.isOwnedByPlugin(), true, '重启后仍认出插件自己拉起的豆包')
assert.equal(runtime.closeIfIdle(60000), true, '重启后闲置巡检仍能关闭插件拉起的豆包')
assert.ok(!existsSync(ownedFile), '关闭后 owned.json 删除')
writeFileSync(ownedFile, JSON.stringify({ pid: 9999, createdAt: '2026-12-23T10:00:00.000Z', at: Date.now() - 120000 }))
assert.equal(runtime.isOwnedByPlugin(), false, 'PID 复用不认领')
assert.ok(!existsSync(ownedFile), 'PID 复用后 owned.json 清理')
runtime.__setRuntimeHooksForTest(null)

// 5) 客户端网格卡与三按钮
const src = (await import('node:fs')).readFileSync('lib/client.js', 'utf8')
assert.ok(src.includes('dd-grid-cards') && src.includes('dd-lightbox'), '网格卡片 + 放大预览')
assert.ok(src.includes("title: '复制带目录的相对路径") && src.includes("title: '打开位置'") && src.includes("title: '复制完整绝对路径") && src.includes("title: '删除记录'"), '生成记录按钮')
assert.ok(src.includes('输出目录（空 = 默认'), '设置页输出目录输入框')
// 本轮优化覆盖
assert.ok(src.includes('function errorKind('), '失败原因分类')
assert.ok(src.includes("title: '复制输出目录绝对路径'"), '复制输出目录路径兜底')
assert.ok(src.includes('把当前这张设为封面') && src.includes('预览全部图片'), '参考库多图封面与轮播')
const vsrc = (await import('node:fs')).readFileSync('lib/video.js', 'utf8')
assert.ok(vsrc.includes('等待 18s') && vsrc.includes("includes(path.basename(String(f)))"), 'video.js 上传双判据')
const psrc = (await import('node:fs')).readFileSync('lib/prompt.js', 'utf8')
assert.ok(psrc.includes('preview200(directorStyleText'), '系统提示风格摘要')
const hsrc = (await import('node:fs')).readFileSync('lib/http.js', 'utf8')
assert.ok(hsrc.includes("route === '/library/cover'") && hsrc.includes('outputsRoot: outputsRoot()') && hsrc.includes('/library/image/delete'), '/library/cover、image/delete 与 outputsRoot')
assert.ok(src.includes('function EntryEditor(') && src.includes('编辑「'), '导入后条目编辑页')
assert.ok(src.includes('上传未确认|缩略图|上传入口'), '上传入口错误分类')
// 参考库条目目录 symlink 防护
const lsrc = (await import('node:fs')).readFileSync('lib/library.js', 'utf8')
assert.ok(lsrc.includes('isSymbolicLink()') && lsrc.includes('realpathSync(dir)'), 'entryDir symlink 防护')
const outside = path.join(tmp, 'outside-dir')
mkdirSync(outside, { recursive: true })
const catDir = path.join(store.directorRoot(), 'library', 'characters')
mkdirSync(catDir, { recursive: true })
try { symlinkSync(outside, path.join(catDir, 'evil-link'), 'junction') } catch {}
const libmod = await import('../lib/library.js')
const ids = libmod.scanAll().characters.map((e) => e.id)
assert.ok(!ids.includes('evil-link'), 'scanAll 忽略 symlink 目录')
assert.throws(() => libmod.entryDir('characters', 'evil-link'), /符号链接/, 'entryDir 拒绝 symlink 目录')

rmSync(tmp, { recursive: true, force: true })
console.log('UI/目录/归属回归通过：输出目录可配置、owned 持久化与闲置关闭、/open /file 安全、网格卡片与三按钮')
