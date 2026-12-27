/**
 * dsh-doubao-director —— 生图流程（阶段 1：文生图最小链路）。
 *
 * 豆包 2.40 生图：会话复用 + 输入发送 + 网络层监听抓 cgen URL（DOM 轮询抓不到，图渲染在别的 target）+ 下载 + 尺寸校验。
 * 注意：豆包 2.40 的 cgen_lwm3 原图带「豆包AI生成」水印（用户已知悉并接受），长边校验 ≥ 1800。
 * 参考图上传留到阶段 2。
 *
 * 只 import node: 内置模块与同目录文件。
 */
import { createHash } from 'node:crypto'
import { inflateSync } from 'node:zlib'
import { existsSync, readFileSync, writeFileSync, mkdirSync, unlinkSync, readdirSync, statSync, copyFileSync, renameSync, rmSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import {
  connect, imageKey, pickBestImageUrls, downloadImage, imageSize,
  evaluateWithReconnect, sendWithReconnect, attachImageSniffer, CHAT_URL_MARK,
} from './cdp.js'
import { directorRoot } from './store.js'

const sleep = (ms) => new Promise((r) => setTimeout(r, ms))

// 豆包 CDN 连续请求偶发把同一张旧图以新的 rc_gen_image key 重发 → 用内容哈希判重。
// 每次生图跑独立子进程，所以哈希落盘（directorRoot/recent-draw-hashes.json）才能跨调用生效。
const HASH_KEEP = 40
const HASH_FILE = () => path.join(directorRoot(), 'recent-draw-hashes.json')
export function readRecentHashes() {
  try {
    const arr = JSON.parse(readFileSync(HASH_FILE(), 'utf8'))
    return Array.isArray(arr) ? arr.filter((x) => typeof x === 'string') : []
  } catch { return [] }
}
function writeRecentHashes(list) {
  try { writeFileSync(HASH_FILE(), JSON.stringify(list)) } catch {}
}
/** 记下（或刷新）一个哈希；超长淘汰最旧的。 */
export function rememberDrawHash(h) {
  const list = readRecentHashes().filter((x) => x !== h)
  list.push(h)
  if (list.length > HASH_KEEP) list.splice(0, list.length - HASH_KEEP)
  writeRecentHashes(list)
}

// 豆包 CDN 偶发把同一张图以新 key、重新编码（sha 不同）重发 → 加一层 64bit 感知哈希（dHash）。
// 仅解析 8-bit 灰度/RGB/RGBA PNG；其它格式无法可靠解码时返回 null，退回纯 sha 判重。
const PERCEPTUAL_KEEP = 40
const PERCEPTUAL_FILE = () => path.join(directorRoot(), 'recent-draw-perceptual.json')
export function readRecentPerceptuals() {
  try {
    const arr = JSON.parse(readFileSync(PERCEPTUAL_FILE(), 'utf8'))
    return Array.isArray(arr) ? arr.filter((x) => typeof x === 'string') : []
  } catch { return [] }
}
function writeRecentPerceptuals(list) {
  try { mkdirSync(path.dirname(PERCEPTUAL_FILE()), { recursive: true }); writeFileSync(PERCEPTUAL_FILE(), JSON.stringify(list)) } catch {}
}
/** 64bit dHash（9x8 灰度降采样，逐像素比较左右邻）；无法解码返回 null。 */
export function perceptualHash(file) {
  try {
    const buf = readFileSync(file)
    if (buf.length < 64 || buf.toString('hex', 0, 8) !== '89504e470d0a1a0a') return null
    let pos = 8, w = 0, h = 0, bitDepth = 0, colorType = 0, interlace = 0, idat = []
    while (pos + 12 <= buf.length) {
      const len = buf.readUInt32BE(pos)
      const type = buf.toString('ascii', pos + 4, pos + 8)
      const data = buf.subarray(pos + 8, pos + 8 + len)
      if (type === 'IHDR') {
        w = data.readUInt32BE(0); h = data.readUInt32BE(4)
        bitDepth = data[8]; colorType = data[9]; interlace = data[12]
      } else if (type === 'IDAT') idat.push(data)
      else if (type === 'IEND') break
      pos += 12 + len
    }
    if (bitDepth !== 8 || interlace !== 0 || ![0, 2, 6].includes(colorType) || !(w > 0 && h > 0) || !idat.length) return null
    const channels = { 0: 1, 2: 3, 6: 4 }[colorType]
    const stride = w * channels
    const raw = inflateSync(Buffer.concat(idat))
    const expected = (stride + 1) * h
    if (raw.length !== expected) return null
    // 9x8 均匀采样；按 PNG 规范逐行反滤波（0 None / 1 Sub / 2 Up / 3 Average / 4 Paeth）
    // 必须从第 0 行顺序还原到目标行，因为 Up/Average/Paeth 依赖上一行。
    const sampleRows = new Map()
    const wanted = new Set()
    for (let y = 0; y < 8; y++) wanted.add(Math.min(h - 1, Math.floor(y * h / 8)))
    let prev = Buffer.alloc(stride)
    const paeth = (a, b, c) => {
      const p = a + b - c, pa = Math.abs(p - a), pb = Math.abs(p - b), pc = Math.abs(p - c)
      return pa <= pb && pa <= pc ? a : (pb <= pc ? b : c)
    }
    for (let y = 0; y < h; y++) {
      const rowStart = y * (stride + 1)
      const filter = raw[rowStart]
      if (filter > 4) return null
      const line = Buffer.alloc(stride)
      for (let i = 0; i < stride; i++) {
        const a = i >= channels ? line[i - channels] : 0
        const b = prev[i]
        const c = i >= channels ? prev[i - channels] : 0
        let pred = 0
        if (filter === 1) pred = a
        else if (filter === 2) pred = b
        else if (filter === 3) pred = (a + b) >> 1
        else if (filter === 4) pred = paeth(a, b, c)
        line[i] = (raw[rowStart + 1 + i] + pred) & 255
      }
      if (wanted.has(y)) {
        const out = []
        for (let x = 0; x < 9; x++) {
          const sx = Math.min(w - 1, Math.floor(x * w / 9))
          const base = sx * channels
          let sum = 0
          for (let c = 0; c < channels; c++) sum += line[base + c]
          out.push(Math.round(sum / channels))
        }
        sampleRows.set(y, out)
      }
      prev = line
    }
    const grid = []
    for (let y = 0; y < 8; y++) grid.push(sampleRows.get(Math.min(h - 1, Math.floor(y * h / 8))))
    let bits = 0n
    for (let y = 0; y < 8; y++) for (let x = 0; x < 8; x++) {
      bits = (bits << 1n) | (grid[y][x] > grid[y][x + 1] ? 1n : 0n)
    }
    return bits.toString(16).padStart(16, '0')
  } catch { return null }
}
/** 落盘一个感知哈希；返回 true 表示首次记录，false 表示近似重复。 */
export function rememberPerceptual(file) {
  const p = perceptualHash(file)
  if (!p) return true
  const old = readRecentPerceptuals()
  const dup = old.includes(p)
  const list = old.filter((x) => x !== p)
  list.push(p)
  if (list.length > PERCEPTUAL_KEEP) list.splice(0, list.length - PERCEPTUAL_KEEP)
  writeRecentPerceptuals(list)
  return !dup
}
export function isPerceptualDuplicate(file) {
  const p = perceptualHash(file)
  return p ? readRecentPerceptuals().includes(p) : false
}

/** 等豆包页面出现支持图片的文件上传入口（刚拉起/刚切会话时页面还没渲染完）。 */
async function waitFileInput(state, timeoutMs = 20000) {
  const deadline = Date.now() + timeoutMs
  for (;;) {
    try {
      const doc = await state.session.send('DOM.getDocument', { depth: -1 })
      const q = await state.session.send('DOM.querySelectorAll', { nodeId: doc.root.nodeId, selector: 'input[type="file"]' })
      for (const nodeId of q.nodeIds || []) {
        try {
          const attrs = await state.session.send('DOM.getAttributes', { nodeId })
          const accept = String(attrs.attributes?.[attrs.attributes.indexOf('accept') + 1] ?? '')
          if (/png|jpe?g|webp|image/i.test(accept)) return nodeId
        } catch {}
      }
    } catch {}
    if (Date.now() > deadline) return null
    await sleep(600)
  }
}

/** 上传参考图到豆包输入框（CDP DOM.setFileInputFiles，与 video.js 同机制）。 */
async function uploadRefImages(state, files) {
  if (!files?.length) return 0
  const target = await waitFileInput(state)
  if (!target) throw new Error('没找到支持图片的上传入口（等了 20s，页面可能没停在对话页）')
  const before = await evaluateWithReconnect(state, `document.querySelectorAll('img[src^="blob:"]').length`).catch(() => 0)
  await state.session.send('DOM.setFileInputFiles', { nodeId: target, files: files.map(String) })
  // 豆包有时复用已有 blob 缩略图，或把新图渲染成非 blob 预览 → 用「blob 增加」或「页面出现上传文件名」双判据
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
  const err = new Error(`参考图上传未确认完成（等待 18s 没看到 ${files.length} 张新缩略图）`)
  err.before = before
  throw err
}

/** 上传参考图；偶发未确认时自动重试一次（重取 file input 并清掉可能的残留预览）。 */
async function uploadRefImagesWithRetry(state, files) {
  try {
    return await uploadRefImages(state, files)
  } catch (firstErr) {
    // 仅当首次调用确实执行了 setFileInputFiles 且超时未确认时，才做「已成功但判据漏检」复查；
    // 早期失败（before 缺失）不复查，避免把页面已有 blob 误判为本次上传成功。
    if (typeof firstErr?.before === 'number') {
      const after = await evaluateWithReconnect(state, `JSON.stringify({
        blobs: document.querySelectorAll('img[src^="blob:"]').length,
        tail: (document.body?.innerText || '').slice(-500)
      })`).catch(() => '{}')
      try {
        const cur = JSON.parse(after || '{}')
        const before = firstErr.before
        if ((cur.blobs || 0) - before >= files.length || files.some((f) => String(cur.tail || '').includes(path.basename(String(f))))) {
          return files.length
        }
      } catch {}
    }
    await evaluateWithReconnect(state, `(() => {
      for (const el of document.querySelectorAll('input[type="file"]')) {
        try { el.value = '' } catch {}
      }
      const box = document.querySelector('div.tiptap.ProseMirror, [contenteditable="true"]')
      if (box) { box.focus(); try { document.execCommand('delete', false, null) } catch {} }
    })()`).catch(() => {})
    await sleep(1200)
    return uploadRefImages(state, files)
  }
}

function newId(prefix) {
  const d = new Date()
  const stamp = `${String(d.getFullYear()).slice(2)}${String(d.getMonth() + 1).padStart(2, '0')}${String(d.getDate()).padStart(2, '0')}-${String(d.getHours()).padStart(2, '0')}${String(d.getMinutes()).padStart(2, '0')}${String(d.getSeconds()).padStart(2, '0')}`
  return `${prefix}${stamp}-${Math.random().toString(36).slice(2, 8)}`
}

/** 当前页面 conversation id。 */
async function currentConversationId(state) {
  const href = await evaluateWithReconnect(state, 'location.href').catch(() => '')
  const m = String(href || '').match(/\/chat\/(\d+)/)
  return m ? m[1] : null
}

/** 轮询等待 conversation id 出现（豆包发第一条消息后异步生成 id）。 */
async function waitForConversationId(state, { timeoutMs = 10000, pollMs = 400 } = {}) {
  const deadline = Date.now() + timeoutMs
  while (Date.now() < deadline) {
    const id = await currentConversationId(state)
    if (id) return id
    await sleep(pollMs)
  }
  return null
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

/** 打开（或新建）出图专用会话。 */
async function ensureSession(state, sessionFile) {
  const saved = readSessionId(sessionFile)
  if (saved) {
    const cur = await currentConversationId(state)
    if (cur === saved) return saved
    // 豆包桌面端的聊天页 URL 是 doubao://doubao-chat/chat/<id>（CDP 实测），不是 chrome://
    await sendWithReconnect(state, 'Page.navigate', { url: `doubao://${CHAT_URL_MARK}/${saved}` }).catch(() => {})
    await sleep(2600)
    if (await currentConversationId(state) === saved) return saved
  }
  // 开新对话：点「新对话」，兜底 Ctrl+Shift+K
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

/** 填提示词并回车发送。 */
async function submitPrompt(state, prompt) {
  const focused = await evaluateWithReconnect(state, `(() => {
    const el = document.querySelector('div.tiptap.ProseMirror, [contenteditable="true"]')
    if (!el) return false
    el.focus()
    try {
      const sel = window.getSelection(); const range = document.createRange()
      range.selectNodeContents(el); sel.removeAllRanges(); sel.addRange(range); document.execCommand('delete', false, null)
    } catch {}
    return true
  })()`)
  if (!focused) throw new Error('找不到豆包输入框（页面结构可能变了，或豆包没停在聊天页）')
  await sendWithReconnect(state, 'Input.insertText', { text: prompt })
  await sleep(500)
  for (const type of ['keyDown', 'keyUp']) {
    await sendWithReconnect(state, 'Input.dispatchKeyEvent', { type, key: 'Enter', code: 'Enter', windowsVirtualKeyCode: 13, nativeVirtualKeyCode: 13 })
  }
}

/**
 * 通过画布「保存」按钮取无水印原图（用户在豆包设置里已同意无 AI 生成水印）。
 * 返回 [{ file, url:'' }]；失败返回 []，由调用方回退 cgen 网络下载。
 */
/** 64-bit dHash 汉明距离（0 = 同图；水印/重编码不改变感知哈希）。 */
export function dhashDistance(a, b) {
  if (!a || !b) return Infinity
  let x = BigInt('0x' + a) ^ BigInt('0x' + b)
  let n = 0
  while (x) { n += Number(x & 1n); x >>= 1n }
  return n
}

/** 豆包客户端实际下载目录：优先读 Preferences.download.default_directory，回退系统 Downloads。 */
function doubaoDownloadDir() {
  try {
    const pref = path.join(process.env.USERPROFILE || os.homedir(), 'AppData', 'Local', 'Doubao', 'User Data', 'Default', 'Preferences')
    const j = JSON.parse(readFileSync(pref, 'utf8'))
    const d = j?.download?.default_directory
    if (typeof d === 'string' && d && existsSync(d)) return d
  } catch {}
  return path.join(process.env.USERPROFILE || os.homedir(), 'Downloads')
}

async function downloadCleanViaSaveButton(saveSession, { outDir, expectCount = 1, timeoutMs = 30000 }) {
  // 新版本豆包可能把下载目录设在 outDir 本身，两个候选都监听（去重）
  const dlDirs = [...new Set([doubaoDownloadDir(), outDir].filter((d) => d && existsSync(d)))]
  if (!dlDirs.length) return []
  const before = new Map() // 绝对路径 -> size:mtimeMs
  for (const dir of dlDirs) {
    try {
      for (const f of readdirSync(dir)) {
        const p = path.join(dir, f)
        try { const st = statSync(p); if (st.isFile()) before.set(path.resolve(p), st.size + ':' + st.mtimeMs) } catch {}
      }
    } catch {}
  }

  try {
    // 轮询等本轮生成图 mdbox_image 出现并点开画布（新 cgen 先于画布渲染）
    // 若 dialog 遮罩挡住则先关掉；只点最后一张（本轮新图）
    let opened = false
    for (let i = 0; i < 60; i++) {
      opened = await evaluateWithReconnect(saveSession, `(() => {
        const dlg = document.querySelector('[role="dialog"] button[aria-label="关闭"], [role="dialog"] [data-testid*="close"]')
        if (dlg) { dlg.click(); return false }
        if (document.querySelector('[role="dialog"]')) return false
        const el = [...document.querySelectorAll('[data-testid="mdbox_image"]')].pop()
        if (!el) return false
        el.click(); return true
      })()`).catch(() => false)
      if (opened) break
      await sleep(500)
    }
    if (!opened) return []
    // 等画布 UI 稳定后再点保存
    await sleep(600)
    // 等稳定 testid 的保存按钮出现、无 dialog 遮罩（沿用已打开画布时也要确认可点）
    let clicked = false
    for (let i = 0; i < 40; i++) {
      await sleep(250)
      clicked = await evaluateWithReconnect(saveSession, `(() => {
        if (document.querySelector('[role="dialog"]')) return false
        const btn = document.querySelector('button[data-testid="edit_image_download_button"]')
          || [...document.querySelectorAll('button')].find(b => (b.getAttribute('aria-label') || '').trim() === '保存')
        if (!btn || btn.disabled) return false
        btn.click(); return true
      })()`).catch(() => false)
      if (clicked) break
    }
    if (!clicked) return []

    // 等下载目录出现新文件（排除 .crdownload 与插件自己命名的 img-），两次 500ms 大小不变
    const deadline = Date.now() + timeoutMs
    const fresh = new Map() // 绝对路径 -> size:mtimeMs
    while (Date.now() < deadline) {
      await sleep(500)
      fresh.clear()
      for (const dir of dlDirs) {
        try {
          for (const f of readdirSync(dir)) {
            if (/^img-/.test(f)) continue // 本插件 cgen 下载产物，不是画布保存
            if (/\.crdownload$/i.test(f)) continue
            if (!/\.(png|jpe?g|webp)$/i.test(f)) continue
            const p = path.resolve(dir, f)
            if (before.has(p)) continue
            const st = statSync(p)
            if (!st.isFile()) continue
            // 画布保存刚开始可能留下 0 字节空壳，清理掉，避免污染输出目录
            if (st.size === 0) { rm(p); continue }
            if (st.size < 1024) continue
            fresh.set(p, st.size + ':' + st.mtimeMs)
          }
        } catch {}
      }
      const stable = [...fresh.keys()].filter((p) => {
        try { const st = statSync(p); return fresh.get(p) === st.size + ':' + st.mtimeMs } catch { return false }
      })
      if (stable.length >= expectCount) {
        return stable.slice(0, expectCount).map((p) => {
          const dest = path.join(outDir, `${newId('img-')}${path.extname(p).toLowerCase()}`)
          if (path.resolve(p) === dest) return { file: p, url: '' }
          try { renameSync(p, dest) }
          catch { copyFileSync(p, dest); try { unlinkSync(p) } catch {} }
          return { file: dest, url: '' }
        })
      }
    }
    return []
  } catch { return [] }
}

/**
 * 主入口：文生图一次。
 * @param {object} opts { prompt, drawAspect, refImages, outDir, sessionFile, port, appExe, timeoutMs, minSize }
 * @returns {Promise<{ok, files, urls, seconds, resolution, ...}>}
 */
export async function generate({ prompt, drawAspect = 'auto', drawModel = '', refImages = [], outDir, sessionFile, port, appExe, timeoutMs = 180000, minSize = 1024 } = {}) {
  if (!prompt || !String(prompt).trim()) throw new Error('prompt 不能为空')
  const started = Date.now()
  const state = { session: null, connectOpts: { port, appExe } }
  state.session = await connect(state.connectOpts)
  let sniffer = null
  let saveSession = null
  const pendingDir = path.join(outDir, '.pending')
  // 上次若被 runner 强杀（绕过 finally），本次启动先扫尾清掉旧暂存
  try { rmSync(pendingDir, { recursive: true, force: true }) } catch {}
  try {
    await ensureSession(state, sessionFile)
    // 会话页单独连一条，专供画布「保存」无水印下载；失败不影响主流程回退
    try {
      saveSession = {
        session: await connect({ port, appExe, targetMatch: (t) => /\/chat\/\d+/.test(t.url || '') }),
        connectOpts: { port, appExe, targetMatch: (t) => /\/chat\/\d+/.test(t.url || '') },
      }
    } catch {}

    // 网络层监听所有 target 的 cgen 原图 URL（豆包 2.40 把生成图渲染到别的 target，DOM 轮询抓不到）
    sniffer = await attachImageSniffer(port)
    await sleep(1200)
    const baseline = new Set(sniffer.seen().map(imageKey)) // 旧图避让：提交前已出现的 cgen

    // 参考图（自有库条目 / 显式传入）先上传，再发指令
    const refs = (Array.isArray(refImages) ? refImages : []).filter((f) => typeof f === 'string' && existsSync(f))
    if (refs.length) await uploadRefImagesWithRetry(state, refs)

    // 画幅/模型是可选指令参数（auto/空时不加），单独放参数区不混进画面描述
    const params = []
    if (drawAspect && drawAspect !== 'auto') params.push(`画幅比例 ${drawAspect}`)
    if (drawModel) params.push(`模型 ${String(drawModel).trim()}`)
    const paramNote = params.length ? `\n【生成参数】${params.join('，')}` : ''
    const prefix = refs.length ? `根据${refs.length > 1 ? '这些图' : '这张图'}，按下面的描述画一张全新的画面（参考图只取长相/服饰/场景设计，严禁照搬姿势表情构图）：` : ''
    await submitPrompt(state, prefix + String(prompt) + paramNote)

    // 等网络里出现「真正新」的 cgen 原图：新 key + 内容哈希不在已下载集合（落盘，跨子进程生效）
    const deadline = Date.now() + timeoutMs
    const accepted = []
    const checked = new Set() // 已处理过的 URL key（成功/重复才永久排除，下载失败允许后续重试）
    let pageText = ''
    let sawDuplicate = false
    mkdirSync(outDir, { recursive: true })
    mkdirSync(pendingDir, { recursive: true })
    const rm = (f) => { try { if (f && existsSync(f)) unlinkSync(f) } catch {} }
    // 暂存文件提升为正式 img-*；只保留一份，避免「无水印 + 带水印」双份
    const promote = (src, ext) => {
      const dest = path.join(outDir, `${newId('img-')}${ext || path.extname(src).toLowerCase() || '.png'}`)
      try { renameSync(src, dest) }
      catch { copyFileSync(src, dest); rm(src) }
      return dest
    }
    const record = (file, url, clean) => {
      const hash = createHash('sha256').update(readFileSync(file)).digest('hex')
      rememberDrawHash(hash)
      const pHash = perceptualHash(file)
      rememberPerceptual(file)
      accepted.push({ url, file, hash, pHash, clean })
    }

    while (Date.now() < deadline) {
      await sleep(1500)
      const fresh = sniffer.seen().filter((u) => !baseline.has(imageKey(u)))
      const cands = pickBestImageUrls(fresh).filter((u) => u.includes('cgen_') && !checked.has(imageKey(u)))
      // 先把本轮新 cgen 图下载到隐藏暂存，作为感知哈希基准；绝不直接落正式文件
      const staged = []
      for (const u of cands) {
        const key = imageKey(u)
        checked.add(key)
        const base = path.join(pendingDir, `${newId('cgen-')}.png`)
        try {
          const dl = await downloadImage(u, base)
          staged.push({ url: u, key, file: dl.file, pHash: perceptualHash(dl.file), clean: null })
        } catch {
          rm(base); rm(path.join(pendingDir, path.basename(base, '.png') + '.jpg'))
          rm(path.join(pendingDir, path.basename(base, '.png') + '.webp'))
          checked.delete(key) // 下载失败不永久排除，下一轮仍可重试
        }
      }
      // cgen 已到手，说明生成完成；再点画布「保存」取无水印版，并按 dHash 与暂存 cgen 配对
      // 画布浮层可能没切到本轮图；未配对时最多重试 2 次，仍不符才回退 cgen
      let tries = 0
      while (staged.length && tries < 2 && staged.some((s) => !s.clean)) {
        tries++
        const clean = saveSession
          ? await downloadCleanViaSaveButton(saveSession, { outDir, expectCount: 1, timeoutMs: 30000 })
          : []
        for (const c of clean) {
          const cHash = perceptualHash(c.file)
          // 只接受与本轮某张 cgen 感知一致的保存图；错图/超时落盘的上一轮图直接删掉
          const match = staged.find((s) => !s.clean && dhashDistance(s.pHash, cHash) <= 2)
          if (!match) { rm(c.file); continue }
          match.clean = c.file
        }
      }
      // 逐张结算：有匹配的无水印图就只留无水印；否则把 cgen 暂存提升为唯一正式文件
      for (const s of staged) {
        const file = s.clean ? promote(s.clean) : promote(s.file)
        rm(s.file)
        const hash = createHash('sha256').update(readFileSync(file)).digest('hex')
        if (readRecentHashes().includes(hash) || isPerceptualDuplicate(file)) {
          sawDuplicate = true
          rememberDrawHash(hash); rememberPerceptual(file)
          rm(file)
          continue
        }
        record(file, s.clean ? '' : s.url, Boolean(s.clean))
      }
      if (accepted.length) break // 本轮所有新图一起收下（保留一次生成多张的语义）
      pageText = await evaluateWithReconnect(state, `(document.body?.innerText || '').slice(-600)`).catch(() => '')
      if (/生成失败|额度不足|次数已用完|请稍后再试/.test(pageText || '')) {
        throw new Error('豆包页面提示生成失败：' + String(pageText).slice(-200))
      }
    }
    if (!accepted.length) {
      throw new Error('豆包没有返回新图片（网络层只抓到重复缓存图或超时）。'
        + (sawDuplicate ? ' 提示：豆包返回了重复缓存图，请稍后重试或点击豆包界面的重新生成。' : '')
        + (pageText ? ` 页面尾部：${String(pageText).slice(-300)}` : ''))
    }

    const files = []
    const urls = []
    try {
      for (let i = 0; i < accepted.length; i++) {
        const size = imageSize(accepted[i].file)
        const long = size ? Math.max(size.w, size.h) : 0
        if (!size || size.w <= 0 || size.h <= 0 || long < minSize) {
          throw new Error(`原图尺寸不达标（${size ? `${size.w}×${size.h}` : '无法解析'}，要求长边 ≥ ${minSize}）：${accepted[i].file}`)
        }
        files.push(accepted[i].file)
        urls.push(accepted[i].url)
      }
    } catch (e) {
      // 尺寸异常时先算出本批感知哈希，再清理文件并回滚两套哈希（否则重试会被误判重复）
      const keepP = new Set(accepted.map((a) => a.pHash).filter(Boolean))
      for (const a of accepted) { try { if (existsSync(a.file)) unlinkSync(a.file) } catch {} }
      const keep = new Set(accepted.map((a) => a.hash))
      writeRecentHashes(readRecentHashes().filter((h) => !keep.has(h)))
      writeRecentPerceptuals(readRecentPerceptuals().filter((p) => !keepP.has(p)))
      throw e
    }
    // 出图成功后才记 conversation id（此时 id 早已生成），供下次复用
    const convId = await waitForConversationId(state, { timeoutMs: 3000 })
    if (convId && sessionFile) writeSessionId(sessionFile, convId)
    return {
      ok: true, files, urls,
      size: (() => { const s = imageSize(files[0]); return s ? `${s.w}×${s.h}` : '' })(),
      seconds: Math.round((Date.now() - started) / 100) / 10,
      resolution: 'original',
      clean: accepted.every((a) => a.clean === true),
      pageText,
    }
  } finally {
    // 无论成功/失败/超时，清空暂存目录，避免残留半截或重复文件
    try { rmSync(pendingDir, { recursive: true, force: true }) } catch {}
    try { sniffer?.close() } catch {}
    try { saveSession?.session.close() } catch {}
    state.session.close()
  }
}
