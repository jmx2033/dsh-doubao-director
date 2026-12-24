/**
 * dsh-doubao-director —— 设置页 HTTP 接口（/api/doubao-director/*）。
 * 读配置 + 状态、保存配置、生成记录（看/删/重试）、本地文件预览与打开位置。
 */
import { createReadStream, existsSync, lstatSync, mkdirSync, realpathSync, readFileSync, readdirSync, statSync, unlinkSync } from 'node:fs'
import { spawn } from 'node:child_process'
import path from 'node:path'
import { directorRoot, findHistory, deleteHistory, getConfig, outputsRoot, publicConfig, readHistory, todayCount, updateConfig } from './store.js'
import { isCdpAlive } from './cdp.js'
import { isOwnedByPlugin, activeCount } from './runtime.js'
import { budgetStatus } from './workbuddy.js'
import { addImages, entryDir, importCategoryFromStudio, importFromStudio, removeEntry, saveEntry, scanAll } from './library.js'
import { CATEGORIES } from './store.js'
import { ART_STYLE_LABEL, ART_STYLES, DIRECTOR_STYLE_LABEL, DIRECTOR_STYLES, preview200 } from './styles.js'

export const API_PREFIX = '/api/doubao-director'

function sendJson(res, status, body) {
  const bytes = Buffer.from(JSON.stringify(body), 'utf8')
  res.writeHead(status, {
    'content-type': 'application/json; charset=utf-8',
    'content-length': String(bytes.length),
    'cache-control': 'no-store',
  })
  res.end(bytes)
}

function readBody(req, maxBytes = 20 * 1024 * 1024) {
  return new Promise((resolve, reject) => {
    const chunks = []
    let size = 0
    req.on('data', (c) => {
      size += c.length
      if (size > maxBytes) { reject(new Error('请求体过大（上限 ' + Math.round(maxBytes / 1048576) + 'MB）')); req.destroy(); return }
      chunks.push(c)
    })
    req.on('end', () => {
      try { resolve(chunks.length ? JSON.parse(Buffer.concat(chunks).toString('utf8')) : {}) }
      catch (e) { reject(new Error('请求体不是合法 JSON：' + e.message)) }
    })
    req.on('error', reject)
  })
}

const MIME = { '.mp4': 'video/mp4', '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.webp': 'image/webp' }

/** 只允许 outputs 目录下的普通文件（不带路径、非 symlink），防目录穿越与符号链接逃逸。 */
function outputFile(name) {
  const base = String(name || '')
  // 兼容新分目录（images/xxx、videos/xxx）与历史无前缀文件；一律拒绝 .. 与 symlink
  const m = base.match(/^(images|videos)\/([^/\\]+)$/)
  const sub = m ? m[1] : ''
  const fileBase = m ? m[2] : base
  if (!fileBase || fileBase.includes('/') || fileBase.includes('\\') || fileBase.includes('..')) return ''
  const roots = sub ? [path.join(outputsRoot(), sub)] : [outputsRoot(), path.join(outputsRoot(), 'images'), path.join(outputsRoot(), 'videos')]
  for (const root of roots) {
    const file = path.join(root, fileBase)
    try {
      if (!lstatSync(file).isFile()) continue // 拒 symlink
      if (path.dirname(realpathSync(file)) !== realpathSync(root)) continue // 真实路径必须在目标目录内
      return file
    } catch {}
  }
  return ''
}

/** 预览输出文件（<video>/<img>）；严格支持单段 Range（含 bytes=-N 后缀）。 */
function sendOutputFile(req, res, file) {
  const ext = path.extname(file).toLowerCase()
  const size = statSync(file).size
  const type = MIME[ext] || 'application/octet-stream'
  const range = req.headers?.range
  if (range) {
    const m = /^bytes=(\d*)-(\d+)$|^bytes=(\d+)-$/.exec(String(range).trim())
    let start = 0, end = size - 1
    if (!m) {
      res.writeHead(416, { 'content-range': `bytes */${size}` }); res.end(); return // 多段/非法 Range 一律拒绝
    }
    if (m[3] !== undefined) { // bytes=N-：从 N 到末尾
      start = Number(m[3]); end = size - 1
    } else if (m[1] === '') { // bytes=-N：末尾 N 字节
      const n = Number(m[2]); start = Math.max(0, size - n); end = size - 1
    } else { // bytes=A-B
      start = Number(m[1]); end = Math.min(Number(m[2]), size - 1)
    }
    if (!Number.isFinite(start) || !Number.isFinite(end) || start < 0 || start >= size || start > end) {
      res.writeHead(416, { 'content-range': `bytes */${size}` }); res.end(); return
    }
    res.writeHead(206, {
      'content-type': type,
      'content-length': String(end - start + 1),
      'content-range': `bytes ${start}-${end}/${size}`,
      'accept-ranges': 'bytes',
      'cache-control': 'private, max-age=300',
    })
    createReadStream(file, { start, end }).pipe(res)
    return
  }
  res.writeHead(200, {
    'content-type': type,
    'content-length': String(size),
    'accept-ranges': 'bytes',
    'cache-control': 'private, max-age=300',
  })
  createReadStream(file).pipe(res)
}

