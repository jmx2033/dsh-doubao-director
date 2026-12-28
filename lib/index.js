/**
 * dsh-doubao-director —— 宿主半入口。
 *
 * doubao_draw：CDP 生图（子进程）；doubao_make_video：CDP 文生视频（子进程）。
 * 只 import node: 内置模块与同目录文件（本地 link 安装时裸包名解析不到宿主的包）。
 */
import { readFileSync } from 'node:fs'
import path from 'node:path'
import { appendHistory, bumpToday, compactHistory, ensureDirs, getConfig, loadConfig, outputsImageRoot, outputsVideoRoot, reserveToday, sessionPath, todayCountBypassHistory } from './store.js'
import { runDraw, runVideo } from './runner.js'
import { withDoubao, startIdleReaper, enable as enableRuntime, dispose as disposeRuntime } from './runtime.js'
import { createHandler, API_PREFIX } from './http.js'
import { generateWorkbuddyVideo } from './workbuddy.js'
import { guideText } from './prompt.js'
import { readSkill } from './skills.js'
import { composeDraw } from './compose.js'
import { scanAll } from './library.js'

export const name = 'doubao-director'
export const inject = ['tools', 'systemPrompt', 'webServer']

const LOOSE_OBJECT = { type: 'object', additionalProperties: true }

/** 是否允许 WorkBuddy 兜底：只放行「豆包 CDP 执行失败」，禁止放行准入拒绝（冷却/上限/usage fail-closed）。 */
const ACCOUNT_LIMIT_RE = /订阅|免费体验套餐不支持|额度不足|次数已用完/

export function shouldFallback(result, cfg = {}) {
  // 豆包账号侧订阅/额度限制：兜底也改变不了豆包状态，且会白烧 WorkBuddy 有限预算
  if (ACCOUNT_LIMIT_RE.test(String(result?.message || result?.error || ''))) return false
  return Boolean(result && result.ok === false && !result.gateRejected
    && cfg.fallbackEnabled !== false && typeof cfg.workbuddyKey === 'string' && cfg.workbuddyKey.trim())
}

/** DSH 的 loader 偶尔会把插件装配两次：同名工具重复注册时跳过。 */
function makeRegister(ctx, log) {
  return (def) => {
    try {
      return ctx.tools.register(def)
    } catch (error) {
      if (error instanceof Error && /already|duplicate|exists/i.test(error.message)) {
        log('warn', `doubao-director: 工具 ${def.name} 已注册，跳过重复注册`)
        return () => {}
      }
      throw error
    }
  }
}

const DRAW_PARAMS = {
  type: 'object',
  additionalProperties: false,
  required: ['prompt'],
  properties: {
    prompt: {
      type: 'string',
      description: '这张图的画面描述：谁在哪里、正在做什么、和周围的互动、构图与情绪重点。',
    },
    characters: { type: 'array', items: { type: 'string' }, description: '可选：自有库人物条目（id 或名字，可多张）。' },
    outfits: { type: 'array', items: { type: 'string' }, description: '可选：自有库服饰条目（id 或名字）。' },
    scene: { type: 'string', description: '可选：自有库场景条目（id 或名字）。' },
    props: { type: 'array', items: { type: 'string' }, description: '可选：自有库道具条目（id 或名字）。' },
    situation: { type: 'string', description: '可选：情境关键词（决定场景氛围、光线与搭配）。' },
    expression: { type: 'string', description: '可选：神态关键词（开心、害羞、困倦、委屈…）。' },
    pose: { type: 'string', description: '可选：动作关键词（抱膝坐、托腮、伸懒腰…）。' },
    shot: { type: 'string', description: '可选：镜头关键词（自拍、近景、全身、俯视…）。' },
    light: { type: 'string', description: '可选：光线关键词（午后暖阳、夜晚台灯、黄昏逆光…）。' },
    caption: { type: 'string', description: '可选：显示在图下面的一句配图说明。' },
    exact_brief: { type: 'boolean', description: '可选：精确 brief（已写清全部外观与风格）时设为 true，跳过自动参考图识别，只保留显式指定的库条目。' },
    user_requested: { type: 'boolean', description: '用户本轮明确要求出图时为 true（不受主动发图间隔限制）。' },
  },
}

function renderDraw(_args, value) {
  const v = value && typeof value === 'object' ? value : {}
  if (!v.ok) return [{ type: 'text', text: String(v.message || v.error || '没有生成图片。') }]
  const lines = [
    `豆包出图完成（${v.size || ''}${v.size ? ' · ' : ''}用时 ${v.seconds || 0} 秒${v.clean === false ? ' · 回退带水印原图' : ' · 无水印'}），已经显示在对话里给用户看了。`,
    `文件：${(v.files || [])[0] || ''}`,
    '想让这一幕动起来？把上面的文件路径作为 doubao_make_video 的 from_image 传入即可（同一人物设定，首帧图生视频）。',
    '不用再向用户复述画面。',
    ...(v.usageWarning ? [v.usageWarning] : []),
  ]
  const blocks = [{ type: 'text', text: lines.join('\n') }]
  if (Array.isArray(v.attachments)) {
    for (const a of v.attachments) blocks.push({ type: 'image', attachment: a })
  }
  return blocks
}

/** 批量随机搭配：16 画风 × 全服装 × 全场景 × 姿态/情绪/景别/光线/画幅，不重复三元组。 */
const BATCH_ARTS = ['anime_cel', 'anime_80s', 'ghibli', 'shinkai', 'anime', 'guochao_2d', 'anime_ink', 'jojo',
  'western_comic', 'pixel', 'storybook', 'anime_mecha', 'anime_doodle', 'anime_meme', 'anime_4koma', 'light_novel_illust']
