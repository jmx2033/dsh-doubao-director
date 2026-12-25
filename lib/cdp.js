/**
 * dsh-doubao-director —— 豆包 CDP 桥（阶段 1：生图最小链路）。
 *
 * 移植自 dsh-doubao-painter 的 lib/bridge.mjs（MIT），保留核心：
 *   - 极简 CDP 客户端（Node ≥22 全局 WebSocket）
 *   - 带调试端口启动豆包、选聊天页 target、断线重连一次
 *   - 输入/发送、网络监听抓 cgen 原图 URL、下载（豆包 2.40 原图带水印，用户已知悉接受）
 *
 * 只 import node: 内置模块。
 */
import { execSync, spawn } from 'node:child_process'
import { existsSync, readFileSync, writeFileSync, mkdirSync } from 'node:fs'
import path from 'node:path'

export const DEFAULT_CDP_PORT = 9225
export const DEFAULT_APP_EXE = 'D:\\Doubao\\app\\Doubao.exe'
export const CHAT_URL_MARK = 'doubao-chat/chat'

const sleep = (ms) => new Promise((r) => setTimeout(r, ms))

/** 极简 CDP 客户端。 */
export class CdpSession {
  constructor(ws, target, { onClose } = {}) {
    this.ws = ws
    this.target = target
    this._id = 0
    this._pending = new Map()
    this._closed = false
    this._onClose = onClose
    ws.addEventListener('message', (ev) => {
      let msg
      try { msg = JSON.parse(typeof ev.data === 'string' ? ev.data : '') } catch { return }
      if (msg.id === undefined) return
      const p = this._pending.get(msg.id)
      if (!p) return
      this._pending.delete(msg.id)
      msg.error ? p.reject(new Error(`CDP ${p.method}: ${msg.error.message || JSON.stringify(msg.error)}`)) : p.resolve(msg.result)
    })
    ws.addEventListener('close', () => {
      this._closed = true
      for (const [, p] of this._pending) p.reject(new Error('CDP socket closed'))
      this._pending.clear()
      try { this._onClose?.() } catch {}
    })
    ws.addEventListener('error', () => { /* close 兜底 */ })
  }

  send(method, params = {}, timeoutMs = 20000) {
    if (this._closed) return Promise.reject(new Error('CDP socket closed'))
    const id = ++this._id
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this._pending.delete(id)
        reject(new Error(`CDP ${method} 超时（${timeoutMs}ms）`))
      }, timeoutMs)
      this._pending.set(id, {
        resolve: (v) => { clearTimeout(timer); resolve(v) },
        reject: (e) => { clearTimeout(timer); reject(e) },
        method,
      })
      try { this.ws.send(JSON.stringify({ id, method, params })) }
      catch (e) { clearTimeout(timer); this._pending.delete(id); reject(e) }
    })
  }

  async evaluate(expression, timeoutMs = 30000) {
    const r = await this.send('Runtime.evaluate', {
      expression, returnByValue: true, awaitPromise: true, userGesture: true,
    }, timeoutMs)
    if (r.exceptionDetails) {
      const d = r.exceptionDetails
      throw new Error('页面脚本异常: ' + (d.exception?.description || d.text || JSON.stringify(d)).slice(0, 500))
    }
    return r.result?.value
  }

  close() { try { this.ws.close() } catch {} }
}

function openWebSocket(url, timeoutMs = 8000) {
  return new Promise((resolve, reject) => {
    if (typeof WebSocket === 'undefined') {
      reject(new Error('当前 Node 没有全局 WebSocket（需要 Node ≥ 22）'))
      return
    }
    const ws = new WebSocket(url)
    const timer = setTimeout(() => { try { ws.close() } catch {} ; reject(new Error('连接 CDP 超时: ' + url)) }, timeoutMs)
    ws.addEventListener('open', () => { clearTimeout(timer); resolve(ws) })
    ws.addEventListener('error', () => { clearTimeout(timer); reject(new Error('连接 CDP 失败: ' + url)) })
  })
}

export async function isCdpAlive(port = DEFAULT_CDP_PORT, timeoutMs = 1500) {
  try {
    const ac = new AbortController()
    const t = setTimeout(() => ac.abort(), timeoutMs)
    const res = await fetch(`http://127.0.0.1:${port}/json/version`, { signal: ac.signal })
    clearTimeout(t)
    return res.ok
  } catch { return false }
}

export async function listTargets(port = DEFAULT_CDP_PORT) {
  const res = await fetch(`http://127.0.0.1:${port}/json/list`)
  if (!res.ok) throw new Error(`CDP /json/list 返回 ${res.status}`)
  return res.json()
}

export function launchDoubao({ exe = DEFAULT_APP_EXE, port = DEFAULT_CDP_PORT } = {}) {
  if (!existsSync(exe)) throw new Error(`找不到豆包主程序：${exe}`)
  const child = spawn(exe, [`--remote-debugging-port=${port}`], {
    detached: true, stdio: 'ignore', windowsHide: false,
  })
  child.unref()
}

