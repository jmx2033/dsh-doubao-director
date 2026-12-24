/**
 * dsh-doubao-director —— 导演风格叠加层 & 画风锚定层。
 *
 * 职责分工（方案 A，2026-12-23 定）：
 *   - 画风锚定（kn-anime 原文全节）：图与视频都用，锁住线条/上色/光影质感；
 *   - 导演风格完整原文：只给视频（运镜/剪辑/节奏/声音）与系统提示/ director_skill 工具；
 *   - 图片只从导演风格原文里取「构图 / 光线与色彩 / 风格参数里的静态可见项」，
 *     不含运镜/剪辑/声音/示例/视频模板，避免 10KB 原文压过画面主体。
 */
import { readFileSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { readSkill } from './skills.js'

const HERE = path.dirname(fileURLToPath(import.meta.url))

export const DIRECTOR_STYLE_LABEL = {
  auto: 'auto（按剧情自选）',
  spielberg: '斯皮尔伯格（spielberg）',
  kubrick: '库布里克（kubrick）',
  wong_kar_wai: '王家卫（wong_kar_wai）',
  nolan: '诺兰（nolan）',
  tarkovsky: '塔可夫斯基（tarkovsky）',
  villaeneuve: '维伦纽瓦（villeneuve）',
  fincher: '芬奇（fincher）',
  zhang_yimou: '张艺谋（zhang_yimou）',
  tian_xiaohsien: '侯孝贤（hou_hsiao_hsien）',
  mike_mann: '迈克尔·曼（michael_mann）',
  shinkai_film: '新海诚动画电影分镜（shinkai_film）',
}

const DIRECTOR_FILE = {
  villaeneuve: 'villeneuve',
  tian_xiaohsien: 'hou_hsiao_hsien',
  mike_mann: 'michael_mann',
}

export const ART_STYLE_LABEL = {
  auto: 'auto（不锁定）',
  anime_cel: '日系赛璐璐（anime_cel）',
  anime_80s: '80年代日漫剧场版（anime_80s）',
  ghibli: '吉卜力水彩（ghibli）',
  shinkai: '新海诚光影（shinkai）',
  anime: '现代新番（anime）',
  guochao_2d: '国漫仙侠（anime_xianxia）',
  anime_ink: '中式水墨（anime_ink）',
  jojo: 'JOJO 撞色（anime_jojo）',
  western_comic: '美漫墨线（anime_american）',
  pixel: '像素动画（anime_pixel）',
  storybook: '绘本插画（anime_fairytale）',
  anime_mecha: '机甲热血（anime_mecha）',
  anime_doodle: '涂鸦线稿（anime_doodle）',
  anime_meme: '表情包贴纸（anime_meme）',
  anime_4koma: '彩色四格漫画（anime_4koma）',
  light_novel_illust: '日系轻小说插画（light_novel_illust）',
}

const ART_PROFILE = {
  guochao_2d: 'anime_xianxia',
  jojo: 'anime_jojo',
  western_comic: 'anime_american',
  pixel: 'anime_pixel',
  storybook: 'anime_fairytale',
}

/** 从 markdown 提取 `### <profile> ...·` 到下一个 `### ` 或 `## ` 的完整原文。 */
export function profileSection(md, profile) {
  const lines = String(md || '').split('\n')
  const head = lines.findIndex((l) => new RegExp('^###\\s+' + profile + '(?:\\s|（)[^\\n]*·').test(l))
  if (head < 0) return ''
  const out = []
  for (let i = head; i < lines.length; i++) {
    if (i > head && /^#{2,3}\s/.test(lines[i])) break
    out.push(lines[i])
  }
  return out.join('\n').trim()
}

/** 取画风锚定的完整原文（含全部要点与示例）。 */
export function artStyleText(key) {
  if (!key || key === 'auto') return ''
  return profileSection(readSkill('kn-anime'), ART_PROFILE[key] || key)
}

/** 取导演风格的完整模块原文（不截断，用于视频 / 设置页 / 系统提示）。 */
export function directorStyleText(key) {
  if (!key || key === 'auto') return ''
  const file = DIRECTOR_FILE[key] || key
  try {
    return readFileSync(path.join(HERE, '..', 'skills', 'director_styles', `${file}.md`), 'utf8').trim()
  } catch { return '' }
}

/** 按 `## 标题` 摘出原文段落（逐字，不改写；仅按静态可见性筛选）。 */
function pickStyleSections(md, prefixes, maxChars = 1800) {
  const lines = String(md || '').split('\n')
  const out = []
  let take = false
  for (const line of lines) {
    if (/^## /.test(line)) {
      const t = line.replace(/^##\s*/, '').trim()
      take = prefixes.some((p) => t.startsWith(p))
      if (take) out.push(line)
      continue
    }
    if (take) out.push(line)
  }
  const text = out.join('\n').trim()
  return text.length > maxChars ? text.slice(0, maxChars) : text
}

/** 图片专用：只取导演风格里静态可见的「构图 / 光线与色彩 / 一句话镜头」，逐字原文。 */
export function stillDirectorStyleText(key) {
  if (!key || key === 'auto') return ''
  return pickStyleSections(directorStyleText(key), ['一句话镜头', '镜头语言', '灯光与色彩', '构图'], 1600)
}

/** 生成注入片段。 */
export function styleLines(cfg = {}, { forImage = false } = {}) {
  const out = []
  const d = forImage ? stillDirectorStyleText(cfg.directorStyle) : directorStyleText(cfg.directorStyle)
  if (d) out.push(`【导演风格 · ${cfg.directorStyle}${forImage ? ' 静态构图/光线节选' : ' 完整原文'}】\n${d}`)
  const a = artStyleText(cfg.artStyle)
  if (a) out.push(`【画风锚定 · kn-anime 完整原文】\n${a}`)
  return out
}

/** 设置页预览用：前 200 字 + 省略号（只影响 UI 展示，不影响注入的原文）。 */
export function preview200(text) {
  const s = String(text || '').replace(/\s+/g, ' ').trim()
  return s.length > 200 ? s.slice(0, 200) + '……' : s
}

export const ART_STYLES = Object.fromEntries(Object.keys(ART_STYLE_LABEL).map((k) => [k, artStyleText(k)]))
export const DIRECTOR_STYLES = Object.fromEntries(Object.keys(DIRECTOR_STYLE_LABEL).map((k) => [k, directorStyleText(k)]))
