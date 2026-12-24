/**
 * dsh-doubao-director —— 宿主侧内存运行时（阶段 2 重做）。
 *
 * 设计：串行队列 + 豆包启动权 + lease 全部收归宿主单进程（模块级），
 * 子进程 draw/video 无状态，只管连 CDP 干活。这样文件锁的 TOCTOU 竞态全部消失。
 *
 * - 全局串行：所有工具调用走一条 Promise 链，同一时刻只有一个在跑。
 * - 豆包启动权：宿主 ensureDoubao 检查 CDP，不存活才自己 spawn 并记录 ownedPid。
 *   子进程 connect 发现 CDP 已存活就不会再 launch（用户手动开的豆包永不标记为 owned）。
 * - lease：宿主内存维护 lastUsed，idle reaper 只在 activeCalls=0 且有 ownedPid 且闲置超期时关豆包。
 * - PID 安全：ownedPid 是宿主 spawn 拿到的直接 pid；kill 前用 CIM 核对 CreationDate 未变（防 PID 复用）。
 */
import { spawn, spawnSync } from 'node:child_process'
import { existsSync, readFileSync, unlinkSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import { directorRoot } from './store.js'
import { isCdpAlive, waitForCdp } from './cdp.js'

const ownedFile = () => path.join(directorRoot(), 'owned.json')
function saveOwned(pid, createdAt, port = '') {
  try {
    writeFileSync(ownedFile(), JSON.stringify({ pid, createdAt, port, at: Date.now() }), 'utf8')
  } catch {}
}
function loadOwned() {
  try {
    if (!existsSync(ownedFile())) return null
    const j = JSON.parse(readFileSync(ownedFile(), 'utf8'))
    return j?.pid && (j?.createdAt || j?.port) ? j : null
  } catch { return null }
}
function clearOwnedFile() {
  try { unlinkSync(ownedFile()) } catch {}
}

const state = {
  queue: Promise.resolve(),
  activeCalls: 0,
  ownedPid: null,
  ownedSince: 0,
  ownedPort: '', // 主凭据缺失时的次级凭据：本插件 CDP 端口
  createdAt: '', // 豆包主进程的 CreationDate（CIM），用于 PID 复用校验
  ownedChild: null, // 宿主 spawn 的 child 引用，供启动失败回收
  lastUsed: 0,
  disposed: false,
}

// 测试钩子：注入假的 ensure / 进程查询 / kill，避免真连 CDP 或杀进程
let testHooks = null
export function __setRuntimeHooksForTest(hooks) { testHooks = hooks }
/** 测试钩子：直接设置 owned 状态（验证 reaper 的 PID 核验/杀失败保留/activeCalls 拒关）。 */
export function __setOwnedForTest(pid, createdAt, ageMs = 0, port = '') {
  state.ownedPid = pid || null
  state.createdAt = createdAt || ''
  state.ownedPort = port || ''
  state.ownedSince = Date.now() - ageMs
  state.lastUsed = Date.now() - ageMs
  state.ownedChild = null
}

/** 续期（每次工具调用/结束）。 */
function touch() { state.lastUsed = Date.now() }

/** 查某 pid 的命令行（Windows CIM），用于 CIM 创建时间暂不可用时作次级身份凭据。 */
function procCommandLine(pid) {
  if (testHooks?.procCommandLine) return testHooks.procCommandLine(pid)
  if (process.platform !== 'win32' || !pid) return ''
  try {
    const ps = `Get-CimInstance Win32_Process -Filter "ProcessId=${pid}" | ForEach-Object { $_.CommandLine }`
    const r = spawnSync('powershell', ['-NoProfile', '-NonInteractive', '-Command', ps], {
      encoding: 'utf8', windowsHide: true, timeout: 10000,
    })
    return String(r.stdout || '').trim().split(/\r?\n/)[0] || ''
  } catch { return '' }
}

/** 次级凭据：该 PID 命令行的 --remote-debugging-port 参数精确等于本插件端口（拒前缀碰撞如 92250）。 */
function hasPluginMark(pid, port) {
  if (!pid || !port) return false
  const line = procCommandLine(pid)
  if (!line) return false
  const m = /(?:^|\s)--remote-debugging-port=(\d+)(?=\s|$)/.exec(line)
  return Boolean(m && Number(m[1]) === Number(port))
}

/** 查某 pid 的 CreationDate（Windows CIM），用于确认还是同一个进程。 */
function procCreationDate(pid) {
  if (testHooks?.procCreationDate) return testHooks.procCreationDate(pid)
  if (process.platform !== 'win32' || !pid) return ''
  try {
    const ps = `Get-CimInstance Win32_Process -Filter "ProcessId=${pid}" | ForEach-Object { $_.CreationDate.ToString('o') }`
    const r = spawnSync('powershell', ['-NoProfile', '-NonInteractive', '-Command', ps], {
      encoding: 'utf8', windowsHide: true, timeout: 10000,
    })
    return String(r.stdout || '').trim().split(/\r?\n/)[0] || ''
  } catch { return '' }
}

/** 启动失败清理：撤销 owned；仅当 pid 的 CreationDate 与 spawn 快照一致才 kill（防 PID 复用误杀）。 */
function cleanupFailedSpawn(pid, createdAtSnapshot) {
  if (state.ownedPid === pid) { state.ownedPid = null; state.createdAt = ''; state.ownedPort = ''; state.ownedChild = null; clearOwnedFile() }
  if (!pid) return
  if (!createdAtSnapshot) return // 无凭据不杀
  const now = procCreationDate(pid)
  if (now && now === createdAtSnapshot) {
    try { process.kill(pid, 'SIGTERM') } catch {}
  }
  // 进程已退出（now 为空）或 PID 复用（now != 快照）→ 都不杀
}

/**
 * 确保豆包就绪。CDP 已存活则直接返回（无论是用户开的还是之前插件开的，都不重新标记 owned）；
 * 否则由宿主启动，记录 ownedPid + CreationDate。
 */
async function ensureDoubao(cfg) {
  if (testHooks?.ensure) return testHooks.ensure(cfg)
  if (await isCdpAlive(cfg.cdpPort)) return

  const child = spawn(cfg.appExe, [`--remote-debugging-port=${cfg.cdpPort}`], {
    detached: true, stdio: 'ignore', windowsHide: false,
  })
  // P2：spawn error 立即抛，不等满 60s（避免队列/activeCalls 无谓占用）
  const spawnErr = new Promise((_, reject) => child.once('error', reject))
  child.unref()

  // P1：spawn 后立即采集身份凭据；createdAt 暂取不到时留待 CDP 就绪后走次级凭据（端口标记）认领
  const pid = child.pid
  const createdAt = pid ? procCreationDate(pid) : ''
  if (pid && createdAt) {
    state.ownedPid = pid
    state.ownedSince = Date.now()
    state.createdAt = createdAt
    state.ownedPort = cfg.cdpPort
    state.ownedChild = child
    saveOwned(pid, createdAt, cfg.cdpPort)
  }

  // 等待 CDP 就绪；spawn error 一发生就立即失败并取消 waitForCdp 轮询
  const ac = new AbortController()
  let ok = false
  try {
    ok = await Promise.race([
      waitForCdp(cfg.cdpPort, 60000, ac.signal),
      spawnErr.catch((e) => { ac.abort(); throw e }),
    ])
  } catch (e) {
    cleanupFailedSpawn(pid, createdAt)
    throw new Error(`启动豆包失败：${e?.message || e}`)
  }
  if (!ok) {
    cleanupFailedSpawn(pid, createdAt)
    throw new Error('启动豆包后 60s 内 CDP 仍不可用，请确认豆包已登录。')
  }
  // CDP 已就绪且确由本插件 spawn：createdAt 缺失时用「命令行含本插件调试端口」作次级凭据认领，
  // 避免无主进程长期挂机；closeIfIdle 仍按 PID + 凭据核验后才杀。
  if (pid && !state.ownedPid && hasPluginMark(pid, cfg.cdpPort)) {
    state.ownedPid = pid
    state.ownedSince = Date.now()
    state.createdAt = createdAt || ''
    state.ownedPort = cfg.cdpPort
    state.ownedChild = child
    saveOwned(pid, createdAt || '', cfg.cdpPort)
  }
}

/** 全局串行队列：把 fn 接到队尾，前一个完成（无论成功失败）再跑下一个。 */
function enqueue(fn) {
  const run = state.queue.then(fn, fn)
  state.queue = run.catch(() => {})
  return run
}

/**
 * 包一次工具调用：宿主侧串行 + 确保豆包就绪 + 续期。
 * @param {object} cfg 配置（cdpPort/appExe）
 * @param {function} fn 实际执行（runDraw/runVideo）
 */
export function withDoubao(cfg, fn, opts = {}) {
  if (state.disposed) return Promise.resolve({ ok: false, error: '运行时已释放' })
  touch()
  return enqueue(async () => {
    // 入队后、启动豆包前跑准入检查（冷却/每日上限），多个并发调用严格串行判定
    if (typeof opts.before === 'function') {
      const gate = await opts.before()
      if (gate && gate.ok === false) return gate
    }
    state.activeCalls++
    try {
      await ensureDoubao(cfg)
      return await fn()
    } finally {
      state.activeCalls--
      touch()
    }
  })
}

/** 是否由本插件启动（供外部状态展示）。重启宿主后读盘核验 PID+CreationDate，仍能认出自己拉起的豆包。 */
export function isOwnedByPlugin() {
  if (state.ownedPid) return true
  const saved = loadOwned()
  if (!saved) return false
  if (saved.createdAt && procCreationDate(saved.pid) === saved.createdAt) return true
  if (!saved.createdAt && saved.port && hasPluginMark(saved.pid, saved.port)) return true
  clearOwnedFile()
  return false
}

/** 当前活跃调用数。 */
export function activeCount() { return state.activeCalls }

/**
 * 闲置关闭：只在 activeCalls=0 + ownedPid + 闲置超期时执行。
 * kill 前核对 CreationDate 未变（防 PID 复用误杀），无核对凭据则保守不杀但清 owned 状态。
 */
export function closeIfIdle(idleCloseMs = 60000) {
  if (!idleCloseMs || idleCloseMs <= 0) return false
  if (state.activeCalls > 0) return false
  // 重启宿主后内存 owned 为空 → 读盘恢复（并用 owned.json 的 at 作闲置起点）
  let pid = state.ownedPid
  let before = state.createdAt
  let port = state.ownedPort || ''
  let since = state.lastUsed || state.ownedSince
  if (!pid) {
    const saved = loadOwned()
    if (!saved) return false
    pid = saved.pid; before = saved.createdAt || ''; port = saved.port || ''; since = saved.at || Date.now()
    state.ownedPid = pid; state.createdAt = before; state.ownedPort = port; state.ownedSince = since; state.lastUsed = since
  }
  if (Date.now() - since < idleCloseMs) return false
  const now = procCreationDate(pid)
  const clearOwned = () => { state.ownedPid = null; state.createdAt = ''; state.ownedPort = ''; state.ownedChild = null; clearOwnedFile() }
  // 有创建时间凭据且已变化 → PID 被复用，绝不杀
  if (before && now && before !== now) { clearOwned(); return false }
  // 主凭据不可用 → 用次级凭据（命令行含本插件调试端口）核验；仍无凭据则保守不杀
  const identityOk = (before && now && before === now) || (!before && port && hasPluginMark(pid, port))
  if (!identityOk) { clearOwned(); return false }
  try {
    if (testHooks?.kill) {
      const ok = testHooks.kill(pid)
      if (!ok) return false
    } else {
      const r = spawnSync('taskkill', ['/PID', String(pid), '/F', '/T'], { windowsHide: true, timeout: 8000 })
      if (r.status !== 0) return false // 杀失败，保留 owned 下次再试
    }
  } catch { return false }
  clearOwned()
  return true
}

/** 启动宿主侧闲置巡检（unref 定时器）；返回 stop 函数。 */
export function startIdleReaper(getIdleCloseMs, intervalMs = 15000) {
  const timer = setInterval(() => {
    try { closeIfIdle(getIdleCloseMs()) } catch {}
  }, intervalMs)
  timer.unref?.()
  return () => clearInterval(timer)
}

/** 启用（宿主 apply / 重装时调用；模块实例复用时恢复 disposed 状态）。 */
export function enable() { state.disposed = false }

/** 释放（宿主 dispose 时调用）。 */
export function dispose() {
  state.disposed = true
  // 不 kill 豆包：dispose 可能只是插件重载，豆包留给 idle reaper 或下次 enable 后处理
}