export function isDoubaoProcessRunning() {
  if (process.platform !== 'win32') return false
  try {
    const out = execSync('tasklist /FI "IMAGENAME eq Doubao.exe" /NH', {
      encoding: 'utf8', windowsHide: true, timeout: 8000,
    })
    return /Doubao\.exe/i.test(out)
  } catch { return false }
}

export async function waitForCdp(port = DEFAULT_CDP_PORT, timeoutMs = 45000, signal = null) {
  const deadline = Date.now() + timeoutMs
  while (Date.now() < deadline) {
    if (signal?.aborted) return false
    if (await isCdpAlive(port)) return true
    await sleep(700)
  }
  return false
}

/** 从 URL 列表挑 cgen 原图（cgen 优先，非缩略图次之；豆包 2.40 原图带水印）。 */
export function pickBestImageUrls(urls) {
  const gen = [...new Set(urls.filter((u) => typeof u === 'string' && u.includes('rc_gen_image')))]
  if (gen.length === 0) return []
  const cgen = gen.filter((u) => u.includes('cgen_'))
  if (cgen.length) return cgen
  const nonThumb = gen.filter((u) => !u.includes('cthumb'))
  return nonThumb.length ? nonThumb : gen
}

/** 用图片路径做去重键，忽略签名参数。 */
export function imageKey(url) {
  try {
    const m = String(url).match(/rc_gen_image\/([^~?]+)/)
    return m ? m[1] : String(url).slice(0, 200)
  } catch { return String(url).slice(0, 200) }
}

/** 下载图片；扩展名按响应 Content-Type 纠正。 */
export async function downloadImage(url, filePath, { referer = 'https://www.doubao.com/', timeoutMs = 60000 } = {}) {
  const ac = new AbortController()
  const t = setTimeout(() => ac.abort(), timeoutMs)
  let res
  try {
    res = await fetch(url, {
      signal: ac.signal,
      headers: {
        'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/147.0.0.0 Safari/537.36',
        Referer: referer,
      },
    })
  } finally { clearTimeout(t) }
  if (!res.ok) throw new Error(`下载图片失败：HTTP ${res.status}`)
  const buf = Buffer.from(await res.arrayBuffer())
  const ct = String(res.headers.get('content-type') || '')
  let ext = path.extname(filePath).toLowerCase()
  if (ct.includes('webp')) ext = '.webp'
  else if (ct.includes('jpeg') || ct.includes('jpg')) ext = '.jpg'
  else if (ct.includes('png')) ext = '.png'
  const final = ext && filePath.toLowerCase().endsWith(ext) ? filePath : filePath.replace(/\.[^.]+$/, '') + ext
  mkdirSync(path.dirname(final), { recursive: true })
  writeFileSync(final, buf)
  return { file: final, bytes: buf.length, ext }
}

/** PNG IHDR / JPEG SOF 取宽高；校验签名，失败返回 null。 */
export function imageSize(file) {
  try {
    const buf = readFileSync(file)
    if (buf.length < 24) return null
    // PNG: 完整 8 字节签名 + IHDR chunk（length=13, type=IHDR, 至少 33 字节），宽高在 16/20
    const pngSig = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]
    if (buf.length >= 33 && pngSig.every((b, i) => buf[i] === b)
      && buf.readUInt32BE(8) === 13 && buf.toString('ascii', 12, 16) === 'IHDR') {
      const w = buf.readUInt32BE(16), h = buf.readUInt32BE(20)
      return (w > 0 && h > 0) ? { w, h } : null
    }
    // JPEG: SOI 开头，找 SOF 段（C0-CF，排除 C4=DHT / C8=JPG / CC=DAC）
    if (buf[0] === 0xff && buf[1] === 0xd8) {
      let i = 2
      while (i + 9 < buf.length) {
        if (buf[i] !== 0xff) { i++; continue }
        const marker = buf[i + 1]
        if (marker >= 0xc0 && marker <= 0xcf && marker !== 0xc4 && marker !== 0xc8 && marker !== 0xcc) {
          const len = buf.readUInt16BE(i + 2)
          if (len < 7 || i + 2 + len > buf.length) return null
          const h = buf.readUInt16BE(i + 5), w = buf.readUInt16BE(i + 7)
          return (w > 0 && h > 0) ? { h, w } : null
        }
        if (marker === 0xd8 || marker === 0xd9 || marker === 0x01 || (marker >= 0xd0 && marker <= 0xd7)) { i += 2; continue }
        const len = buf.readUInt16BE(i + 2)
        if (len < 2) break
        i += 2 + len
      }
    }
    return null
  } catch { return null }
}

/**
 * 连上豆包聊天页。自动启动 + 断线重连一次。
 */
