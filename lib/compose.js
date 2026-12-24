/**
 * dsh-doubao-director —— 导演一体化提示词构造器。
 *
 * 六段式结构化提示词（参考 gpt-image-2-prompt-engine）：
 *   [主体与任务] + [构图与布局] + [视觉风格与材质] + [光线氛围] + [参考图角色契约] + [约束与负向细节]
 * 叠加按需风格切片（参考 GPT-Image2-Skill 的任务切片）：只加载选定的导演风格/画风锚定，精确 brief 可跳过参考。
 * 参考转移契约（参考 CINEDANCE / ai-film-skills）：@ImageN 只保留活跃项，明确「可转移 / 严禁转移」。
 * 只 import 同目录文件。
 */
import path from 'node:path'
import { mentionedIn, resolveRef, scanAll } from './library.js'
import { styleLines } from './styles.js'

const KEY_LABEL = {
  situation: '情境', expression: '神态', pose: '动作', shot: '镜头', light: '光线',
}

const REF_ROLE = {
  characters: '只用来确定长相、发型发色、体型与标志性特征（身份锚）',
  outfits: '只参考服装设计（款式、颜色、材质、细节），穿在人物身上随动作自然起褶',
  scenes: '只参考空间、陈设、配色与风格，镜头角度按文字重新安排（位置锚）',
  props: '只参考道具的造型与细节',
}

const REF_TYPE = { characters: '人物', outfits: '服饰', scenes: '场景', props: '道具' }

/**
 * 按设计稿类型过滤不该带入的参考：场景设计稿不带人物/服装/道具，服装设计稿不带场景，道具设计稿不带人物/服装/场景。
 * 只在「prompt 开头或分号/换行后的段落开头」识别类型，避免把「少女在场景设计稿风格里…」等普通出图误判。
 */
function designScope(prompt) {
  const t = String(prompt || '')
  const heads = t.split(/[；;，,\n。]/).map((s) => s.trim()).filter(Boolean)
  const first = heads[0] || ''
  // 否定/纠正语句（「不是场景设计稿」「不要生成场景设计稿」「别画成…」）不算设计稿任务
  const NEG = /不是|不要|别|非|无需|避免|不能|改成|而是/
  const isType = (re) => heads.some((h) => !NEG.test(h) && re.test(h))
  if (isType(/^(?:场景|环境|背景)(设计稿|设定图|三视图|概念图)/)) return 'scene'
  if (isType(/^(?:服装|服饰|衣装)(设计稿|设定图|三视图|设定稿)/)) return 'outfit'
  if (isType(/^道具(设计稿|设定图|三视图)/)) return 'prop'
  // 兼容「画一张…场景设计稿」但要求整句明确是设计稿任务，不含「风格/在…里/人物动作词」
  if (!NEG.test(first) && /场景(设计稿|设定图|三视图|概念图)/.test(first)
    && !/风格|在.{1,12}里|少女|女孩|她|男生|人物|穿着|站在/.test(first)) return 'scene'
  return ''
}
const SCOPE_DROP = {
  scene: new Set(['characters', 'outfits', 'props']),
  outfit: new Set(['scenes']),
  prop: new Set(['characters', 'outfits', 'scenes']),
}
const SCOPE_NOTE = {
  scene: '本稿为场景设计稿，不引入任何人物、服装或道具参考，画面中无人。',
  outfit: '本稿为服装/服饰设计稿，不引入任何场景参考，白底呈现服装本身。',
  prop: '本稿为道具设计稿，不引入人物、服装或场景参考，白底呈现道具本身。',
}

