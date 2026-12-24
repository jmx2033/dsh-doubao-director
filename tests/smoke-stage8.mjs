/**
 * 阶段 8 冒烟：导演一体化——自有参考库、导入生图工作室条目、提示词组合、HTTP /library 路由、三档策略。
 * 用临时 DSH_HOME 隔离；不连真豆包。
 */
import assert from 'node:assert/strict'
import { mkdtempSync, mkdirSync, rmSync, symlinkSync, writeFileSync, readFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'

const tmp = mkdtempSync(path.join(os.tmpdir(), 'doubao-director-stage8-'))
process.env.DSH_HOME = tmp
const store = await import('../lib/store.js')
store.__setRootForTest(path.join(tmp, 'doubao-director')) // 模拟 <DSH_HOME>/doubao-director 布局
store.ensureDirs()

const lib = await import('../lib/library.js')
const { composeDraw } = await import('../lib/compose.js')
const { guideText } = await import('../lib/prompt.js')

// 1. 自有库新建 + 图片 + 扫描
const e = lib.saveEntry('characters', { id: 'xiaoyu', name: '小鱼', aliases: ['她'], description: '蓝色长发', traits: '开心时尾巴会摇' })
assert.equal(e.id, 'xiaoyu')
assert.equal(e.name, '小鱼')
lib.addImages('characters', 'xiaoyu', [{ name: 'front.png', data: Buffer.from('fake-png') }])
lib.saveEntry('outfits', { id: 'dark_tide', name: '暗潮', description: '蓝色礼服' })
lib.addImages('outfits', 'dark_tide', [{ name: 'outfit.png', data: Buffer.from('fake-png') }])
let all = lib.scanAll()
assert.equal(all.characters.length, 1)
assert.equal(all.characters[0].cover, 'front.png')
assert.equal(lib.resolveRef('characters', '她', all).id, 'xiaoyu')
assert.equal(lib.mentionedIn('characters', '小鱼站在海边', all)[0].id, 'xiaoyu')

// 2. 组合提示词：显式引用 + 关键词 + 参考图说明 + traits，不含 persona
const composed = composeDraw({
  prompt: '海边回头笑',
  characters: ['xiaoyu'],
  expression: '开心',
  shot: '近景',
}, all)
assert.match(composed.prompt, /【主体与任务】海边回头笑/)
assert.match(composed.prompt, /【构图与布局】镜头：近景/)
assert.match(composed.prompt, /【视觉风格与材质】神态：开心；人物神态特点：小鱼：开心时尾巴会摇/)
assert.match(composed.prompt, /【约束与负向细节】/)
assert.match(composed.prompt, /@Image1（图1）：人物「小鱼」——只用来确定长相/)
assert.equal(composed.refImages.length, 1)
assert.ok(composed.refImages[0].endsWith('front.png'))

// 3. 从生图工作室导入（独立复制，不依赖源库）
const studioDir = path.join(tmp, 'image-studio', 'library', 'scenes', 'haitan')
mkdirSync(studioDir, { recursive: true })
writeFileSync(path.join(studioDir, 'entry.json'), JSON.stringify({ name: '海滩', description: '夕阳沙滩' }))
writeFileSync(path.join(studioDir, 'haitan.jpg'), Buffer.from('fake-jpg'))
const imp = lib.importFromStudio('scenes', 'haitan')
assert.equal(imp.name, '海滩')
assert.equal(imp.images.length, 1)
assert.ok(existsSync(path.join(tmp, 'doubao-director', 'library', 'scenes', 'haitan', 'haitan.jpg')))
// 源库删掉后自有库仍完整
rmSync(studioDir, { recursive: true, force: true })
assert.equal(lib.scanAll().scenes[0].name, '海滩')

// 3b. 导演风格 + 画风锚定 + @Image 参考角色契约
const { buildDirective } = await import('../lib/video.js')
// 风格完整原文由系统提示 / director_skill 提供，指令里只放风格锚 ID，避免 10KB 原文压过空间动作
// 视频指令明确「生成视频（不是静态图片）」，并带完整风格原文（不缩略）
assert.match(buildDirective(0, 'sunset', { directorStyle: 'wong_kar_wai', artStyle: 'anime_cel' }), /^视频生成：生成一段动态视频（不是静态图片）。【空间与动作指令】sunset/)
assert.match(buildDirective(0, 'sunset', { directorStyle: 'wong_kar_wai', artStyle: 'anime_cel' }), /【导演风格 · wong_kar_wai 静态构图\/光线节选】/)
assert.match(buildDirective(0, 'sunset', { directorStyle: 'wong_kar_wai', artStyle: 'anime_cel' }), /【画风锚定 · kn-anime 完整原文】/)
assert.match(buildDirective(2, '回头笑', {}), /@Image1 控制人物身份与服装/)
assert.match(buildDirective(2, '回头笑', {}), /严禁转移：姿势、表情、镜头角度、构图、光线与背景/)
// 静态画格风格不原样注入视频指令
const memeDirective = buildDirective(0, '挥手', { directorStyle: 'wong_kar_wai', artStyle: 'anime_meme' })
assert.match(memeDirective, /【静态画风锚定】/)
assert.match(memeDirective, /【导演风格 · wong_kar_wai 静态构图\/光线节选】/, '静态画风不吞掉导演风格')
assert.ok(!memeDirective.includes('透明底 + 人物外轮廓'), '表情包贴纸原文不进视频指令')
assert.ok(!memeDirective.includes('保持参考图'), '无参考图时不写保持参考图')
const fourDirective = buildDirective(1, '挥手', { directorStyle: 'kubrick', artStyle: 'anime_4koma' })
assert.match(fourDirective, /【静态画风锚定】保持参考图/)
assert.match(fourDirective, /【导演风格 · kubrick 静态构图\/光线节选】/)
assert.ok(!fourDirective.includes('整张纸固定 4 格') && !fourDirective.includes('规则矩形分格'), '四格原文不进视频指令')
const { guideText } = await import('../lib/prompt.js')
const memeGuide = guideText({ enabled: true, directorStyle: 'wong_kar_wai', artStyle: 'anime_meme' })
assert.ok(!memeGuide.includes('透明底 + 人物外轮廓'), '系统提示不注入静态贴纸原文')
assert.match(memeGuide, /静态画格风格（仅用于 doubao_draw/)
assert.match(buildDirective(0, '回头笑', { videoAspect: '16:9' }), /【生成参数】比例 16:9/)
assert.match(buildDirective(0, '回头笑', { directorStyle: 'kubrick' }), /【导演风格 · kubrick 静态构图\/光线节选】/)
const { directorStyleText, artStyleText } = await import('../lib/styles.js')
assert.ok(directorStyleText('wong_kar_wai').length > 5000, '导演风格完整原文不缩略')
assert.ok(artStyleText('shinkai').includes('天空占一半'), '画风锚定含原文要点与示例')
const { DIRECTOR_STYLE_LABEL, ART_STYLE_LABEL, preview200 } = await import('../lib/styles.js')
for (const k of Object.keys(DIRECTOR_STYLE_LABEL)) if (k !== 'auto') assert.ok(directorStyleText(k).length > 100, '导演风格缺原文: ' + k)
for (const k of Object.keys(ART_STYLE_LABEL)) if (k !== 'auto') assert.ok(artStyleText(k).length > 100, '画风缺原文: ' + k)
assert.ok(directorStyleText('shinkai_film').includes('天空占画面上方'), '新海诚分镜风格含天空构图')
assert.ok(preview200(directorStyleText('wong_kar_wai')).length <= 202, '设置页预览截到 200 字')
// 设计稿参考边界：场景不带人物/服装，服装不带场景
const libNow = lib.scanAll()
const sceneId = libNow.scenes[0] && libNow.scenes[0].id
const sceneDraft = composeDraw({ prompt: '场景设计稿：雨夜霓虹电车站', characters: ['xiaoyu'], outfits: ['dark_tide'], scene: sceneId }, libNow)
assert.equal(sceneDraft.refs.filter((e) => e.category === 'characters' || e.category === 'outfits').length, 0, '场景设计稿不挂人物/服装')
assert.equal(sceneDraft.refs.filter((e) => e.category === 'scenes').length, 1, '场景设计稿只挂场景')
assert.ok(sceneDraft.prompt.includes('本稿为场景设计稿，不引入任何人物、服装或道具参考'))
const outfitDraft = composeDraw({ prompt: '服装设计稿：深海潮汐礼服三视图', characters: ['xiaoyu'], outfits: ['dark_tide'], scene: sceneId }, libNow)
assert.equal(outfitDraft.refs.filter((e) => e.category === 'scenes').length, 0, '服装设计稿不挂场景')
assert.ok(outfitDraft.prompt.includes('不引入任何场景参考'))
// 误伤回归：普通出图提到「场景设计稿风格」或「无人岛场景」不能触发设计稿过滤
const normal1 = composeDraw({ prompt: '少女在场景设计稿风格里站在海边回眸', characters: ['xiaoyu'], scene: sceneId }, libNow)
assert.equal(normal1.refs.filter((e) => e.category === 'characters').length, 1, '普通出图不误丢人物')
assert.ok(!normal1.prompt.includes('画面中无人'))
const normal1b = composeDraw({ prompt: '女孩在场景设计稿风格里站在海边回眸', characters: ['xiaoyu'], scene: sceneId }, libNow)
assert.equal(normal1b.refs.filter((e) => e.category === 'characters').length, 1, '「风格里」不误判场景设计稿')
const normal1c = composeDraw({ prompt: '她站在海边，画一张场景设计稿', characters: ['xiaoyu'], scene: sceneId }, libNow)
assert.equal(normal1c.refs.filter((e) => e.category === 'characters').length, 1, '带人称动作不误判场景设计稿')
const normal2 = composeDraw({ prompt: '服装设计稿：礼服，背景是无人岛场景', outfits: ['dark_tide'], scene: sceneId }, libNow)
assert.equal(normal2.refs.filter((e) => e.category === 'scenes').length, 0, '开头为服装设计稿时不挂场景')
assert.ok(normal2.prompt.includes('不引入任何场景参考'))
// 否定/纠正语句不触发设计稿过滤
const neg1 = composeDraw({ prompt: '不是场景设计稿，而是少女站在海边回眸', characters: ['xiaoyu'], outfits: ['dark_tide'], scene: sceneId }, libNow)
assert.equal(neg1.refs.filter((e) => e.category === 'characters' || e.category === 'outfits').length, 2, '否定场景设计稿不丢人物/服装')
assert.ok(!neg1.prompt.includes('画面中无人'))
const neg2 = composeDraw({ prompt: '请不要生成场景设计稿，画少女与灯塔', characters: ['xiaoyu'], scene: sceneId }, libNow)
assert.equal(neg2.refs.filter((e) => e.category === 'characters').length, 1, '「不要生成场景设计稿」不丢人物')
// 精确 brief 跳过自动参考加载
assert.equal(composeDraw({ prompt: '小鱼在海边' }, all, { exactBrief: true }).refImages.length, 0)
const styled = composeDraw({ prompt: '海边', characters: ['xiaoyu'] }, all, { directorStyle: 'kubrick', artStyle: 'shinkai' })
assert.match(styled.prompt, /【导演风格 · kubrick 静态构图\/光线节选】[\s\S]*一句话镜头[\s\S]*对称到像素级/)
assert.ok(styled.prompt.length < 3000, '图片提示词不塞完整 10KB 导演原文')
assert.ok(!styled.prompt.includes('剪辑节奏'), '图片提示词不含视频剪辑章节')
assert.match(styled.prompt, /【画风锚定 · kn-anime 完整原文】[\s\S]*天空占一半/)
assert.match(styled.prompt, /@Image1（图1）：人物「小鱼」/)

// 4. 三档策略注入文本
store.updateConfig({ drawPolicy: 'manual', cooldownMin: 5 })
assert.match(guideText(store.getConfig(), lib.scanAll()), /只在用户明确要图时调用/)
assert.match(guideText(store.getConfig(), lib.scanAll()), /至少间隔 5 分钟/)
assert.match(guideText(store.getConfig(), lib.scanAll()), /from_image/)
assert.match(guideText(store.getConfig(), lib.scanAll()), /小鱼/)
store.updateConfig({ drawPolicy: 'proactive' })
assert.match(guideText(store.getConfig(), lib.scanAll()), /积极用 doubao_draw/)
assert.equal(store.resolveConfig({ drawPolicy: 'bogus' }).drawPolicy, 'balanced')

// 5. HTTP /library 接口
const { createHandler, API_PREFIX } = await import('../lib/http.js')
const handler = createHandler()
function call(method, route, body) {
  return new Promise((resolve) => {
    const listeners = {}
    const req = { method, url: API_PREFIX + route, headers: {}, on(ev, fn) { listeners[ev] = fn; return req } }
    const res = { status: 0, text: '', chunks: [], writeHead(s) { this.status = s }, end(b) { if (b) this.chunks.push(b); this.text = Buffer.concat(this.chunks.map((c) => Buffer.isBuffer(c) ? c : Buffer.from(String(c)))).toString('utf8'); resolve(this) }, on() {}, once() {}, emit() {}, write(c) { this.chunks.push(c) } }
    Promise.resolve().then(() => {
      if (body !== undefined) listeners.data?.(Buffer.from(JSON.stringify(body)))
      listeners.end?.()
    })
    handler(req, res).then(() => { if (res.status === 200 && res.chunks.length) res.end() })
  })
}
let r = await call('GET', '/library')
let j = JSON.parse(r.text)
assert.equal(r.status, 200)
assert.equal(j.library.characters.length, 1)
assert.equal(j.library.scenes.length, 1)
r = await call('GET', '/state')
j = JSON.parse(r.text)
assert.equal(j.config.drawPolicy, 'proactive', 'state 带 drawPolicy')
assert.ok(j.library && j.library.characters && j.library.scenes, 'state 带 library')
assert.ok(j.studioLibrary && j.options.directorStyles && j.options.artStyles, 'state 带 studioLibrary 与风格选项')

r = await call('POST', '/library/import', { category: 'scenes', id: 'no-such' })
assert.equal(r.status, 400, '源库不存在的条目应明确报错')
const outfitBefore = lib.scanAll().outfits.length
r = await call('POST', '/library/save', { category: 'outfits', name: '白裙', description: '白纱' })
assert.equal(r.status, 200)
assert.equal(JSON.parse(r.text).library.outfits.length, outfitBefore + 1)
r = await call('POST', '/library/delete', { category: 'outfits', id: '白裙' })
assert.equal(r.status, 200)
assert.equal(JSON.parse(r.text).library.outfits.length, outfitBefore)
r = await call('GET', '/library/file?c=characters&id=xiaoyu&f=front.png')
assert.equal(r.status, 200, 'file: ' + r.text)
assert.equal(Buffer.from(r.text).toString('utf8'), 'fake-png')
r = await call('GET', '/library/file?c=characters&id=..&f=front.png')
assert.equal(r.status, 404, '目录穿越防护')
// entryDir 本身是 symlink 指向外部 → 必须拒绝（P1 symlink 逃逸）
const outside = path.join(tmp, 'outside')
mkdirSync(outside, { recursive: true })
writeFileSync(path.join(outside, 'secret.png'), Buffer.from('SECRET'))
try {
  symlinkSync(outside, path.join(tmp, 'doubao-director', 'library', 'characters', 'evil'))
} catch {}
r = await call('GET', '/library/file?c=characters&id=evil&f=secret.png')
assert.equal(r.status, 404, 'entryDir symlink 逃逸应 404')

rmSync(tmp, { recursive: true, force: true })
console.log('阶段 8 冒烟测试通过：自有库/导入/组合/三档策略/from_image 注入/HTTP /library 路由均正常')

function existsSync(p) { try { readFileSync(p); return true } catch { return false } }