export async function connect({ port = DEFAULT_CDP_PORT, appExe = DEFAULT_APP_EXE, autoLaunch = true, launchTimeoutMs = 60000, targetMatch } = {}) {
  async function open() {
    if (!(await isCdpAlive(port))) {
      if (!autoLaunch) throw new Error(`豆包没有以调试模式运行（127.0.0.1:${port} 无响应）`)
      if (isDoubaoProcessRunning()) {
        throw new Error('豆包正在运行但没有调试端口。请先完全退出豆包（托盘 → 退出），插件会用调试端口重新拉起。')
      }
      launchDoubao({ exe: appExe, port })
      const ok = await waitForCdp(port, launchTimeoutMs)
      if (!ok) throw new Error(`启动豆包后 ${launchTimeoutMs / 1000}s 内 CDP 仍不可用。请确认豆包已登录。`)
      // 启动权/owned 归属由宿主侧 runtime 管；子进程这里只是兜底拉起，不标记
    }
    const targets = await listTargets(port)
    const chat = targets.find((t) => targetMatch ? targetMatch(t) : (t.url || '').includes(CHAT_URL_MARK))
    if (!chat) throw new Error('连上了 CDP，但没找到豆包聊天页。请确认豆包已登录并停在主界面。')
    const ws = await openWebSocket(chat.webSocketDebuggerUrl)
    return new CdpSession(ws, chat)
  }
  const session = await open()
  await session.send('Runtime.enable').catch(() => {})
  await session.send('Page.enable').catch(() => {})
  return session
}

/** socket 断了就重连一次，更新 state.session（含 Runtime/Page enable）。 */
async function reconnect(state) {
  state.session.close()
  state.session = await connect(state.connectOpts)
}

function isSocketClosed(e) { return /CDP socket closed/i.test(String(e?.message || e)) }

/** 带一次重连的 evaluate。 */
export async function evaluateWithReconnect(state, expression, opts = {}) {
  try {
    return await state.session.evaluate(expression, opts.timeoutMs)
  } catch (e) {
    if (!isSocketClosed(e)) throw e
    await reconnect(state)
    return await state.session.evaluate(expression, opts.timeoutMs)
  }
}

/** 带一次重连的 send（输入 / Enter / 导航 / Escape 等短命令）。 */
export async function sendWithReconnect(state, method, params = {}, opts = {}) {
  try {
    return await state.session.send(method, params, opts.timeoutMs)
  } catch (e) {
    if (!isSocketClosed(e)) throw e
    await reconnect(state)
    return await state.session.send(method, params, opts.timeoutMs)
  }
}

/**
 * 连所有 CDP target 的 Network，监听豆包生成的图片响应（rc_gen_image + cgen_ 原图，豆包 2.40 带水印）。
 * 豆包 2.40.20 把生成图渲染到另一个会话 target，当前页 DOM 抓不到；网络层不受会话跳转影响。
 * @returns {Promise<{ urls: string[], seen: () => string[], close: () => void }>}
 */
export async function attachSniffer(port, matcher) {
  const found = []
  const sockets = []
  const connected = new Set()

  async function connectNew() {
    // 补挂启动后新出现的 target（豆包生成时可能新开渲染 webview）
    const targets = (await listTargets(port)).filter((t) => t.webSocketDebuggerUrl)
    for (const t of targets) {
      if (connected.has(t.webSocketDebuggerUrl)) continue
      let ws
      try { ws = await openWebSocket(t.webSocketDebuggerUrl, 5000) } catch { continue }
      connected.add(t.webSocketDebuggerUrl)
      let id = 0
      ws.addEventListener('message', (ev) => {
        let m
        try { m = JSON.parse(typeof ev.data === 'string' ? ev.data : '') } catch { return }
        if (m.method === 'Network.responseReceived') {
          const u = String(m.params?.response?.url || '')
          if (matcher(u)) found.push(u)
        }
      })
      sockets.push(ws) // 先登记，确保任何后续异常都能被 close() 清理
      try { ws.send(JSON.stringify({ id: ++id, method: 'Network.enable', params: {} })) } catch {}
    }
  }

  await connectNew()
  return {
    urls: found,
    seen: () => [...new Set(found)],
    rescan: connectNew, // 生成后调用，补挂新 target
    close: () => { for (const ws of sockets) { try { ws.close() } catch {} } },
  }
}

export const attachImageSniffer = (port = DEFAULT_CDP_PORT) =>
  attachSniffer(port, (u) => /\.(?:png|jpe?g|webp)(?:[?~]|$)/i.test(u) && !/\.js|\.css|cthumb|avatar|icon/i.test(u))

/** 监听豆包视频 mp4（douyinvod.com / mime_type=video_mp4）。 */
export const attachVideoSniffer = (port = DEFAULT_CDP_PORT) =>
  attachSniffer(port, (u) => /douyinvod|video_mp4|\.mp4/i.test(u) && !/\.js|\.css/i.test(u))