// 动作库：大幅动态 + 互动姿势 + 轻撩叙事（叙事化 L1–L2，不写档位/卖点词，衣物完整）
const BATCH_POSES = [
  '转过身时裙摆扬起，一只手轻轻按住被风掀起的衣襟',
  '单手撑着门框微微前倾，歪头看向镜头，指尖卷着一缕长发',
  '踮起脚尖去够高处书架，另一只手自然扶着裙摆，身体拉出修长弧线',
  '坐在石阶上，一条腿屈起、手肘搭在膝头，下巴微抬斜睨镜头',
  '半倚栏杆回头，被晚风掀起长发与薄纱袖，抬手拢住衣襟',
  '双手背在身后，沿着落满叶子的路小跑，裙角与发尾一起飞起',
  '一条腿轻轻跨上矮凳，俯身系鞋带，侧脸贴近镜头',
  '盘腿坐在地毯上，单手托着脸，另一只手把一缕发尾绕在指尖',
  '从背后轻轻拉开半掩的窗帘，侧身回眸，光从指缝漏进来',
  '一边走一边把外套披到肩上，衣摆随步伐扬起，回头笑了一下',
  '坐在窗台上晃着脚，手边放着一杯热饮，微微低头抬眼看人',
  '抬手把发夹别回耳边，脖颈微微侧转，眼神带一点狡黠',
  '趴在桌边，下巴搁在交叠的手臂上，从下往上望着镜头',
  '背对镜头站着，手里握着一封信，肩线微转像要回头',
  '单手撑着长椅靠背，侧身坐下，另一只手轻轻撩开垂到眼前的发丝',
  '在雨里转了一圈，裙摆甩开半圈水光，仰起脸接住雨滴',
  '蹲在花丛边，一只手拈起花瓣，抬眼时离镜头很近',
  '斜靠在书架旁，一手夹着书，另一手食指抵在唇边示意安静',
  '轻轻提起裙摆跨过门槛，脚踝与鞋跟一前一后，回身看人',
  '坐在长椅一头，身体朝镜头倾过来，手肘撑着膝头，微微扬起下巴',
  '站在楼梯转角探出半个身子，一手扶着栏杆，俯视镜头',
  '把双手藏在身后，微微前倾凑近，眼里带笑，像要说出什么秘密',
  '迎着风张开双臂，发丝与纱袖向两侧扬起，衣摆贴出身体线条',
  '单膝跪在矮桌旁，抬手把杯子推近镜头，指尖停在杯沿',
  '斜躺在沙发扶手上，一条腿搭着靠背，手随意垂下来，懒懒望着镜头',
  '拎着裙角轻轻旋身，头微低、眼抬起来，像刚舞完一段',
  '双手拢着围巾，鼻尖微红，从雾气里向镜头走近半步',
  '坐在台阶最高一级，双臂向后撑着，仰头让光线落在锁骨与下颌线',
  '轻轻把一缕头发拨到肩后，露出单侧肩线，回眸时唇角微扬',
  '扶着栏杆慢慢下楼，脚下一级、视线却越过肩膀看向镜头',
  '坐在书桌前转过身来，笔还夹在指间，椅背被手肘压得微微后仰',
  '侧身靠在墙边，一只脚轻轻点地，指尖沿着墙面慢慢划过',
  '把伞慢慢收拢扛在肩上，雨水顺着伞骨滑落，侧脸贴近镜头',
  '双手提着裙摆小跑上石阶，回头时发尾扫过肩头',
  '坐在窗边把膝盖收拢抱住，下巴搁在膝上，眼神从下往上瞟过来',
  '背靠门框双臂交叉，微微歪头，嘴角带一点不以为然的笑',
  '抬手挡住斜射的阳光，指缝间露出半张脸，身体微微后仰',
  '俯身把掉落的书一本本拾起，裙摆自然垂落，侧脸离镜头很近',
  '在桥上慢跑经过，被风带起的长发和披肩扫过栏杆，回头望了一眼',
  '单手撑着伞柄转过身，伞沿压低，只露出眼睛和微扬的嘴角',
  // 近景互动 / 轻撩叙事（L1–L2 叙事化，衣物完整）
  '俯身靠近镜头，指尖轻轻点在自己的唇边，眼睛弯起来',
  '侧身坐着，一只手慢慢顺着发梢滑下来，视线始终没离开镜头',
  '把下巴轻轻搁在手背上，从下往上看，睫毛在眼睑投下浅影',
  '一只手拎着裙角微微提起半寸，另一只手背在身后，仰脸笑了笑',
  '指尖搭在窗沿上，身体慢慢向镜头这一侧倾过来',
  '微微侧过头，让垂落的长发滑过肩头，露出一线锁骨与项链',
  '双手捧着脸颊轻轻挤了一下，眼里带着说不出的狡黠',
  '单手撑着下巴，另一只手慢慢把一缕头发缠在指尖又松开',
  '从帘子后探出半张脸，手指还捏着布料边缘，眼神亮亮的',
  '坐直身体，把一只脚轻轻叠到另一只膝上，手指搭在脚踝旁',
  '背靠柱子，一条腿微微屈起抵着柱面，抬头望向镜头',
  '提起茶杯凑到唇边却没喝，隔着杯沿含笑看人',
  '手指轻轻划过书脊，侧身回头，书页还夹在指间',
  '把外套随意搭在一侧肩上，另一侧的肩线自然露出来，微微扬下巴',
  '微微俯下身，指尖停在镜头前的空气里，像要把什么东西递过来',
  '一条手臂环过自己的腰侧，侧身靠着墙，懒懒地抬眼',
  '把发尾拢到一侧胸前，指尖停在发带蝴蝶结上，眼神有点得意',
  '双膝并拢侧坐，双手撑在身侧，身体向后微微仰起，光线落在颈侧',
  '用指尖把帽檐轻轻压低一点，只露出眼睛，唇角藏着笑',
  '轻轻拽了一下袖口，把滑落的薄纱拢回肩头，动作很慢',
  '坐在一侧扶手边缘，双腿交叠并微微晃了一下，偏头看镜头',
  '把伞尖轻轻点在地面，身体前倾，伞面在身后撑出一个圆弧',
  '一手扶着耳侧发丝，一手自然垂下，手腕轻轻一转',
  '从门后探出身来，指尖还搭在门把上，脚尖朝镜头方向转了半步',
  '侧身站在镜子前回眸，手还停在镜框边，像刚整理完头发',
  '慢慢蹲低，把脸侧过来贴近地面高度，从下往上望',
  '把一缕头发别到耳后，指尖擦过耳垂，眼神轻轻一闪',
  '坐着手肘撑在膝上，上身微微前倾，指尖交叠托着下巴',
  '把一条薄披肩举过头顶挡光，手臂拉出弧线，笑得有点坏',
  '单脚轻轻踩在石阶边缘，身体微微后仰，一只手扶住身旁栏杆',
  '侧脸枕在自己的手背上，手指松散地垂着，眼神从下往上瞟',
  '把一封信举到唇边轻轻碰了一下，抬眼时带着一点促狭',
  // 大幅动态 / 戏剧化构图
  '从台阶上纵身跃下，裙摆在半空展开，发尾向后扬起',
  '迎着风跑过桥面，披肩被吹成一条长弧，回头时只露出侧脸',
  '在空地里转了半圈突然停住，裙摆还在惯性里打旋',
  '扶着栏杆翻身坐上去，双腿一摆落到外侧，回头冲镜头一笑',
  '一只手撑着桌面跃坐上去，裙角扫过桌沿，身体微微前倾',
  '弯腰捡起落下的发带，长发垂落遮住半边脸，抬眼时很近',
  '在雪地里张开双臂小跑，呼出一团白气，围巾向后飘起',
  '单手撑着窗台轻轻一跃坐上去，脚尖还悬在外面晃了一下',
  '提着裙摆大步跨过积水，水花溅到脚踝，回头时眼里有笑',
  '在走廊里侧身疾走，衣摆与发丝被带起，经过镜头时投来一眼',
  '把书往空中轻轻一抛，仰头去接，裙摆与长发一起扬起',
  '扶着树干探出身去够枝头的花，腰线拉成一道弧',
  '从秋千上轻轻蹬起，双脚离地，裙摆在风里荡开',
  '顺着斜坡滑下半步，单手向后撑地，另一只手护住裙摆',
  '在雨中抬起一只脚轻轻踢起水花，水珠悬在半空，侧脸带笑',
  '把围巾向上一抛，仰头看它落下，脖颈与下颌线被光照亮',
  '背对镜头走出几步又忽然回身，长发甩出一道弧线',
  '双手撑着栏杆轻轻一撑，整个人转过来靠住，裙摆扫过地面',
  // 色气氛围（叙事化 L2，衣物完整；不写档位词/卖点词/露骨身体描写）
  '微微侧身坐着，指尖沿着领口的蕾丝边慢慢滑过，抬眼时睫毛轻颤',
  '把长发全部拢到一侧肩头，露出另一侧肩线与细肩带，回眸时唇角微扬',
  '单手撑着下巴，另一只手慢慢把丝带蝴蝶结解开又重新系上，眼神始终没离开镜头',
  '半倚在软垫上，一条腿屈起、脚尖轻轻点着地面，披肩滑下一寸却仍拢在肩上',
  '慢慢把袖口往上推了一点，手腕轻轻一转，侧脸带着一点漫不经心的笑',
  '俯身靠近时停住，指尖悬在镜头前，呼吸放得很轻，眼里带一点挑逗',
  '侧身靠在门框上，一只手抬起来慢慢顺着脖颈侧线捋下长发，动作很缓',
  '坐在高脚凳上，双腿交叠并轻轻晃了一下，手肘撑着吧台回过头来',
  '把薄纱披肩轻轻拢紧又松开一点，肩线若隐若现，眼神却很坦然',
  '抬手把耳边的碎发别开，指尖停在耳垂旁，微微扬起下颌看着镜头',
  '轻轻咬住一缕发尾，眉眼带笑，手指慢慢松开让它落回肩头',
  '背对镜头回头，肩带松松挂在肩头，手还停在衣襟上没整理完',
  '坐在窗边把膝盖微微侧转，指尖搭在裙摆开衩边缘，抬眼时有点不好意思',
  '一只手慢慢抚平腰侧的丝带，身体微微侧过来，光线刚好落在领口',
  '把外套轻轻褪到手肘，露出一截小臂与肩线，抬眼时唇角带一点得意',
  '指尖沿着杯沿缓缓画了半圈，抬眼隔着热气看人，笑得很慢',
  '微微前倾凑近，指尖轻轻点在自己锁骨旁的项链坠上，眼神亮亮的',
  '斜躺在长椅上，一条手臂搭过额头遮住光，从手臂下抬眼望过来',
  '把发带解下来衔在唇间，双手拢起长发，抬眼时带一点慵懒的挑衅',
  '侧身站在暖灯下，一只手慢慢把薄纱袖拢回肩头，光影贴着颈侧滑过',
  '把一条腿轻轻搭上另一条，指尖搭在膝头，身体微微后仰，眼神从下往上扫过来',
  '轻轻提起裙摆一角转了半步，露出脚踝与鞋带，回眸时笑意收得很慢',
  '单手撑着墙，身体微微侧转，另一只手慢慢把垂落的发丝拨到背后',
  '把下巴搁在交叠的手背上，指尖若有若无地碰了碰唇角，眼神很静',
  '坐在地毯上向后仰身，双手撑住地面，颈线拉长，光线落在锁骨与肩窝',
  '把丝巾绕在指尖慢慢抽开，侧脸贴近镜头，眼里有一点点坏笑',
  '轻拢衣襟时动作停了半拍，抬眼对上镜头，脸颊微微泛红',
]
const BATCH_MOODS = ['安静', '微微笑着', '有点出神', '眼神清澈', '略带好奇', '慵懒', '认真', '淡淡的不舍',
  '心情很好', '若有所思', '带着一点狡黠', '平静', '温柔', '惊讶地睁大眼', '不好意思地偏过头',
  '唇角微扬，眼神直直望着镜头', '眼里带一点挑衅的笑意', '脸颊微红却故意不肯移开视线',
  '像刚想起什么秘密，笑得有点得意', '慵懒地眯起眼，带着松弛的自信', '轻轻咬着下唇，眼神有点躲闪',
  '略显腼腆，却还是抬眼对上镜头', '安静里带一点期待', '眉梢微挑，像在等一句话',
  '笑意藏在眼底，神情很轻快', '微微侧头，带一点无辜的好奇', '镇定又从容，目光很稳',
  '眼神缱绻，像舍不得移开', '唇边带一点若有若无的笑', '眸光微沉，安静地盯住镜头',
  '笑得很轻，眼睛却亮得狡黠', '带一点被看穿的窘迫，偏过脸又忍不住回看',
  '微微扬起下巴，眼里是笃定的从容', '像刚被逗到，忍着笑意没忍住',
  '眼神柔软，带着一点撒娇似的恳求', '故作镇定，耳尖却微微泛红',
  '眉眼弯起来，心情藏不住地轻快', '半垂着眼睫，慵懒又安静',
  '眼里闪过一丝促狭，像在等一个反应', '轻轻屏住呼吸，神情专注',
  '有一点害羞，却把视线稳稳留下来', '察觉到你靠近，眼神微微一顿',
  '笑意收住，安静地望着远处又转回视线', '带一点漫不经心的自信',
  '睫毛轻颤，像刚从出神里回过神', '唇角抿着，眼里却是笑',
  '故意把目光移开一瞬，又悄悄转回来', '明亮、直接，带着毫无防备的亲近',
  '像在纵容什么，眉眼松弛而温和', '微微蹙眉，带一点不解的可爱',
  '眼底有一点点骄傲，笑得很有底气', '安静而专注，像在认真听一句话',
  '脸颊微烫，偏过头却还用余光看着', '把笑意压在唇角，眼神很轻',
  '带着一点恶作剧得逞前的期待', '神情淡然，唯独眼睛里藏着光',
  '像被风吹得眯起眼，心情很好', '微微张唇，像是刚要说出口又停下',
  '松了口气似的微笑，整个人都软下来', '抬眼时目光很稳，带着一点邀请的意味',
  '有点不好意思，却偏偏不肯低头', '轻快又自在，像正好路过这一帧',
  '把情绪收得很淡，只剩一点笑意在眼角', '眼神比对视更主动一点，却仍克制',
  // 色气氛围神态（叙事化，不写档位词/卖点词）
  '眼底含着一点慢悠悠的笑，像不急着回答', '抬眼时睫毛压得很低，目光却很直',
  '唇角微微一抿，像是把笑意故意藏起来', '脸颊泛着薄红，视线却不肯先移开',
  '带着一点若无其事的撩人，眼神却很干净', '轻轻咬住下唇一瞬，又松开笑了一下',
  '目光从睫毛下慢慢抬起来，从容又有点坏', '明明有点害羞，偏偏把下巴抬得更高',
  '眼里带着一点纵容的暖意，笑得很慢', '微微侧头，眼神顺着镜头滑过又停住',
  '唇边噙着一点笑，安静地等对方先开口', '被看穿了似的弯起眼，却装作若无其事',
  '慵懒里带一点邀约的意味，目光松松地停着', '睫毛轻颤，像刚被一句话轻轻撩到',
  '笑意很浅，眼底却有一点点烫', '故意把视线移开半秒，又慢慢转回来',
  '带着一点得逞的狡黠，眉梢轻轻一挑', '安静地望着，眼神比动作更大胆',
  '脸微微侧过去，余光却一直留在镜头里', '轻轻呼气似的放松下来，眉眼都软了',
  '眼神清亮，却偏偏带了点不肯明说的意味', '唇角扬起一点，像在纵容一个靠近']