function historyPayload(limit = 30) {
  return readHistory(limit).map((e) => ({
    id: e.id,
    at: e.at,
    tool: e.tool,
    ok: e.ok === true,
    status: e.status || (e.ok ? 'ok' : 'failed'),
    prompt: String(e.prompt ?? '').slice(0, 240),
    files: Array.isArray(e.files) ? e.files : [],
    seconds: Number(e.seconds) || 0,
    size: typeof e.size === 'string' ? e.size : '',
    provider: e.provider || '',
    model: e.model || '',
    error: e.error ? String(e.error).slice(0, 300) : '',
    fileExists: Array.isArray(e.files) && e.files[0] && outputFile(path.basename(String(e.files[0]))) ? true : false,
  }))
}

/** 生图工作室现有条目的 id/name 列表（用于「导入」下拉，不读大图片）。 */
const IMAGE_EXT = /\.(png|jpe?g|webp|gif)$/i
function studioEntries() {
  const out = {}
  for (const c of CATEGORIES) {
    const dir = path.join(path.dirname(directorRoot()), 'image-studio', 'library', c)
    let items = []
    try {
      for (const name of readdirSync(dir)) {
        const p = path.join(dir, name)
        if (!statSync(p).isDirectory()) continue
        let meta = {}
        try { meta = JSON.parse(readFileSync(path.join(p, 'entry.json'), 'utf8')) } catch {}
        const imgs = readdirSync(p).filter((f) => IMAGE_EXT.test(f))
        if (meta.name || imgs.length) items.push({ id: name, name: meta.name || name })
      }
    } catch {}
    out[c] = items
  }
  return out
}

async function statePayload() {
  const cfg = getConfig()
  return {
    config: publicConfig(cfg),
    outputsRoot: outputsRoot(),
    status: {
      cdpAlive: await isCdpAlive(cfg.cdpPort),
      owned: isOwnedByPlugin(),
      activeCalls: activeCount(),
      port: cfg.cdpPort,
      fallback: budgetStatus(), // WorkBuddy 兜底预算（used/reserved/max=3）
      today: { video: todayCount('doubao_make_video'), draw: todayCount('doubao_draw') },
    },
    history: historyPayload(30),
    library: scanAll(),
    studioLibrary: studioEntries(),
    options: {
      prefer: ['studio-first', 'doubao-first'],
      drawPolicy: ['manual', 'balanced', 'proactive'],
      directorStyles: DIRECTOR_STYLE_LABEL,
      artStyles: ART_STYLE_LABEL,
      directorStyleDesc: Object.fromEntries(Object.entries(DIRECTOR_STYLES).map(([k, v]) => [k, preview200(v)])),
      artStyleDesc: Object.fromEntries(Object.entries(ART_STYLES).map(([k, v]) => [k, preview200(v)])),
      categories: CATEGORIES,
    },
  }
}

/** 按分类拼「三视图 / 设定图」提示词。 */
function threeViewPrompt(category, desc, hint) {
  const base = {
    characters: '角色三视图设定稿：正面、侧面、背面全身并排，白色背景，中性 A 字站姿，平静表情，无背景杂物',
    outfits: '服饰三视图设定稿：穿在无脸素体人台上，正面、侧面、背面并排，白色背景，无模特长相',
    scenes: '场景设计稿：主视角全景 + 反向视角 + 俯视布局，画面中无人、不引入任何人物、服装或道具参考，干净清晰',
    props: '道具三视图设定稿：正面、侧面、背面 + 45°斜侧，白色背景',
  }[category] || '设定图'
  return [base, desc ? '描述：' + desc : '', hint ? '额外要求：' + hint : ''].filter(Boolean).join('；')
}

