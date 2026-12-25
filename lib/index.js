/**
 * dsh-doubao-director —— 宿主半入口。
 *
 * doubao_draw：CDP 生图（子进程）；doubao_make_video：CDP 文生视频（子进程）。
 * 只 import node: 内置模块与同目录文件（本地 link 安装时裸包名解析不到宿主的包）。
 */
import { readFileSync } from 'node:fs'
import path from 'node:path'
import { appendHistory, bumpToday, compactHistory, ensureDirs, getConfig, loadConfig, outputsImageRoot, outputsVideoRoot, sessionPath, todayCountBypassHistory } from './store.js'
import { runDraw, runVideo } from './runner.js'
import { withDoubao, startIdleReaper, enable as enableRuntime, dispose as disposeRuntime } from './runtime.js'
import { createHandler, API_PREFIX } from './http.js'
import { generateWorkbuddyVideo } from './workbuddy.js'
import { guideText } from './prompt.js'
import { readSkill } from './skills.js'
import { composeDraw } from './compose.js'
import { scanAll } from './library.js'

export const name = 'doubao-director'
export const inject = ['tools', 'systemPrompt', 'webServer']

const LOOSE_OBJECT = { type: 'object', additionalProperties: true }

/** 是否允许 WorkBuddy 兜底：只放行「豆包 CDP 执行失败」，禁止放行准入拒绝（冷却/上限/usage fail-closed）。 */
const ACCOUNT_LIMIT_RE = /订阅|免费体验套餐不支持|额度不足|次数已用完/

export function shouldFallback(result, cfg = {}) {
  // 豆包账号侧订阅/额度限制：兜底也改变不了豆包状态，且会白烧 WorkBuddy 有限预算
  if (ACCOUNT_LIMIT_RE.test(String(result?.message || result?.error || ''))) return false
  return Boolean(result && result.ok === false && !result.gateRejected
    && cfg.fallbackEnabled !== false && typeof cfg.workbuddyKey === 'string' && cfg.workbuddyKey.trim())
}

/** DSH 的 loader 偶尔会把插件装配两次：同名工具重复注册时跳过。 */
function makeRegister(ctx, log) {
  return (def) => {
    try {
      return ctx.tools.register(def)
    } catch (error) {
      if (error instanceof Error && /already|duplicate|exists/i.test(error.message)) {
        log('warn', `doubao-director: 工具 ${def.name} 已注册，跳过重复注册`)
        return () => {}
      }
      throw error
    }
  }
}

const DRAW_PARAMS = {
  type: 'object',
  additionalProperties: false,
  required: ['prompt'],
  properties: {
    prompt: {
      type: 'string',
      description: '这张图的画面描述：谁在哪里、正在做什么、和周围的互动、构图与情绪重点。',
    },
    characters: { type: 'array', items: { type: 'string' }, description: '可选：自有库人物条目（id 或名字，可多张）。' },
    outfits: { type: 'array', items: { type: 'string' }, description: '可选：自有库服饰条目（id 或名字）。' },
    scene: { type: 'string', description: '可选：自有库场景条目（id 或名字）。' },
    props: { type: 'array', items: { type: 'string' }, description: '可选：自有库道具条目（id 或名字）。' },
    situation: { type: 'string', description: '可选：情境关键词（决定场景氛围、光线与搭配）。' },
    expression: { type: 'string', description: '可选：神态关键词（开心、害羞、困倦、委屈…）。' },
    pose: { type: 'string', description: '可选：动作关键词（抱膝坐、托腮、伸懒腰…）。' },
    shot: { type: 'string', description: '可选：镜头关键词（自拍、近景、全身、俯视…）。' },
    light: { type: 'string', description: '可选：光线关键词（午后暖阳、夜晚台灯、黄昏逆光…）。' },
    caption: { type: 'string', description: '可选：显示在图下面的一句配图说明。' },
    exact_brief: { type: 'boolean', description: '可选：精确 brief（已写清全部外观与风格）时设为 true，跳过自动参考图识别，只保留显式指定的库条目。' },
    user_requested: { type: 'boolean', description: '用户本轮明确要求出图时为 true（不受主动发图间隔限制）。' },
  },
}

