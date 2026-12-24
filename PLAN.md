# dsh-doubao-director 实施方案（v5）

> 状态：v4 已审；v5 按用户 2026-12-21 方向调整（豆包生图降级为备用、视频为重心）。通过前不写代码。
> 目标：`doubao_draw`（生图，用户点名才用）+ `doubao_make_video`（视频，重头戏），产出配图 / 配视频并返回对话。
> **v5 方向变更（用户 2026-12-21）**：豆包生图因无水印受阻 + 效果不如 gpt-image，降级为「仅用户点名才用」；
> 日常生图默认走生图工作室（image_generate），`doubao_draw` 不再主动发图。**视频是重头戏**，后续重心转向 `doubao_make_video`。
> **v5 视频决策（用户 2026-12-21）**：① 先攻豆包 CDP 视频（优先级最高）；② WorkBuddy 兜底保留 ≤3 次（逼攻豆包）；
> ③ 文生视频 + 首帧图生视频都要，最好支持**多参考图出视频**（新需求）。
> **v5 视频关键发现（2026-12-21 真调探查）**：豆包视频生成是**对话式**的——在输入框发「生成视频：...」→ 豆包识别 videoGen 技能 →
> 返回确认方案（模型 seedance 2.0 mini / 时长 / 比例）+ **需二次确认**（点显示「免费」的按钮）→ 后台生成 → 抓视频 URL。
> seedance 2.0 mini 显示「免费」，有利于「优先榨豆包」。CDP 化路径：发指令→等确认→点确认→网络监听抓 mp4→下载。
> **二次确认流程（2026-12-21 截图+DOM 实测搞清）**：完整交互是三步——
> ① 发「生成视频：...」→ 出确认方案气泡（模型 seedance 2.0 mini / 时长 / 比例）；
> ② 点确认方案气泡里的 **「免费」操作按钮**（消息底栏，x≈784）→ 把视频配置加载到**底部输入框**（出现「模型 Seedance 2.0 Mini」「自动·10s」配置标签）；
>    气泡里 `header-eGdsQP` 按钮也能展开配置面板；
> ③ 点底部输入框的 **「发送」按钮**（aria-label=发送，x≈1466）→ 真正开始后台生成。
> 之前失败是因为只点了「免费」或填了文字，没点最后的「发送」。
> **豆包视频全链路已真调跑通（2026-12-21）**：三步确认后后台生成约 130s，「本轮消耗已减免」（seedance 2.0 mini 免费）；
> 生成完成后 `<video>` 元素挂出 mp4 URL（`v6-show.douyinvod.com`，1280×720/10s，URL 含 `lr=video_gen_watermark_dyn` 即带动态水印）；
> 下载成功 2.25MB h264 可播放。**视频采集方式 = 等 `<video>` 元素 src 出现并下载**（不是网络监听，视频 URL 不在 Network 响应里）。
> **视频水印实测（2026-12-21）**：抽帧确认 mp4 **右下角有「豆包AI生成」水印**，URL 含 `lr=video_gen_watermark_dyn`。
> **无水印通道最终发现（2026-12-21，用户坚持深挖找到）**：豆包页面里藏了无水印流，跟生图 cgen 同一个套路！
> 同一视频有**两个 video 元素**：① 带水印 `v9-show.douyinvod.com/...lr=video_gen_watermark_dyn`；
> ② **无水印 `v26-vdl.doubao.com/...lr=unwatermarked`**（第二个，稍后挂出）。抽帧实测无水印流右下角干净。
> 画布内播放用无水印流（用户观察正确，非裁切），但"下载"按钮导出的是带水印版（用户实测）。
> `video.js` 已改为：`readVideoSrcsFromDom` 读所有 video src + 网络监听合并，`pickFreshVideoUrl` 优先 `lr=unwatermarked`，
> 采集循环先等无水印流 25s、超时才退回带水印。这是**核心突破**：豆包视频也能拿无水印原片。
> **无水印流不稳定（2026-12-21 连续真调）**：第一次抓到 unwatermarked（干净）；复用会话第二次只有带水印 video、
> 点开/双击视频都没触发无水印流——说明豆包并非每次都挂无水印 URL（可能取决于生成管线/用户如何打开画布）。
> 当前策略已是最优：有 25s 优先窗口抓无水印，没有就退回带水印，功能不受影响。不继续钻豆包侧不确定性。
> **实现注意**：导航到会话后输入框是异步渲染的，`submitPrompt` 必须轮询等输入框出现（最多 12s），否则会报「找不到输入框」（2026-12-21 真调踩过）。
> **确认交互不稳定（2026-12-21）**：点「免费」后豆包有两种表现——a) 输入框加载配置面板+出现「发送」按钮（要点发送）；b)「免费」本身即确认、直接后台生成。
> `video.js` 兼容两种：点免费后等 8s，出现发送按钮就点，否则视为已确认直接等视频。采集需旧视频避让（提交前记录 video src 基线）。
> **二次确认最终真相（2026-12-21 用户实测澄清）**：界面上那个「确认」**不是按钮，是用户手打发送的消息**。
> 真正流程：发「生成视频：...」→ 出确认方案 → **再发一条「确认」文字** → 后台生成。
> `video.js` 已改为 `sendConfirm()` 发「确认」文字。之前找「免费」/「发送」/「确认按钮」全错。
> **视频采集方式（2026-12-21 实测确定）**：生成完成后视频进「图片与视频」产物面板（懒加载），必须点开面板才加载 mp4；
> mp4 URL 不在 `<video>` 元素（对话式生成时）、需用网络监听抓 `douyinvod.com`（HTTP 206 分段）。`video.js` 已改为
> `attachVideoSniffer` + `waitVideoDone` + `openMediaPanel`。
> **图生视频已实现（2026-12-21）**：`doubao_make_video` 加 `ref_images`（本地绝对路径，可多张），`video.js` 用 CDP `DOM.setFileInputFiles`
> 上传到 input[type=file]（accept 含 png/jpg/webp，multiple=true），指令改「根据这张图生成视频：...」。真调探查确认豆包识别参考图——
> 确认方案写「将基于这张宇航员柴犬图片制作动态视频，保持原有构图与质感」，比例自动跟随参考图（3:4）。
> **多参考图来源（用户 2026-12-21 指定）**：直接读生图工作室已有库 `<DSH_HOME>\image-studio\library\` 的条目图——
> 穿搭三视图 `characters/<id>/outfit_sheet.jpg`（**已含人物长相+服饰，不要再单独传 body_sheet**——用户 2026-12-21 指出重复）、
> 场景 `scenes/<id>/*.jpg`、纯服饰 `outfits/<id>/outfit_*.png`。推荐组合：人物穿搭三视图 + 场景，验证角色/场景一致性。

## 0. 审查与用户反馈记录

| 轮次 | 结论 | 处理 |
| --- | --- | --- |
| v1 审查 | 需修改后通过（2 阻断 + 5 建议 + 3 可选 + 5 未决） | 已逐条修订，见 v2 |
| v2 复审 | 通过（10/10 项到位，无阻断；1 处措辞张力） | — |
| v3 用户反馈修订 | 待复审 | 用户 2026-12-21 反馈：① 并存顺位「提示模型改调 image_generate」+ 先 doubao-first 跑一段看效果；② 最小设置页；③ 视频展示用 DSH file 块附件；④ 阶段 5 先试纯 UI，不行再接受身份注入；⑤ 兜底预算不变 |
| v3 复审 | 需修改后通过 | 已按意见修订，见 v4：dailyLimit=0 改为「禁用阈值」；不记 `provider: studio`（改记顺位提示事件）；fallbackBudget 硬上限 3；阶段 5 改为「移植 signin 的 CDP 通道实现」并写明端口对齐（signin 9222 / 本插件 9225）；`fetchVideoNoWatermarkUrl` 的 cookieHeader 从 signer 登录态取；`saveFile` 无样例待阶段 4 实测 |

修订对照（v1 → v2，已通过复审）：
- B1（阶段 5 CDP 视频通道与 signin 源码矛盾）→ §7 阶段 5 改写：复用 signin 的 CDP 通道 = `ensureSigner().postChatStream`（页面内发请求），
  依赖 `getIdentitySafe()` 注入 `device_id / fp / web_id`（signer.js:35-69、244-255；doubao-engine.js:669-689），且该通道是直连失败后的降级通道；
  先验证这条通道能否独立跑通，再决定是否剥离；剥离不了交用户定路线。
- B2（视频封面无数据来源）→ 封面 = ffmpeg 抽 mp4 首帧（本机 `D:\xfy\asr\bin\ffmpeg.exe` 可用，路径可配）；无 ffmpeg 时无封面、只回路径。
- S1（data URL 不承诺）→ 阶段 4 只写「实测」，不支持则记录限制、首帧图生视频顺延阶段 5。
- S2（兜底计数口径）→ 统一为「整个开发过程跨阶段累计 ≤ 3 次」，记在 `history.jsonl`（provider=workbuddy）。
- S3（候选 A 依赖 history.jsonl 语义不一致）→ §9 去掉跨插件读 history 的让位，只保留提示词职责切分 + 本插件独立冷却。
- S4（尺寸阈值）→ §6：长边 ≥ 1800 且宽高非零（painter 实测 cgen 2848×1600 / 图生图 2048×1152；实测更低则回写）。
- S5（timeoutMs 上限）→ §11 第 10 点：阶段 4 实测宿主工具超时边界并回写。
- O1/O2/O3 → package.json 字段细化、额度计数保护、设置页 UI 固化为待办（v3 改为最小设置页，见 §4）。

## 1. 已确认决策（含用户 2026-12-21 反馈）

| 项 | 决定 |
| --- | --- |
| 插件名 | `dsh-doubao-director`（目录 `D:\dsh-plugins\dsh-doubao-director`） |
| 与 `image_generate` 关系 | **v5 改：日常生图默认走生图工作室（`image_generate`），`doubao_draw` 仅用户点名"用豆包生图"才调用，不主动发图**（§9） |
| 参考库 | 新建自有库；`image-studio` 已有条目可一键导入（读它的 `entry.json` + 图片，复制，不改原库） |
| 视频路线 | **视频是重头戏（v5）**；豆包 CDP 为主；WorkBuddy 网关兜底，整个开发过程（跨阶段累计）兜底调用 ≤ 3 次 |
| 视频展示 | DSH `file` 块附件（`attachments.saveFile` 提交 mp4；阶段 4 验证聊天 UI 呈现，不呈现回退封面+路径）+ ffmpeg 首帧封面 |
| 设置页 | 最小设置页（端口 / 顺序 / 冷却 / 兜底 / 额度上限 / 状态） |
| 阶段 5 身份依赖 | 先试纯 UI 操作（豆包客户端视频入口），不行再接受复用 signin 的 CDP 通道 + 身份注入 |
| 审查 | 每阶段自测后走 `collab_review` 阶段验收，通过后再向用户汇报 / 进入下一阶段 |

## 2. 环境事实（2026-12-21 实测）

- 豆包桌面端：`D:\DouBao\Doubao.exe`（Doubao Launcher 2.40.20，Chromium 147 内核），当前未运行；主程序是 `D:\DouBao\app\Doubao.exe`。
- WorkBuddy 网关：`127.0.0.1:7863` 监听中（进程 `wb2api`），未带 key 返回 401。
  文档 `C:\Users\MQ223\AppData\Local\wb2api\README.md`；接口 `POST /v1/videos/generations`（`wait=false` 秒回 `task_id`）、
  `GET /v1/videos/{task_id}`、`GET /v1/videos/{task_id}/content`；模型 `cn:minimax-video-h3`
  （4s / 16:9 / 有声，实测 ≈124s、57.14 积分）；参数 `prompt / model / seconds / resolution / aspect_ratio /
  negative_prompt / enable_audio / watermark / image / last_image`；`image`（图生视频）文档只写「公网 / 签名 URL」，
  本地图能否用 data URL **未知**（阶段 4 实测）；回执**没有封面字段**（只有 `data[].url` / `videos[].url` / `usage`）。
  API key 在 wb2api 的 `config.json` 的 `api_key` 字段（不复制进本插件，用户填到本插件配置）。
- DSH 0.2.2-rc.5，desktop profile `C:\Users\MQ223\.dsh\profiles\desktop`。`dsh.cmd` 当前报 `MODULE_NOT_FOUND`
  （`app.asar\...\dsh-desktop-host\lib\cli.js` 不存在），**CLI 安装暂不可用**。安装走已有插件的方式：
  profile `package.json` 的 `dependencies` 加 `"dsh-doubao-director": "link:D:/dsh-plugins/dsh-doubao-director"`，
  `dsh.profile.bundles` 加 `dsh-doubao-director`，重启 DSH。
- DSH 工具结果块类型有 `text / reasoning / image / file / tool-call` 等，**没有 video 块**。
  图片经 `ctx.get('attachments').saveImages` 转 `image` 块（image-studio 已这样做）；
  `ctx.get('attachments').saveFile` 可提交任意文件（`SaveFileAttachment { data, name? }`）成 `file` 块；
  工具结果里 `file` 块在聊天 UI 是否呈现**待阶段 4 验证**（用户消息层的 file 块 UI 有处理）。
- 工具可声明 `timeoutMs`，省略 = 无 deadline；宿主是否有硬上限待阶段 4 实测。
- 本机 ffmpeg 不在 PATH；`D:\xfy\asr\bin\ffmpeg.exe` 存在（视频抽首帧封面用，路径可配）。
- 参考仓库已拉取到 `D:\dsh-plugins\artifacts\refs\{painter,signin,drawai}\`（只读调研，不进提交）。

## 3. 参考仓库调研结论（只列会用到的）

**painter（生图，主参考）**
- 外壳：`inject=['tools','workingDirectory']`；注册 `doubao_paint` / `doubao_status`；执行走独立 node 子进程
  `tools/paint.mjs --stdin-json --json`（`lib/index.js:67`），超时杀进程，返回 JSON。
- CDP：端口默认 9225；`isCdpAlive` GET `/json/version`；`listTargets` GET `/json/list`；
  `launchDoubao` spawn `--remote-debugging-port=9225`（detached）；`waitForCdp` 45s；
  target 取 `url` 含 `doubao-chat/chat` 的页面；`CdpSession` 用 Node≥22 全局 WebSocket，send 超时 20s，**无断线重连**。
- 输入/发送：输入框 `div.tiptap.ProseMirror, [contenteditable="true"]`；`Input.insertText` 填词；
  `Input.dispatchKeyEvent` Enter 发送；采集 `img` 的 `currentSrc||src` 含 `rc_gen_image`。
- 完成判定：图片出现即完成（文案 `/图片已生成|生成完成|已完成/` 加分）；错误文案
  `/生成失败|无法生成|请稍后再试|额度不足|次数已用完/` 提前结束；默认超时 180s、poll 1500ms。
- 原图：聊天流先出现 `cthumb`（带水印）；**点开预览后 DOM 才挂 `cgen`**（实测 2848×1600 无水印，图生图 2048×1152）。
  `ensureOriginalUrls` 点开每张缺 cgen 的图 → 等 2s → 重采 → Esc 关闭；`imageKey` 取 `rc_gen_image/<hash>`；
  下载带 `Referer: https://www.doubao.com/` + Chrome UA，按 content-type 纠正扩展名；**无分辨率校验**；
  拿不到 cgen 时**降级用缩略图**（我们不要这个降级）。
- 旧图避让：提交前 `waitForImagesStable`（quiet 1200ms / max 8000ms）→ 抓 `beforeKeys`；发送后 1.5s 再采一次
  基线并入 → `waitForNewImages` 只认新 key。
- 会话复用：session id 存 `~/.dsh/doubao-session.json`，`Page.navigate chrome://doubao-chat/chat/<id>`；
  `newChat` 点「新对话」兜底 Ctrl+Shift+K。
- 参考图：`DOM.getDocument` → `querySelectorAll('input[type="file"]')` → `DOM.setFileInputFiles` → 等 2.5s 上传。
- 文件锁：`FileLock`（`wx` 原子创建，stale 15min，wait 10min，poll 800ms）**已实现但未接线**（要我们接线）。
- 失败：登录态检查 `isLoggedIn` 存在但 `doubao_status` 未调用（`loggedIn` 恒 false）；原图失败降级缩略图。

**signin（视频范式，只取思路）**
- `startVideoJob` → `engine.streamChat({skill:'videoGen', ...})`；直连豆包网页协议优先（含号池切换/续期），
  失败降级到 CDP 通道。**CDP 通道 = `ensureSigner()` 返回的 `signer.postChatStream` / `postJson` 在页面里发请求**
  （`doubao-engine.js:669-689`、`1190`、`1206`），不是模拟点击；`signer` 需要页面中继身份
  `getIdentitySafe()` 注入 `device_id / fp / web_id`（`signer.js:35-69`、`244-255`）。
- 异步任务：job 对象持久化、`wait: grace` 宽限 120s 后返回 jobId、`resumeJob(jobId)` 续查、`cancelJob`；轮询 600s / 3500ms。
- 存在 `fetchVideoNoWatermarkUrl`（具体逻辑未读，未验证）；有额度闸 `enforceSpendGate`（media-jobs.js:372/799）；
  时长/分辨率硬限制未在代码里看到。
- 内联播放：`doubao_show_media` 工具 + 客户端卡片（`client/doubao-card.js`），**具体机制未读，未验证**。

**drawai（视频插件设计）**
- 视频不是豆包 CDP：本地 Remotion 逐帧渲染 + ffmpeg；图像是 ComfyUI / OpenAI 兼容接口。
- 可借鉴：任务队列（`createDrawingQueue`，按 sessionId 暂停）、并发上限（活动任务 ≥8 抛错）、重启后未完成任务标 `interrupted`、结果回填画布节点 + 文本通知。

**三者共同的缺口（我们要补）**：都没有「img- 编号」体系；painter 只返回路径文本，不显示图片块；drawai 只回文本。

## 4. 架构

```
dsh-doubao-director/
  package.json        name=dsh-doubao-director、type=module、main=lib/index.js、
                      exports{".":"./lib/index.js","./client":"./lib/client.js","./cordis.patch.yml":"./cordis.patch.yml","./package.json":"./package.json"}、
                      dsh.bundle.patch="./cordis.patch.yml"、dsh.client{platform:"web",inject:[]}、engines.node>=22（照 dsh-image-studio）
  cordis.patch.yml    - insert: [{ id: doubao-director, name: dsh-doubao-director }]
  lib/
    index.js          入口：注册两个工具 + systemPrompt 注入 + 冷却拦截 + webServer 路由
    client.js         最小设置页（照 image-studio 的注册方式）
    http.js           设置页/状态接口（/api/doubao-director/*）
    runner.js         独立 node 子进程执行器（照 painter：resolve-node + spawn + JSON）
    cdp.js            豆包 CDP：发现/启动/选 target/send/evaluate/重连
    draw.js           生图流程（会话、填词、参考图、轮询、原图、旧图避让、落盘）
    video.js          视频：豆包 CDP 优先；WorkBuddy 兜底（配置开关 + 次数上限）
    library.js        自有参考库：读写、扫描、导入 image-studio
    compose.js        参考图组合与提示词拼装（规则对齐 image-studio）
    prompt.js         系统提示注入（发图尺度、工具说明、参考库目录、顺位规则、`{{ }}` 降级）
    store.js          配置/历史/数据目录/文件锁
  tools/draw.mjs      子进程入口（生图任务）
  tools/video.mjs     子进程入口（视频任务）
  tests/              node 冒烟测试（假 CDP / 假网关）
  PLAN.md             本文件
```

**为什么用子进程**：照 painter——CDP 轮询要跑 20s~180s，放宿主主进程会卡主进程；独立 node 子进程还能避开 Electron 主进程的 Node 能力限制。`resolve-node.mjs` 照 painter 找真 node（DSH_NODE → … → PATH → Electron + ELECTRON_RUN_AS_NODE）。

数据目录 `<DSH_HOME>\doubao-director\`：`config.json`（含 WorkBuddy key，0600）、`library\{characters,outfits,scenes,props}\`、`outputs\YYYY-MM\`、`history.jsonl`、`locks\`、`doubao-session.json`（豆包固定会话 id）。

**最小设置页**（用户选定）：`client.js` 照 image-studio 的设置页注册方式（`dsh.client` + `webServer` 路由 `/api/doubao-director/*`），
只做一页：`cdpPort`、`prefer`（studio-first【默认】/ doubao-first，实验开关；doubao_draw 不主动发图）、`cooldownMin`、`dailyLimit`、`fallbackEnabled`、`fallbackBudget`
（**硬上限 3**：配置只能 0..3，与 `history.jsonl` 跨阶段累计计数共同执行，不能突破）、`workbuddyKey`（掩码显示）、
豆包状态（在线/登录/今日计数/兜底已用次数）。写文件由 host 侧完成，client 只 fetch。

**兜底预算的原子预留（防并发超额）**：每次走 WorkBuddy 前，在 `locks\workbuddy-budget.lock`（`wx` 文件锁）内读 `history.jsonl` 的预算行
（`reserve` / `used`），把「本次预留」先写进 `history.jsonl` 再提交；只有「已用 + 已预留 + 本次 ≤ 3」才允许提交。
**只有确认未外发的提交（请求还没到网关就失败）才释放预留**；一旦外发（请求已发出），无论 HTTP 错误、任务失败还是超时，都转为 `used`、不释放——
避免失败重试突破 3 次。并发两个请求时串行检查，最多一个能走兜底。

## 5. 两个工具

### 5.1 `doubao_draw`

参数对齐 `image_generate`：`prompt`（必填）、`situation / expression / pose / shot / light`、`characters / outfits / scene / props`、
`extra_images`、`aspect`、`caption`、`user_requested`。

执行：组合参考图（第 8 节）→ 子进程 CDP 生图（第 6 节）→ 落盘 `<数据目录>\outputs\YYYY-MM\` → 返回
`{ ok, id, path, files, size, seconds, refs, notes }`；`output.render` 返回 text + `image` 块（经 `attachments.saveImages`）。
豆包不可用 / 额度尽 / 失败时返回 `{ ok: false, fallback: 'image_generate', message: '…请改调 image_generate…' }`（§9）。

### 5.2 `doubao_make_video`

参数：`prompt`（必填）、`characters / outfits / scene / props`（组合首帧参考图）、`extra_images`（首帧图）、
`aspect`、`seconds`、`caption`、`user_requested`。

执行：优先豆包 CDP 视频（第 7 节）；不可用/失败时走 WorkBuddy 网关（阶段 4 兜底，配置开关，开发期跨阶段累计 ≤ 3 次，计数记在 `history.jsonl`）。
返回 `{ ok, id, path, cover, provider, seconds, ... }`；`cover` 由 ffmpeg 从 mp4 抽首帧生成（ffmpeg 路径可配，默认探测 `D:\xfy\asr\bin\ffmpeg.exe` 与 PATH）；
无 ffmpeg 则 `cover` 为空、只回路径。`render` 返回 text（含文件路径）+ 封面 `image` 块（有封面时）+ **`file` 块**（经 `attachments.saveFile` 提交 mp4）；
若聊天 UI 不呈现 file 块（阶段 4 验证），文本仍给路径。

## 6. 豆包 CDP 生图核心（移植 painter + 我们补的）

移植：连接/启动（9225，主程序 `D:\DouBao\app\Doubao.exe`，已普通运行则报错让用户退出）、选 target
（`doubao-chat/chat`）、`Input.insertText` + Enter、轮询 `rc_gen_image`、点开预览抓 `cgen`、`Referer` 下载、
双基线旧图避让、固定会话复用、`input[type=file]` 塞参考图。

**我们补的（painter 的缺口）**
1. 文件锁接线：`locks\doubao.lock`（`wx` 原子创建，stale 15min，wait 10min，poll 800ms），所有 CDP 操作串行。
2. 断线重连：send 遇 `CDP socket closed` 重连一次再重试。
3. 原图硬要求：必须拿到 `cgen_` 且下载后校验尺寸（解析 PNG IHDR / JPEG SOF 取宽高，**长边 ≥ 1800 且宽高非零**；
   painter 实测 cgen 2848×1600 / 图生图 2048×1152，若实测更低则回写阈值）；拿不到 cgen 或尺寸不达标 → 报错，**不降级用带水印缩略图**。
4. 登录失效检测接进状态与错误信息（照 painter 的 `flow_web_has_login` / 页面文案）。
5. 选择器集中为 `cdp.js` 常量，便于豆包改版后一处修。
6. 会话：默认固定会话（复用），出图后记录 `conversation id`；每任务新开对话作为配置项。
7. 超时/失败返回可行动错误文本（「豆包没在调试端口」「登录失效」「等待超时」「额度不足」）。

## 7. 视频方案

**阶段 4（兜底，WorkBuddy）**
- `POST http://127.0.0.1:7863/v1/videos/generations`，`Authorization: Bearer <key>`，
  `{ model: 'cn:minimax-video-h3', prompt, seconds: 4, aspect_ratio, wait: false, image?: <首帧> }`；
  轮询 `GET /v1/videos/{task_id}` 到 `completed/failed`；`GET /v1/videos/{task_id}/content` 下载 mp4 落盘；
  封面由 ffmpeg 抽首帧（网关回执无封面字段）。
- 首帧图生视频：`image` 文档只写公网 / 签名 URL；**阶段 4 实测 data URL**，不支持就记录限制、首帧图生视频顺延阶段 5
  （README:118 还提醒签名直链回投给图片编辑端点会 `invoke model error`，视频侧同样要实测）。
- 开发期兜底总调用 **跨阶段累计 ≤ 3 次**（计数在 `history.jsonl`，provider=workbuddy，超限直接报错）；提交前按 §4 的原子预留规则串行检查，
  外发后无论结果都计入 `used`（只有确认未外发的才释放）。

**阶段 5（豆包 CDP，目标）**
- 第一步（用户选定）：**先试纯 UI 操作**——探豆包客户端有没有视频生成入口，若有则走模拟点击/填 prompt/等生成/取媒体 URL。
- 第二步（纯 UI 不通时）：**移植** signin 的 CDP 通道实现（`src/signer.js` 的 `ClientSigner` + 页面中继 + 身份读取）进本插件；
  `ensureSigner()` 不是 signin package.json exports 暴露的公共接口（exports 只有 `.` / `./client` / `./package.json` / locale / `cordis.patch.yml`），
  不能当依赖 import。signin 的 `package.json` 声明 MIT 但仓库没有 LICENSE 文件——移植前向用户确认许可与署名，或只借鉴思路重写、不复制代码。通道 = `signer.postChatStream` / `postJson` 在豆包聊天页 JS 上下文里发请求，
  走 `videoGen` 技能；依赖 `getIdentitySafe()` 注入的 `device_id / fp / web_id`（用户已接受身份注入；额外号池依赖再交用户定）。
- 端口对齐：signin 默认 `cdpPort` 9222，本插件默认 9225；若两个插件要驱动同一个豆包实例，CDP 端口必须一致（都改成同一个值，文档写清）。
- `fetchVideoNoWatermarkUrl` 需要 `cookieHeader`——它来自 `ClientSigner.cookieHeader()`（`src/signer.js:178`，`document.cookie`）；
  阶段 5 要确认 `document.cookie` 含无水印接口所需的登录 cookie；取无水印原片是硬要求，失败不得回退带水印原流。
- 不做 signin 的直连 + 号池全量协议（超出 CDP 化方向）。

**展示（用户选定）**：DSH 无 video 块 → 用 `file` 块附件（`ctx.get('attachments').saveFile` 提交 mp4，render 返回 `{ type: 'file', attachment }`）
+ ffmpeg 首帧封面 `image` 块 + 文本给 mp4 绝对路径。阶段 4 验证：工具结果里的 file 块在聊天 UI 是否呈现、附件大小上限；
不呈现/超限则回退「封面 + 路径」。内联播放卡片（参考 signin 的 `client/doubao-card.js`）作为阶段 6 后的可选增强。

## 8. 一致性（参考 image-studio，已读其源码）

- 参考图优先级：`extra_images`（上一张）> 人物 > 服饰 > 场景 > 道具；上限默认 8。
- 每张参考图编号并写「只取什么」：人物只取长相、服饰只取设计、场景只取空间；姿势/表情/视角由文字决定。
- 服饰未指定时的顺序：日程此刻穿着 > 人物情境穿搭 > 情境默认 > 场景默认 > 人物默认。
- 自有参考库格式与 image-studio 一致（`entry.json` + 图片）；导入器只读复制，冲突时跳过并报告。
- 注入文本统一 `{{` `}}` 降级为单花括号（宿主模板变量坑，见插件库 AGENTS.md）。

## 9. 自发性控制与「并存顺位」

**控制（照搬 image-studio 两级）**
- 系统提示注入三档策略 `manual / balanced / proactive` + 自定义规则 + 主动发图冷却（默认 3 分钟）。
- 服务端硬拦截：`user_requested !== true` 且在冷却期内 → 直接返回提示，不出图；`user_requested: true` 豁免。

**生图工具的默认选择（v5 用户拍板：studio 默认，doubao 仅点名）**
- 日常生图**默认走生图工作室**（`image_generate` / gpt-image），效果更好且无水印问题。
- `doubao_draw` **降级为备用**：仅当用户明确说「用豆包生图 / 豆包画一张」时才调用；**不主动发图**。
- 因此 `doubao_draw` 的系统提示注入改为「仅用户点名时调用，否则不要主动用」，且 `policy.mode` 对它固定为 `manual`（不受三档 proactive 影响）。
- 豆包侧保留额度/可用性保护：额度尽 / 不可用 / 登录失效时返回明确错误文本（不再需要 `fallback: image_generate` 顺位提示——因为默认本来就是 studio）。
- 本插件 `history.jsonl` 只记豆包出图记录；studio 出图在 image-studio 自己的历史里，不跨插件读。
- 保留 `prefer` 配置项（studio-first / doubao-first）作为实验开关，但默认 `studio-first`；`split`/自动顺位逻辑暂不实现（用户随时可点名豆包）。

## 10. 分阶段路线与验收标准（每阶段：自测 → collab_review → 用户审核 → 下一阶段）

| 阶段 | 内容 | 验收标准（可测） |
| --- | --- | --- |
| 0 架子 | package.json / cordis.patch.yml / 入口注册两个工具（占位）+ 配置与数据目录 + link 安装 | 宿主无报错；工具列表出现 `doubao_draw` / `doubao_make_video`；调用返回「未实现」占位错误；审查通过 |
| 1 CDP 文生图 | cdp.js + runner.js + draw.js 最小链路：连接/启动、填 prompt、发送、轮询、点开抓 cgen、校验尺寸、落盘、显示 | 实调一次：落盘文件存在、长边 ≥ 1800、URL 含 `cgen_`、对话里显示图片块；审查通过 |
| 2 参考图 + 稳健性 | 参考图上传、双基线旧图避让、文件锁接线、会话复用、重连、超时/失败处理 | 带参考图出图特征保留；并发两次调用串行不串图；不拿到旧图；超时返回明确错误；审查通过 |
| 3 库 + 一致性 + 自发 + 并存 + 设置页 | 自有库 + image-studio 导入、compose 规则、系统提示、三档策略、冷却、额度计数保护、顺位提示（§9）、最小设置页 | 导入 N 条成功；带 characters/outfits 组合参考图出图；冷却拦截生效；额度尽时返回 `fallback: image_generate` 提示；设置页能读写配置并显示状态；审查通过 |
| 4 视频兜底 | WorkBuddy `cn:minimax-video-h3`：提交/轮询/下载 + ffmpeg 抽首帧封面 + `file` 块附件；实测 data URL、工具超时边界、file 块 UI 呈现；兜底预算原子预留 | 一次文生视频落盘 mp4 可播放（≈4s）、有封面（ffmpeg 可用时）、file 块呈现（或回退封面+路径并记录）；首帧图生视频成功或记录限制并顺延阶段 5；兜底跨阶段累计 ≤ 3 次，并发 2 个兜底请求最多 1 个成功提交（另一个被拒），外发失败后额度仍计（重试不突破 3 次）；审查通过 |
| 5 豆包 CDP 视频 | 先试纯 UI 操作（豆包视频入口）；不通再复用 signin 的 CDP 通道（`ensureSigner().postChatStream` + 身份注入）；`videoGen` → 轮询 → 取无水印 URL → 下载 | 文生视频 + 图生视频各一次走豆包 CDP 成功、无水印、落盘；不再调用兜底；审查通过 |
| 6 角色扮演实测 | 装入 desktop profile，真实角色扮演会话中 agent 自发调用 | 一段对话中自发出图 ≥ 1 次（视频按剧情）、不刷屏、人物/画面连贯；用户确认观感；审查通过 |

## 11. 风险与未验证点

1. 豆包 2.40.20 的 CDP 端口/选择器与 painter 实测版本（2.32.5）可能不同——阶段 1 实测；选择器集中常量。
2. 已有普通模式豆包进程时，新实例不会抢端口——需先完全退出（照 painter）。
3. `cgen` 是否对所有图（含图生图）都无水印、尺寸如何——阶段 1/2 实测并记录。
4. 豆包视频能否纯 UI 操作 / 独立走 CDP 通道、signin 的 `fetchVideoNoWatermarkUrl` 逻辑、身份依赖能否剥离——阶段 5 读源码 + 实测。
5. `file` 块在工具结果聊天 UI 的呈现与附件大小上限未验证——阶段 4；不呈现回退封面+路径。
6. WorkBuddy 图生视频本地图（data URL / 签名 URL）是否支持——阶段 4 实测，不支持就记录限制。
7. 顺位靠模型改调 `image_generate`：系统提示要写清楚；`user_requested` 时也适用；模型不改调时用户可手动要图。
8. 豆包每日免费额度：阶段 3 起加计数保护（配置上限 + 历史统计）。
9. 密钥安全：WorkBuddy key 只存本机 `config.json`（0600），不日志、不入库、不回显。
10. 工具耗时：视频 124s+；宿主 `timeoutMs` 是否有硬上限阶段 4 实测并回写；是否改为「提交返回任务号」待阶段 4 评估。
11. CLI 安装不可用：走 profile 文件改 + **必须建 node_modules junction，否则重启时宿主把 bundles 行剔除**。link 安装的完整三步（缺一不可）：
    ① profile `package.json` 加 dependencies + `dsh.profile.bundles` 两行；② `pnpm-lock.yaml` 加 link 条目；
    ③ `<profile>\node_modules\dsh-doubao-director` 建指向插件目录的 Junction（2026-12-21 实测：只改 ① 不改 ②③，重启后 bundles 行被宿主静默删除、插件没加载）。
    宿主加载链：`dsh.profile.bundles` 含裸包名 → node_modules 解析到包 → 读 `dsh.bundle.patch`（本插件 cordis.patch.yml）→ insert。
12. 最小设置页要写 `client.js`（照 image-studio 的注册方式），工作量比纯配置大——阶段 3 做，先保证 host 侧接口可用。
13. `attachments.saveFile` 在本仓库没有调用样例（只有 `saveImages` 的用法）；阶段 4 按真实宿主确认附件结构、UI 呈现与大小限制。
14. signin 的 `ensureSigner` 非公共导出、`fetchVideoNoWatermarkUrl` 需要 `cookieHeader`（来自 `document.cookie`）；signin `package.json` 声明 MIT 但仓库**没有 LICENSE 文件**——
   阶段 5 移植前向用户确认许可与署名，或只借鉴思路重写、不复制代码。`document.cookie` 是否含无水印接口所需登录 cookie 也要阶段 5 确认。

## 12. 已确认（用户 2026-12-21）

15. **豆包客户端生命周期（用户 2026-12-21 定）**：正常运行按需启动（lazy start），闲置 1 分钟无新请求自动关闭以省资源；
    调试/真调期间必须保持开着（当前实现不关进程，天然满足）。阶段 2 实现「闲置自动关闭 + 新请求复用/重连」：
    维护一个 lease 计时器，每次 CDP 请求续期；到期后关闭豆包进程；下次请求走 connect() 自动拉起路径；与文件锁协调避免关进程时别的任务在用。
16. **豆包 2.40.20 DOM 差异（2026-12-21 真调已定位并适配）**：DOM 轮询抓不到生成图——豆包把图渲染到**另一个会话 target**，
    当前页 DOM 无生图 URL。已改为**网络层监听所有 target 的 cgen URL**（`attachImageSniffer`），真调通过：
    生成→抓 cgen URL→落盘 2048 级大图→对话显示，全链路成功。新版 URL 模板是 `rc_gen_image/<hash>.jpeg~tplv-a9rns2rl98-cgen_lwm3.png`。
17. **无水印受阻（2026-12-21 实测，核心目标风险）**：painter 当年的无水印模板 `cgen_wm0_hflow`（2.32.5）在 2.40.20 已失效——
    实测 `cgen_lwm3` 原图**右下角带「豆包AI生成」水印**；改模板名→403（签名绑定 URL）；点"保存"按钮下载的是同一张带水印图（sha256 一致）。
    "AI 创作"入口已探查（2026-12-21）：只是普通对话的技能/工作台（法律/视频组装/创意设计等），非独立无水印生图管线，底层同一水印机制。
    至此豆包侧所有无水印途径均排除。**用户 2026-12-21 拍板：接受水印，功能优先**——阶段 1 按带水印 cgen_lwm3 大图验收，
    继续推进阶段 2-6；无水印以后豆包版本变化再说。注意：对外发布 AI 生成内容仍需按当地法规做标识（豆包已自带标识，保留即可）。

1. **生图默认（v5 用户 2026-12-21 改）**：日常生图默认走生图工作室（image_generate）；`doubao_draw` 仅用户点名才用、不主动发图；视频是重头戏。
2. 设置页：最小设置页（字段见 §4）。
3. 视频展示：DSH `file` 块附件（不呈现则回退封面 + 路径）。
4. 阶段 5：先试纯 UI，不行再接受复用 signin 的 CDP 通道 + 身份注入。
5. 兜底预算：跨阶段累计 ≤ 3 次（不变）。

## 13. 阶段 2 稳健性（2026-12-22 重做完成）
- **方案演进（重要）**：先做跨进程文件锁（wx→目录锁），但两轮审查用交错探针复现了无法根除的 TOCTOU 竞态
  （创建空窗 / release 读删窗口 / closeIfIdle 与续期竞态 / PID 归属不可信）。用户 2026-12-22 拍板改为
  **宿主侧内存串行**——竞态全部消失，代码更简单。文件锁方案（doubao-lock.js）已删除。
- **宿主侧内存 runtime**（lib/runtime.js）：
  - 全局串行队列：所有工具调用走模块级 Promise 链，同一时刻只有一个在跑（draw/video 不会抢同一输入框）。
  - activeCalls 计数：>0 时 idle reaper 绝不关豆包。
  - 豆包启动权收归宿主：`ensureDoubao` 检查 CDP，不存活才 spawn 并记录 ownedPid + CreationDate（CIM）；
    CDP 已存活（用户手动开着）就直接返回、不标记 owned → 永不关用户进程。
  - idle reaper：unref 定时器 15s 巡检，仅 activeCalls=0 + ownedPid + 闲置 idleCloseMs 时关；
    kill 前用 CreationDate 核对 PID 未复用，变化则跳过；杀失败保留 owned 下次重试。
  - 子进程 draw/video 无状态（不再加锁/续期），只管连 CDP 干活。
  - dispose（ctx.effect 清理）：拒绝新调用 + 停 reaper。
- **配置**：idleCloseMs 默认 60000、0=禁用、夹取 0..3600000。
- **测试钩子** `__setRuntimeHooksForTest`：注入假 ensure/kill/CIM，不连真 CDP、不杀真进程。
- **测试**：tests/smoke-stage2.mjs 验证严格串行（失败续跑）、activeCalls 归零、owned 未到期/超期关、PID 复用不杀、kill 失败保留、无凭据保守、dispose/enable、配置夹取；三份 smoke 全通过。
- **审查修复（2026-12-22 第二轮）**：
  ① spawn 未监听 error→加 child.on('error') 防未处理异常崩宿主；
  ② CreationDate 采集太晚→改为 spawn 后立即取凭据，拿不到就不认领 owned（宁可不自动关也不误杀）；
  ③ 启动超时→回收已 spawn 的进程 + 撤销 owned；
  ④ runner abort/timeout→改为 kill 后等 close 事件才 finish（严格串行覆盖到子进程真退出）；
  ⑤ dispose 永久拒绝→加 enable()，宿主 apply/重装时恢复；
  ⑥ closeIfIdle 各分支统一清 ownedChild。
- **审查三轮修复（2026-12-22）**：
  ① P1 启动失败清理误杀→cleanupFailedSpawn 核对 CreationDate 与 spawn 快照一致才 kill；
  ② P2 spawn error 立即抛（Promise.race），不等满 60s 占住队列；
  ③ P2 signal 已 aborted→spawn 前就检查、根本不启动子进程；
  ④ P2 测试 activeCalls 守卫用 ageMs=120000 真正超期，验证守卫生效不误杀。
- **审查四轮修复（2026-12-22）**：waitForCdp 加 signal 参数；ensureDoubao 用 AbortController 在 spawn error 时取消轮询（不遗留 60s 空转）。
- **已知限制（理论极限）**：CreationDate 核验与按 PID 终止非原子（Windows 拿不到稳定进程句柄）。核验后、kill 前若进程恰好退出且 PID 被复用，存在极窄误杀窗口；
  自用场景 + CreationDate 双保险，接受该风险并记录。

## 14. 阶段 3 最小设置页（2026-12-22 完成）
- `lib/http.js`：`/api/doubao-director/state`（GET，config 掩码 + 状态：cdpAlive/owned/activeCalls/port）、`/api/doubao-director/config`（POST，保存；workbuddyKey 留空=不改，clearKey 清空）。
- `lib/client.js`：`window.__ModuleLoader__` bundle，`ctx.slots.inject('settings.section')` 注册「豆包导演」设置页（order 48）；
  字段：cdpPort / appExe / idleCloseMs / timeoutMs / prefer / workbuddyKey；显示状态（CDP 在线、owned、活跃调用）。
- `lib/index.js`：inject 加 `webServer`，`ctx.webServer.register({kind:'prefix', path: API_PREFIX})`。
- `package.json`：exports 加 `./client`，`dsh.client: {platform:'web', inject:[]}`，scripts.test 含全部 5 个 smoke。
- 测试：`tests/smoke-stage3.mjs`（HTTP 接口：state/config/掩码/clearKey/404）、`tests/smoke-client.mjs`（bundle 结构 + slot 注册）；5 个 smoke 全通过。
- 未验证：客户端 bundle 在真实 Web GUI 的渲染（需重启 DSH 后到 设置 → 豆包导演 看）。
- **审查修复（2026-12-22）**：① http.js 对非字符串 workbuddyKey（null/数字/对象）不再清空既有 key（只有显式 clearKey=true 才清）；② client.js 标注 prefer「仅保存/预留」、workbuddyKey「预留」、timeoutMs「生图超时」；③ smoke-stage3 补非字符串 key 不清空的断言。
- **已知依赖**：webServer 是硬依赖（与 image-studio 一致，宿主 desktop 提供）；接口未做额外 Origin 鉴权，依赖宿主 webServer 的监听/CORS 保护。
- 复审通过后微调：timeoutMs 标签改为「任务超时（毫秒，生图/视频外层）」（同一 cfg.timeoutMs 也控制视频外层 runner 超时）。
- **美化 + 图标（2026-12-22 用户反馈 UI 太丑）**：client.js 重写为 className + 注入 CSS（注入 `<style id="dsh-doubao-director-styles">`，走宿主 `--dsw-alias-*` 变量，深浅主题通吃）——
  图标 + 标题头、三张状态卡（CDP/豆包进程/活跃调用，带绿点）、卡片式两列表单、主/次按钮；修复按钮白底白字不可见。
  新增 `icon.svg`（场记板+播放键+星光，蓝渐变），package.json exports 加 `./icon`、files 加 `icon.svg`。node --check 与全部 smoke 通过。
- **侧栏菜单图标（2026-12-22 用户要求替换设置菜单里的默认齿轮）**：client.js 注册 `settings.section.icon`（id 必须 = `doubao-director`）——
  场记板线稿（currentColor、viewBox 64、按 props.size 出 16px），跟其他菜单项同风格；smoke-client 更新覆盖两个 slot 注册。

## 15. 阶段 4 WorkBuddy 视频兜底（2026-12-22 完成）
- `lib/workbuddy.js`（新增）：`generateWorkbuddyVideo({ cfg, prompt, refImages, outDir, timeoutMs, baseUrl, pollMs })` ——
  POST `/v1/videos/generations` {model:'cn:minimax-video-h3', prompt, seconds:4, wait:false, watermark:false, image?} →
  轮询 GET `/v1/videos/{task_id}` 到 completed/failed → GET `/v1/videos/{task_id}/content` 取字节（失败回退 data[0].url 直链）→ 落盘 mp4。
  参考图：本地文件读成 `data:image/png;base64,...` 传 `image`（阶段 4 实测 data URL 是否支持）。
- **兜底预算**（跨重启累计，硬上限 3）：`<DSH_HOME>/doubao-director/workbuddy-budget.json`（used/reserved）；
  `reserveBudget(cap夹到0..3)` → 提交前 `sent=true` 即 `commitBudget()`（外发无论成败都算用掉），外发前错误 `releaseBudget()`。
- `lib/index.js`：doubao_make_video 豆包 CDP 失败且 fallbackEnabled 且有 key 时调 `generateWorkbuddyVideo`；失败时在错误信息里附「WorkBuddy 兜底失败：…」。
- `lib/http.js`：/state 增加 `status.fallback = budgetStatus()`（used/reserved/max）。
- `lib/client.js`：加「WorkBuddy 兜底」开关 + 「兜底预算上限（≤3）」字段 + 「WorkBuddy 兜底预算」状态卡；保存字段草稿回显。
- `tests/smoke-stage4.mjs`：本地假 HTTP 网关测提交/轮询/content 下载、data URL 参考图、预算用尽拒绝不发请求、failed 仍计额、无 key 不耗额、reserve/release/commit 语义、预算夹取；6 个 smoke 全通过。
- **真调（2026-12-22，预算 used=2/3）**：① 文生视频成功——98.9s 落盘 `vid-261222-122336-iq4jm9.mp4`（1.05MB，4.46s，1344×768 h264，ffmpeg 可解析）；② 首帧图生视频（本地图 data URL 传 image）失败——`HTTP 400 invalid JSON body`：
  网关不收 data URL / body 过大。**限制记录：WorkBuddy 首帧图生视频不可用，由豆包 CDP 图生视频承担（已真调通过）**。
- WorkBuddy key 已由 wb2api 本地配置写入插件 `config.json`（掩码 ****et4E）；预算状态 `workbuddy-budget.json` used=2/3。
- **审查第一轮不通过 → 修复（2026-12-22）**：
  ① 预取消 signal 仍计额→`if (signal?.aborted) throw` 在 reserve 前 + 组装参数后各检查一次，未外发走 release；
  ② fetch 可挂死→`timeoutSignal` 组合外部 signal + 每次请求剩余超时（AbortController），submit/poll/content/直链下载全部带超时；
  ③ ensureDoubao 异常绕过兜底→index.js 的 `withDoubao` 包 try/catch 转成 `{ok:false,error}` 再进兜底；
  ④ 预算文件并发/损坏 fail-open→`updateBudget` 文件锁（wx 原子 + 10s stale 清理）+ 临时文件 rename 原子写 + 0600；`readBudgetFile` 缺失才视为 0、损坏/字段非法抛错（reserve 拒绝，budgetStatus 返回 error）；
  ⑤ renderVideo 文案按 provider 区分（workbuddy 不再说「豆包AI生成」水印）；⑥ 测试补：预取消不计额、挂起 fetch 超时中止、损坏预算 fail-closed。
- **复审第二轮（阻断 1 项）**：预算字段类型校验把 null/false/'' 经 Number() 变成 0 —— 已改为严格非负安全整数（typeof number && Number.isSafeInteger && >=0），
  补 null/false/''/1.5/-1 断言；6 个 smoke 全通过。

## 16. 阶段 6 角色扮演实测前的系统提示注入（2026-12-22 补）
- 发现 `systemPrompt` 只 inject 没注册内容（模型不知道何时主动调 doubao_make_video）。
- 新增 `lib/prompt.js` 的 `guideText(cfg)`：注入「doubao_make_video 角色扮演/闲聊中按剧情主动调用（场景/动作/服装/情绪变化时，不刷屏）」+
  ref_images 参考库路径（`<DSH_HOME>\image-studio\library\{characters,outfits,scenes}`，穿搭三视图已含人物不要传 body_sheet）+
  「doubao_draw 仅用户点名才用」；文本经 safe() 降级 `{{ }}`，cfg.enabled=false 时为空。
- index.js 注册 `ctx.systemPrompt.context({ name: 'doubao-director:guide', order: 271, text: () => guideText(getConfig()) })`（仿 image-studio 270）。
- smoke.mjs 加断言（含 doubao_make_video/doubao_draw、无双花括号、关闭为空）。需重启 DSH 生效后进角色扮演实测。

## 17. 角色扮演实测 + 3:2 画幅失败修复（2026-12-22 晚）
- **实测结果**：重启后角色扮演里 小肥鱼 主动调 `doubao_make_video`（带 ref_images）——第一次失败：
  `seedance_2.0_mini 图生视频不支持 3:2 画幅，接口返回参数错误`；第二次成功 → `vid-261222-190021-rt0668.mp4`（5.06s / 1280x720 / 0.85MB）。
  主动调用成立（视频为重头戏的注入生效）。
- **根因**：豆包确认方案的「比例」默认是 **3:2**（参考图 1536x1024 也是 3:2）；seedance 2.0 mini 图生视频不支持 3:2。
  实测明确：指令里带「（比例 16:9，时长 5 秒）」时豆包确认方案就是 16:9 / 5 秒（用户要求：换模型 / 自动降级比例 / 参数可调）。
- **修复（用户 2026-12-22 拍板：参数加到设置页可调 + 自动降级 + 可选模型）**：
  - config（store.js）新增：`videoModel`（空=豆包自动）、`videoSeconds`（0=自动，交取 0..30）、
    `videoAspect`（**默认 16:9**，可选 auto/16:9/9:16/4:3/3:4/1:1/21:9）、`drawAspect`（默认 auto，可选 1:1/3:4/4:3/16:9/9:16）；
    导出 `VIDEO_ASPECTS`/`DRAW_ASPECTS`；非法值回默认。
  - video.js：`buildDirective` 把 比例/时长/模型 拼进指令（`生成视频：……（比例 16:9，时长 5 秒）`）；
    确认方案解析改为 **页面尾部文本**（`tailText`、`parseConfirmInfo`、`waitForReply`）——旧计数方案在虚拟化列表/复用会话下会读错旧确认块；
    **自动降级**：确认方案比例不在支持列表（如 3:2）→ 发「比例改成 16:9/9:16，其他参数不变」→ 等新确认（或豆包直接开始生成）→ 再确认；
    参考图非标准画幅先用 ffmpeg 加边归一化（`normalizeRefAspect`，上传后清理临时图，`smoke-aspect` 测）。
  - draw.js：`drawAspect` 非 auto 时在提示词末尾加「（画幅比例 X）」。
  - client.js：设置页加「生视频 / 生图参数」区块（视频模型、视频时长、视频比例、豆包生图比例）。
  - index.js：runDraw 传 drawAspect；runVideo 传 videoModel/videoSeconds/videoAspect。
  - **真调验证（新流）**：`vid-261222-193010-x5gt35.mp4`（5.06s / 1280x720 / 16:9 / 0.85MB，32.5s 完成），返回 aspect=16:9、model=seedance 2.0 mini、degradedAspect=''。
  - 测试：smoke.mjs 加参数夹取断言；新增 `tests/smoke-aspect.mjs`；smoke-stage3 用拒绝端口测离线（不再依赖 9225 空闲）；7 个测试全通过。
  - 注：实测时我们启动了豆包（CDP 9225）做验证，它运行中；用户可在用完自行关闭。
- **审查（第 1 轮需修改后通过）→ 修复**：
  ① 阻断：旧 `waitForReply` 以「尾文本变化+出现确认/已开始」判断新消息，实测新提交后尾文里仍有旧的「视频已生成」→ 误判 started；改为
    **锚点法** `pollTextAfter(state, needle, {ready, fail})`——以本次发出的指令尾字符串为锚，只看它之后的新文本（彻底避开历史/虚拟化）；
    首轮确认、降级确认、`waitVideoDone(anchor)` 全改用锚点；去掉 DOM data-dd-seen 方案；
  ② 参考图归一化按 `videoAspect` 对齐（用户设 9:16 → 横图也 pad 成 9:16；auto 才按原图横竖）；`aspectDims`；
  ③ `normalizeRefAspect(files,{videoAspect,onTemp})` 每生成一张临时图立刻 onTemp → 中途异常 finally 仍能清掉前面已生成的；
  ④ index.js 的 value 增加 `aspect`/`degradedAspect` 透传；⑤ prompt.js 人物目录写明文件名不固定（outfit_sheet.jpg / his.jpg，先 glob）。
  - 修复后真调（锚点法）：`vid-261222-195525-ofmdss.mp4`（5.06s / 1280x720 / 16:9，136.1s），返回 aspect=16:9、model=seedance 2.0 mini、degradedAspect=''；7 个 smoke 全通过。
- **复审（第 2 轮）剩 1 项需改**：`waitVideoDone` 找不到 anchor 时回退整段尾文 → 可能误中旧「视频已生成」。
  已修：抽 `textAfterAnchor(tail, needle)`（锚点缺失返回 ''，调用方 `continue` 继续等，绝不整段匹配），`pollTextAfter`/`waitVideoDone` 都用它；
  新增 `tests/smoke-anchor.mjs`（锚点缺失/多次取最后一次/空锚点）；`smoke-aspect` 加 ffmpeg 失败时 onTemp 已登记的断言。8 个测试全通过。

## 18. 借鉴生图工作室（2026-12-22 晚，用户「都做吧」）
- **主动调用冷却 + 每日上限**（之前 store 有字段没生效）：
  index.js doVideo 里 `lastCallBySession`（每会话上次成功视频时间）+ cooldownMin（`user_requested` 或重试跳过）+ dailyLimit（`todayCount('doubao_make_video')` 达上限拒绝）；
  try 环绕了 withDoubao（ensure 异常也能记录/兜底）；设置页加「主动发视频冷却（分钟）」「每日视频上限」两项；guideText 按 cfg 注入这两条。
- **生成记录 history.jsonl**（store.js 已有路径未用）：`appendHistory/readHistory/findHistory/deleteHistory/compactHistory/todayCount`（最近的在末尾，读新的在前）；
  doDraw / doVideo 成功/失败都 appendHistory（tool/ok/status/prompt/files/refImages/seconds/provider/model/aspect/error/timeout 判断）；
  http `/state` 增加 `history`（最近 30 条摘要）+ `status.today {video,draw}`；新增 `/history/delete`、`/history/retry`（fire-and-forget 调 index 的 retryRecord→doVideo/doDraw，追加新记录）。
  设置页显示「今日生成」状态卡 + 「生成记录」列表（时间/工具/成功失败/秒数/文件名/提示词/错误；每行 重试 + 删除）+ 「刷新状态」按钮。
- **视频卡片 tool.call.toolview（key = doubao_make_video）**：VideoCard（未完成显示“正在生成”；失败显示 message；成功用 `<video controls src=/api/doubao-director/file?name=…>` + 「打开位置」）；
  http 新增 `GET /file?name=`（只允许 outputs 下 basename，支持 Range 206）与 `POST /open`（explorer 选中文件）。
- **参考图说明**：buildDirective 在 refs>0 时加「；参考图只用来保持人物、服饰和场景一致，动作、镜头与构图按上面的描述来」。
- **测试**：新增 `tests/smoke-stage5.mjs`（history 读写/删除/todayCount、/state history+today、/history/retry 钩子、/file 与目录穿越防护）；smoke-client 加 tool.call.toolview 注册 + 渲染断言；9 个测试全通过。
- 未做/未测：真实宿主里新卡片与设置页渲染（需重启 DSH）；cooldown/dailyLimit 的单元断言（依赖 execute 的 withDoubao，未单测）。
- **审查（需修改后通过）→ 修复（2026-12-22 深夜）**：
  ① 限流并发绕过：runtime.withDoubao 增加 `opts.before` 队内钩子（入队后、ensureDoubao 前运行）；index.js 的冷却/每日检查搬进 `before`，
     多个并发调用严格串行判定；准入通过即 `bumpToday('doubao_make_video',1)` 预留配额。
  ② 配额可被删 history 重置 / todayCount 上限 500 < dailyLimit 1000：store.js 新增独立 `usage.json`（按本地日分 key、原子写 0600、保留 7 天），
     `todayCountBypassHistory` / `bumpToday`，`todayCount` 兼容转发；删 history 不影响配额。
  ③ 重试去重/错误观测：http.js `retrying` Set（并发出错返回 409），异步 rejection 通过 hooks.appendError 记一条失败 history（不再空 catch）。
  ④ /file 安全与 Range：lstatSync 拒 symlink + realpathSync 校验真实路径在 outputs 内；严格单段 Range（含 bytes=-N 后缀、越界 416）。
  ⑤ UI：历史时间按本地时区显示（localTime）；/history/delete 同时返回 today 并同步更新设置页状态卡。
  ⑥ 测试：smoke-stage5 补 usage 配额不随 history 删重置、严格 Range（206/416）断言；9 个测试全通过。
- **复审第二轮（P2×4）→ 修复**：
  ① 冷却占位提前：gate 准入通过时即 `lastCallBySession.set`（不再等 fallback 完成），去掉成功后重复 set，消除 WorkBuddy fallback 队列外期间的并发窗口；
  ② doDraw 成功补 `bumpToday('doubao_draw',1)`（今日状态卡生图数不再恒 0）；
  ③ usage.json 损坏/非法字段 fail-closed：readUsage 严格校验（日期格式、非负安全整数），读/写失败在 doVideo gate 直接拒绝调用（不再 catch 吞掉放行）；
  ④ retry resolve `{ok:false}` 也调 appendError 记失败 history；非法/多段 Range 正则不匹配直接 416（不再回退整文件 206）。
  ⑤ smoke-stage5 补：usage 损坏 fail-closed、retry ok:false 记失败、同一 id 重试中 409、多段/非法 Range 416；9 个测试全通过。
- **终审（2026-12-23）**：同砚审查池 6 条路由连续 3 次全 503（上游故障），改用独立上下文 subagent 只读终审 → **通过**，9/9 smoke 全过，
  无阻断/建议问题；仅 2 条非阻塞提示（注释措辞已修；usage 损坏时 /state 返回 400 属 fail-closed 预期）。
- **延迟回传审查抓出真阻断 → 修复并再终审（2026-12-23）**：
  ① gate 拒绝后主流程仍进 WorkBuddy fallback → 冷却/每日上限/usage fail-closed 全被兜底绕过。
  修：gate 的 4 条拒绝路径统一带 `gateRejected:true`（冷却分支最初漏了，二次复审抓出并补），doVideo 在 gateRejected 时直接返回；导出 `shouldFallback(result,cfg)` 含 `!result.gateRejected` 双重防线；smoke-stage5 补断言。
  ② doDraw 的 `bumpToday` 不再静默吞错 → log('warn') + `value.usageWarning`，renderDraw 展示。
  独立 subagent 端到端注入探针实测：冷却/usage 损坏/达每日上限/写失败 4 条路径均直接拒绝、WorkBuddy 请求数 0；CDP 失败仍正常兜底；9/9 smoke 通过 → **通过**。
- **延迟审查 P2（2026-12-23）：失败重试重复记账** → 修复：http.js `/history/retry` 只在「异常抛出」（未走执行侧记录）时 appendError，
  正常 resolve `{ok:false}` 由 doDraw/doVideo 自己写 history，不再重复记两条；smoke-stage5 对应改断言（ok:false 不补记、异常仍补记）；9/9 smoke 全通过。
  复审观察（非阻塞，不另改）：插件关闭/空 prompt/gateRejected 等提前返回不写 history，属「非生成尝试不记」而非漏记。

## 19. 导演一体化独立增强（2026-12-23，用户「不能当生图工作室的附庸」）
- 用户拍板：**导演一体化**（自有参考库 + 剧情主动生图 + 图→视频联动）+ **可配置三档策略**（manual/balanced/proactive，默认 balanced）。
- `lib/library.js`（新增）：自有参考库 `<DSH_HOME>/doubao-director/library/{characters,outfits,scenes,props}`，与生图工作室 entry.json 格式兼容；
  scanAll/resolveRef/mentionedIn/saveEntry/addImages/removeEntry(移到.trash)/importFromStudio(独立复制，不依赖源库)/catalogText。
- `lib/compose.js`（新增）：composeDraw 组合显式引用 + 自动识别画面提到的库名 + 关键词（situation/expression/pose/shot/light）+ 人物 traits +
  「@Image1（图1）… 参考图角色契约」+「只允许转移身份/服装/空间/道具；严禁转移姿势/表情/镜头/构图/光线/背景」。
- `lib/styles.js`（新增）：参考 DirectorSKILL（20 种导演风格双语 lens 精选 11 种）与 kn-anime（当时 15 种动画传统 style_prefix 精选 10 种；现为 18 种画风档案（UI 可选锚定 16 项），含表情包/四格/轻小说插画），
  做成纯本地词表（`directorStyle`/`artStyle` 配置，默认 auto），按选择作为生图/生视频提示词前缀注入，锁画风防漂移。
- `doubao_draw` 增强：全部关键词与自有库参数、composeDraw、参考图上传（CDP DOM.setFileInputFiles）、三档策略 + 冷却（gateRejected 不进任何兜底）、返回 imageRef。
- `doubao_make_video` 增强：`from_image` 参数（直接传 doubao_draw 的 files[0]，首帧图生视频，同一设定动起来）；buildDirective 加风格行 + @Image 角色契约（导出便于测试）。
- `lib/prompt.js`：重写为「导演一体化」注入（三档策略 + 自有库目录 + 风格/画风 + from_image 联动）。
- `lib/http.js`：`/state` 带 library/studioLibrary/options；新增 `/library` GET、`/library/import`、`/library/save`、`/library/delete`、`/library/file`（防目录穿越/symlink）。
- `lib/client.js`：设置页加「豆包生图策略」「导演风格叠加」「画风锚定」下拉 + `LibraryCard`（分类页签、导入生图工作室条目、新建、删除、图片预览）。
- 测试：`tests/smoke-stage8.mjs`（新）覆盖自有库/导入独立性/组合/角色契约/风格/三档策略/from_image 注入/HTTP /library；10 个 smoke 全通过。
- 未测：真实宿主渲染与真豆包调用（需重启 DSH）。

## 20. 实测全链路 + Skill 充实（2026-12-23 晚）
- **实测**：导入自有库（人物 xiaofeiyu / 场景 dengta）→ doubao_draw（自有库+关键词+六段式+风格）成功 `img-261223-174448-tup64o.png`（2364×1773，45s）→ from_image 视频成功 `vid-261223-180527-ns3q1v.mp4`（315s，seedance 2.0 fast 16:9）；多参考图 A（人物+灯塔）成功 `vid-261223-181028-sdq9g2.mp4`（215s）；B/C 实际生成完成但检测超时。
- **修掉的检测 bug**：
  ① 提交前 160 字锚点被滑动窗口挤掉 → 改全文前缀比对；② 页面 innerText 尾部是侧栏/页脚 → 改用 `[class*="message-list"]` 对话区文本；
  ③ 消息列表虚拟化导致 delta 对不上 → 加「标记计数增加」第二判据（pollNewText / waitVideoDone 都双判据）。
  ④ draw/video 上传入口在刚启动时未渲染 → 加 `waitFileInput` 20s 轮询（draw.js、video.js）。
  ⑤ ffmpeg 写 TEMP 可能被沙箱拒 → normalizeRefAspect 加候选目录回退（TEMP → directorRoot/tmp → outDir）。
- **一键全部导入**：library.js `importCategoryFromStudio`；http `/library/import` 支持 `{category}`（整库）/`{all:true}`（全部分类）；client 加「全部导入」按钮。
- **Skill 充实（用户「skill 怎么缩略成这样子」）**：
  · 新增 `lib/skills.js`：CINEDANCE V4 六条铁律 + 视角词表（47/84/107/29/18/8°）+ 运镜词表 16 条 + 4-D 流程 → `videoSkillText()` 注入系统提示（guide 约 4.9KB）；
  · `lib/styles.js` 导演风格 11 条每条写成「构图/运镜/光线/反例」，画风锚定 10 条写成完整 style_prefix；
  · 设置页下拉下方显示当前选中项的完整描述（/state options 增加 directorStyleDesc/artStyleDesc）。
  · 10/10 smoke 通过。宿主侧改动需重启 DSH 生效。

## 21. Skill 原文落盘 + 参考库管理对齐（2026-12-23 深夜，用户「skill 缩略太差、学学生图工作室」）
- **Skill 不再缩略**：`skills/` 目录落盘 4 份原文——cinedance.md(42KB)、director-skill.md(32KB)、kn-anime.md(28KB)、seedance-prompt.md(15KB)；
  `lib/skills.js` 改为直接读原文；系统提示注入 CINEDANCE 原文节选（含铁律/最终提示词架构/活跃参考/光学控制/视角语言库/防漂移，约 3.5KB，guide 总计 7.7KB）；
  新增 `director_skill` 工具（按需读任意一份全文，max_chars 可调），提示词明确要求「写提示词前先按任务切片读最相关的一份」。
  `package.json files` 加 `skills`。
- **自有参考库对齐生图工作室**：
  · 搜索（名字/别名/描述）、一键「全部导入」、用文字生成三视图/设定图（`/library/generate` 走 doubao_draw + 三视图提示词，生成后直接入库）、
    上传本地图片多张（`/library/add-image`，自动建条目）、原有新建/导入/删除；
  · 设置页 `LibraryCard` 加搜索框、「生成三视图」「上传图片」按钮，条目数按分类显示。
- **实测修复**：确认方案/完成检测双判据（新增文本 + 标记计数增加），解决消息列表虚拟化导致 B/C 超时；上传入口 20s 轮询；ffmpeg 临时目录候选回退。
- 10/10 smoke 全通过。宿主侧改动需重启 DSH 生效。
- **审查（需修改后通过）→ 修复并复审通过**：
  readBody 上限 1MB→20MB（多图 base64）、/library/add-image 部分写入返回 400、client 用服务端 saved.length 报数；
  /library/generate 先校验生成文件存在才建条目（不留空条目）；director_skill 默认 40000 字不截断最长 22972 字的原文。
  独立复审结论 **通过**，10/10 smoke 全绿。低边界（超限 req.destroy 连接中断、部分写入不回滚）未改。
- **延迟回传审查 6 项闭环（2026-12-23）**：前 4 项（20MB 上限、部分写入 400、文件存在校验、skill 默认 40000）已在上一轮修完；
  补修剩余 2 项：`/library/generate` 返回 today 且 client doGenerate 同步 status.today（总览不再陈旧计数）；
  fullText 找不到 message-list 时返回空不回退整页。独立终审 **通过**，10/10 smoke 全绿。
- **审查（P1 symlink 逃逸 + P2/P3）→ 修复并复审通过**：
  `/library/file` 加 `lstatSync(entryDir).isDirectory()` + `realpathSync(entryDir)` 必须在 `realpathSync(catDir)+sep` 内；
  `importFromStudio` 拒 symlink 源目录/图片 + 覆盖前清旧图；冷却文案、draw prefix、/state 断言对齐；smoke-stage8 加 symlink 逃逸回归；10/10 smoke 通过。
- **第二批 Skill 吸收（2026-12-23 晚，用户给 GPT Image 2.5 / Seedance 5.0 参考清单）**：
  · `compose.js` 升级为**六段式结构化提示词构造器**（参考 gpt-image-2-prompt-engine）：【主体与任务】【构图与布局】【视觉风格与材质】【光线氛围】【参考图角色契约（仅活跃 @Image）】【约束与负向细节】；
  · **任务切片按需加载**（参考 GPT-Image2-Skill）：只加载选定 directorStyle/artStyle 切片，`exact_brief:true` 跳过自动参考识别；
  · `video.js buildDirective` 按 CINEDANCE / ai-film-skills / seedance-prompt 铁律：**空间与动作指令优先于风格**、UI 参数（比例/时长/模型）单独【生成参数】区不混进画面描述、@标签只留活跃项、明确可转移/严禁转移；
  · anchor 改用本次 prompt 特征（避免末尾参数区不回显导致锚点丢失）；`from_image` 与 `ref_images` 去重。
  · 10/10 smoke 通过。
- **第二批吸收的审查与修复（2026-12-23）**：
  ① anchor 误命中历史 → 改为 `newTextSince(before, tail, anchorLen=160)`：以提交前尾部 160 字为锚在 tail 中 lastIndexOf，取其后纯新增；
     `pollNewText`/`waitVideoDone` 都只看本轮新增；修复 4000 字符滚动窗口错位（旧 LCP 会归零误判历史）；
     `tests/smoke-anchor.mjs` 补真正触发左端右移的滚动窗口回归；
  ② `exact_brief` 不可达 → DRAW_PARAMS 加 `exact_brief`，store 加 `exactBrief` 夹取；
  ③ `ref_images` 逐项 trim 去重；compose.js 头注释段序对齐。
  独立终审确认：滚动窗口下仅返回本轮新增、旧算法回归用例会失败、10/10 smoke 与 npm run check 全绿 → **通过**。
  · 次要保守边界：降级对话若新增超 3840 字符会把 beforeSubmit 锚挤出 4000 窗口，waitVideoDone 会一直等到超时（偏保守，不误判）。

## 22. 方案 A：图片/视频风格职责分离 + 新海诚动画电影分镜 + 生图实测（2026-12-23 晚）
- **用户定方向 A**：图片只吃「画风锚定」+ 导演风格里静态可见项（一句话镜头/镜头语言/灯光与色彩），运镜/剪辑/节奏/声音只留给视频。
  `styles.js` 新增 `stillDirectorStyleText()` / `styleLines(cfg,{forImage})`；`compose.js` 传 `forImage:true`；
  王家卫图片侧 9771→774 字，视频侧仍 9771 字完整原文。10/10 smoke 全绿。
- **键名对齐**：修复 8 个「没有说明」的项（villaeneuve/tian_xiaohsien/mike_mann 与 kn-anime 的 anime_xianxia/anime_jojo/anime_american/anime_pixel/anime_fairytale），
  补 anime/anime_mecha/anime_doodle，全部非 auto 项都有原文；设置页描述截前 200 字+……（preview200）。
- **新增 shinkai_film 风格模块**（4896 字，《你的名字》《天气之子》《铃芽之旅》式天空/强逆光/色温/交叉蒙太奇/音乐驱动转场），
  注册进 director_skill 工具；同时修复 `director_skill` 漏 output 声明导致宿主组件「异常」→ 设置页 404。
- **实测**：夏灯浴衣×夏日祭（shinkai_film+shinkai）、大红汉服×西湖断桥（zhang_yimou+anime_ink）、
  原创「深海潮汐」服装三视图设计稿（wong_kar_wai+anime_cel）、原创「雨夜霓虹电车站」场景设计稿（shinkai_film+shinkai）；
  方案 A 下重出大红汉服 img-261223-224637-lkoj06.png（F7ADA8EC）与深海潮汐三视图 img-261223-225016-wodd7h.png（3B169D28，含 6 个细节放大框与中文材质标注）。
- **顺手修**：豆包参考图上传缩略图判据放宽（blob 增加或尾文出现文件名，18s），解决偶发「上传未确认」；
  视频 URL 在 sniff 无新候选时回退 DOM <video> 最新无水印流。
- 现象：连续 rapid 请求时豆包 CDN 会返回同一张 cgen 图（前 3 次哈希全同 BF84E744）；间隔请求正常。

## 23. 对齐生图工作室 UI + 可配置输出目录 + owned 持久化（2026-12-23 深夜）
- **输出目录可配置**：`store.js` 新增 `outputsDir`（空=默认 `<DSH_HOME>/doubao-director/outputs`，可填绝对路径），
  `outputsRoot()` 读配置；设置页总览加输入框；`/file` 安全校验继续走 `outputsRoot()`。
- **owned 持久化**：`runtime.js` 把 `{pid, createdAt}` 写 `<directorRoot>/owned.json`；
  `isOwnedByPlugin()` 重启宿主后读盘 + CIM CreationDate 核验 → 插件自己拉起的豆包不再误显示「手动启动」；
  清理/闲置关闭/启动失败撤销时同步删盘。
- **展示页对齐生图工作室**：参考库与生成记录都改成 `dd-grid-cards` 网格卡片（封面/缩略图点击 Lightbox 放大）；
  生成记录底部三按钮：⧉ 复制文件名（可让模型基于它修改）、📂 打开位置（`/open` historyId / category+id / outputs / root）、🗑 删除；
  顶部「📂 输出文件夹」；失败卡带「重试」。
- `/open` 扩展 historyId / category+id（带 realpath 目录穿越防护）/ target=outputs|root / name。
- 新增 `tests/smoke-ui.mjs`，11/11 smoke 全绿。宿主侧改动需重启 DSH 生效。
