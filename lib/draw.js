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
import { existsSync, readFileSync, writeFileSync, mkdirSync, unlinkSync } from 'node:fs'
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
  throw new Error(`参考图上传未确认完成（等待 18s 没看到 ${files.length} 张新缩略图）`)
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
  try {
    await ensureSession(state, sessionFile)

    // 网络层监听所有 target 的 cgen 原图 URL（豆包 2.40 把生成图渲染到别的 target，DOM 轮询抓不到）
    sniffer = await attachImageSniffer(port)
    await sleep(1200)
    const baseline = new Set(sniffer.seen().map(imageKey)) // 旧图避让：提交前已出现的 cgen

    // 参考图（自有库条目 / 显式传入）先上传，再发指令
    const refs = (Array.isArray(refImages) ? refImages : []).filter((f) => typeof f === 'string' && existsSync(f))
    if (refs.length) await uploadRefImages(state, refs)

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
    while (Date.now() < deadline) {
      await sleep(1500)
      const fresh = sniffer.seen().filter((u) => !baseline.has(imageKey(u)))
      const cands = pickBestImageUrls(fresh).filter((u) => u.includes('cgen_') && !checked.has(imageKey(u)))
      for (const u of cands) {
        const key = imageKey(u)
        checked.add(key)
        const base = path.join(outDir, `${newId('img-')}.png`)
        const clean = (f) => { try { if (f && existsSync(f)) unlinkSync(f) } catch {} }
        try {
          const dl = await downloadImage(u, base)
          // downloadImage 会按 Content-Type 纠正扩展名，异常时可能留下 base 或 dl.file 两个文件
          const hash = createHash('sha256').update(readFileSync(dl.file)).digest('hex')
          if (readRecentHashes().includes(hash)) {
            sawDuplicate = true
            rememberDrawHash(hash) // 命中即刷新 LRU，推迟淘汰
            clean(dl.file); clean(base)
            continue
          }
          rememberDrawHash(hash)
          accepted.push({ url: u, file: dl.file, hash })
        } catch {
          const stem = path.basename(base, '.png')
          clean(base); clean(path.join(outDir, stem + '.jpg')); clean(path.join(outDir, stem + '.webp'))
          checked.delete(key) // 下载失败不永久排除，下一轮仍可重试
        }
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
      // 尺寸异常时清理本批所有已下载但未交付的图片，并回滚本批哈希（否则重试会被误判重复）
      for (const a of accepted) { try { if (existsSync(a.file)) unlinkSync(a.file) } catch {} }
      const keep = new Set(accepted.map((a) => a.hash))
      writeRecentHashes(readRecentHashes().filter((h) => !keep.has(h)))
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
      pageText,
    }
  } finally {
    try { sniffer?.close() } catch {}
    state.session.close()
  }
}
