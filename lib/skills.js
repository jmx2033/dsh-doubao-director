/**
 * dsh-doubao-director —— 导演方法论 Skill（直接读 skills/*.md 原文，不再压缩成一句话标签）。
 *
 * 来源：CINEDANCE V4 提示词导演（Seedance）、seedance-prompt（导演阅读/参考绑定）、
 *       kn-anime（15 种 2D 动画传统）、DirectorSKILL（20 种导演风格）。
 * 用法：
 *   - 系统提示注入 `videoSkillText()`：从 CINEDANCE 原文里摘出可执行的章节（核心目标/架构/参考/光学/视角/防漂移）；
 *   - 工具 `director_skill`（index.js 注册）可按需读全文（避免一次塞爆上下文）。
 */
import { existsSync, readFileSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const HERE = path.dirname(fileURLToPath(import.meta.url))
export const SKILLS_DIR = path.join(HERE, '..', 'skills')

export const SKILL_FILES = {
  cinedance: 'cinedance.md',
  'seedance-prompt': 'seedance-prompt.md',
  'kn-anime': 'kn-anime.md',
  'director-skill': 'director-skill.md',
  shinkai_film: 'director_styles/shinkai_film.md',
}

export const SKILL_LABELS = {
  cinedance: 'CINEDANCE V4 提示词导演（Seedance 视频提示词）',
  'seedance-prompt': 'seedance-prompt（导演阅读 / 参考绑定）',
  'kn-anime': 'kn-anime（15 种 2D 动画传统 / 画风锚定）',
  'director-skill': 'DirectorSKILL（20 种导演风格叠加）',
  shinkai_film: '新海诚动画电影分镜（天空/光/蒙太奇剪辑）',
}

/** 读某个 skill 的完整原文（找不到返回 ''）。 */
export function readSkill(name) {
  const f = SKILL_FILES[String(name || '')]
  if (!f) return ''
  try {
    const p = path.join(SKILLS_DIR, f)
    if (!existsSync(p)) return ''
    return readFileSync(p, 'utf8')
  } catch { return '' }
}

/** 从 markdown 里按 `## 标题` 摘出指定章节（含子标题），返回文本。 */
function pickSections(md, titles, maxChars = 6000) {
  const lines = String(md || '').split('\n')
  const out = []
  let take = false
  for (const line of lines) {
    if (/^## /.test(line)) {
      const t = line.replace(/^##\s*/, '').trim()
      take = titles.some((x) => t.startsWith(x) || t.includes(x))
    }
    if (take) out.push(line)
    if (out.join('\n').length > maxChars) break
  }
  return out.join('\n').trim()
}

/**
 * 注入系统提示的导演方法论（来自 CINEDANCE 原文，约 5~6KB）。
 * 只摘最可执行的章节，完整内容用 director_skill 工具按需读。
 */
export function videoSkillText() {
  const md = readSkill('cinedance')
  if (!md) return ''
  const picked = pickSections(md, [
    '使用须知',
    '核心目标',
    '最终提示词架构',
    '活跃参考',
    '光学与镜头控制模块',
    '视角语言库',
    '防漂移锁定',
  ], 5200)
  return picked ? `【导演方法论 · CINEDANCE V4 节选（完整版用 director_skill 工具读）】\n${picked}` : ''
}
