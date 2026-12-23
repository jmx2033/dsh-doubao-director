#!/usr/bin/env node
/**
 * 子进程入口：从 stdin 读 JSON 参数，跑豆包 CDP 视频生成，stdout 打印 JSON 结果。
 */
import { generateVideo } from '../lib/video.js'

let raw = ''
process.stdin.setEncoding('utf8')
for await (const chunk of process.stdin) raw += chunk

try {
  const input = JSON.parse(raw || '{}')
  // 串行/豆包就绪由宿主侧 runtime 负责；子进程无状态，只管干活
  const result = await generateVideo(input)
  process.stdout.write(JSON.stringify(result))
} catch (e) {
  process.stdout.write(JSON.stringify({ ok: false, error: String(e?.message || e) }))
  process.exitCode = 1
}
