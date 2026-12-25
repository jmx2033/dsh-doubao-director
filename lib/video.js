/**
 * dsh-doubao-director —— 豆包 CDP 视频生成（文生视频）。
 *
 * 豆包 2.40 视频是「对话式 + 二次文字确认」（2026-12-21 实测）：
 *   ① 输入框发「生成视频：{prompt}」→ 出确认方案气泡（模型 seedance 2.0 mini / 时长 / 比例）
 *   ② 再发一条「确认」文字 → 后台生成（约 130s，seedance 免费）
 *   ③ 生成完成后视频进「图片与视频」产物面板（懒加载）→ 点开面板触发 mp4 加载
 *   ④ 网络层监听抓 douyinvod.com 的 mp4 URL → 下载（带水印 lr=video_gen_watermark_dyn）
 *
 * 只 import node: 内置模块与同目录文件。
 */
import { existsSync, mkdirSync, readFileSync, unlinkSync, writeFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { spawnSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'

const HERE = path.dirname(fileURLToPath(import.meta.url))
import {
  connect, downloadImage, evaluateWithReconnect, sendWithReconnect, attachVideoSniffer, CHAT_URL_MARK, imageSize,
} from './cdp.js'
import { directorRoot, getConfig } from './store.js'
import { styleLines } from './styles.js'

const sleep = (ms) => new Promise((r) => setTimeout(r, ms))

function newId(prefix) {
  const d = new Date()
  const stamp = `${String(d.getFullYear()).slice(2)}${String(d.getMonth() + 1).padStart(2, '0')}${String(d.getDate()).padStart(2, '0')}-${String(d.getHours()).padStart(2, '0')}${String(d.getMinutes()).padStart(2, '0')}${String(d.getSeconds()).padStart(2, '0')}`
  return `${prefix}${stamp}-${Math.random().toString(36).slice(2, 8)}`
}

async function currentConversationId(state) {
  const href = await evaluateWithReconnect(state, 'location.href').catch(() => '')
  const m = String(href || '').match(/\/chat\/(\d+)/)
  return m ? m[1] : null
}

function readSessionId(file) {
  try { const j = JSON.parse(readFileSync(file, 'utf8')); return j?.id ? String(j.id) : null } catch { return null }
}
function writeSessionId(file, id) {
  try {
    mkdirSync(path.dirname(file), { recursive: true })
    writeFileSync(file, JSON.stringify({ id: String(id), at: new Date().toISOString() }, null, 2))
  } catch {}
}

/** 打开或新建出图/出视频专用会话（与 draw 共用同一个 sessionFile）。 */
async function ensureSession(state, sessionFile) {
  const saved = readSessionId(sessionFile)
  if (saved) {
    const cur = await currentConversationId(state)
    if (cur === saved) return saved
    await sendWithReconnect(state, 'Page.navigate', { url: `doubao://${CHAT_URL_MARK}/${saved}` }).catch(() => {})
    await sleep(2600)
    if (await currentConversationId(state) === saved) return saved
  }
  const before = await evaluateWithReconnect(state, 'location.href').catch(() => '')
  const clicked = await evaluateWithReconnect(state, `(() => {
    const c = [...document.querySelectorAll('div,a,button')].filter((el) => {
      const r = el.getBoundingClientRect()
      if (!(r.width > 0 && r.height > 0)) return false
      const t = (el.innerText || '').trim()
      return t === '新对话' || t.startsWith('新对话 ') || t.startsWith('新对话\\n')
    })
    if (!c.length) return false
    c[c.length - 1].click(); return true
  })()`).catch(() => false)
  if (!clicked) {
    for (const type of ['keyDown', 'keyUp']) {
      await sendWithReconnect(state, 'Input.dispatchKeyEvent', { type, key: 'K', code: 'KeyK', windowsVirtualKeyCode: 75, modifiers: 10 }).catch(() => {})
    }
  }
  for (let i = 0; i < 25; i++) {
    await sleep(400)
    const href = await evaluateWithReconnect(state, 'location.href').catch(() => '')
    if (href !== before) break
  }
  return null
}

/**
 * 参考图画幅兜底（2026-12-22 实测）：豆包按参考图比例定「比例」（如 1536x1024 的 3:2 生图），
 * 而 seedance 2.0 mini 图生视频不支持 3:2 → 报参数错误。平台支持的 6 种画幅之外的图，
 * 上传前用 ffmpeg 加边（不裁内容）归一化到 16:9（横）/ 9:16（竖）。
 */
const GEN_RATIOS = [16 / 9, 9 / 16, 4 / 3, 3 / 4, 1, 21 / 9]

/** 给定比例的目标像素尺寸（宽/高至少 720）。 */
function aspectDims(aspect) {
  const [a, b] = String(aspect).split(':').map(Number)
  const r = a / b
  return r >= 1 ? { w: 1280, h: Math.round(1280 / r) } : { w: Math.round(1280 * r), h: 1280 }
}

/**
 * 参考图画幅归一化：
 * - 指定了 videoAspect（非 auto）→ 参考图朝该比例对齐（加边不裁内容）——避免「用户要 9:16 但图被归成 16:9」；
 * - videoAspect=auto → 只动不支持的标准画幅（按原图横竖 → 16:9 / 9:16）。
 * 每生成一张临时图就 onTemp(dst)（中途异常时由调用方 finally 清理已生成的前几张）。
 */
export function normalizeRefAspect(files, { videoAspect = 'auto', onTemp, tmpDirs } = {}) {
  if (!files?.length) return files
  const ffmpeg = getConfig().ffmpeg
  const desired = videoAspect && videoAspect !== 'auto' && /^\d+:\d+$/.test(videoAspect) ? videoAspect : ''
  const out = []
  // 临时目录候选：调用方给的优先，最后无条件追加插件目录内的兜底（ffmpeg 子进程在受限沙箱下可能只能写工作区）
  const candidates = Array.isArray(tmpDirs) && tmpDirs.length ? tmpDirs.filter(Boolean) : [os.tmpdir(), path.join(directorRoot(), 'tmp')]
  const dirs = candidates.map((d) => (d === os.tmpdir() ? path.join(d, 'doubao-director-refs') : d))
  dirs.push(path.join(HERE, '..', '.doubao-director-refs'))
  for (const f of files) {
    let sz = null
    try { sz = imageSize(f) } catch {}
    if (!sz || !sz.w || !sz.h) { out.push(f); continue }
    const ratio = sz.w / sz.h
    const target = desired || (GEN_RATIOS.some((r) => Math.abs(ratio - r) / r < 0.04) ? '' : (ratio >= 1 ? '16:9' : '9:16'))
    if (!target) { out.push(f); continue }
    const [ta, tb] = target.split(':').map(Number)
    if (Math.abs(ratio - ta / tb) / (ta / tb) < 0.04) { out.push(f); continue }
    const { w, h } = aspectDims(target)
    const vf = `scale=${w}:${h}:force_original_aspect_ratio=decrease,pad=${w}:${h}:(ow-iw)/2:(oh-ih)/2:color=black`
    let dst = ''
    let lastErr = ''
    for (const dir of dirs) {
      try { mkdirSync(dir, { recursive: true }) } catch {}
      const cand = path.join(dir, `ref-${Date.now()}-${Math.random().toString(36).slice(2, 8)}.jpg`)
      // ffmpeg 9 的 image2 muxer 写单张 jpg 需要 -update 1（否则报 image sequence pattern / Permission denied）
      const r = spawnSync(ffmpeg, ['-y', '-i', f, '-vf', vf, '-frames:v', '1', '-update', '1', '-q:v', '2', cand], { windowsHide: true, timeout: 60000 })
      if (r.status === 0 && existsSync(cand)) {
        dst = cand
        try { if (typeof onTemp === 'function') onTemp(cand) } catch {}
        break
      }
      try { unlinkSync(cand) } catch {}
      lastErr = String(r.stderr || '').slice(-200)
    }
    if (!dst) {
      throw new Error(`参考图 ${path.basename(f)} 画幅 ${sz.w}x${sz.h}（${ratio.toFixed(2)}:1）图生视频不支持，且 ffmpeg 加边归一化失败：${lastErr}`)
    }
    out.push(dst)
  }
  return out
}

/**
 * 上传参考图到豆包（首帧图生视频 / 多参考图）。
 * 用 CDP 的 DOM.setFileInputFiles 塞进隐藏的 input[type=file]（支持 multiple）。
 * @param {string[]} files 本地绝对路径（1~多张）
 */
async function uploadRefImages(state, files) {
  if (!files?.length) return 0
  // 刚拉起/刚切会话时页面可能还没渲染出上传入口 → 轮询等待最多 20s
  let target = null
  const deadline = Date.now() + 20000
  for (;;) {
    try {
      const doc = await state.session.send('DOM.getDocument', { depth: -1 })
      const q = await state.session.send('DOM.querySelectorAll', {
        nodeId: doc.root.nodeId, selector: 'input[type="file"]',
      })
      for (const nodeId of q.nodeIds || []) {
        try {
          const attrs = await state.session.send('DOM.getAttributes', { nodeId })
          const accept = String(attrs.attributes?.[attrs.attributes.indexOf('accept') + 1] ?? '')
          if (/png|jpe?g|webp|image/i.test(accept)) { target = nodeId; break }
        } catch {}
      }
    } catch {}
    if (target) break
    if (Date.now() > deadline) throw new Error('没找到支持图片的上传入口（等了 20s，页面可能没停在对话页）')
    await sleep(600)
  }

  // 记录上传前的 blob 缩略图数，只认本轮新增的
  const before = await evaluateWithReconnect(state, `document.querySelectorAll('img[src^="blob:"]').length`).catch(() => 0)
  await state.session.send('DOM.setFileInputFiles', {
    nodeId: target, files: files.map(String),
  })
  // 与 draw.js 同款双判据：blob 增加 或 页面尾文出现上传文件名（豆包有时复用 blob 缩略图）
  for (let i = 0; i < 36; i++) {
    await sleep(500)
    const st = await evaluateWithReconnect(state, `JSON.stringify({
      blobs: document.querySelectorAll('img[src^="blob:"]').length,
      tail: (document.body?.innerText || '').slice(-500)
    })`).catch(() => '{}')
    let cur = { blobs: before, tail: '' }
    try { cur = JSON.parse(st || '{}') } catch {}
    if ((cur.blobs || 0) - before >= files.length) return files.length
    if (files.some((f) => String(cur.tail || '').includes(path.basename(String(f))))) return files.length
  }
  throw new Error(`参考图上传未确认完成（等待 18s 没看到 ${files.length} 张新缩略图），已中止以免生成出不相关的视频`)
}

/** 填提示词并回车发送。等输入框出现（页面导航后可能异步渲染）。 */
async function submitPrompt(state, text) {
  let ok = false
  const deadline = Date.now() + 12000
  while (Date.now() < deadline) {
    ok = await evaluateWithReconnect(state, `(() => {
      const el = document.querySelector('div.tiptap.ProseMirror, [contenteditable="true"]')
      if (!el) return false
      el.focus()
      try { const s=getSelection(),r=document.createRange(); r.selectNodeContents(el); s.removeAllRanges(); s.addRange(r); document.execCommand('delete',false,null) } catch {}
      return true
    })()`).catch(() => false)
    if (ok) break
    await sleep(600)
  }
  if (!ok) throw new Error('找不到豆包输入框（页面结构可能变了，或豆包没停在聊天页）')
  await sendWithReconnect(state, 'Input.insertText', { text })
  await sleep(500)
  for (const type of ['keyDown', 'keyUp']) {
    await sendWithReconnect(state, 'Input.dispatchKeyEvent', { type, key: 'Enter', code: 'Enter', windowsVirtualKeyCode: 13, nativeVirtualKeyCode: 13 })
  }
}

// 豆包确认文案有两种：「是否按以上参数开始生成视频？」「回复“确认”即开始生成。」
const CONFIRM_MARK = '是否按以上参数开始生成视频'
const CONFIRM_RE = /是否按以上参数开始生成视频|回复\s*[“"']?确认[”"']?\s*即开始生成/
const SUPPORTED_VIDEO_ASPECTS = ['16:9', '9:16', '4:3', '3:4', '1:1', '21:9']
const STARTED_RE = /已开始生成|已开始重新生成|已开始工作|开始生成这段|视频已生成/
const FAIL_RE = /生成失败|额度不足|次数已用完|需要开通订阅|免费体验套餐不支持|不支持创作功能/
const SUBSCRIPTION_RE = /需要开通订阅|免费体验套餐不支持|不支持创作功能/
const failMessage = (t) => SUBSCRIPTION_RE.test(t)
  ? '豆包视频被订阅/套餐限制：当前免费体验套餐不支持视频创作，需要先开通豆包会员；本次未生成视频。'
  : '豆包视频生成失败：' + String(t).slice(-200)

/** 从确认文案里读 模型/时长/比例（在确认标记前面找）。 */
function parseConfirmInfo(text) {
  const t = String(text || '')
  const m = [...t.matchAll(new RegExp(CONFIRM_RE.source, 'g'))].pop()
  if (!m) return {}
  const i = m.index
  const s = t.slice(Math.max(0, i - 800), i + m[0].length)
  return {
    aspect: (s.match(/比例[：:]\s*([0-9]+:[0-9]+)/) || [])[1] || '',
    model: ((s.match(/模型[：:]\s*([^\n•]+)/) || [])[1] || '').trim(),
    seconds: Number((s.match(/时长[：:]\s*(\d+)\s*秒/) || [])[1] || 0),
  }
}

/**
 * 按配置拼指令（豆包确认方案据此定参数）。
 * 铁律（参考 CINEDANCE / ai-film-skills / seedance-prompt）：
 *  - 空间与物理指令优先于风格形容词；
 *  - UI 参数（比例/时长/模型）单独放参数区，不混进画面描述；
 *  - @Image 标签只保留活跃项，明确可转移 / 严禁转移。
 */
export function buildDirective(refsCount, prompt, { videoModel, videoSeconds, videoAspect, directorStyle, artStyle } = {}) {
  const params = []
  if (videoAspect && videoAspect !== 'auto') params.push(`比例 ${videoAspect}`)
  if (Number(videoSeconds) > 0) params.push(`时长 ${Math.round(Number(videoSeconds))} 秒`)
  if (videoModel) params.push(`模型 ${String(videoModel).trim()}`)
  // 明确「生成视频 / 动态视频」，避免豆包把指令归到「生成图片」或对话修改
  const base = refsCount
    ? `视频生成：以${refsCount > 1 ? '这些图' : '这张图'}为首帧/参考，生成一段动态视频（不是静态图片）`
    : '视频生成：生成一段动态视频（不是静态图片）'
  const lines = [`${base}。【空间与动作指令】${String(prompt).trim()}`]
  if (refsCount > 0) {
    lines.push(`【参考图角色契约（仅活跃 @Image1..@Image${refsCount}）】@Image1 控制人物身份与服装（可转移：长相、发型发色、服饰款式）；若有多张，@Image2 起按上传顺序各控一项（场景/道具/运镜）。严禁转移：姿势、表情、镜头角度、构图、光线与背景。`)
  }
  // 视频指令把「视频生成」意图和空间动作放最前；风格用仍可执行的静态构图/光线节选，
  // 完整原文（含剪辑/声音/示例）由系统提示 + director_skill 提供，避免 10KB 原文压过任务识别
  // 表情包贴纸 / 四格漫画是静态画格语法，不原样注入视频指令，避免把「透明底贴纸/固定分格」误当动态要求
  const STILL_ONLY_ART = new Set(['anime_meme', 'anime_4koma'])
  const styles = styleLines({ directorStyle, artStyle: STILL_ONLY_ART.has(artStyle) ? 'auto' : artStyle }, { forImage: true })
  if (STILL_ONLY_ART.has(artStyle)) {
    styles.push(refsCount
      ? '【静态画风锚定】保持参考图的表情包/漫画画风质感与角色一致，画面按动态镜头要求重新安排'
      : '【静态画风锚定】保留表情包/漫画的线条与配色质感，画面按动态镜头要求重新安排')
  }
  if (styles.length) lines.push(...styles)
  if (params.length) lines.push(`【生成参数】${params.join('，')}`)
  return lines.join('\n')
}

/**
 * 二次确认：豆包出确认方案后，再发一条「确认」文字（2026-12-21 用户实测澄清——
 * 界面上那个「确认」是用户手打发送的消息，不是按钮）。发完即开始后台生成。
 */
async function sendConfirm(state) {
  await submitPrompt(state, '确认')
}

/** 取 tail 里 needle（含）之后的部分；needle 不在 tail 里 → ''（继续等，不能拿整段尾文去匹配历史文案）。 */
export function textAfterAnchor(tail, needle) {
  const t = String(tail || '')
  if (!needle) return t
  const i = t.lastIndexOf(needle)
  return i < 0 ? '' : t.slice(i)
}

/**
 * 取「提交前页面」之后的新增文本。
 * 页面只在末尾追加 → 先做全文前缀比对（最准）；前缀对不上（文本被截断/改写）再回退到尾部 160 字锚点。
 */
export function newTextSince(before, tail, anchorLen = 160) {
  const b = String(before || '')
  const t = String(tail || '')
  if (!b) return t
  if (t.startsWith(b)) return t.slice(b.length)
  const anchor = b.slice(-anchorLen)
  const i = t.lastIndexOf(anchor)
  return i < 0 ? '' : t.slice(i + anchor.length)
}

/** 对话区文本（只取消息列表容器，排除侧栏/页脚等框架文本）；找不到容器返回空，绝不回退整页。 */
async function fullText(state) {
  const t = await evaluateWithReconnect(state, `(() => {
    const el = document.querySelector('[class*="message-list"]')
    return (el && el.innerText) || ''
  })()`).catch(() => '')
  return String(t || '')
}

/** 统计文本里某个正则出现次数（虚拟化导致 delta 对不上时的兜底判据）。 */
function countOf(re, text) {
  const m = String(text || '').match(new RegExp(re.source, 'g'))
  return m ? m.length : 0
}

/** 等本轮新增文本里出现 ready（或 fail）；before = 提交前的对话区文本。 */
async function pollNewText(state, before, { timeoutMs = 60000, ready = null, fail = FAIL_RE } = {}) {
  const deadline = Date.now() + timeoutMs
  const readyBase = ready ? countOf(ready, before) : 0
  const failBase = fail ? countOf(fail, before) : 0
  while (Date.now() < deadline) {
    await sleep(1000)
    const text = await fullText(state)
    const delta = newTextSince(before, text)
    // 判据一：本轮新增文本里出现标记
    if (delta) {
      if (fail && fail.test(delta)) throw new Error(failMessage(delta))
      if (ready && ready.test(delta)) return delta
    }
    // 判据二：标记出现次数比提交前多（消息列表虚拟化、delta 对不上时兜底）
    if (fail && countOf(fail, text) > failBase) throw new Error(failMessage(text))
    if (ready && countOf(ready, text) > readyBase) return text.slice(-800)
  }
  return ''
}

/** 等"视频已生成"文字出现（后台生成完成）；本轮新增文本或标记计数增加都算。 */
async function waitVideoDone(state, before, { timeoutMs = 240000, pollMs = 2000 } = {}) {
  const DONE_RE = /视频已生成|已完成工作|视频生成完成/
  const doneBase = countOf(DONE_RE, before)
  const failBase = countOf(FAIL_RE, before)
  const deadline = Date.now() + timeoutMs
  while (Date.now() < deadline) {
    await sleep(pollMs)
    const text = await fullText(state)
    const zone = newTextSince(before, text)
    // 先查失败再查成功：豆包失败气泡也带「已完成工作」，不能把订阅限制误判成生成完成
    if (zone) {
      if (FAIL_RE.test(zone)) throw new Error(failMessage(zone))
      if (DONE_RE.test(zone)) return true
    }
    if (countOf(FAIL_RE, text) > failBase) throw new Error(failMessage(text))
    if (countOf(DONE_RE, text) > doneBase) return true
  }
  return false
}

/** 点开「图片与视频」产物面板，触发 mp4 懒加载；若已有 video 元素则不重复点击（避免把面板关上）。 */
async function openMediaPanel(state) {
  return await evaluateWithReconnect(state, `(() => {
    const vids=[...document.querySelectorAll('video')].filter(v=>v.src||v.currentSrc);
    if(vids.length) return true;
    const els=[...document.querySelectorAll('button,[class*=mediaGridItem],[aria-label]')].filter(el=>{
      const t=(el.innerText||'')+' '+(el.getAttribute('aria-label')||'');
      const r=el.getBoundingClientRect();
      return r.width>0 && /图片与视频|mediaGridItem/.test(t + String(el.className||''));
    });
    if(!els.length) return false; els[els.length-1].click(); return true;
  })()`).catch(() => false)
}

/** DOM 里没有 video 时，逐个点产物格子触发懒加载。 */
async function pokeMediaItems(state) {
  return await evaluateWithReconnect(state, `(() => {
    const items=[...document.querySelectorAll('[class*=mediaGridItem]')].filter(e=>e.getBoundingClientRect().width>0);
    for(const it of items.slice(-4)) it.click();
    return items.length;
  })()`).catch(() => 0)
}

/**
 * 从页面的 <video> 元素读 src（产物面板打开后，无水印流会挂成第二个 video）。
 * 2026-12-21 实测：同一视频有两个 video 元素——带水印(video_gen_watermark_dyn) + 无水印(lr=unwatermarked)。
 */
async function readVideoSrcsFromDom(state) {
  const val = await evaluateWithReconnect(state,
    `JSON.stringify([...document.querySelectorAll('video')].map(v=>v.src||v.currentSrc||'').filter(Boolean))`
  ).catch(() => '[]')
  try { return JSON.parse(val || '[]') } catch { return [] }
}

/** 判定 URL 是否无水印流。 */
function isNoWatermark(u) { return /unwatermarked/i.test(u) && !/watermark_dyn/i.test(u) }

/**
 * 从候选 URL 里挑一个（排除 baseline）。优先无水印流（lr=unwatermarked），带水印兜底。
 * 接受 .src = 网络抓到的 URL 数组 + DOM 读到的 video src，合并去重。
 */
function pickFreshVideoUrl(seen, baseline, domSrcs = []) {
  const before = new Set(baseline || [])
  const all = seen.filter((u) => /video_mp4|\.mp4|douyinvod|doubao\.com|douyinvod/i.test(u) && !/\.js|\.css/i.test(u))
  const fresh = all.filter((u) => !before.has(u))
  // DOM 里的 <video> 是当前页面正在展示的产物；若本轮 sniff 没拿到新 URL，允许直接用 DOM 最新一条
  const pool = fresh.length ? fresh : domSrcs.filter((u) => /douyinvod|doubao\.com/i.test(u))
  if (!pool.length) return ''
  const noWm = pool.filter(isNoWatermark)
  if (noWm.length) return noWm[noWm.length - 1]
  const wm = pool.filter((u) => /watermark_dyn/i.test(u))
  return (wm.length ? wm : pool)[wm.length ? wm.length - 1 : pool.length - 1]
}

/**
 * 主入口：文生视频 / 首帧图生视频一次。
 * @param {object} opts { prompt, ref_images, outDir, sessionFile, port, appExe, timeoutMs }
 */
export async function generateVideo({ prompt, ref_images, videoModel = '', videoSeconds = 0, videoAspect = 'auto', directorStyle = 'auto', artStyle = 'auto', outDir, sessionFile, port, appExe, timeoutMs = 300000 } = {}) {
  if (!prompt || !String(prompt).trim()) throw new Error('prompt 不能为空')
  const refs = Array.isArray(ref_images) ? ref_images.filter((p) => typeof p === 'string' && p.trim()) : []
  const started = Date.now()
  const state = { session: null, connectOpts: { port, appExe } }
  state.session = await connect(state.connectOpts)
  let sniffer = null
  let tempRefs = [] // 画幅归一化产生的临时参考图（上传后清）
  try {
    await ensureSession(state, sessionFile)

    // 网络层监听所有 target 的 mp4（视频 URL 不在 DOM，且渲染在产物面板，靠网络抓最稳）
    sniffer = await attachVideoSniffer(port)
    await sleep(1000)
    // 旧视频避让：提交前已加载的 mp4 = 网络已抓到的 + 页面 DOM 里已有的 video src。
    // 复用会话时旧视频可能只留在 DOM、不再触发网络响应，必须把 DOM src 也算进基线，否则会误选上一段视频。
    const preDomSrcs = await readVideoSrcsFromDom(state)
    const baseline = [...new Set([...sniffer.seen(), ...preDomSrcs])]

    // ① 有参考图则先上传（首帧图生视频 / 多参考图），再发指令
    if (refs.length) {
      const prepared = normalizeRefAspect(refs, { videoAspect, onTemp: (p) => tempRefs.push(p), tmpDirs: [os.tmpdir(), path.join(directorRoot(), 'tmp'), outDir] })
      await uploadRefImages(state, prepared)
    }
    const directive = buildDirective(refs.length, String(prompt), { videoModel, videoSeconds, videoAspect, directorStyle, artStyle })
    // 基准：提交前的页面尾部文本；之后所有判定只看「本轮新增文本」，重复 prompt/历史同名消息不会误命中
    const beforeSubmit = await fullText(state)
    await submitPrompt(state, directive)

    // ② 等确认方案 → 比例不支持时自动降级 → 二次输入「确认」
    const zone1 = await pollNewText(state, beforeSubmit, { timeoutMs: 60000, ready: CONFIRM_RE })
    if (!zone1) throw new Error('豆包没有给出视频生成确认方案（可能没识别为视频任务，或页面结构变了）。')
    let confirmInfo = parseConfirmInfo(zone1)
    let degradedAspect = ''
    let needConfirm = true
    if (confirmInfo.aspect && !SUPPORTED_VIDEO_ASPECTS.includes(confirmInfo.aspect)) {
      // 豆包自己定了不支持的画幅（如 3:2）→ 自动降级（按横竖挑 16:9 / 9:16）再走确认
      const [w, h] = String(confirmInfo.aspect).split(':').map(Number)
      const fallback = w < h ? '9:16' : '16:9'
      const degradeMsg = `比例改成 ${fallback}，其他参数不变`
      const beforeDegrade = await fullText(state)
      await submitPrompt(state, degradeMsg)
      const zone2 = await pollNewText(state, beforeDegrade, {
        timeoutMs: 60000,
        ready: new RegExp(CONFIRM_RE.source + '|' + STARTED_RE.source),
      })
      if (!zone2) throw new Error(`豆包确认方案的比例 ${confirmInfo.aspect} 图生视频不支持，自动改成 ${fallback} 后没有给出新的确认方案。`)
      if (CONFIRM_RE.test(zone2)) {
        confirmInfo = parseConfirmInfo(zone2)
        if (confirmInfo.aspect && !SUPPORTED_VIDEO_ASPECTS.includes(confirmInfo.aspect)) {
          throw new Error(`豆包确认方案的比例 ${confirmInfo.aspect} 图生视频不支持（已尝试自动改成 ${fallback} 仍是 ${confirmInfo.aspect}）。请在 设置 → 豆包导演 里指定视频比例或模型。`)
        }
      } else {
        // 豆包把「改比例」这条消息当作确认，直接开始生成 → 不再发「确认」
        needConfirm = false
        confirmInfo = { aspect: fallback, model: confirmInfo.model, seconds: confirmInfo.seconds }
      }
      degradedAspect = fallback
    }
    if (needConfirm) await sendConfirm(state)

    // ③ 等后台生成完成（基准仍是提交前；只看新增文本）
    if (!await waitVideoDone(state, beforeSubmit, { timeoutMs: timeoutMs })) {
      throw new Error('豆包视频生成超时。')
    }

    // ④ 点开「图片与视频」产物面板触发 mp4 懒加载，再抓 URL。
    // 候选 = 网络监听 + 页面 <video> 元素 src（无水印流挂在第二个 video）。
    // 策略：先等无水印流（最多 25s），超时才退回带水印流。
    await sniffer.rescan?.()
    await openMediaPanel(state)
    let url = ''
    let fallback = ''
    const noWmDeadline = Date.now() + 25000 // 最多等 25s 的无水印流
    const hardDeadline = Date.now() + 40000 // 兜底等待任何 mp4 的上限
    while (Date.now() < hardDeadline) {
      const domSrcs = await readVideoSrcsFromDom(state)
      const candidates = [...new Set([...sniffer.seen(), ...domSrcs])]
      const picked = pickFreshVideoUrl(candidates, baseline, domSrcs)
      if (picked && isNoWatermark(picked)) { url = picked; break }
      if (picked) fallback = picked // 持续更新为最新的本轮候选
      // 已过无水印等待窗口且已有兜底候选，不再空等
      if (fallback && Date.now() >= noWmDeadline) break
      await sniffer.rescan?.()
      await openMediaPanel(state)
      if (!domSrcs.length) await pokeMediaItems(state)
      await sleep(2000)
    }
    if (!url) url = fallback // 无水印流没等到，退回带水印
    if (!url) throw new Error('豆包视频已生成但没抓到 mp4 URL（产物面板未触发加载或改版）。')

    // 记 conversation id 供复用
    const convId = await currentConversationId(state)
    if (convId && sessionFile) writeSessionId(sessionFile, convId)

    mkdirSync(outDir, { recursive: true })
    const id = newId('vid-')
    const file = path.join(outDir, `${id}.mp4`)
    const dl = await downloadImage(url, file, { timeoutMs: 120000 })
    return {
      ok: true,
      files: [dl.file],
      urls: [url],
      seconds: Math.round((Date.now() - started) / 100) / 10,
      provider: 'doubao-cdp',
      model: confirmInfo.model || 'seedance-2.0-mini',
      aspect: confirmInfo.aspect || '',
      degradedAspect,
    }
  } finally {
    for (const p of tempRefs) { try { unlinkSync(p) } catch {} }
    try { sniffer?.close() } catch {}
    state.session.close()
  }
}