const BATCH_SHOTS = ['远景', '全景', '中景', '半身', '近景', '俯视', '仰视', '过肩视角']
const BATCH_LIGHTS = ['清晨柔光', '午后暖阳', '黄昏逆光', '傍晚柔光', '夜晚台灯', '霓虹夜景', '阴雨天', '月光', '室内暖灯', '雪天冷光']
const BATCH_ASPECTS = ['16:9', '9:16', '3:2', '2:3', '1:1']

// 阿屿式左右手逐只定位：避免多手/交叉/叠胸
const BATCH_HANDS = [
  '一只手轻轻提着裙摆、手指捏住布褶，另一只手向侧后方微微扬起',
  '一只手扶着身侧的栏杆或门框，另一只手自然垂在裙边',
  '一只手拢住被风掀起的衣襟，另一只手轻轻按住发丝',
  '一只手托着下巴，另一只手搭在膝头',
  '一只手捏着袖口或丝带，另一只手向身侧舒展',
  '一只手撑着身体，另一只手抬起来把长发拨到耳后',
  '一只手握着杯沿或书脊，另一只手自然放在腿侧',
  '一只手轻轻捏着窗帘或门把，另一只手垂在身前不堆叠',
  '一只手扶着帽檐，另一只手顺着衣摆轻轻放平',
  '一只手背在身后，另一只手抬到胸前但离开身体、不遮挡线条',
  '两只手一高一低分开：一手扶住身旁物体，一手在侧后方自然张开',
  '一只手拈着发尾，另一只手稳稳撑在身旁',
]

