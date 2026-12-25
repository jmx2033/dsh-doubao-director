/**
 * dsh-doubao-director —— 路径、配置与本地记录。
 *
 * 数据落在 <DSH_HOME>/doubao-director/ 下：
 *   config.json      配置（含 WorkBuddy key，只在本机）
 *   library/<类>/    自有参考库（characters/outfits/scenes/props）
 *   outputs/YYYY-MM/ 生成的图片与视频
 *   history.jsonl    生成记录与预算预留
 *   locks/           豆包操作锁 + 兜底预算锁
 *
 * 只 import node: 内置模块（本地 link 安装时裸包名解析不到宿主的包）。
 */
import { appendFileSync, chmodSync, existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'

export const CATEGORIES = ['characters', 'outfits', 'scenes', 'props']
export const CATEGORY_LABEL = { characters: '人物', outfits: '服饰', scenes: '场景', props: '道具' }

export function dshHome() {
  const env = process.env.DSH_HOME
  if (typeof env === 'string' && env.trim() !== '') return env
  return path.join(process.env.USERPROFILE || process.env.HOME || os.homedir(), '.dsh')
}

let rootOverride = ''
/** 测试用：把数据根目录指到临时目录。 */
export function __setRootForTest(dir) { rootOverride = dir }

export function directorRoot() { return rootOverride || path.join(dshHome(), 'doubao-director') }
export function configPath() { return path.join(directorRoot(), 'config.json') }
export function historyPath() { return path.join(directorRoot(), 'history.jsonl') }
export function outputsRoot() {
  const custom = getConfig().outputsDir
  return custom && path.isAbsolute(custom) ? custom : path.join(directorRoot(), 'outputs')
}
export function outputsImageRoot() { return path.join(outputsRoot(), 'images') }
export function outputsVideoRoot() { return path.join(outputsRoot(), 'videos') }
export function locksRoot() { return path.join(directorRoot(), 'locks') }
export function sessionPath() { return path.join(directorRoot(), 'doubao-session.json') }
export function defaultCategoryDir(category) { return path.join(directorRoot(), 'library', category) }
/** WorkBuddy 兜底预算状态（跨进程/重启累计，used + reserved）。 */
export function workbuddyBudgetPath() { return path.join(directorRoot(), 'workbuddy-budget.json') }

/** 兜底预算硬上限（跨阶段累计，设置页不能突破）。 */
export const FALLBACK_BUDGET_MAX = 3

/** 按本机常见安装位置自动探测（跨平台、不写死个人盘符）；找不到返回 ''。 */
function detectFirst(paths) {
  try {
    for (const p of paths) { if (p && existsSync(p)) return p }
  } catch {}
  return ''
}
const DEFAULT_APP_EXE = process.platform === 'win32'
  ? detectFirst([
      ...['LOCALAPPDATA', 'APPDATA', 'ProgramFiles', 'ProgramFiles(x86)'].flatMap((k) => {
        const base = process.env[k]
        return base ? [
          path.join(base, 'Doubao', 'app', 'Doubao.exe'),
          path.join(base, 'ByteDance', 'Doubao', 'Doubao.exe'),
        ] : []
      }),
      'C:\\Doubao\\app\\Doubao.exe', 'D:\\Doubao\\app\\Doubao.exe',
    ])
  : ''

const DEFAULT_FFMPEG = detectFirst([
  process.env.FFMPEG_PATH,
  ...String(process.env.PATH || '').split(path.delimiter).map((d) => d && path.join(d, process.platform === 'win32' ? 'ffmpeg.exe' : 'ffmpeg')),
  'D:\\xfy\\asr\\bin\\ffmpeg.exe',
])

export const DEFAULTS = {
  enabled: true,
  cdpPort: 9225,
  appExe: DEFAULT_APP_EXE,
  prefer: 'studio-first', // v5：日常生图默认走生图工作室；doubao_draw 仅用户点名
  cooldownMin: 3,
  dailyLimit: 0, // 0 = 禁用阈值，只在 > 0 时检查
  fallbackEnabled: true,
  fallbackBudget: FALLBACK_BUDGET_MAX, // 实际生效值会被夹到 0..FALLBACK_BUDGET_MAX
  workbuddyKey: '',
  ffmpeg: DEFAULT_FFMPEG,
  timeoutMs: 180000,
  idleCloseMs: 60000, // 豆包闲置多久自动关（只关插件自己拉起的；0=禁用自动关）
  videoModel: '', // 豆包视频模型：空 = 豆包自己选；也可填 seedance 2.0 / seedance 2.0 mini
  videoSeconds: 0, // 视频时长（秒）：0 = 豆包自己选；1..30
  videoAspect: '16:9', // 视频比例：默认 16:9（豆包不给比例时默认 3:2，图生视频不支持）；可选 auto / 16:9 / 9:16 / 4:3 / 3:4 / 1:1 / 21:9
  drawAspect: 'auto', // 豆包生图比例：auto 或 1:1 / 3:4 / 4:3 / 16:9 / 9:16
  drawModel: '', // 豆包生图模型：空 = 豆包自己选；可填 seedream 4.0 / 豆包生图模型名
  outputsDir: '', // 输出目录：空 = 默认 <DSH_HOME>/doubao-director/outputs；可填绝对路径
  drawPolicy: 'balanced', // 豆包生图策略：manual（仅点名）/ balanced（关键帧主动）/ proactive（积极）
  directorStyle: 'auto', // 导演风格叠加（lib/styles.js 的 key）
  artStyle: 'auto', // 画风锚定（lib/styles.js 的 key，锁画风防漂移）
  exactBrief: false, // 精确 brief 默认跳过自动参考识别
}

export const DRAW_POLICIES = ['manual', 'balanced', 'proactive']

export const VIDEO_ASPECTS = ['auto', '16:9', '9:16', '4:3', '3:4', '1:1', '21:9']
export const DRAW_ASPECTS = ['auto', '1:1', '3:4', '4:3', '16:9', '9:16']

const int = (v, min, max, d) => {
  const n = Number(v)
  return Number.isFinite(n) ? Math.min(max, Math.max(min, Math.round(n))) : d
}

/** 合并配置；fallbackBudget 永远夹在 0..FALLBACK_BUDGET_MAX。 */
export function resolveConfig(raw) {
  const c = raw && typeof raw === 'object' ? raw : {}
  const pick = (k) => (Object.hasOwn(c, k) ? c[k] : DEFAULTS[k])
  return {
    enabled: pick('enabled') !== false,
    cdpPort: int(pick('cdpPort'), 1, 65535, DEFAULTS.cdpPort),
    appExe: typeof pick('appExe') === 'string' && pick('appExe').trim() ? pick('appExe').trim() : (DEFAULT_APP_EXE || detectFirst([
      ...['LOCALAPPDATA', 'APPDATA', 'ProgramFiles', 'ProgramFiles(x86)'].flatMap((k) => {
        const base = process.env[k]
        return base ? [
          path.join(base, 'Doubao', 'app', 'Doubao.exe'),
          path.join(base, 'ByteDance', 'Doubao', 'Doubao.exe'),
        ] : []
      }),
      'C:\\Doubao\\app\\Doubao.exe', 'D:\\Doubao\\app\\Doubao.exe',
    ])),
    prefer: ['studio-first', 'doubao-first'].includes(pick('prefer')) ? pick('prefer') : DEFAULTS.prefer,
    cooldownMin: int(pick('cooldownMin'), 0, 240, DEFAULTS.cooldownMin),
    dailyLimit: int(pick('dailyLimit'), 0, 1000, DEFAULTS.dailyLimit),
    fallbackEnabled: pick('fallbackEnabled') !== false,
    fallbackBudget: int(pick('fallbackBudget'), 0, FALLBACK_BUDGET_MAX, DEFAULTS.fallbackBudget),
    workbuddyKey: typeof pick('workbuddyKey') === 'string' ? pick('workbuddyKey') : '',
    ffmpeg: typeof pick('ffmpeg') === 'string' && pick('ffmpeg').trim() ? pick('ffmpeg').trim() : DEFAULTS.ffmpeg,
    timeoutMs: int(pick('timeoutMs'), 1000, 3600000, DEFAULTS.timeoutMs),
    idleCloseMs: int(pick('idleCloseMs'), 0, 3600000, DEFAULTS.idleCloseMs),
    videoModel: typeof pick('videoModel') === 'string' ? pick('videoModel').trim() : '',
    videoSeconds: int(pick('videoSeconds'), 0, 30, DEFAULTS.videoSeconds),
    videoAspect: VIDEO_ASPECTS.includes(pick('videoAspect')) ? pick('videoAspect') : DEFAULTS.videoAspect,
    drawAspect: DRAW_ASPECTS.includes(pick('drawAspect')) ? pick('drawAspect') : DEFAULTS.drawAspect,
    drawModel: typeof pick('drawModel') === 'string' ? pick('drawModel').trim() : '',
    outputsDir: typeof pick('outputsDir') === 'string' && path.isAbsolute(pick('outputsDir').trim()) ? pick('outputsDir').trim() : '',
    drawPolicy: DRAW_POLICIES.includes(pick('drawPolicy')) ? pick('drawPolicy') : DEFAULTS.drawPolicy,
    directorStyle: typeof pick('directorStyle') === 'string' ? pick('directorStyle').trim() : 'auto',
    artStyle: typeof pick('artStyle') === 'string' ? pick('artStyle').trim() : 'auto',
    exactBrief: pick('exactBrief') === true,
  }
}

let cached = null

export function loadConfig() {
  try {
    cached = resolveConfig(JSON.parse(readFileSync(configPath(), 'utf8')))
  } catch {
    cached = resolveConfig(null)
  }
  return cached
}

export function getConfig() { return cached || loadConfig() }

export function updateConfig(patch) {
  const next = resolveConfig({ ...getConfig(), ...(patch && typeof patch === 'object' ? patch : {}) })
  mkdirSync(directorRoot(), { recursive: true })
  const cfgPath = configPath()
  writeFileSync(cfgPath, JSON.stringify(next, null, 2), { encoding: 'utf8', mode: 0o600 })
  // 已存在的文件 writeFileSync 不会改 mode，显式收紧到 0600（key 只在本机）
  try { chmodSync(cfgPath, 0o600) } catch {}
  cached = next
  // 新设的输出目录立即建好，避免「输出文件夹」打开 404
  if (next.outputsDir) { try { mkdirSync(next.outputsDir, { recursive: true }) } catch {} }
  return next
}

/** 公开配置（key 只回末四位，设置页用）。 */
export function publicConfig() {
  const c = getConfig()
  return { ...c, workbuddyKey: c.workbuddyKey ? `****${c.workbuddyKey.slice(-4)}` : '' }
}

export function ensureDirs() {
  for (const dir of [directorRoot(), outputsRoot(), outputsImageRoot(), outputsVideoRoot(), locksRoot(), ...CATEGORIES.map(defaultCategoryDir)]) {
    if (!existsSync(dir)) mkdirSync(dir, { recursive: true })
  }
}

// ---- 生成记录（history.jsonl，每行一条；最近的在末尾）---------------------------

/** 追加一条生成记录（id/at 自动补）。 */
export function appendHistory(entry) {
  try {
    mkdirSync(directorRoot(), { recursive: true })
    const rec = {
      id: `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`,
      at: new Date().toISOString(),
      ...entry,
    }
    appendFileSync(historyPath(), `${JSON.stringify(rec)}\n`, 'utf8')
    return rec
  } catch { return null }
}

/** 最近 limit 条（新的在前）。 */
export function readHistory(limit = 60) {
  let raw = ''
  try { raw = readFileSync(historyPath(), 'utf8') } catch { return [] }
  const lines = raw.split('\n').filter(Boolean)
  const out = []
  for (let i = lines.length - 1; i >= 0 && out.length < limit; i--) {
    try { out.push(JSON.parse(lines[i])) } catch {}
  }
  return out
}

export function findHistory(id) {
  return readHistory(500).find((e) => e && e.id === String(id)) || null
}

/** 只保留最近 maxLines 行（宿主启动时清一次，防止无限增长）。 */
export function compactHistory(maxLines = 2000) {
  try {
    const raw = readFileSync(historyPath(), 'utf8')
    const lines = raw.split('\n').filter(Boolean)
    if (lines.length <= maxLines) return
    writeFileSync(historyPath(), `${lines.slice(-maxLines).join('\n')}\n`, 'utf8')
  } catch {}
}

export function deleteHistory(id) {
  try {
    const raw = readFileSync(historyPath(), 'utf8')
    const lines = raw.split('\n').filter(Boolean)
    const keep = lines.filter((l) => { try { return JSON.parse(l).id !== String(id) } catch { return true } })
    writeFileSync(historyPath(), keep.length ? `${keep.join('\n')}\n` : '', 'utf8')
  } catch {}
}

/** 今日（本地日）调用次数（独立于 history.jsonl 的计数文件，删除记录不会重置配额；按本地日分 key）。 */
export function usagePath() { return path.join(directorRoot(), 'usage.json') }

function localDayKey(d = new Date()) {
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`
}

/** 读 usage.json；文件不存在 = 空；损坏/字段非法 → 抛错（fail-closed，不当作 0 超发配额）。 */
function readUsage() {
  let text
  try { text = readFileSync(usagePath(), 'utf8') } catch (e) {
    if (e?.code === 'ENOENT') return {}
    throw new Error('读取用量计数文件失败：' + (e?.message || e))
  }
  let j
  try { j = JSON.parse(text) } catch { throw new Error('用量计数文件损坏（usage.json 不是合法 JSON）') }
  if (!j || typeof j !== 'object' || Array.isArray(j)) throw new Error('用量计数文件损坏（usage.json 结构非法）')
  for (const [day, counts] of Object.entries(j)) {
    if (!/^\d{4}-\d{2}-\d{2}$/.test(day) || !counts || typeof counts !== 'object' || Array.isArray(counts)) {
      throw new Error('用量计数文件损坏（日期或计数非法）')
    }
    for (const n of Object.values(counts)) {
      if (typeof n !== 'number' || !Number.isSafeInteger(n) || n < 0) throw new Error('用量计数文件损坏（计数值非法）')
    }
  }
  return j
}

function writeUsage(j) {
  mkdirSync(directorRoot(), { recursive: true })
  const tmp = `${usagePath()}.${process.pid}.tmp`
  writeFileSync(tmp, JSON.stringify(j, null, 2), { encoding: 'utf8', mode: 0o600 })
  try { chmodSync(tmp, 0o600) } catch {}
  renameSync(tmp, usagePath())
}

/** 今日（本地日）某工具已消耗次数（从独立 usage.json 读，不受 history 删除影响；损坏抛错 fail-closed）。 */
export function todayCountBypassHistory(tool) {
  const j = readUsage()
  const day = j[localDayKey()]
  if (!day) return 0
  return tool ? (day[tool] || 0) : ((day.doubao_make_video || 0) + (day.doubao_draw || 0))
}

/** 增加今日调用次数（只由宿主在准入通过后/成功时调用）。 */
export function bumpToday(tool, delta = 1) {
  const j = readUsage()
  const key = localDayKey()
  const day = j[key] && typeof j[key] === 'object' ? j[key] : {}
  day[tool] = Math.max(0, (Number(day[tool]) || 0) + delta)
  // 只保留最近 7 天
  for (const k of Object.keys(j)) if (k < localDayKey(new Date(Date.now() - 7 * 86400e3))) delete j[k]
  j[key] = day
  writeUsage(j)
}

/**
 * 原子预留今日 1 次额度（须在 withDoubao 串行队列内调用）：
 * 同一次 read→judge→write 完成，避免并发批次读到同一余量而超发。
 * limit <= 0 表示不限；返回 true 表示预留成功，false 表示已达上限；usage 损坏抛错 fail-closed。
 */
export function reserveToday(tool, limit = 0) {
  const j = readUsage()
  const key = localDayKey()
  const day = j[key] && typeof j[key] === 'object' ? j[key] : {}
  const used = Math.max(0, Number(day[tool]) || 0)
  if (Number(limit) > 0 && used >= Number(limit)) return false
  day[tool] = used + 1
  for (const k of Object.keys(j)) if (k < localDayKey(new Date(Date.now() - 7 * 86400e3))) delete j[k]
  j[key] = day
  writeUsage(j)
  return true
}

/** 今日（本地日）某工具的调用次数（兼容旧调用方；实际配额用 todayCountBypassHistory）。 */
export function todayCount(tool) { return todayCountBypassHistory(tool) }
