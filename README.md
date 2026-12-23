# dsh-doubao-director

豆包导演：用本机豆包桌面端（CDP）驱动生图与生视频，共享一套自有参考库，让同一人物设定「先定格、再动起来」的 DSH 插件。

- **日常生图**默认走生图工作室（`image_generate`）；本插件的 `doubao_draw` 用于点名豆包、关键帧或导演一体化流程。
- **视频是重头戏**：文生视频、首帧图生视频（`from_image`）、多参考图（`ref_images`），豆包失败时自动走 WorkBuddy 兜底（≤3 次）。

## 功能

- `doubao_draw`：豆包生图，支持自有库人物/服饰/场景/道具、关键词（situation/expression/pose/shot/light）、比例与模型可配、六段式结构化提示词。
- `doubao_make_video`：豆包生视频，明确「生成动态视频」意图，自动处理二次确认（用户手打「确认」）、不支持比例自动降级、确认/完成双判据检测、优先抓 `lr=unwatermarked` 无水印流。
- `director_skill`：按需读取导演方法论原文（CINEDANCE V4 / seedance-prompt / kn-anime / DirectorSKILL / 新海诚动画电影分镜）。
- 设置页「豆包导演」：总览 / 导演设定 / 参考库 / 生成记录；自有库搜索、一键全部导入、文字生成三视图、上传图片、网格卡片与放大预览、生成记录复制/打开位置/删除。

## 导演风格与画风锚定（方案 A）

- **图片**：画风锚定完整原文 + 导演风格里静态可见的「一句话镜头 / 镜头语言 / 灯光与色彩」原文节选，不把 10KB 视频指令压过画面主体。
- **视频**：导演风格完整原文（运镜/剪辑/节奏/声音）+ 画风锚定完整原文。
- 全部原文保存在 `skills/`，不缩略、不改写：
  - `skills/cinedance.md`、`seedance-prompt.md`、`kn-anime.md`、`director-skill.md`
  - `skills/director_styles/*.md`（11 个导演风格模块，含 `shinkai_film.md` 新海诚动画电影分镜）

## 安装

在 DSH profile 的 `package.json` 中加入依赖与 bundle：

```json
{
  "dependencies": { "dsh-doubao-director": "link:D:/path/to/dsh-doubao-director" },
  "dsh": { "profile": { "bundles": ["dsh-doubao-director"] } }
}
```

并确保 `node_modules/dsh-doubao-director` 指向插件目录，然后重启 DSH。插件自带 `cordis.patch.yml` 会自动把设置页与图标接入宿主。

## 前置条件与可配置项

| 配置项 | 默认 | 说明 |
|---|---|---|
| `cdpPort` | `9225` | 豆包桌面端 CDP 端口 |
| `appExe` | 自动探测常见安装路径 | 豆包主程序路径；找不到时在设置页填 |
| `ffmpeg` | 自动探测 PATH / 常见路径 | 参考图画幅归一化用；不装则仅支持豆包原生画幅 |
| `outputsDir` | 空（`<DSH_HOME>/doubao-director/outputs`） | 输出目录，可填绝对路径 |
| `drawModel` / `videoModel` | 空（豆包自动） | 生图/生视频模型，在【生成参数】里传给豆包 |
| `videoAspect` / `drawAspect` | `16:9` / `auto` | 画幅 |
| `drawPolicy` | `balanced` | `manual` / `balanced` / `proactive` |
| `directorStyle` / `artStyle` | `auto` | 导演风格 / 画风锚定 |
| `idleCloseMs` | `60000` | 闲置多久自动关闭**插件自己启动**的豆包；0=禁用 |
| `cooldownMin` / `dailyLimit` | `3` / `0` | 主动出图冷却分钟 / 每日视频上限 |
| `fallbackEnabled` / `fallbackBudget` | `true` / `3` | WorkBuddy 兜底与硬上限（≤3） |
| `workbuddyKey` | 空 | 兜底 API Key，设置页掩码显示 |

本机豆包需开启桌面端 CDP 或允许插件拉起；若希望下载无「AI 生成」水印，可在豆包内开启「下载时无 AI 生成水印」（需在豆包内自行确认法律声明）。

## 数据目录

默认 `<DSH_HOME>/doubao-director/`：`config.json`、`history.jsonl`、`usage.json`、`owned.json`、`doubao-session.json`、`outputs/`、`library/{characters,outfits,scenes,props}/`。

## 开发

```bash
npm test    # 11 个冒烟脚本
npm run check
```

## 已知边界

- 依赖豆包桌面端页面结构（`[class*="message-list"]` 对话区与上传入口）；豆包改版可能需要调整选择器。
- 视频生成约 2~5 分钟，确认方案与完成检测基于页面新增文本 + 标记计数双判据。
- 连续快速请求时豆包 CDN 偶发返回同一张图，间隔请求正常。