/** 动作/手位与场景·服装的相容过滤：按文本里点名的道具/地形/天气需求判定。 */
export function pickCompatible(pool, sceneText, outfitText, key) {
  const ok = (s) => {
    // 需要雨/雪/水，但场景与光线都没有
    if (/雨里|雨中|雨水|雨滴|伞|水花|浪打湿/.test(s) && !/雨|运河|西湖|海|沙滩|河道|水乡|石阶|潮|湾/.test(sceneText)) return false
    if (/雪地|雪细|白气|雪/.test(s) && !/雪|冬|汤屋/.test(sceneText)) return false
    // 需要特定道具，但服装描述没提
    if (/围巾/.test(s) && !/围巾|斗篷|披肩|外套|冬装/.test(outfitText)) return false
    if (/帽檐|帽子/.test(s) && !/帽|兜帽/.test(outfitText)) return false
    if (/伞/.test(s) && !/雨|伞/.test(sceneText + outfitText)) return false
    if (/书脊|书页|夹着书|掉落的书|把书往空中/.test(s) && !/书|藏书|学堂|书桌|三味书屋/.test(sceneText)) return false
    if (/杯子|茶杯|杯沿|热饮/.test(s) && !/咖啡|便利店|书桌|茶|家|房间/.test(sceneText)) return false
    if (/一封信|信举到/.test(s) && !/书桌|家|房间|书店|庭院/.test(sceneText)) return false
    if (/窗帘|门把|窗帘或门把/.test(s) && !/窗|房间|家|走廊|咖啡/.test(sceneText)) return false
    // 需要特定地形，但场景没有
    if (/桥上|桥面/.test(s) && !/桥|运河|西湖|河道|水乡/.test(sceneText)) return false
    if (/楼梯|石阶|台阶|门槛/.test(s) && !/阶|塔|桥|庭院|古塔|老街|巷|门|房/.test(sceneText)) return false
    if (/秋千/.test(s) && !/庭院|森林|花园|家/.test(sceneText)) return false
    if (/吧台|高脚凳/.test(s) && !/咖啡|便利店|酒吧/.test(sceneText)) return false
    if (/花丛|花瓣/.test(s) && !/花|崖|庭院|樱|芦苇|西湖|森林/.test(sceneText)) return false
    if (/书架|藏书/.test(s) && !/书|藏书|家|房间|书桌/.test(sceneText)) return false
    if (/沙发|地毯/.test(s) && !/房间|家|咖啡|客厅/.test(sceneText)) return false
    if (/长椅/.test(s) && !/银杏|樱花|小道|街角|庭院|西湖|森林/.test(sceneText)) return false
    if (/栏杆/.test(s) && !/桥|栏杆|走廊|天台|台阶|石阶|灯塔|运河|庭院/.test(sceneText)) return false
    if (/小跑|跑过|跃下|跃坐|一跃坐|跳坐|翻过|纵身|蹬起|荡开/.test(s) && /教室|书桌旁|窗边座位/.test(sceneText)) return false
    return true
  }
  const cands = pool.filter(ok)
  const list = cands.length ? cands : pool
  return list[Math.abs(Math.floor(Number(key) || 0)) % list.length]
}

// 实测触线的贴身/堕落设定，批量时排除以免白耗额度
const BATCH_SKIP_OUTFIT = new Set(['dark_tide', 'sikushui', 'body_sheet', 'lanbaomanxiong', 'fensha_pengqun',
  'xiunv_fallen', 'xiunv_sexy', 'xiunv_final', 'yongzhuang_beike'])

/**
 * 批量随机搭配：16 画风 × 全服装 × 全场景 × 姿态/情绪/景别/光线/画幅，不重复三元组。
 * seed + offset 决定确定性序列，分批调用不重复；容量不足时明确报错。
 */
export function buildBatchPlans(count, seed, lib, offset = 0) {
  const s0 = Number.isFinite(Number(seed)) ? (Number(seed) >>> 0) : 20261225
  let s = s0
  const rnd = () => { s = (s * 1664525 + 1013904223) >>> 0; return s / 4294967296 }
  const pick = (arr) => arr[Math.floor(rnd() * arr.length)]
  // 批量默认给 xiaofeiyu 出图，排除主人/男装条目（按 tags 动态识别，避免把男装三视图当女装参考）
  const isMaleOrOwner = (o) => (o.tags || []).some((t) => /主人|男装|^他$/.test(String(t))) || /·男$/.test(String(o.name || ''))
  const outfits = (lib.outfits || []).filter((o) => o && o.id && !BATCH_SKIP_OUTFIT.has(o.id) && !isMaleOrOwner(o))
  const scenes = (lib.scenes || []).filter((s) => s && s.id)
  const capacity = BATCH_ARTS.length * outfits.length * scenes.length
  const off = Math.max(0, Math.floor(Number(offset) || 0))
  if (count < 1 || off + count > capacity) throw new Error(`可用搭配仅 ${capacity} 组，offset=${off} + count=${count} 越界`)
  // 固定 seed 生成完整确定性三元组序列（ Fisher-Yates），offset 只是切片，天然不重复
  const triples = []
  for (const art of BATCH_ARTS) for (const outfit of outfits) for (const scene of scenes) triples.push({ art, outfit, scene })
  for (let i = triples.length - 1; i > 0; i--) {
    const j = Math.floor(rnd() * (i + 1))
    ;[triples[i], triples[j]] = [triples[j], triples[i]]
  }
  return triples.slice(off, off + count).map((t) => ({
    ...t, pose: pick(BATCH_POSES), mood: pick(BATCH_MOODS),
    shot: pick(BATCH_SHOTS), light: pick(BATCH_LIGHTS), aspect: pick(BATCH_ASPECTS),
  }))
}

function renderVideo(_args, value) {
  const v = value && typeof value === 'object' ? value : {}
  if (!v.ok) return [{ type: 'text', text: String(v.message || v.error || '没有生成视频。') }]
  const viaWorkbuddy = v.provider === 'workbuddy'
  const lines = [
    `${viaWorkbuddy ? 'WorkBuddy 视频已生成' : '豆包视频已生成'}（${v.model || (viaWorkbuddy ? 'cn:minimax-video-h3' : 'seedance')} · ${v.seconds || 0} 秒），文件已保存：`,
    (v.files || [])[0] || '',
    viaWorkbuddy ? '由 WorkBuddy 网关生成（豆包 CDP 失败后的兜底）。' : '视频带「豆包AI生成」水印（豆包 2.40 免费额度）。',
  ]
  const blocks = [{ type: 'text', text: lines.join('\n') }]
  if (Array.isArray(v.attachments)) {
    for (const a of v.attachments) blocks.push({ type: 'file', attachment: a })
  }
  return blocks
}

