#!/usr/bin/env node
/**
 * 子进程入口：从 stdin 读 JSON 参数，跑生图，stdout 打印一个 JSON 结果。
 * 宿主侧用 lib/runner.js spawn 本脚本。
 */
import { generate } from '../lib/draw.js'

let raw = ''
process.stdin.setEncoding('utf8')
for await (const chunk of process.stdin) raw += chunk

try {
  const input = JSON.parse(raw || '{}')
  // 串行/豆包就绪由宿主侧 runtime 负责；子进程无状态，只管干活
  const result = await generate(input)
  process.stdout.write(JSON.stringify(result))
} catch (e) {
  process.stdout.write(JSON.stringify({ ok: false, error: String(e?.message || e) }))
  process.exitCode = 1
}