function renderDraw(_args, value) {
  const v = value && typeof value === 'object' ? value : {}
  if (!v.ok) return [{ type: 'text', text: String(v.message || v.error || '没有生成图片。') }]
  const lines = [
    `豆包出图完成（${v.size || ''}${v.size ? ' · ' : ''}用时 ${v.seconds || 0} 秒），已经显示在对话里给用户看了。`,
    `文件：${(v.files || [])[0] || ''}`,
    '想让这一幕动起来？把上面的文件路径作为 doubao_make_video 的 from_image 传入即可（同一人物设定，首帧图生视频）。',
    '不用再向用户复述画面。',
    ...(v.usageWarning ? [v.usageWarning] : []),
  ]
  const blocks = [{ type: 'text', text: lines.join('\n') }]
  if (Array.isArray(v.attachments)) {
    for (const a of v.attachments) blocks.push({ type: 'image', attachment: a })
  }
  return blocks
}

function renderVideo(_args, value) {
  const v = value && typeof value === 'object' ? value : {}
  if (!v.ok) return [{ type: 'text', text: String(v.message || v.error || '没有生成视频。') }]
  const viaWorkbuddy = v.provider === 'workbuddy'
  const lines = [
    `${viaWorkbuddy ? 'WorkBuddy 视频已生成' : '豆包视频已生成'}（${v.model || (viaWorkbuddy ? 'cn:minimax-video-h3' : 'seedance')} · ${v.seconds || 0} 秒），文件已保存：`,
    (v.files || [])[0] || '',
    viaWorkbuddy ? '由 WorkBuddy 网关生成（豆包 CDP 失败后的兜底）。' : '视频带「豆包AI生成」水印（豆包 2.40 免费额度）。',
  ]
  const blocks = [{ type: 'text', text: lines.join('\n') }]
  if (Array.isArray(v.attachments)) {
    for (const a of v.attachments) blocks.push({ type: 'file', attachment: a })
  }
  return blocks
}

