/**
 * dsh-doubao-director —— 注入给对话模型的「导演一体化」说明。
 *
 * 三档生图策略（manual/balanced/proactive）+ 自有参考库目录 + 图→视频联动（先出图再让它动起来）。
 * 宿主把 {{名字}} 当模板变量，未注册会让整段注入失败 → 统一降级成单花括号。
 */
import { catalogText, scanAll } from './library.js'
import { defaultCategoryDir, DRAW_POLICIES } from './store.js'
import { videoSkillText } from './skills.js'
import { directorStyleText, artStyleText, DIRECTOR_STYLE_LABEL, ART_STYLE_LABEL, preview200 } from './styles.js'
import path from 'node:path'

const libraryRoot = () => path.dirname(defaultCategoryDir('characters'))

const safe = (s) => String(s).replace(/\{\{/g, '{').replace(/\}\}/g, '}')

const DRAW_MODE = {
  manual: '只在用户明确要图时调用（例如「用豆包画一张」「豆包生图」）。其余时候不要主动用 doubao_draw。',
  balanced: '用户要图时调用。此外，角色扮演进入新场景、换装、关键动作或情绪明显变化时，可以主动用 doubao_draw 配一张关键帧；日常问答、写代码时不发，也不要连续几轮都发。',
  proactive: '在角色扮演和闲聊里积极用 doubao_draw 配图：场景、动作、服装或情绪有明显变化时就主动发一张；同一画面不重复发；写代码等工作场景不发。',
}

export function guideText(cfg = { enabled: true, drawPolicy: 'balanced', cooldownMin: 3 }, lib = scanAll()) {
  if (!cfg || cfg.enabled === false) return ''
  const policy = DRAW_POLICIES.includes(cfg.drawPolicy) ? cfg.drawPolicy : 'balanced'
  const lines = [
    '# 豆包导演（doubao_draw / doubao_make_video）',
    '这是你自己的「导演工具」：用本机豆包桌面端出图与出视频，共享一套自有参考库，可以让同一人物设定先定格、再动起来。日常生图若用户没点名豆包，也可以用生图工作室 image_generate。',
    '',
    '## doubao_draw（豆包生图）',
    `- 何时出图：${DRAW_MODE[policy]}`,
    `- 没被明确要求时，两次主动出图/出视频至少间隔 ${cfg.cooldownMin || 3} 分钟（冷却中会被拒绝）；用户本轮明确要图时带 user_requested: true 不受限制。`,
    '- 关键词：situation（情境）、expression（神态）、pose（动作）、shot（镜头）、light（光线）可自由填写，用来决定姿势、表情、视角与光线；prompt 写这一张画面本身。',
    '- 自有参考库（优先于生图工作室的库）：用 characters / outfits / scene / props 指定条目（填 id 或名字），也可让画面描述自动带出库里的名字。',
    '  参考图只负责长相与服装设计，姿势表情构图一律按关键词和 prompt 重新安排；人物条目里的 traits（神态特点）会写进提示词，persona 只给你看不会发给生图。',
    '  设计稿参考边界：出「场景设计稿/场景设定图」时只挂场景参考，不传人物与服装；出「服装设计稿/服饰三视图」时不传场景；出「道具设计稿」时只挂道具。构造器会自动按稿型过滤。',
    '- 出图会带「豆包AI生成」水印（豆包 2.40 免费额度），用户已知悉。',
    '',
    '## doubao_make_video（生视频 · 重头戏）',
    '- 角色扮演 / 闲聊时按剧情**主动调用**：进入新场景、关键动作、情绪或服装有明显变化时，配一段 4~10 秒短视频（seedance 2.0 mini 免费额度，约 2~3 分钟）。不要刷屏，同一画面不重复发。',
    '- **导演一体化（差异化核心）**：刚用 doubao_draw 出过一张满意的图，想让这一幕动起来时，把它的 files[0] 传给 doubao_make_video 的 from_image——直接以这张图为首帧生成视频，人物、服装、场景完全一致。',
    '- 也可传 ref_images（本地绝对路径数组，可多张）按参考图生成，或用自有库路径：',
    `  - 自有库根目录：${libraryRoot()}`,
    '  - 条目 id 先用 /library（设置页）或 image_library 查；文件名不固定，先用 glob 看一下目录。',
    '- 豆包不可用 / 失败时会自动走 WorkBuddy 兜底（预算有限，别依赖）。',
    '- **写提示词前先读 Skill**：调用 `director_skill` 读 `cinedance`（CINEDANCE V4 完整版）、`seedance-prompt`、`kn-anime`（画风锚定）、`director-skill`（20 种导演风格索引），或当前选定的导演风格模块（`wong_kar_wai`、`shinkai_film`、`kubrick` 等 11 个）；按任务切片，只读最相关的一份，不要凭空写「电影感」这类空话。',
    '',
    videoSkillText(),
    '',
    '## 导演风格与画风锚定',
    '当前设置：导演风格 ' + (cfg.directorStyle || 'auto') + '（' + (DIRECTOR_STYLE_LABEL[cfg.directorStyle] || '') + '），画风锚定 ' + (cfg.artStyle || 'auto') + '（' + (ART_STYLE_LABEL[cfg.artStyle] || '') + '）。',
    '写视频/图片提示词前按任务切片用 `director_skill` 工具读完整原文（cinedance / kn-anime / director-skill / shinkai_film / intimacy-prompt），不要凭空写形容词；涉及亲密或尺度表达时先读 `intimacy-prompt` 并遵守其中硬底线与分档。当前风格要点：',
    directorStyleText(cfg.directorStyle) ? preview200(directorStyleText(cfg.directorStyle)) : 'auto（按剧情自选）',
    // 静态画格风格（表情包贴纸/四格漫画）只用于生图，视频系统提示不注入其静态原文
    (cfg.artStyle === 'anime_meme' || cfg.artStyle === 'anime_4koma')
      ? '静态画格风格（仅用于 doubao_draw；生成视频时按动态镜头要求重新安排，不套用透明底贴纸/固定分格）'
      : (artStyleText(cfg.artStyle) ? preview200(artStyleText(cfg.artStyle)) : 'auto（不锁定）'),
    '',
    '## 自有参考库目录',
    catalogText(lib),
  ]
  return safe(lines.join('\n'))
}