export function apply(ctx) {
  ensureDirs()
  loadConfig()

  const logger = (() => {
    try { return typeof ctx.logger === 'function' ? ctx.logger('doubao-director') : ctx.logger } catch { return null }
  })()
  const log = (level, msg) => { try { logger?.[level]?.(msg) } catch {} }
  const register = makeRegister(ctx, log)
  compactHistory()
  const lastCallBySession = new Map() // 主动调用冷却：每会话上一次准入通过（开始生成）的时间

  // ---- 生成记录（history.jsonl；设置页可看/删/重试） ---------------------------
  function recordHistory(entry) { try { appendHistory(entry) } catch {} }

  async function doDraw(args, exec, overrides = {}) {
    const cfg = getConfig()
    if (!cfg.enabled) return { ok: false, message: '豆包导演插件已在设置里关闭，本次没有出图。' }
    const a = args && typeof args === 'object' ? args : {}
    const prompt = String(a.prompt ?? '').trim()
    if (!prompt) return { ok: false, message: 'prompt 不能为空：写一下这张图要画什么。' }

    // 三档生图策略：manual 仅点名；balanced/proactive 按冷却主动出图
    if (cfg.drawPolicy === 'manual' && a.user_requested !== true && exec?.retry !== true) {
      return { ok: false, message: '豆包生图当前设为「仅点名」策略：用户明确说「用豆包生图」时请带 user_requested: true；日常生图请用 image_generate。' }
    }
    const sessionId = String(exec?.agent?.session?.header?.id ?? exec?.agent?.id ?? '')
    const composed = composeDraw(a, scanAll(), overrides.artStyle ? { ...cfg, artStyle: overrides.artStyle } : cfg)
    const gateDraw = () => {
      const c = getConfig()
      if (exec?.retry !== true && a.user_requested !== true && c.cooldownMin > 0 && sessionId) {
        const last = lastCallBySession.get(sessionId) || 0
        const gapMin = (Date.now() - last) / 60000
        if (last > 0 && gapMin < c.cooldownMin) {
          return { ok: false, gateRejected: true, message: `主动出图冷却中：距上一次才 ${gapMin.toFixed(1)} 分钟（至少间隔 ${c.cooldownMin} 分钟）。用户明确要图时带 user_requested: true 不受限制。` }
        }
      }
      if (exec?.retry !== true && sessionId) lastCallBySession.set(sessionId, Date.now())
      return null
    }

    let result
    try {
      result = await withDoubao(cfg, async () => {
        // 队列内原子预留额度：检查与 +1 同一次读写完成；失败回滚也在同一队列区，避免与下一次预留交错
        try {
          if (!reserveToday('doubao_draw', Number(getConfig().dailyLimit) || 0)) {
            return { ok: false, gateRejected: true, message: `今日豆包生图已达上限 ${getConfig().dailyLimit} 张（可在 设置 → 豆包导演 调整每日上限）。` }
          }
        } catch (e) {
          return { ok: false, gateRejected: true, message: `今日用量读取失败（fail-closed）：${e?.message || e}` }
        }
        let drawn
        try {
          drawn = await runDraw({
            prompt: composed.prompt,
            refImages: composed.refImages,
            drawAspect: overrides.drawAspect || cfg.drawAspect,
            drawModel: cfg.drawModel,
            outDir: outputsImageRoot(),
            sessionFile: sessionPath(),
            port: cfg.cdpPort,
            appExe: cfg.appExe,
            timeoutMs: cfg.timeoutMs,
          }, { signal: exec?.signal, timeoutMs: cfg.timeoutMs + 150000 })
        } catch (e) {
          drawn = { ok: false, error: String(e?.message || e) }
        }
        if (!drawn?.ok) {
          try { bumpToday('doubao_draw', -1) } catch {}
          return { ...drawn, quotaRejected: true }
        }
        return drawn
      }, { before: gateDraw })
    } catch (e) {
      result = { ok: false, error: String(e?.message || e) }
    }
    if (result?.gateRejected) return { ok: false, gateRejected: true, message: result.message }

    if (!result?.ok) {
      const message = result?.error || '豆包没有返回图片。'
      recordHistory({
        tool: 'doubao_draw', ok: false, prompt, error: message, status: 'failed',
        ...(overrides.batchId ? { batchId: overrides.batchId, batchIndex: overrides.batchIndex } : {}),
      })
      return { ok: false, message }
    }
    const value = {
      ok: true,
      files: result.files,
      urls: result.urls,
      size: result.size,
      seconds: result.seconds,
      caption: String(a.caption ?? '').slice(0, 300),
      clean: result.clean === true,
    }
    // 让对话里显示图片块（与 image-studio 同样的附件机制）
    try {
      const attachments = typeof ctx.get === 'function' ? ctx.get('attachments') : undefined
      if (!overrides.deferAttachments && attachments && typeof attachments.saveImages === 'function' && value.files.length) {
        const refs = await attachments.saveImages(value.files.slice(0, 1).map((f) => ({
          data: readFileSync(f),
          mediaType: f.endsWith('.jpg') || f.endsWith('.jpeg') ? 'image/jpeg' : f.endsWith('.webp') ? 'image/webp' : 'image/png',
          name: path.basename(f),
        })))
        value.attachments = JSON.parse(JSON.stringify(refs))
      }
    } catch (e) {
      log('warn', `doubao-director: 附件保存失败，模型只收到文字结果：${e?.message || e}`)
    }
    // 今日生成状态卡计数：写盘失败时写进日志并附 warning，不静默吞掉（图已生成，仍正常返回）
    value.imageRef = (value.files || [])[0] || '' // 供 doubao_make_video 的 from_image 直接复用（导演一体化）
    recordHistory({
      tool: 'doubao_draw', ok: true, prompt, refImages: composed.refImages, files: value.files,
      size: value.size, seconds: value.seconds, clean: value.clean, status: 'ok',
      ...(overrides.batchId ? { batchId: overrides.batchId, batchIndex: overrides.batchIndex } : {}),
    })
    return value
  }

  /** 批量随机搭配出图：逐张走 doDraw（串行、history），优先画布无水印保存，失败回退 cgen 并在结果标注。 */
  async function doBatchDraw(args, exec) {
    const cfg = getConfig()
    if (!cfg.enabled) return { ok: false, message: '豆包导演插件已在设置里关闭，本次没有出图。' }
    const a = args && typeof args === 'object' ? args : {}
    let count = Math.min(10, Math.max(1, Math.floor(Number(a.count) || 5)))
    const offset = Math.max(0, Math.floor(Number(a.offset) || 0))
    const seed = Number.isFinite(Number(a.seed)) ? (Number(a.seed) >>> 0) : 20261225
    const batchId = String(a.batchId || `batch-${seed}`)
    const character = String(a.character || 'xiaofeiyu')
    const lib = scanAll()
    const charEntry = (lib.characters || []).find((c) => c && c.id === character)
    if (!charEntry) return { ok: false, message: `人物条目不存在：${character}` }
    // 每日上限由 doDraw 在 withDoubao 队内原子预留，并发批次不会超发
    let plans
    try { plans = buildBatchPlans(count, seed, lib, offset) }
    catch (e) { return { ok: false, message: String(e?.message || e) } }

    const items = []
    const cleanFiles = []
    const errors = []
    let cancelled = false
    let tried = 0
    for (let i = 0; i < plans.length; i++) {
      if (exec?.signal?.aborted) { cancelled = true; break }
      tried++
      const p = plans[i]
      const idx = offset + i
      // 阿屿式叙事长提示词：景别+光线氛围+场景层次 → 唯一人物 → 服装细节 → 动作神态 → 左右手逐只定位 → 结构/特征锚定 → 尺度边界
      // 只保留纯服装外观描述：去掉设定稿元信息、与「他/主人」的关系句、三视图等
      const outfitDetail = String(p.outfit.description || '')
        .replace(/设定稿标题[^\n]*/g, '')
        .replace(/[^。！？\n]*(?:配男装|站在他面前|只给主人看|情侣|三视图|设定稿|绝对领域|收裆|三版为设定排版|关键记号|专属记号)[^。！？\n]*[。！？。]*/g, '')
        .replace(/\*\*/g, '').replace(/[。；，\s]{2,}/g, '。').replace(/\n+/g, ' ').trim().slice(0, 220)
      const sceneText = `${p.scene.name} ${p.light}`
      const outfitText = `${p.outfit.name} ${outfitDetail}`
      // 动作/手位需与场景、服装、光线相容，避免「教室里在桥上慢跑」「晚礼服抛围巾」
      const pose = pickCompatible(BATCH_POSES, sceneText, outfitText, idx + seed)
      const hands = pickCompatible(BATCH_HANDS, sceneText, outfitText, idx * 7 + seed)
      const prompt = `${p.shot}：${p.light}下的${p.scene.name}，近处有细微的环境质感，中景是她，远景在${p.light}里渐渐柔和；画面里只有她一个人，没有别人。`
        + `她穿着「${p.outfit.name}」${outfitDetail ? '，' + outfitDetail : ''}。`
        + `${pose}，${p.mood}。`
        + `正面只有两只手：${hands}；两只手位置清楚、不交叉、不叠在胸前，手指自然。`
        + `她有一头深蓝渐变浅蓝的蓬松大波浪卷发垂到腰侧，头顶一根卷起的呆毛，半透明海蓝鱼耳配蓝丝带蝴蝶结；`
        + `鲸鱼尾巴从裙摆后自然翘起，深蓝渐变浅蓝、扁平水平两片、末端上翘。`
        + `人体结构自然准确、不画多余的手臂和手，长相与服装严格按参考一致。`
        + `画面肤色大方、漂亮暧昧，借${p.light}与场景氛围留白，艳而不俗、像正常艺术品，不直白暴露关键部位，无文字、无水印。`
      const drawArgs = {
        prompt, characters: [character], outfits: [p.outfit.id], scene: p.scene.id,
        shot: p.shot, light: p.light, user_requested: true,
      }
      let r
      try {
        r = await doDraw(drawArgs, exec, {
          artStyle: p.art, drawAspect: p.aspect, deferAttachments: true,
          batchId, batchIndex: idx,
        })
      } catch (e) { r = { ok: false, message: String(e?.message || e) } }
      // 额度耗尽或用量读取失败时停止整批，不把剩余计划逐张记失败并推进 nextOffset
      if (r?.gateRejected) {
        tried-- // 该计划未尝试，不推进 nextOffset，次日额度恢复后可续跑
        errors.push({ index: idx, art: p.art, outfit: p.outfit.id, scene: p.scene.id,
          error: String(r?.message || '准入拒绝').slice(0, 200) })
        break
      }
      if (r?.ok && Array.isArray(r.files) && r.files.length) {
        // 每张只取首图，保证 cleanFiles / items / attachments 一一对应
        cleanFiles.push(r.files[0])
        items.push({ index: idx, art: p.art, outfit: p.outfit.id, outfitName: p.outfit.name,
          scene: p.scene.id, sceneName: p.scene.name, aspect: p.aspect, file: r.files[0], size: r.size,
          clean: r.clean === true })
      } else {
        errors.push({ index: idx, art: p.art, outfit: p.outfit.id, scene: p.scene.id,
          error: String(r?.message || '生成失败').slice(0, 200) })
      }
    }
    // 逐张保存附件：单张失败不影响其它卡片，且每张严格对应自己的文件
    let attachmentError = ''
    let attachments
    try { attachments = typeof ctx.get === 'function' ? ctx.get('attachments') : undefined }
    catch { attachments = undefined }
    if (!attachments || typeof attachments.saveImages !== 'function') {
      attachmentError = '对话附件服务不可用，图片未能在对话里展示（文件已落盘）'
      for (const item of items) item.attachmentError = attachmentError
      log('warn', `doubao-director: ${attachmentError}`)
    } else {
      for (const item of items) {
        try {
          const f = item.file
          const refs = await attachments.saveImages([{
            data: readFileSync(f),
            mediaType: f.endsWith('.jpg') || f.endsWith('.jpeg') ? 'image/jpeg' : f.endsWith('.webp') ? 'image/webp' : 'image/png',
            name: path.basename(f),
          }])
          item.attachment = Array.isArray(refs) ? refs[0] : refs
        } catch (e) {
          item.attachmentError = String(e?.message || e)
          attachmentError = (attachmentError ? attachmentError + '；' : '') + `#${item.index} ${item.attachmentError}`
          log('warn', `doubao-director: 批量附件保存失败 #${item.index}：${item.attachmentError}`)
        }
      }
    }
    if (exec?.signal?.aborted) cancelled = true
    return {
      ok: items.length > 0, batchId, seed, offset, count: items.length,
      completed: items.length, failed: errors.length, cancelled, attachmentError,
      cleanCount: items.filter((x) => x.clean).length,
      fallbackCount: items.filter((x) => !x.clean).length,
      nextOffset: offset + tried, // 取消/部分失败时只推进到已尝试处，不跳过未尝试计划
      items, errors,
      files: items.map((x) => x.file),
      attachments: items.map((x) => x.attachment).filter(Boolean),
      message: items.length
        ? `批量完成 ${items.length}/${tried} 张（无水印 ${items.filter((x) => x.clean).length}，回退带水印 ${items.filter((x) => !x.clean).length}）${attachmentError ? '；附件展示失败：' + attachmentError.slice(0, 120) : ''}`
        : '本批没有生成图片',
    }
  }

  async function doVideo(args, exec) {
    const cfg = getConfig()
    if (!cfg.enabled) return { ok: false, message: '豆包导演插件已在设置里关闭，本次没有出视频。' }
    const a = args && typeof args === 'object' ? args : {}
    const prompt = String(a.prompt ?? '').trim()
    if (!prompt) return { ok: false, message: 'prompt 不能为空：写一下这段视频要画什么。' }

    const sessionId = String(exec?.agent?.session?.header?.id ?? exec?.agent?.id ?? '')
    // 限流准入在 withDoubao 的队内 before 钩子执行：并发调用严格串行判定，不会一起通过。
    // 每日配额存 usage.json（独立于 history.jsonl，删记录不重置配额）；准入通过即预留 1 次。
    const gate = () => {
      const c = getConfig()
      // 准入拒绝统一带 gateRejected:true：execute 据此直接返回，绝不进入 WorkBuddy fallback（否则可绕过冷却/上限/usage fail-closed）
      const reject = (message) => ({ ok: false, gateRejected: true, message })
      if (exec?.retry !== true && a.user_requested !== true && c.cooldownMin > 0 && sessionId) {
        const last = lastCallBySession.get(sessionId) || 0
        const gapMin = (Date.now() - last) / 60000
        if (last > 0 && gapMin < c.cooldownMin) {
          return reject(`主动发视频冷却中：距上一次才 ${gapMin.toFixed(1)} 分钟（至少间隔 ${c.cooldownMin} 分钟）。这次先不发；如果是用户明确要视频，请带 user_requested: true。`)
        }
      }
      // 读/写 usage 失败一律 fail-closed（拒绝调用），不能静默放行突破每日上限
      let used = 0
      try { used = todayCountBypassHistory('doubao_make_video') }
      catch (e) { return reject('无法读取今日用量计数（已拒绝以防超额）：' + String(e?.message || e)) }
      if (exec?.retry !== true && c.dailyLimit > 0 && used >= c.dailyLimit) {
        return reject(`今日豆包视频已达上限 ${c.dailyLimit} 次（可在 设置 → 豆包导演 调整每日上限）。`)
      }
      // 准入即占位：冷却时间与每日配额都在队内通过时立刻预留，避免 WorkBuddy fallback（队列外）期间下一个调用提前通过冷却
      if (exec?.retry !== true) {
        if (sessionId) lastCallBySession.set(sessionId, Date.now())
        try { bumpToday('doubao_make_video', 1) }
        catch (e) { return reject('无法写入今日用量计数（已拒绝以防超额）：' + String(e?.message || e)) }
      }
      return null
    }

    // from_image 排首位作为 @Image1 首帧；与 ref_images 重复的路径去重（@标签只保留活跃项）
    const refImages = [...new Set([
      ...(typeof a.from_image === 'string' && a.from_image.trim() ? [a.from_image.trim()] : []),
      ...(Array.isArray(a.ref_images) ? a.ref_images.filter((p) => typeof p === 'string' && p.trim()).map((p) => p.trim()) : []),
    ])]
    // 宿主侧串行 + 确保豆包就绪（取代文件锁，无跨进程竞态）。
    // ensureDoubao 抛异常（启动失败/无豆包）也要走兜底，所以包 try/catch 统一成 result。
    let result
    try {
      result = await withDoubao(cfg, () => runVideo({
        prompt,
        ref_images: refImages,
        videoModel: cfg.videoModel,
        videoSeconds: cfg.videoSeconds,
        videoAspect: cfg.videoAspect,
        directorStyle: cfg.directorStyle,
        artStyle: cfg.artStyle,
        outDir: outputsVideoRoot(),
        sessionFile: sessionPath(),
        port: cfg.cdpPort,
        appExe: cfg.appExe,
        timeoutMs: 300000,
      }, { signal: exec?.signal, timeoutMs: cfg.timeoutMs + 180000 }), { before: gate })
    } catch (e) {
      result = { ok: false, error: String(e?.message || e) }
    }
    // 准入被拒（冷却/每日上限/usage fail-closed）→ 直接返回，禁止走兜底绕过限制
    if (result?.gateRejected) return { ok: false, message: result.message }

    // 豆包 CDP 失败 → WorkBuddy 网关兜底（跨阶段累计 ≤3 次；预算、key、开关在 workbuddy.js 里检查）
    let fallbackNote = ''
    if (shouldFallback(result, cfg)) {
      try {
        result = await generateWorkbuddyVideo({ cfg, prompt, refImages, outDir: outputsVideoRoot(), timeoutMs: cfg.timeoutMs + 240000, signal: exec?.signal })
      } catch (e) {
        fallbackNote = String(e?.message || e)
      }
    }
    if (!result?.ok) {
      const message = (result?.error || '豆包没有返回视频。') + (fallbackNote ? '；WorkBuddy 兜底失败：' + fallbackNote : '')
      recordHistory({
        tool: 'doubao_make_video', ok: false, prompt, refImages,
        error: message, status: /超时/.test(message) ? 'timeout' : 'failed',
      })
      return { ok: false, message }
    }
    const value = {
      ok: true,
      files: result.files,
      urls: result.urls,
      seconds: result.seconds,
      provider: result.provider,
      model: result.model,
      aspect: result.aspect,
      degradedAspect: result.degradedAspect,
    }
    // mp4 作为 file 块附件提交（阶段 4 验证 UI 呈现；失败不影响路径文本）
    try {
      const attachments = typeof ctx.get === 'function' ? ctx.get('attachments') : undefined
      if (attachments && typeof attachments.saveFile === 'function' && value.files.length) {
        const ref = await attachments.saveFile({
          data: readFileSync(value.files[0]),
          name: path.basename(value.files[0]),
        })
        value.attachments = [JSON.parse(JSON.stringify(ref))]
      }
    } catch (e) {
      log('warn', `doubao-director: 视频附件保存失败，模型只收到路径：${e?.message || e}`)
    }
    recordHistory({
      tool: 'doubao_make_video', ok: true, prompt, refImages,
      files: value.files, provider: value.provider, model: value.model,
      seconds: value.seconds, aspect: value.aspect, degradedAspect: value.degradedAspect, status: 'ok',
    })
    return value
  }

  /** 设置页「重试」：按历史记录的重跑一次（不设冷却/每日上限限制）。 */
  async function retryRecord(record) {
    if (!record || !record.prompt) return { ok: false, error: '记录缺少 prompt，不能重试' }
    if (record.tool === 'doubao_make_video') {
      return doVideo({ prompt: record.prompt, ref_images: record.refImages || [], user_requested: true }, { retry: true })
    }
    if (record.tool === 'doubao_draw') return doDraw({ prompt: record.prompt, user_requested: true }, { retry: true })
    return { ok: false, error: '未知工具：' + String(record.tool || '') }
  }

  // 豆包闲置自动关巡检（宿主侧内存 runtime；只关插件自己拉起的；unref 定时器）
  ctx.effect(() => {
    enableRuntime() // 模块实例可能在宿主重载时复用，先恢复
    const stop = startIdleReaper(() => getConfig().idleCloseMs)
    return () => { stop(); disposeRuntime() }
  }, 'doubao-director: runtime')

  // ---- 工具 1：doubao_draw（阶段 1 已接 CDP）------------------------------
  register({
    name: 'doubao_draw',
    description: '用本机豆包桌面客户端生成图片并直接展示：支持自有参考库（人物/服饰/场景/道具）+ 关键词（situation/expression/pose/shot/light）组合，优先走画布保存取无水印原图（用户在豆包已同意无水印时），失败回退带水印原图并在结果标注。按设置页「生图策略」决定何时主动调用；出图后可用 files[0] 作为 doubao_make_video 的 from_image 让这一幕动起来。',
    parameters: DRAW_PARAMS,
    output: {
      schema: LOOSE_OBJECT,
      render: renderDraw,
      presentationMeta: (_args, value) => {
        const v = value && typeof value === 'object' ? value : {}
        return {
          studio: 'doubao-director',
          ok: v.ok === true,
          id: Array.isArray(v.files) && v.files[0] ? path.basename(v.files[0]) : '',
          path: Array.isArray(v.files) ? v.files[0] || '' : '',
          count: Array.isArray(v.files) ? v.files.length : 0,
          size: typeof v.size === 'string' ? v.size : '',
          caption: typeof v.caption === 'string' ? v.caption : '',
          message: typeof v.message === 'string' ? v.message : '',
        }
      },
    },
    execute: (args, exec) => doDraw(args, exec),
  })

  // ---- 工具 1b：doubao_batch_draw（批量随机搭配，逐张在对话展示）------------
  register({
    name: 'doubao_batch_draw',
    description: '批量用豆包出图并在对话里逐张展示：16 画风 × 全服装 × 全场景 × 姿态/情绪/景别/光线/画幅随机不重复搭配，优先画布保存无水印原图，失败回退并在结果标注。每次最多 10 张，用 offset 串联可连续出满 100 张（seed 相同则搭配不重复）。',
    parameters: {
      type: 'object',
      additionalProperties: false,
      properties: {
        count: { type: 'integer', minimum: 1, maximum: 10, description: '本批张数，默认 5，上限 10' },
        offset: { type: 'integer', minimum: 0, description: '批次起点，与 seed 共同决定不重复搭配；下一批传返回的 nextOffset' },
        seed: { type: 'integer', minimum: 0, description: '确定性种子，默认 20261225；同一 seed 下 offset 串联不重复' },
        batchId: { type: 'string', description: '可选批次标识，便于历史记录归类' },
        character: { type: 'string', description: '可选人物条目 id，默认 xiaofeiyu' },
      },
    },
    output: {
      schema: LOOSE_OBJECT,
      render: (_args, value) => {
        const v = value && typeof value === 'object' ? value : {}
        if (!v.ok) return [{ type: 'text', text: String(v.message || '批量出图失败。')
          + (Number.isFinite(v.nextOffset) ? `（nextOffset=${v.nextOffset}）` : '')
          + (v.cancelled ? '；已中断' : '')
          + (v.failed ? `；失败 ${v.failed} 张：${(v.errors || []).slice(0, 3).map((e) => `#${e.index} ${e.error}`).join(' / ')}` : '')
          + (v.attachmentError ? `；图片展示失败：${String(v.attachmentError).slice(0, 120)}` : '') }]
        const head = `批量出图 ${v.completed}/${(v.completed || 0) + (v.failed || 0)} 张（无水印 ${v.cleanCount || 0}，回退带水印 ${v.fallbackCount || 0}，seed=${v.seed}，offset=${v.offset} → nextOffset=${v.nextOffset}）`
          + (v.cancelled ? '；已中断（下次用 nextOffset 续跑）' : '')
          + (v.failed ? `；失败 ${v.failed} 张` : '')
          + (v.attachmentError ? `；图片展示失败：${String(v.attachmentError).slice(0, 120)}` : '')
        const blocks = [{ type: 'text', text: head }]
        for (const a of (v.attachments || [])) blocks.push({ type: 'image', attachment: a })
        return blocks
      },
      presentationMeta: (_args, value) => {
        const v = value && typeof value === 'object' ? value : {}
        return {
          studio: 'doubao-director', ok: v.ok === true,
          id: String(v.batchId || ''), count: Number(v.completed || 0),
          path: Array.isArray(v.files) ? v.files[0] || '' : '',
          message: String(v.message || ''),
        }
      },
    },
    execute: (args, exec) => doBatchDraw(args, exec),
  })

  // ---- 工具 2：doubao_make_video（CDP 文生视频，已接）----------------------
  register({
    name: 'doubao_make_video',
    description: '用本机豆包桌面客户端生成视频（seedance 2.0 mini 免费额度，约 2~3 分钟）并保存 mp4 到本机。支持文生视频、首帧图生视频（from_image：直接传 doubao_draw 出图的 files[0]，让这一幕动起来）、多参考图（ref_images）。豆包视频是重头戏，可在角色扮演中按剧情主动调用。',
    parameters: {
      type: 'object',
      additionalProperties: false,
      required: ['prompt'],
      properties: {
        prompt: { type: 'string', description: '这段视频的画面与动作描述：谁在哪里、做什么动作、镜头怎么运动。' },
        from_image: { type: 'string', description: '可选：首帧图本地绝对路径（通常直接传 doubao_draw 返回的 files[0]），让刚生成的这一幕动起来；与 ref_images 合并，自动排在第一张。' },
        ref_images: { type: 'array', items: { type: 'string' }, description: '可选：参考图本地绝对路径（可多张）。传了就按图生视频，豆包以这些图为首帧/参考，参考原图构图与人物特征。' },
        user_requested: { type: 'boolean', description: '用户本轮明确要求出视频时为 true。' },
      },
    },
    output: {
      schema: LOOSE_OBJECT,
      render: renderVideo,
      presentationMeta: (_args, value) => {
        const v = value && typeof value === 'object' ? value : {}
        return {
          studio: 'doubao-director',
          ok: v.ok === true,
          path: Array.isArray(v.files) ? v.files[0] || '' : '',
          provider: typeof v.provider === 'string' ? v.provider : '',
          seconds: typeof v.seconds === 'number' ? v.seconds : 0,
          message: typeof v.message === 'string' ? v.message : '',
        }
      },
    },
    execute: (args, exec) => doVideo(args, exec),
  })

  // ---- 工具 3：director_skill（按需读完整导演方法论）------------------------
  register({
    name: 'director_skill',
    description: '读取导演方法论 Skill 的完整原文（写视频/图片提示词前可先读）：cinedance（CINEDANCE V4：空间/光学/参考绑定/防漂移）、seedance-prompt、kn-anime（18 种画风档案 / 16 项可选画风锚定）、director-skill（20 种导演风格索引 / 本机 11 模块）、intimacy-prompt（亲密与尺度表达方法论：色气解构 / 暴露度分档 / 锁脸锁风格 / 硬底线）。',
    parameters: {
      type: 'object',
      additionalProperties: false,
      required: ['name'],
      properties: {
        name: { type: 'string', enum: ['cinedance', 'seedance-prompt', 'kn-anime', 'director-skill', 'intimacy-prompt', 'shinkai_film', 'spielberg', 'kubrick', 'wong_kar_wai', 'nolan', 'tarkovsky', 'villaeneuve', 'fincher', 'zhang_yimou', 'tian_xiaohsien', 'mike_mann'], description: '要读的 skill 名' },
        max_chars: { type: 'number', description: '可选：最多返回多少字符（默认 40000，即完整原文）' },
      },
    },
    output: {
      schema: LOOSE_OBJECT,
      render: (value) => {
        const v = value && typeof value === 'object' ? value : {}
        return v.ok === true ? `已读取导演 Skill：${v.name}（${String(v.text || '').length} 字）` : `读取失败：${v.message || '未知原因'}`
      },
    },
    async execute(args) {
      const a = args && typeof args === 'object' ? args : {}
      const text = readSkill(a.name)
      if (!text) return { ok: false, message: '没有这个 skill：' + String(a.name || '') }
      const max = Math.min(40000, Math.max(1000, Number(a.max_chars) || 40000))
      return { ok: true, name: a.name, text: text.slice(0, max), truncated: text.length > max }
    },
  })

  // 系统提示注入：什么时候用 doubao_make_video（主动）/ doubao_draw（仅点名）
  ctx.effect(() => {
    try {
      return ctx.systemPrompt.context({
        name: 'doubao-director:guide',
        order: 271,
        text: () => {
          try { return guideText(getConfig()) } catch { return '' }
        },
      })
    } catch (error) {
      if (error instanceof Error && error.message.includes('already registered')) return () => {}
      throw error
    }
  }, 'doubao-director: guide context')

  // 设置页 HTTP 接口（/api/doubao-director/*）
  ctx.effect(() => {
    const dispose = ctx.webServer.register({ kind: 'prefix', path: API_PREFIX, handler: createHandler({
      retry: retryRecord,
      appendError: (rec, err) => recordHistory({ tool: rec.tool, ok: false, prompt: rec.prompt, error: '重试失败：' + err, status: 'failed' }),
      draw: (args) => doDraw(args, {}),
    }) })
    return () => { if (typeof dispose === 'function') dispose() }
  }, 'doubao-director: http')

  const cfg = getConfig()
  log('info', `doubao-director 已加载：prefer=${cfg.prefer} · cdpPort=${cfg.cdpPort} · doubao_draw / doubao_make_video 可用`)
}