export function apply(ctx) {
  ensureDirs()
  loadConfig()

  const logger = (() => {
    try { return typeof ctx.logger === 'function' ? ctx.logger('doubao-director') : ctx.logger } catch { return null }
  })()
  const log = (level, msg) => { try { logger?.[level]?.(msg) } catch {} }
  const register = makeRegister(ctx, log)
  compactHistory()
  const lastCallBySession = new Map() // 主动调用冷却：每会话上一次准入通过（开始生成）的时间

  // ---- 生成记录（history.jsonl；设置页可看/删/重试） ---------------------------
  function recordHistory(entry) { try { appendHistory(entry) } catch {} }

  async function doDraw(args, exec) {
    const cfg = getConfig()
    if (!cfg.enabled) return { ok: false, message: '豆包导演插件已在设置里关闭，本次没有出图。' }
    const a = args && typeof args === 'object' ? args : {}
    const prompt = String(a.prompt ?? '').trim()
    if (!prompt) return { ok: false, message: 'prompt 不能为空：写一下这张图要画什么。' }

    // 三档生图策略：manual 仅点名；balanced/proactive 按冷却主动出图
    if (cfg.drawPolicy === 'manual' && a.user_requested !== true && exec?.retry !== true) {
      return { ok: false, message: '豆包生图当前设为「仅点名」策略：用户明确说「用豆包生图」时请带 user_requested: true；日常生图请用 image_generate。' }
    }
    const sessionId = String(exec?.agent?.session?.header?.id ?? exec?.agent?.id ?? '')
    const composed = composeDraw(a, scanAll(), cfg)
    const gateDraw = () => {
      const c = getConfig()
      if (exec?.retry !== true && a.user_requested !== true && c.cooldownMin > 0 && sessionId) {
        const last = lastCallBySession.get(sessionId) || 0
        const gapMin = (Date.now() - last) / 60000
        if (last > 0 && gapMin < c.cooldownMin) {
          return { ok: false, gateRejected: true, message: `主动出图冷却中：距上一次才 ${gapMin.toFixed(1)} 分钟（至少间隔 ${c.cooldownMin} 分钟）。用户明确要图时带 user_requested: true 不受限制。` }
        }
      }
      if (exec?.retry !== true && sessionId) lastCallBySession.set(sessionId, Date.now())
      return null
    }

    let result
    try {
      result = await withDoubao(cfg, () => runDraw({
        prompt: composed.prompt,
        refImages: composed.refImages,
        drawAspect: cfg.drawAspect,
        drawModel: cfg.drawModel,
        outDir: outputsImageRoot(),
        sessionFile: sessionPath(),
        port: cfg.cdpPort,
        appExe: cfg.appExe,
        timeoutMs: cfg.timeoutMs,
      }, { signal: exec?.signal, timeoutMs: cfg.timeoutMs + 150000 }), { before: gateDraw })
    } catch (e) {
      result = { ok: false, error: String(e?.message || e) }
    }
    if (result?.gateRejected) return { ok: false, message: result.message }

    if (!result?.ok) {
      const message = result?.error || '豆包没有返回图片。'
      recordHistory({ tool: 'doubao_draw', ok: false, prompt, error: message, status: 'failed' })
      return { ok: false, message }
    }
    const value = {
      ok: true,
      files: result.files,
      urls: result.urls,
      size: result.size,
      seconds: result.seconds,
      caption: String(a.caption ?? '').slice(0, 300),
    }
    // 让对话里显示图片块（与 image-studio 同样的附件机制）
    try {
      const attachments = typeof ctx.get === 'function' ? ctx.get('attachments') : undefined
      if (attachments && typeof attachments.saveImages === 'function' && value.files.length) {
        const refs = await attachments.saveImages(value.files.slice(0, 1).map((f) => ({
          data: readFileSync(f),
          mediaType: f.endsWith('.jpg') || f.endsWith('.jpeg') ? 'image/jpeg' : f.endsWith('.webp') ? 'image/webp' : 'image/png',
          name: path.basename(f),
        })))
        value.attachments = JSON.parse(JSON.stringify(refs))
      }
    } catch (e) {
      log('warn', `doubao-director: 附件保存失败，模型只收到文字结果：${e?.message || e}`)
    }
    // 今日生成状态卡计数：写盘失败时写进日志并附 warning，不静默吞掉（图已生成，仍正常返回）
    try { bumpToday('doubao_draw', 1) }
    catch (e) {
      log('warn', `doubao-director: 今日用量计数写入失败：${e?.message || e}`)
      value.usageWarning = '今日用量计数写入失败：' + String(e?.message || e)
    }
    value.imageRef = (value.files || [])[0] || '' // 供 doubao_make_video 的 from_image 直接复用（导演一体化）
    recordHistory({ tool: 'doubao_draw', ok: true, prompt, refImages: composed.refImages, files: value.files, size: value.size, seconds: value.seconds, status: 'ok' })
    return value
  }

  async function doVideo(args, exec) {
    const cfg = getConfig()
    if (!cfg.enabled) return { ok: false, message: '豆包导演插件已在设置里关闭，本次没有出视频。' }
    const a = args && typeof args === 'object' ? args : {}
    const prompt = String(a.prompt ?? '').trim()
    if (!prompt) return { ok: false, message: 'prompt 不能为空：写一下这段视频要画什么。' }

    const sessionId = String(exec?.agent?.session?.header?.id ?? exec?.agent?.id ?? '')
    // 限流准入在 withDoubao 的队内 before 钩子执行：并发调用严格串行判定，不会一起通过。
    // 每日配额存 usage.json（独立于 history.jsonl，删记录不重置配额）；准入通过即预留 1 次。
    const gate = () => {
      const c = getConfig()
      // 准入拒绝统一带 gateRejected:true：execute 据此直接返回，绝不进入 WorkBuddy fallback（否则可绕过冷却/上限/usage fail-closed）
      const reject = (message) => ({ ok: false, gateRejected: true, message })
      if (exec?.retry !== true && a.user_requested !== true && c.cooldownMin > 0 && sessionId) {
        const last = lastCallBySession.get(sessionId) || 0
        const gapMin = (Date.now() - last) / 60000
        if (last > 0 && gapMin < c.cooldownMin) {
          return reject(`主动发视频冷却中：距上一次才 ${gapMin.toFixed(1)} 分钟（至少间隔 ${c.cooldownMin} 分钟）。这次先不发；如果是用户明确要视频，请带 user_requested: true。`)
        }
      }
      // 读/写 usage 失败一律 fail-closed（拒绝调用），不能静默放行突破每日上限
      let used = 0
      try { used = todayCountBypassHistory('doubao_make_video') }
      catch (e) { return reject('无法读取今日用量计数（已拒绝以防超额）：' + String(e?.message || e)) }
      if (exec?.retry !== true && c.dailyLimit > 0 && used >= c.dailyLimit) {
        return reject(`今日豆包视频已达上限 ${c.dailyLimit} 次（可在 设置 → 豆包导演 调整每日上限）。`)
      }
      // 准入即占位：冷却时间与每日配额都在队内通过时立刻预留，避免 WorkBuddy fallback（队列外）期间下一个调用提前通过冷却
      if (exec?.retry !== true) {
        if (sessionId) lastCallBySession.set(sessionId, Date.now())
        try { bumpToday('doubao_make_video', 1) }
        catch (e) { return reject('无法写入今日用量计数（已拒绝以防超额）：' + String(e?.message || e)) }
      }
      return null
    }

    // from_image 排首位作为 @Image1 首帧；与 ref_images 重复的路径去重（@标签只保留活跃项）
    const refImages = [...new Set([
      ...(typeof a.from_image === 'string' && a.from_image.trim() ? [a.from_image.trim()] : []),
      ...(Array.isArray(a.ref_images) ? a.ref_images.filter((p) => typeof p === 'string' && p.trim()).map((p) => p.trim()) : []),
    ])]
    // 宿主侧串行 + 确保豆包就绪（取代文件锁，无跨进程竞态）。
    // ensureDoubao 抛异常（启动失败/无豆包）也要走兜底，所以包 try/catch 统一成 result。
    let result
    try {
      result = await withDoubao(cfg, () => runVideo({
        prompt,
        ref_images: refImages,
        videoModel: cfg.videoModel,
        videoSeconds: cfg.videoSeconds,
        videoAspect: cfg.videoAspect,
        directorStyle: cfg.directorStyle,
        artStyle: cfg.artStyle,
        outDir: outputsVideoRoot(),
        sessionFile: sessionPath(),
        port: cfg.cdpPort,
        appExe: cfg.appExe,
        timeoutMs: 300000,
      }, { signal: exec?.signal, timeoutMs: cfg.timeoutMs + 180000 }), { before: gate })
    } catch (e) {
      result = { ok: false, error: String(e?.message || e) }
    }
    // 准入被拒（冷却/每日上限/usage fail-closed）→ 直接返回，禁止走兜底绕过限制
    if (result?.gateRejected) return { ok: false, message: result.message }

    // 豆包 CDP 失败 → WorkBuddy 网关兜底（跨阶段累计 ≤3 次；预算、key、开关在 workbuddy.js 里检查）
    let fallbackNote = ''
    if (shouldFallback(result, cfg)) {
      try {
        result = await generateWorkbuddyVideo({ cfg, prompt, refImages, outDir: outputsVideoRoot(), timeoutMs: cfg.timeoutMs + 240000, signal: exec?.signal })
      } catch (e) {
        fallbackNote = String(e?.message || e)
      }
    }
    if (!result?.ok) {
      const message = (result?.error || '豆包没有返回视频。') + (fallbackNote ? '；WorkBuddy 兜底失败：' + fallbackNote : '')
      recordHistory({
        tool: 'doubao_make_video', ok: false, prompt, refImages,
        error: message, status: /超时/.test(message) ? 'timeout' : 'failed',
      })
      return { ok: false, message }
    }
    const value = {
      ok: true,
      files: result.files,
      urls: result.urls,
      seconds: result.seconds,
      provider: result.provider,
      model: result.model,
      aspect: result.aspect,
      degradedAspect: result.degradedAspect,
    }
    // mp4 作为 file 块附件提交（阶段 4 验证 UI 呈现；失败不影响路径文本）
    try {
      const attachments = typeof ctx.get === 'function' ? ctx.get('attachments') : undefined
      if (attachments && typeof attachments.saveFile === 'function' && value.files.length) {
        const ref = await attachments.saveFile({
          data: readFileSync(value.files[0]),
          name: path.basename(value.files[0]),
        })
        value.attachments = [JSON.parse(JSON.stringify(ref))]
      }
    } catch (e) {
      log('warn', `doubao-director: 视频附件保存失败，模型只收到路径：${e?.message || e}`)
    }
    recordHistory({
      tool: 'doubao_make_video', ok: true, prompt, refImages,
      files: value.files, provider: value.provider, model: value.model,
      seconds: value.seconds, aspect: value.aspect, degradedAspect: value.degradedAspect, status: 'ok',
    })
    return value
  }

  /** 设置页「重试」：按历史记录的重跑一次（不设冷却/每日上限限制）。 */
  async function retryRecord(record) {
    if (!record || !record.prompt) return { ok: false, error: '记录缺少 prompt，不能重试' }
    if (record.tool === 'doubao_make_video') {
      return doVideo({ prompt: record.prompt, ref_images: record.refImages || [], user_requested: true }, { retry: true })
    }
    if (record.tool === 'doubao_draw') return doDraw({ prompt: record.prompt, user_requested: true }, { retry: true })
    return { ok: false, error: '未知工具：' + String(record.tool || '') }
  }

  // 豆包闲置自动关巡检（宿主侧内存 runtime；只关插件自己拉起的；unref 定时器）
  ctx.effect(() => {
    enableRuntime() // 模块实例可能在宿主重载时复用，先恢复
    const stop = startIdleReaper(() => getConfig().idleCloseMs)
    return () => { stop(); disposeRuntime() }
  }, 'doubao-director: runtime')

  // ---- 工具 1：doubao_draw（阶段 1 已接 CDP）------------------------------
  register({
    name: 'doubao_draw',
    description: '用本机豆包桌面客户端生成图片并直接展示：支持自有参考库（人物/服饰/场景/道具）+ 关键词（situation/expression/pose/shot/light）组合，抓 cgen 2K+ 原图（带「豆包AI生成」水印）。按设置页「生图策略」决定何时主动调用；出图后可用 files[0] 作为 doubao_make_video 的 from_image 让这一幕动起来。',
    parameters: DRAW_PARAMS,
    output: {
      schema: LOOSE_OBJECT,
      render: renderDraw,
      presentationMeta: (_args, value) => {
        const v = value && typeof value === 'object' ? value : {}
        return {
          studio: 'doubao-director',
          ok: v.ok === true,
          id: Array.isArray(v.files) && v.files[0] ? path.basename(v.files[0]) : '',
          path: Array.isArray(v.files) ? v.files[0] || '' : '',
          count: Array.isArray(v.files) ? v.files.length : 0,
          size: typeof v.size === 'string' ? v.size : '',
          caption: typeof v.caption === 'string' ? v.caption : '',
          message: typeof v.message === 'string' ? v.message : '',
        }
      },
    },
    execute: (args, exec) => doDraw(args, exec),
  })

  // ---- 工具 2：doubao_make_video（CDP 文生视频，已接）----------------------
  register({
    name: 'doubao_make_video',
    description: '用本机豆包桌面客户端生成视频（seedance 2.0 mini 免费额度，约 2~3 分钟）并保存 mp4 到本机。支持文生视频、首帧图生视频（from_image：直接传 doubao_draw 出图的 files[0]，让这一幕动起来）、多参考图（ref_images）。豆包视频是重头戏，可在角色扮演中按剧情主动调用。',
    parameters: {
      type: 'object',
      additionalProperties: false,
      required: ['prompt'],
      properties: {
        prompt: { type: 'string', description: '这段视频的画面与动作描述：谁在哪里、做什么动作、镜头怎么运动。' },
        from_image: { type: 'string', description: '可选：首帧图本地绝对路径（通常直接传 doubao_draw 返回的 files[0]），让刚生成的这一幕动起来；与 ref_images 合并，自动排在第一张。' },
        ref_images: { type: 'array', items: { type: 'string' }, description: '可选：参考图本地绝对路径（可多张）。传了就按图生视频，豆包以这些图为首帧/参考，参考原图构图与人物特征。' },
        user_requested: { type: 'boolean', description: '用户本轮明确要求出视频时为 true。' },
      },
    },
    output: {
      schema: LOOSE_OBJECT,
      render: renderVideo,
      presentationMeta: (_args, value) => {
        const v = value && typeof value === 'object' ? value : {}
        return {
          studio: 'doubao-director',
          ok: v.ok === true,
          path: Array.isArray(v.files) ? v.files[0] || '' : '',
          provider: typeof v.provider === 'string' ? v.provider : '',
          seconds: typeof v.seconds === 'number' ? v.seconds : 0,
          message: typeof v.message === 'string' ? v.message : '',
        }
      },
    },
    execute: (args, exec) => doVideo(args, exec),
  })

  // ---- 工具 3：director_skill（按需读完整导演方法论）------------------------
  register({
    name: 'director_skill',
    description: '读取导演方法论 Skill 的完整原文（写视频/图片提示词前可先读）：cinedance（CINEDANCE V4：空间/光学/参考绑定/防漂移）、seedance-prompt、kn-anime（18 种画风档案 / 16 项可选画风锚定）、director-skill（20 种导演风格索引 / 本机 11 模块）、intimacy-prompt（亲密与尺度表达方法论：色气解构 / 暴露度分档 / 锁脸锁风格 / 硬底线）。',
    parameters: {
      type: 'object',
      additionalProperties: false,
      required: ['name'],
      properties: {
        name: { type: 'string', enum: ['cinedance', 'seedance-prompt', 'kn-anime', 'director-skill', 'intimacy-prompt', 'shinkai_film', 'spielberg', 'kubrick', 'wong_kar_wai', 'nolan', 'tarkovsky', 'villaeneuve', 'fincher', 'zhang_yimou', 'tian_xiaohsien', 'mike_mann'], description: '要读的 skill 名' },
        max_chars: { type: 'number', description: '可选：最多返回多少字符（默认 40000，即完整原文）' },
      },
    },
    output: {
      schema: LOOSE_OBJECT,
      render: (value) => {
        const v = value && typeof value === 'object' ? value : {}
        return v.ok === true ? `已读取导演 Skill：${v.name}（${String(v.text || '').length} 字）` : `读取失败：${v.message || '未知原因'}`
      },
    },
    async execute(args) {
      const a = args && typeof args === 'object' ? args : {}
      const text = readSkill(a.name)
      if (!text) return { ok: false, message: '没有这个 skill：' + String(a.name || '') }
      const max = Math.min(40000, Math.max(1000, Number(a.max_chars) || 40000))
      return { ok: true, name: a.name, text: text.slice(0, max), truncated: text.length > max }
    },
  })

  // 系统提示注入：什么时候用 doubao_make_video（主动）/ doubao_draw（仅点名）
  ctx.effect(() => {
    try {
      return ctx.systemPrompt.context({
        name: 'doubao-director:guide',
        order: 271,
        text: () => {
          try { return guideText(getConfig()) } catch { return '' }
        },
      })
    } catch (error) {
      if (error instanceof Error && error.message.includes('already registered')) return () => {}
      throw error
    }
  }, 'doubao-director: guide context')

  // 设置页 HTTP 接口（/api/doubao-director/*）
  ctx.effect(() => {
    const dispose = ctx.webServer.register({ kind: 'prefix', path: API_PREFIX, handler: createHandler({
      retry: retryRecord,
      appendError: (rec, err) => recordHistory({ tool: rec.tool, ok: false, prompt: rec.prompt, error: '重试失败：' + err, status: 'failed' }),
      draw: (args) => doDraw(args, {}),
    }) })
    return () => { if (typeof dispose === 'function') dispose() }
  }, 'doubao-director: http')

  const cfg = getConfig()
  log('info', `doubao-director 已加载：prefer=${cfg.prefer} · cdpPort=${cfg.cdpPort} · doubao_draw / doubao_make_video 可用`)
}
