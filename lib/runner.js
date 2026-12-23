/**
 * 宿主侧：spawn 真 node 跑子进程脚本，取 stdout 的 JSON 结果。
 * 超时杀进程，支持 AbortSignal。
 */
import { spawn } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import path from 'node:path'
import { resolveRuntime } from './resolve-node.mjs'

const HERE = path.dirname(fileURLToPath(import.meta.url))
const TOOLS = {
  draw: path.join(HERE, '..', 'tools', 'draw.mjs'),
  video: path.join(HERE, '..', 'tools', 'video.mjs'),
}

/** 跑一次子进程，返回解析后的 JSON。 */
export function runTool(kind, payload, { signal, timeoutMs = 240000, label = '豆包任务' } = {}) {
  return new Promise((resolve) => {
    let settled = false
    const finish = (v) => { if (!settled) { settled = true; resolve(v) } }
    // P2：spawn 前就检查 aborted——根本不启动子进程，避免悬空/未处理错误
    if (signal?.aborted) { finish({ ok: false, error: '已取消', aborted: true }); return }

    let runtime
    try { runtime = resolveRuntime(process.env.DSH_HOME) }
    catch (e) { finish({ ok: false, error: String(e?.message || e) }); return }

    let child
    try {
      child = spawn(runtime.file, [TOOLS[kind]], {
        env: runtime.env, stdio: ['pipe', 'pipe', 'pipe'], windowsHide: true,
      })
    } catch (e) { finish({ ok: false, error: '启动子进程失败: ' + String(e?.message || e) }); return }

    const out = []
    const err = []
    let killedReason = null // abort/timeout 时只 kill，等 close 事件再 finish（保证子进程真退出才释放串行槽）
    child.stdout.on('data', (d) => out.push(d))
    child.stderr.on('data', (d) => err.push(d))

    const onAbort = () => { if (killedReason) return; killedReason = { ok: false, error: '已取消', aborted: true }; try { child.kill() } catch {} }
    if (signal) signal.addEventListener('abort', onAbort, { once: true })
    const timer = setTimeout(() => {
      if (killedReason) return
      killedReason = { ok: false, error: `${label}超时（>${Math.round(timeoutMs / 1000)}s）` }
      try { child.kill() } catch {}
    }, timeoutMs)

    child.on('error', (e) => { clearTimeout(timer); finish(killedReason || { ok: false, error: String(e?.message || e) }) })
    child.on('close', () => {
      clearTimeout(timer)
      if (signal) signal.removeEventListener('abort', onAbort)
      if (settled) return
      if (killedReason) { finish(killedReason); return } // abort/timeout：子进程已退出，用预置原因
      const text = Buffer.concat(out).toString('utf8').trim()
      const last = text.slice(Math.max(0, text.lastIndexOf('\n') + 1))
      try { finish(JSON.parse(last || text)) }
      catch { finish({ ok: false, error: '子进程返回非 JSON: ' + last.slice(0, 300) + (err.length ? ' | stderr: ' + Buffer.concat(err).toString('utf8').slice(-300) : '') }) }
    })

    try { child.stdin.write(JSON.stringify(payload)); child.stdin.end() }
    catch (e) { clearTimeout(timer); finish({ ok: false, error: String(e?.message || e) }) }
  })
}

export const runDraw = (payload, opts) => runTool('draw', payload, { ...opts, label: '豆包生图' })
export const runVideo = (payload, opts) => runTool('video', payload, { ...opts, label: '豆包生视频' })
