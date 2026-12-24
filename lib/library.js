/**
 * dsh-doubao-director —— 自有参考库（characters / outfits / scenes / props）。
 *
 * 与生图工作室格式兼容（<库>/<id>/entry.json + 参考图），但独立存放于
 * <DSH_HOME>/doubao-director/library/，可一键导入生图工作室已有条目（复制，不依赖它）。
 * 只 import node: 内置模块与同目录文件。
 */
import { copyFileSync, existsSync, lstatSync, mkdirSync, readFileSync, readdirSync, realpathSync, renameSync, statSync, unlinkSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import { CATEGORIES, defaultCategoryDir, directorRoot } from './store.js'

const META = 'entry.json'
const IMAGE_EXT = /\.(png|jpe?g|webp|gif)$/i

export function safeName(name) {
  const s = String(name || '').trim().replace(/[\\/:*?"<>|\r\n]+/g, '_').replace(/^\.+/, '')
  return s.slice(0, 80) || 'untitled'
}

/** 校验条目目录真实路径仍在分类库内，且目录本身不是符号链接 / junction（防逃逸写入）。 */
export function entryDir(category, id) {
  const catDir = defaultCategoryDir(category)
  const dir = path.join(catDir, safeName(id))
  let catReal
  try {
    catReal = realpathSync(catDir)
    if (lstatSync(catDir).isSymbolicLink()) throw new Error('拒绝符号链接分类目录')
  } catch (e) {
    if (e?.message === '拒绝符号链接分类目录') throw e
    return dir // 分类目录尚不存在，允许调用方创建
  }
  try {
    const st = lstatSync(dir)
    if (st.isSymbolicLink()) throw new Error('拒绝符号链接条目目录')
    const real = realpathSync(dir)
    // Windows junction 的 realpath 会指向库外；lstat 也未必报 isSymbolicLink，故再比对真实路径
    if (path.normalize(real).toLowerCase() !== path.normalize(dir).toLowerCase()
      || real.indexOf(catReal + path.sep) !== 0) throw new Error('拒绝符号链接条目目录')
  } catch (e) {
    if (e?.message === '拒绝符号链接条目目录') throw e
    // 条目目录不存在，允许创建
  }
  return dir
}

function oneLine(s, max = 80) {
  const t = String(s ?? '').replace(/\s+/g, ' ').trim()
  return t.length > max ? `${t.slice(0, max)}…` : t
}

/** 读一个条目的目录（无 entry.json 也算一条，散图按文件名当条目名）。 */
function scanDir(category, dir) {
  const id = path.basename(dir)
  let meta = {}
  try { meta = JSON.parse(readFileSync(path.join(dir, META), 'utf8')) } catch {}
  const images = []
  try {
    for (const f of readdirSync(dir)) {
      if (IMAGE_EXT.test(f) && existsSync(path.join(dir, f))) images.push(f)
    }
  } catch {}
  images.sort()
  const name = typeof meta.name === 'string' && meta.name.trim() ? meta.name.trim() : id
  const aliases = Array.isArray(meta.aliases) ? meta.aliases.map(String).filter(Boolean) : []
  return {
    category,
    id,
    name,
    aliases,
    tags: Array.isArray(meta.tags) ? meta.tags.map(String) : [],
    description: typeof meta.description === 'string' ? meta.description : '',
    persona: typeof meta.persona === 'string' ? meta.persona : '',
    traits: typeof meta.traits === 'string' ? meta.traits : '',
    cover: typeof meta.cover === 'string' && images.includes(meta.cover) ? meta.cover : (images[0] || ''),
    images,
    dir,
  }
}

/** 扫描所有分类（返回 { characters:[], outfits:[], scenes:[], props:[] }）。 */
export function scanAll() {
  const lib = {}
  for (const c of CATEGORIES) {
    const root = defaultCategoryDir(c)
    let entries = []
    try {
      for (const name of readdirSync(root)) {
        const dir = path.join(root, name)
        try { if (statIsDir(dir)) entries.push(scanDir(c, dir)) } catch {}
      }
    } catch {}
    entries.sort((a, b) => a.name.localeCompare(b.name, 'zh'))
    lib[c] = entries
  }
  return lib
}

function statIsDir(p) {
  try { const s = lstatSync(p); return s.isDirectory() && !s.isSymbolicLink() } catch { return false }
}

/** 按 id / name / alias 解析条目（与生图工作室一致）。 */
export function resolveRef(category, ref, lib = scanAll()) {
  const list = (lib && lib[category]) || []
  const key = String(ref || '').trim().toLowerCase()
  if (!key) return null
  return list.find((e) =>
    e.id.toLowerCase() === key || e.name.toLowerCase() === key ||
    e.aliases.some((a) => a.toLowerCase() === key)) || null
}

/** 在画面描述里自动识别提到的库条目名。 */
export function mentionedIn(category, text, lib = scanAll()) {
  const t = String(text || '')
  if (!t) return []
  return ((lib && lib[category]) || []).filter((e) =>
    [e.name, ...e.aliases].some((k) => k && k.length >= 2 && t.includes(k)))
}

/** 新建/更新条目元数据（目录不存在则创建）。 */
export function saveEntry(category, data) {
  if (!CATEGORIES.includes(category)) throw new Error('未知分类：' + category)
  const id = safeName(data?.id || data?.name)
  const dir = entryDir(category, id)
  mkdirSync(dir, { recursive: true })
  const meta = {
    name: String(data?.name || id).trim() || id,
    aliases: Array.isArray(data?.aliases) ? data.aliases.map((a) => String(a).trim()).filter(Boolean) : [],
    tags: Array.isArray(data?.tags) ? data.tags.map((t) => String(t).trim()).filter(Boolean) : [],
    description: String(data?.description || ''),
    persona: String(data?.persona || ''),
    traits: String(data?.traits || ''),
    cover: String(data?.cover || ''),
    updatedAt: new Date().toISOString(),
  }
  writeFileSync(path.join(dir, META), JSON.stringify(meta, null, 2), 'utf8')
  return scanDir(category, dir)
}

/** 给条目添加图片（data: base64 或 {name,data}）。 */
export function addImages(category, id, files) {
  const dir = entryDir(category, id)
  if (!existsSync(dir)) throw new Error('条目不存在：' + id)
  const saved = []
  for (const f of files || []) {
    const name = safeName(f?.name || `img-${Date.now()}-${Math.random().toString(36).slice(2, 6)}.png`)
    const file = path.join(dir, IMAGE_EXT.test(name) ? name : name + '.png')
    const buf = Buffer.isBuffer(f?.data) ? f.data : Buffer.from(String(f?.data || '').replace(/^data:[^;]+;base64,/, ''), 'base64')
    if (!buf.length) continue
    writeFileSync(file, buf)
    saved.push(path.basename(file))
  }
  return saved
}

/** 删除条目（不做硬删除：移到 .trash）。 */
export function removeEntry(category, id) {
  const dir = entryDir(category, id)
  if (!existsSync(dir)) return false
  const trash = path.join(directorRoot(), '.trash', category, `${Date.now()}-${path.basename(dir)}`)
  mkdirSync(path.dirname(trash), { recursive: true })
  try { renameSync(dir, trash); return true } catch { return false }
}

/** 从生图工作室导入条目（复制元数据 + 图片，不修改源库）。 */
export function importFromStudio(category, id) {
  if (!CATEGORIES.includes(category)) throw new Error('未知分类：' + category)
  const src = path.join(path.dirname(directorRoot()), 'image-studio', 'library', category, safeName(id))
  if (!existsSync(src) || !lstatSync(src).isDirectory()) throw new Error('生图工作室里找不到该条目：' + category + '/' + id)
  const dst = entryDir(category, id)
  if (existsSync(dst) && lstatSync(dst).isSymbolicLink()) throw new Error('目标条目是符号链接，拒绝覆盖')
  mkdirSync(dst, { recursive: true })
  // 覆盖导入前清掉旧图片，避免残留旧封面/旧图
  for (const f of readdirSync(dst)) {
    if (IMAGE_EXT.test(f)) { try { unlinkSync(path.join(dst, f)) } catch {} }
  }
  let meta = {}
  try { meta = JSON.parse(readFileSync(path.join(src, META), 'utf8')) } catch {}
  const copied = []
  for (const f of readdirSync(src)) {
    const sp = path.join(src, f)
    if (!IMAGE_EXT.test(f) || !lstatSync(sp).isFile()) continue // 拒 symlink，只复制普通图片
    copyFileSync(sp, path.join(dst, f))
    copied.push(f)
  }
  const e = saveEntry(category, { ...meta, id, name: meta.name || safeName(id), cover: meta.cover || copied[0] || '' })
  return e
}

/** 一键导入某分类的全部条目（返回 { imported, failed }）。 */
export function importCategoryFromStudio(category) {
  if (!CATEGORIES.includes(category)) throw new Error('未知分类：' + category)
  const root = path.join(path.dirname(directorRoot()), 'image-studio', 'library', category)
  const imported = []
  const failed = []
  let names = []
  try { names = readdirSync(root) } catch { return { imported, failed } }
  for (const name of names) {
    try {
      if (!lstatSync(path.join(root, name)).isDirectory()) continue
      importFromStudio(category, name)
      imported.push(name)
    } catch (e) { failed.push({ id: name, error: String(e?.message || e) }) }
  }
  return { imported, failed }
}

/** 构造注入给模型的「自有库目录」文本（精简，控制几 KB）。 */
export function catalogText(lib = scanAll(), maxChars = 2800) {
  const out = []
  let budget = maxChars
  for (const c of CATEGORIES) {
    const list = lib[c] || []
    const items = []
    for (const e of list) {
      const line = `${e.name}${e.aliases.length ? `（又名 ${e.aliases.slice(0, 3).join('/')}）` : ''}${e.description ? ` — ${oneLine(e.description, 36)}` : ''}${!e.images.length ? ' (无图)' : ''}`
      if (budget - line.length < 0) break
      budget -= line.length + 2
      items.push(line)
    }
    out.push(`${c}：${items.length ? items.join('；') : '暂无'}${list.length > items.length ? `；…还有 ${list.length - items.length} 项，先用 /library 查` : ''}`)
  }
  return out.join('\n')
}