export function createHandler(hooks = {}) {
  const retry = hooks && typeof hooks.retry === 'function' ? hooks.retry : null
  const retrying = new Set() // 正在跑的重试记录 id，防重复点击排队多次
  return async function handler(req, res) {
    const url = new URL(req.url ?? '/', 'http://localhost')
    const route = url.pathname.slice(API_PREFIX.length) || '/'
    const m = req.method
    try {
      if (route === '/state' && m === 'GET') {
        return sendJson(res, 200, await statePayload())
      }
      if (route === '/config' && m === 'POST') {
        const body = await readBody(req)
        const patch = body && typeof body === 'object' ? body : {}
        // workbuddyKey 留空/非字符串 = 不改；只有显式 clearKey: true 才清空（null/数字/对象不能绕过）
        if (patch.clearKey === true) patch.workbuddyKey = ''
        else if (typeof patch.workbuddyKey !== 'string' || patch.workbuddyKey.trim() === '') delete patch.workbuddyKey
        delete patch.clearKey
        updateConfig(patch)
        return sendJson(res, 200, await statePayload())
      }
      if (route === '/library' && m === 'GET') {
        return sendJson(res, 200, { library: scanAll(), studio: studioEntries() })
      }
      if (route === '/library/import' && m === 'POST') {
        const body = await readBody(req)
        // 一键全部导入：all=true 导所有分类；只给 category 不给 id 导该分类全部；给 id 导单个
        if (body.all === true) {
          const result = {}
          for (const c of CATEGORIES) result[c] = importCategoryFromStudio(c)
          return sendJson(res, 200, { ok: true, result, library: scanAll() })
        }
        if (!CATEGORIES.includes(String(body.category))) return sendJson(res, 400, { error: '未知分类' })
        const id = String(body.id || '')
        if (!id) {
          const r = importCategoryFromStudio(String(body.category))
          return sendJson(res, 200, { ok: true, imported: r.imported.length, failed: r.failed, library: scanAll() })
        }
        const entry = importFromStudio(String(body.category), id)
        return sendJson(res, 200, { ok: true, entry, library: scanAll() })
      }
      if (route === '/library/add-image' && m === 'POST') {
        const body = await readBody(req)
        if (!CATEGORIES.includes(String(body.category))) return sendJson(res, 400, { error: '未知分类' })
        const id = String(body.id || '').trim()
        if (!id) return sendJson(res, 400, { error: '缺少条目 id' })
        const files = Array.isArray(body.files) ? body.files : []
        if (!files.length) return sendJson(res, 400, { error: '没有收到图片' })
        const saved = addImages(String(body.category), id, files)
        if (saved.length < files.length) {
          return sendJson(res, 400, { error: `只有 ${saved.length}/${files.length} 张图片成功写入（可能 base64 非法）`, saved, library: scanAll() })
        }
        return sendJson(res, 200, { ok: true, saved, library: scanAll() })
      }
      if (route === '/library/generate' && m === 'POST') {
        const body = await readBody(req)
        if (!CATEGORIES.includes(String(body.category))) return sendJson(res, 400, { error: '未知分类' })
        if (!hooks.draw) return sendJson(res, 500, { error: '生成不可用' })
        const cat = String(body.category)
        const name = String(body.name || '').trim()
        const desc = String(body.description || '').trim()
        if (!name) return sendJson(res, 400, { error: '先写个名字' })
        const prompt = threeViewPrompt(cat, desc, String(body.hint || '').trim())
        const r = await hooks.draw({ prompt, user_requested: true })
        if (!r || !r.ok) return sendJson(res, 400, { error: (r && r.message) || '生成失败' })
        const file = Array.isArray(r.files) ? r.files[0] : ''
        if (!file || !existsSync(file)) return sendJson(res, 400, { error: '生成完成但未拿到图片文件，未创建条目' })
        let entry
        if (body.id) {
          // 在已有条目里追加（编辑页调用）：保留全部元数据，不新建重复条目
          const cur = (scanAll()[cat] || []).find((e) => e.id === body.id)
          if (!cur) return sendJson(res, 404, { error: '目标条目不存在' })
          entry = saveEntry(cat, {
            id: cur.id, name: cur.name, aliases: cur.aliases, tags: cur.tags,
            description: desc || cur.description, persona: cur.persona, traits: cur.traits, cover: cur.cover,
          })
        } else {
          entry = saveEntry(cat, { id: name, name, description: desc })
        }
        const saved = addImages(cat, entry.id, [{ name: `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}.png`, data: readFileSync(file) }])
        // 新建条目才自动设封面；已有条目保留原封面
        if (!body.id && !entry.cover) {
          entry = saveEntry(cat, {
            id: entry.id, name: entry.name, aliases: entry.aliases, tags: entry.tags,
            description: entry.description, persona: entry.persona, traits: entry.traits, cover: saved[0],
          })
        }
        return sendJson(res, 200, {
          ok: true, entry, saved, library: scanAll(),
          today: { video: todayCount('doubao_make_video'), draw: todayCount('doubao_draw') },
        })
      }
      if (route === '/library/cover' && m === 'POST') {
        const body = await readBody(req)
        if (!CATEGORIES.includes(String(body.category))) return sendJson(res, 400, { error: '未知分类' })
        const id = String(body.id || '').trim()
        const cover = String(body.cover || '').trim()
        if (!id || !cover || cover.includes('/') || cover.includes('\\') || cover.includes('..')) {
          return sendJson(res, 400, { error: '参数非法' })
        }
        const list = (scanAll()[String(body.category)] || []).find((e) => e.id === id)
        if (!list || !list.images.includes(cover)) return sendJson(res, 404, { error: '封面图不存在' })
        // 保留全部既有元数据，只改 cover（saveEntry 会用传入值覆盖缺失字段）
        const entry = saveEntry(String(body.category), {
          id, name: list.name, aliases: list.aliases, tags: list.tags,
          description: list.description, persona: list.persona, traits: list.traits, cover,
        })
        return sendJson(res, 200, { ok: true, entry, library: scanAll() })
      }
      if (route === '/library/image/delete' && m === 'POST') {
        const body = await readBody(req)
        if (!CATEGORIES.includes(String(body.category))) return sendJson(res, 400, { error: '未知分类' })
        const id = String(body.id || '').trim()
        const img = String(body.image || '').trim()
        if (!id || !img || img.includes('/') || img.includes('\\') || img.includes('..')) return sendJson(res, 400, { error: '参数非法' })
        const list = (scanAll()[String(body.category)] || []).find((e) => e.id === id)
        if (!list || !list.images.includes(img)) return sendJson(res, 404, { error: '图片不存在' })
        let dir
        try { dir = entryDir(String(body.category), id) } catch (e) { return sendJson(res, 400, { error: e.message }) }
        const target = path.join(dir, img)
        try {
          if (lstatSync(target).isFile() && realpathSync(target).startsWith(realpathSync(dir) + path.sep)) unlinkSync(target)
        } catch {}
        const rest = list.images.filter((x) => x !== img)
        const entry = saveEntry(String(body.category), {
          id, name: list.name, aliases: list.aliases, tags: list.tags,
          description: list.description, persona: list.persona, traits: list.traits,
          cover: list.cover === img ? (rest[0] || '') : list.cover,
        })
        return sendJson(res, 200, { ok: true, entry, library: scanAll() })
      }
      if (route === '/library/save' && m === 'POST') {
        const body = await readBody(req)
        if (!CATEGORIES.includes(String(body.category))) return sendJson(res, 400, { error: '未知分类' })
        const entry = saveEntry(String(body.category), body)
        return sendJson(res, 200, { ok: true, entry, library: scanAll() })
      }
      if (route === '/library/delete' && m === 'POST') {
        const body = await readBody(req)
        if (!CATEGORIES.includes(String(body.category))) return sendJson(res, 400, { error: '未知分类' })
        removeEntry(String(body.category), String(body.id || ''))
        return sendJson(res, 200, { ok: true, library: scanAll() })
      }
      if (route === '/library/file' && m === 'GET') {
        const c = String(url.searchParams.get('c') || '')
        const id = String(url.searchParams.get('id') || '')
        const f = String(url.searchParams.get('f') || '')
        if (!CATEGORIES.includes(c) || !id || !f || id.includes('..') || f.includes('..') || f.includes('/') || f.includes('\\')) {
          return sendJson(res, 404, { error: '图片不存在' })
        }
        const catDir = path.join(directorRoot(), 'library', c)
        const entryDir = path.join(catDir, id)
        const file = path.join(entryDir, f)
        try {
          // 文件与条目目录都不能是 symlink，且真实路径必须落在分类目录内（防 entryDir 自身 symlink 逃逸）
          const realCat = realpathSync(catDir)
          const realEntry = realpathSync(entryDir)
          if (!lstatSync(entryDir).isDirectory() || !realEntry.startsWith(realCat + path.sep)
            || !lstatSync(file).isFile() || path.dirname(realpathSync(file)) !== realEntry) {
            return sendJson(res, 404, { error: '图片不存在' })
          }
        } catch { return sendJson(res, 404, { error: '图片不存在' }) }
        return sendOutputFile(req, res, file)
      }
      if (route === '/file' && m === 'GET') {
        const file = outputFile(url.searchParams.get('name') || '')
        if (!file) return sendJson(res, 404, { error: '文件不存在' })
        return sendOutputFile(req, res, file)
      }
      if (route === '/open' && m === 'POST') {
        const body = await readBody(req)
        let target = ''
        let select = false
        if (body.name) {
          const f = outputFile(body.name)
          if (!f) return sendJson(res, 404, { error: '文件不存在' })
          target = f; select = true
        } else if (body.category && CATEGORIES.includes(body.category) && body.id) {
          const libDir = path.join(directorRoot(), 'library', body.category)
          const entryDir = path.join(libDir, path.basename(String(body.id)))
          if (!existsSync(entryDir) || realpathSync(entryDir).indexOf(realpathSync(libDir) + path.sep) !== 0) {
            return sendJson(res, 404, { error: '条目目录不存在' })
          }
          target = entryDir
        } else if (body.historyId) {
          const h = findHistory(String(body.historyId))
          const f = h?.files?.[0] ? outputFile(path.basename(String(h.files[0]))) : ''
          if (!f) return sendJson(res, 404, { error: '记录文件不存在' })
          target = f; select = true
        } else if (body.target === 'outputs') {
          target = outputsRoot()
          try { mkdirSync(target, { recursive: true }) } catch {}
        }
        else if (body.target === 'root') target = directorRoot()
        if (!target || !existsSync(target)) return sendJson(res, 404, { error: '要打开的位置不存在' })
        try {
          if (process.platform === 'win32') {
            const args = select ? ['/select,', target] : [target]
            spawn('explorer', args, { detached: true, stdio: 'ignore', windowsHide: false }).unref()
          } else {
            spawn(process.platform === 'darwin' ? 'open' : 'xdg-open', [select ? path.dirname(target) : target], { detached: true, stdio: 'ignore' }).unref()
          }
        } catch {}
        return sendJson(res, 200, { ok: true, opened: target })
      }
      if (route === '/history/delete' && m === 'POST') {
        const body = await readBody(req)
        deleteHistory(String(body.id || ''))
        return sendJson(res, 200, {
          ok: true,
          history: historyPayload(30),
          today: { video: todayCount('doubao_make_video'), draw: todayCount('doubao_draw') },
        })
      }
      if (route === '/history/retry' && m === 'POST') {
        const body = await readBody(req)
        const id = String(body.id || '')
        const rec = findHistory(id)
        if (!rec) return sendJson(res, 404, { error: '找不到这条生成记录' })
        if (!retry) return sendJson(res, 500, { error: '重试不可用' })
        if (retrying.has(id)) return sendJson(res, 409, { error: '这条记录正在重试中' })
        retrying.add(id)
        // 后台跑（视频 2~3 分钟），立即返回。
        // 失败记录由 retry 的 doDraw/doVideo 自己写 history；这里只在「异常抛出」（没走执行侧记录路径）时补记一条，避免重复记账。
        Promise.resolve().then(() => retry(rec)).catch((e) => {
          try { hooks.appendError?.(rec, String(e?.message || e)) } catch {}
        }).finally(() => { retrying.delete(id) })
        return sendJson(res, 200, { ok: true, started: true })
      }
      return sendJson(res, 404, { error: '未知接口' })
    } catch (e) {
      return sendJson(res, 400, { error: String(e?.message || e) })
    }
  }
}