/** 组合 doubao_draw 的 prompt 与 refImages。 */
export function composeDraw(args = {}, lib = scanAll(), cfg = {}) {
  const a = args && typeof args === 'object' ? args : {}
  const prompt = String(a.prompt || '').trim()
  const refs = []
  const used = new Set()

  function add(e) {
    if (!e || !e.cover || used.has(e.dir + '/' + e.cover)) return
    used.add(e.dir + '/' + e.cover)
    refs.push(e)
  }

  // 精确 brief（用户要求跳过参考加载）→ 不做任何自动识别，只保留显式引用
  const exactBrief = a.exact_brief === true || cfg.exactBrief === true

  const scope = designScope(prompt)
  const drop = SCOPE_DROP[scope] || new Set()
  const allow = (c) => !drop.has(c)

  // 显式引用优先（支持 id / 名字 / 别名）
  for (const c of ['characters', 'outfits', 'scenes', 'props']) {
    if (!allow(c)) continue
    const val = a[c]
    if (Array.isArray(val)) val.forEach((v) => add(resolveRef(c, v, lib)))
    else if (val) add(resolveRef(c, val, lib))
  }
  // scene 单数与 scenes 复数都认
  if (allow('scenes') && a.scene && !a.scenes) add(resolveRef('scenes', a.scene, lib))
  // 自动识别画面描述里提到的库名字（仅在显式未指定该分类、且非精确 brief 时）
  if (!exactBrief) {
    for (const c of ['characters', 'outfits', 'scenes', 'props']) {
      if (!allow(c)) continue
      const explicit = c === 'scenes' ? (a.scenes || a.scene) : a[c]
      if (explicit) continue
      for (const e of mentionedIn(c, prompt, lib)) add(e)
    }
  }

  // 六段式：1 主体与任务
  const lines = ['【主体与任务】' + prompt]
  // 2 构图与布局（shot / pose / situation）
  const layout = ['shot', 'pose', 'situation'].filter((k) => typeof a[k] === 'string' && a[k].trim())
    .map((k) => `${KEY_LABEL[k]}：${a[k].trim()}`)
  if (layout.length) lines.push('【构图与布局】' + layout.join('；'))
  // 3 视觉风格与材质（按需风格切片 + expression / traits）
  const styles = styleLines(cfg, { forImage: true })
  const visual = [...styles, ...(typeof a.expression === 'string' && a.expression.trim() ? [`神态：${a.expression.trim()}`] : [])]
  const traits = refs.filter((e) => e.category === 'characters' && e.traits).map((e) => `${e.name}：${e.traits}`)
  if (traits.length) visual.push('人物神态特点：' + traits.join('；'))
  if (visual.length) lines.push('【视觉风格与材质】' + visual.join('；'))
  // 4 光线氛围（light 单独成段，避免和构图混在一起）
  if (typeof a.light === 'string' && a.light.trim()) lines.push('【光线氛围】' + a.light.trim())

  const images = []
  if (refs.length) {
    const notes = refs.map((e, i) => {
      images.push(path.join(e.dir, e.cover))
      return `@Image${i + 1}（图${i + 1}）：${REF_TYPE[e.category]}「${e.name}」——${REF_ROLE[e.category]}`
    })
    // 5 参考图角色契约（只保留活跃项）
    lines.push('【参考图角色契约（按上传顺序编号，仅保留活跃项）】\n' + notes.join('\n'))
    // 6 约束与负向细节
    lines.push('【约束与负向细节】只允许从 @Image 转移上列指定属性（身份/服装/空间/道具）；严禁转移原图的姿势、表情、镜头角度、构图、光线与背景。'
      + (SCOPE_NOTE[scope] ? '\n' + SCOPE_NOTE[scope] : ''))
    lines.push('要求：画一张全新的画面，构图、视角、景别、姿势、动作、表情一律按上面的文字重新安排。')
  } else {
    const constraints = []
    if (styles.length) constraints.push('严格保持上述风格与画风锚定，不漂移。')
    if (SCOPE_NOTE[scope]) constraints.push(SCOPE_NOTE[scope])
    if (constraints.length) lines.push('【约束与负向细节】' + constraints.join(' '))
  }
  return { prompt: lines.join('\n'), refImages: images, refs }
}
