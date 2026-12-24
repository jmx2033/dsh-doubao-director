/**
 * dsh-doubao-director —— 浏览器半侧（手写的 __ModuleLoader__ bundle，无需构建工具）。
 *   设置 → 豆包导演（slot: settings.section）
 *     最小设置页：CDP 端口 / appExe / 闲置自动关 / 超时 / 顺序开关 / WorkBuddy key + 状态
 * 与宿主只走同源 fetch（/api/doubao-director/*）。
 * 修改后用 `node --check lib/client.js` 验证语法。
 */

window.__ModuleLoader__.load({
  id: 'dsh-doubao-director',
  factory: function (require) {
    var module = { exports: {} }

    var React = require('react')
    var h = React.createElement
    var useState = React.useState
    var useEffect = React.useEffect

    var API = '/api/doubao-director'

    var CSS = [
      '.dd-root,.ddv-card{',
      '--dd-fg:var(--dsw-alias-label-primary,inherit);',
      '--dd-muted:var(--dsw-alias-label-secondary,rgba(127,127,127,.85));',
      '--dd-card:var(--dsw-alias-bg-layer-1,rgba(127,127,127,.08));',
      '--dd-field:var(--dsw-alias-bg-layer-2,rgba(127,127,127,.12));',
      '--dd-line:var(--dsw-alias-border-l2,rgba(127,127,127,.35));',
      '--dd-line-soft:var(--dsw-alias-border-l1,rgba(127,127,127,.2));',
      '--dd-hover:var(--dsw-alias-interactive-bg-hover,rgba(127,127,127,.12));',
      '--dd-brand:var(--dsw-alias-brand-primary,#3b82f6);',
      '--dd-brand-fg:var(--dsw-alias-label-primary-foreground,#ffffff);',
      '--dd-ok:var(--dsw-alias-state-success-primary,#22c55e);',
      '--dd-err:var(--dsw-alias-state-error-primary,#ef4444);',
      'color:var(--dd-fg);',
      'font-family:var(--dsw-font-family-sans,var(--dsw-font-family,-apple-system,BlinkMacSystemFont,"Segoe UI","PingFang SC","Microsoft YaHei",sans-serif));',
      '}',
      '.dd-root{display:flex;flex-direction:column;gap:16px;max-width:720px;font-size:13px;line-height:1.5;}',
      '.dd-root *{box-sizing:border-box;}',
      // 头部：品牌横幅 + 状态胶囊
      '.dd-head{display:flex;align-items:center;gap:12px;padding:14px 16px;border-radius:14px;background:linear-gradient(120deg,color-mix(in srgb,var(--dd-brand) 16%,var(--dd-card)),var(--dd-card));border:1px solid color-mix(in srgb,var(--dd-brand) 24%,var(--dd-line-soft));}',
      '.dd-logo{width:44px;height:44px;flex:0 0 auto;border-radius:13px;display:flex;align-items:center;justify-content:center;background:linear-gradient(135deg,#1d4ed8,#60a5fa);box-shadow:0 4px 14px rgba(37,99,235,.38);}',
      '.dd-head-txt{flex:1 1 auto;min-width:0;}',
      '.dd-title{font-size:16px;font-weight:700;letter-spacing:.2px;line-height:1.3;}',
      '.dd-sub{font-size:11.5px;color:var(--dd-muted);margin-top:3px;}',
      '.dd-pill{display:inline-flex;align-items:center;gap:5px;padding:3px 9px;border-radius:999px;font-size:11px;font-weight:600;border:1px solid var(--dd-line);background:var(--dd-card);color:var(--dd-muted);white-space:nowrap;}',
      '.dd-pill-on{color:var(--dd-ok);border-color:color-mix(in srgb,var(--dd-ok) 40%,transparent);background:color-mix(in srgb,var(--dd-ok) 10%,transparent);}',
      // 页签
      '.dd-tabs{display:flex;gap:4px;padding:4px;border-radius:11px;background:var(--dd-field);border:1px solid var(--dd-line-soft);}',
      '.dd-tab{flex:1 1 0;display:inline-flex;align-items:center;justify-content:center;gap:6px;padding:7px 10px;border-radius:8px;border:0;background:transparent;color:var(--dd-muted);font:inherit;font-size:12.5px;font-weight:600;cursor:pointer;transition:background .15s,color .15s,box-shadow .15s;}',
      '.dd-tab:hover{color:var(--dd-fg);}',
      '.dd-tab-on{background:var(--dd-card);color:var(--dd-fg);box-shadow:0 1px 3px rgba(0,0,0,.12);}',
      // 状态卡片
      '.dd-stats{display:grid;grid-template-columns:repeat(auto-fit,minmax(150px,1fr));gap:9px;}',
      '.dd-stat{display:flex;align-items:center;gap:10px;padding:10px 12px;border-radius:11px;background:var(--dd-card);border:1px solid var(--dd-line-soft);transition:border-color .15s;}',
      '.dd-stat:hover{border-color:var(--dd-line);}',
      '.dd-stat-k{font-size:11px;color:var(--dd-muted);}',
      '.dd-stat-v{font-size:12.5px;font-weight:650;margin-top:1px;}',
      '.dd-dot{width:8px;height:8px;border-radius:50%;flex:0 0 auto;background:var(--dd-muted);}',
      '.dd-dot-on{background:var(--dd-ok);box-shadow:0 0 0 3px color-mix(in srgb,var(--dd-ok) 20%,transparent);}',
      // 卡片与分区
      '.dd-card{display:flex;flex-direction:column;gap:14px;padding:16px;border-radius:13px;background:var(--dd-card);border:1px solid var(--dd-line-soft);box-shadow:0 1px 3px rgba(0,0,0,.06);}',
      '.dd-sec{display:flex;align-items:center;gap:8px;padding-top:4px;border-top:1px solid var(--dd-line-soft);}',
      '.dd-sec-t{font-size:12.5px;font-weight:700;letter-spacing:.3px;}',
      '.dd-sec-n{font-size:10.5px;color:var(--dd-muted);font-weight:400;}',
      '.dd-grid{display:grid;grid-template-columns:1fr 1fr;gap:12px 14px;}',
      '.dd-field{display:flex;flex-direction:column;gap:5px;min-width:0;}',
      '.dd-field-wide{grid-column:1 / -1;}',
      '.dd-label{font-size:11.5px;font-weight:600;color:var(--dd-muted);}',
      '.dd-hint{font-size:11px;color:var(--dd-muted);opacity:.85;}',
      '.dd-input,.dd-select{width:100%;padding:8px 10px;border-radius:8px;border:1px solid var(--dd-line);background:var(--dd-field);color:inherit;font:inherit;outline:none;transition:border-color .15s,box-shadow .15s;}',
      '.dd-input:hover,.dd-select:hover{border-color:color-mix(in srgb,var(--dd-brand) 50%,var(--dd-line));}',
      '.dd-input:focus,.dd-select:focus{border-color:var(--dd-brand);box-shadow:0 0 0 3px color-mix(in srgb,var(--dd-brand) 20%,transparent);}',
      '.dd-actions{display:flex;align-items:center;gap:8px;flex-wrap:wrap;min-width:0;}',
      '.dd-actions>.dd-input,.dd-actions>.dd-select{width:auto;min-width:0;}',
      '.dd-btn{display:inline-flex;align-items:center;gap:6px;padding:7px 15px;border-radius:8px;border:1px solid var(--dd-line);background:var(--dd-field);color:inherit;font:inherit;font-weight:600;cursor:pointer;transition:background .15s,border-color .15s,transform .1s;}',
      '.dd-btn:hover:not(:disabled){background:var(--dd-hover);border-color:var(--dd-brand);}',
      '.dd-btn:active:not(:disabled){transform:translateY(1px);}',
      '.dd-btn:disabled{opacity:.45;cursor:default;}',
      '.dd-btn-primary{background:var(--dd-brand);border-color:var(--dd-brand);color:var(--dd-brand-fg);box-shadow:0 2px 8px color-mix(in srgb,var(--dd-brand) 30%,transparent);}',
      '.dd-btn-primary:hover:not(:disabled){background:var(--dd-brand);filter:brightness(1.1);}',
      '.dd-msg{font-size:12px;font-weight:550;}',
      '.dd-msg-ok{color:var(--dd-ok);}',
      '.dd-msg-err{color:var(--dd-err);}',
      '.dd-hist{display:flex;flex-direction:column;gap:8px;}',
      '.dd-hrow{display:flex;gap:10px;align-items:flex-start;padding:10px 12px;border-radius:9px;border:1px solid var(--dd-line-soft);background:var(--dd-field);transition:border-color .15s;}',
      '.dd-hrow:hover{border-color:var(--dd-line);}',
      '.dd-hmain{flex:1 1 auto;min-width:0;display:flex;flex-direction:column;gap:3px;}',
      '.dd-htop{display:flex;gap:8px;align-items:center;flex-wrap:wrap;font-size:12px;font-weight:600;}',
      '.dd-htime{font-weight:400;color:var(--dd-muted);}',
      '.dd-hprompt{font-size:11.5px;color:var(--dd-muted);word-break:break-all;display:-webkit-box;-webkit-line-clamp:2;-webkit-box-orient:vertical;overflow:hidden;}',
      '.dd-htag{font-size:10.5px;padding:1px 7px;border-radius:999px;border:1px solid var(--dd-line);font-weight:600;}',
      '.dd-htag-ok{color:var(--dd-ok);background:color-mix(in srgb,var(--dd-ok) 10%,transparent);border-color:color-mix(in srgb,var(--dd-ok) 40%,transparent);}',
      '.dd-htag-err{color:var(--dd-err);background:color-mix(in srgb,var(--dd-err) 10%,transparent);border-color:color-mix(in srgb,var(--dd-err) 40%,transparent);}',
      '.dd-hbtns{display:flex;gap:6px;flex:0 0 auto;}',
      '.dd-btn-sm{padding:4px 9px;font-size:11.5px;border-radius:7px;}',
      '.dd-thumb{width:52px;height:52px;object-fit:cover;border-radius:8px;flex:0 0 auto;border:1px solid var(--dd-line-soft);background:var(--dd-card);}',
      // 对齐生图工作室：网格卡片展示
      '.dd-grid-cards{display:grid;grid-template-columns:repeat(auto-fill,minmax(160px,1fr));gap:12px;}',
      '.dd-card-tile{display:flex;flex-direction:column;gap:8px;padding:8px;border-radius:11px;background:var(--dd-card);border:1px solid var(--dd-line-soft);overflow:hidden;transition:border-color .15s,transform .15s;}',
      '.dd-card-tile:hover{border-color:var(--dd-line);}',
      '.dd-card-media{position:relative;aspect-ratio:1/1;border-radius:8px;overflow:hidden;background:var(--dd-field);display:flex;align-items:center;justify-content:center;}',
      '.dd-card-media img{width:100%;height:100%;object-fit:cover;display:block;cursor:zoom-in;}',
      '.dd-card-media video{width:100%;height:100%;object-fit:cover;display:block;}',
      '.dd-card-status{display:flex;flex-direction:column;gap:4px;padding:10px;font-size:11.5px;color:var(--dd-muted);text-align:center;}',
      '.dd-card-body{display:flex;flex-direction:column;gap:6px;padding:2px 2px 0;}',
      '.dd-card-name{font-size:12.5px;font-weight:650;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;}',
      '.dd-card-desc{font-size:11px;color:var(--dd-muted);display:-webkit-box;-webkit-line-clamp:2;-webkit-box-orient:vertical;overflow:hidden;min-height:28px;}',
      '.dd-card-foot{display:flex;align-items:center;gap:4px;flex:0 0 auto;}',
      '.dd-icon-btn{display:inline-flex;align-items:center;justify-content:center;width:26px;height:26px;padding:0;border-radius:6px;border:1px solid transparent;background:transparent;color:var(--dd-muted);cursor:pointer;font-size:12px;}',
      '.dd-icon-btn:hover{background:var(--dd-hover);color:var(--dd-fg);border-color:var(--dd-line-soft);}',
      '.dd-icon-btn-danger:hover{color:var(--dd-err);}',
      '.dd-lightbox{position:fixed;inset:0;z-index:99999;background:rgba(0,0,0,.88);display:flex;flex-direction:column;align-items:center;justify-content:center;gap:12px;padding:24px;cursor:zoom-out;}',
      '.dd-lightbox img,.dd-lightbox video{max-width:96vw;max-height:82vh;object-fit:contain;border-radius:8px;}',
      '.dd-lightbox-cap{font-size:12px;color:#ddd;text-align:center;max-width:80vw;}',
      '.dd-edit-head{display:flex;align-items:center;gap:8px;}',
      '.dd-edit-thumbs{display:grid;grid-template-columns:repeat(auto-fill,minmax(96px,1fr));gap:8px;}',
      '.dd-edit-tile{position:relative;border-radius:8px;overflow:hidden;border:1px solid var(--dd-line-soft);aspect-ratio:1/1;}',
      '.dd-edit-tile img{width:100%;height:100%;object-fit:cover;display:block;}',
      '.dd-edit-tile-b{position:absolute;inset:auto 0 0 0;display:flex;justify-content:space-around;padding:3px;background:rgba(0,0,0,.55);}',
      '.dd-edit-tile-b button{border:0;background:transparent;color:#fff;font-size:11px;cursor:pointer;padding:2px 4px;}',
      '.dd-edit-cover{position:absolute;top:4px;left:4px;padding:1px 5px;border-radius:4px;background:var(--dd-brand);color:var(--dd-brand-fg);font-size:10px;font-weight:700;}',
      '.ddv-card{display:flex;flex-direction:column;gap:8px;padding:10px 12px;border-radius:12px;border:1px solid var(--dd-line-soft);background:var(--dd-card);font-size:13px;}',
      '.ddv-head{display:flex;align-items:center;gap:8px;min-width:0;}',
      '.ddv-title{font-weight:650;flex:0 0 auto;}',
      '.ddv-prompt{font-size:12px;color:var(--dd-muted);overflow:hidden;text-overflow:ellipsis;white-space:nowrap;}',
      '.ddv-video{width:100%;max-width:420px;border-radius:8px;display:block;background:#000;}',
      '.ddv-msg{font-size:12px;}',
      '.ddv-msg-ok{color:var(--dd-ok);}',
      '.ddv-msg-err{color:var(--dd-err);}',
      '.ddv-row{display:flex;gap:6px;align-items:center;flex-wrap:wrap;}',
      '@media (max-width:560px){.dd-grid{grid-template-columns:1fr;}.dd-stats{grid-template-columns:1fr 1fr;}.dd-head{flex-wrap:wrap;}}',
    ].join('\n')

    function readJson(res) {
      return res.text().then(function (text) {
        var data = null
        try { data = text === '' ? null : JSON.parse(text) } catch (e) { data = null }
        if (!res.ok) {
          var err = new Error(data && data.error ? data.error : 'HTTP ' + res.status)
          err.status = res.status
          throw err
        }
        return data
      })
    }
    function apiGet(path) { return fetch(API + path, { cache: 'no-store' }).then(readJson) }
    function apiPost(path, body) {
      return fetch(API + path, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify(body || {}),
      }).then(readJson)
    }
    function copyText(text) {
      if (navigator.clipboard && navigator.clipboard.writeText) return navigator.clipboard.writeText(text)
      return Promise.resolve()
    }
    /** 失败原因分类（供生成记录卡片显示，不改变原始错误文本）。 */
    function errorKind(reason) {
      var s = String(reason || '')
      if (/超时|timeout/i.test(s)) return '超时'
      if (/上传未确认|缩略图|上传入口/.test(s)) return '上传失败'
      if (/额度不足|次数已用完|配额|订阅|免费体验套餐/.test(s)) return '额度/订阅'
      if (/接口|HTTP|网络|fetch|502|503|400|403/i.test(s)) return '接口异常'
      return '生成失败'
    }
    function Lightbox(props) {
      var imgs = Array.isArray(props.images) && props.images.length ? props.images : null
      var [i, setI] = useState(props.index || 0)
      var src = imgs ? imgs[Math.min(i, imgs.length - 1)] : props.src
      var cap = props.caption || ''
      var isVideo = /\.mp4(\?|$)/i.test(src)
      if (!src) return null
      return h('div', { className: 'dd-lightbox', onClick: props.onClose }, [
        isVideo
          ? h('video', { src: src, controls: true, autoPlay: true, onClick: function (e) { e.stopPropagation() } })
          : h('img', { src: src, alt: cap, onClick: function (e) { e.stopPropagation() } }),
        imgs && imgs.length > 1 ? h('div', { className: 'dd-lightbox-cap', onClick: function (e) { e.stopPropagation() } }, [
          h('button', { type: 'button', className: 'dd-btn dd-btn-sm', onClick: function () { setI((i - 1 + imgs.length) % imgs.length) } }, '‹ 上一张'),
          h('span', { style: { margin: '0 12px' } }, (Math.min(i, imgs.length - 1) + 1) + ' / ' + imgs.length),
          h('button', { type: 'button', className: 'dd-btn dd-btn-sm', onClick: function () { setI((i + 1) % imgs.length) } }, '下一张 ›'),
        ]) : null,
        cap ? h('div', { className: 'dd-lightbox-cap' }, cap) : null,
      ])
    }

    /** 与 icon.svg 同款的场记板 logo（内联 SVG）。 */
    function Logo() {
      return h('svg', { width: 24, height: 24, viewBox: '0 0 64 64', 'aria-hidden': 'true' }, [
        h('g', { key: 'top', transform: 'rotate(-10 32 24)' }, [
          h('rect', { key: 'bar', x: 12, y: 18, width: 40, height: 11, rx: 3, fill: '#ffffff' }),
          h('path', { key: 's', d: 'M16 18h5l4 11h-5zM26 18h5l4 11h-5zM36 18h5l4 11h-5z', fill: '#1d4ed8' }),
        ]),
        h('rect', { key: 'body', x: 13, y: 30, width: 38, height: 23, rx: 4, fill: '#ffffff' }),
        h('path', { key: 'play', d: 'M29 36l11 6-11 6z', fill: '#1d4ed8' }),
        h('path', { key: 'star', d: 'M49 12l1.5 3.4 3.4 1.5-3.4 1.5-1.5 3.4-1.5-3.4-3.4-1.5 3.4-1.5z', fill: '#fde68a' }),
      ])
    }

    function SettingsSection() {
      var [state, setState] = useState(null)
      var [draft, setDraft] = useState(null)
      var [error, setError] = useState('')
      var [saving, setSaving] = useState(false)
      var [toast, setToast] = useState('')
      var [tab, setTab] = useState('overview')
      var [light, setLight] = useState(null)

      function applyState(s) {
        setState(s)
        setDraft({
          cdpPort: s.config.cdpPort,
          appExe: s.config.appExe,
          outputsDir: s.config.outputsDir,
          prefer: s.config.prefer,
          idleCloseMs: s.config.idleCloseMs,
          timeoutMs: s.config.timeoutMs,
          videoModel: s.config.videoModel,
          videoSeconds: s.config.videoSeconds,
          videoAspect: s.config.videoAspect,
          drawAspect: s.config.drawAspect,
          drawModel: s.config.drawModel,
          cooldownMin: s.config.cooldownMin,
          dailyLimit: s.config.dailyLimit,
          fallbackEnabled: s.config.fallbackEnabled,
          fallbackBudget: s.config.fallbackBudget,
          drawPolicy: s.config.drawPolicy,
          directorStyle: s.config.directorStyle,
          artStyle: s.config.artStyle,
          workbuddyKey: '', // 留空 = 不改
        })
      }
      function load() {
        setError('')
        apiGet('/state').then(applyState).catch(function (e) { setError(String(e && e.message || e)) })
      }
      useEffect(function () { load() }, [])

      function set(k, v) {
        setDraft(function (d) { var n = Object.assign({}, d); n[k] = v; return n })
      }
      function save() {
        if (!draft) return
        setSaving(true); setError(''); setToast('')
        apiPost('/config', draft).then(function (s) {
          applyState(s); setToast('已保存')
          setTimeout(function () { setToast('') }, 2400)
        }).catch(function (e) { setError(String(e && e.message || e)) })
          .then(function () { setSaving(false) })
      }
      function clearKey() {
        if (!window.confirm('确定清除 WorkBuddy API Key？')) return
        apiPost('/config', { clearKey: true }).then(applyState).catch(function (e) { setError(String(e && e.message || e)) })
      }
      function removeRec(id) {
        apiPost('/history/delete', { id: id }).then(function (s) {
          setState(function (prev) {
            var n = Object.assign({}, prev)
            n.history = (s && s.history) || []
            if (s && s.today) n.status = Object.assign({}, n.status, { today: s.today })
            return n
          })
        }).catch(function (e) { setError(String(e && e.message || e)) })
      }
      function showLibToast(text, isErr) {
        setToast(text)
        setTimeout(function () { setToast('') }, isErr ? 6000 : 2400)
      }
      function localTime(iso) {
        var d = new Date(iso)
        if (isNaN(d.getTime())) return String(iso || '').slice(5, 16)
        function p(n) { return n < 10 ? '0' + n : '' + n }
        return p(d.getMonth() + 1) + '-' + p(d.getDate()) + ' ' + p(d.getHours()) + ':' + p(d.getMinutes())
      }
      function retryRec(id) {
        apiPost('/history/retry', { id: id }).then(function () {
          setToast('已开始重试（约 2~3 分钟，完成后刷新看新记录）')
          setTimeout(function () { setToast('') }, 4000)
        }).catch(function (e) { setError(String(e && e.message || e)) })
      }

      var st = (state && state.status) || {}
      var cfg = (state && state.config) || {}
      var ownedText = st.owned
        ? (cfg.idleCloseMs > 0 ? '插件启动 · 闲置 ' + Math.round(cfg.idleCloseMs / 1000) + ' 秒后自动关' : '插件启动 · 自动关已禁用')
        : (st.cdpAlive ? '手动启动 · 插件不会关' : '未运行')

      var head = h('div', { key: 'head', className: 'dd-head' }, [
        h('div', { key: 'logo', className: 'dd-logo' }, h(Logo)),
        h('div', { key: 'txt', className: 'dd-head-txt' }, [
          h('div', { key: 't', className: 'dd-title' }, '豆包导演'),
          h('div', { key: 's', className: 'dd-sub' }, '自有参考库 · 剧情主动生图 · 图→视频联动，让同一设定先定格再动起来'),
        ]),
        h('span', { key: 'pill', className: 'dd-pill' + (st.cdpAlive ? ' dd-pill-on' : '') },
          (st.cdpAlive ? '● CDP 在线' : '○ CDP 离线') + ' · ' + st.port),
      ])

      if (!state || !draft) {
        return h('div', { className: 'dd-root' }, [
          head,
          error
            ? h('div', { key: 'e', className: 'dd-msg dd-msg-err' }, '读取设置失败：' + error)
            : h('div', { key: 'l', className: 'dd-sub' }, '加载中…'),
        ])
      }

      var TABS = [
        { id: 'overview', label: '总览' },
        { id: 'director', label: '导演设定' },
        { id: 'library', label: '参考库' },
        { id: 'history', label: '生成记录' },
      ]
      var tabs = h('div', { key: 'tabs', className: 'dd-tabs' }, TABS.map(function (t) {
        return h('button', {
          key: t.id, type: 'button',
          className: 'dd-tab' + (tab === t.id ? ' dd-tab-on' : ''),
          onClick: function () { setTab(t.id); setLight(null) },
        }, t.label)
      }))

      return h('div', { className: 'dd-root' }, [
        head,
        tabs,

        tab === 'overview' ? h('div', { key: 'stats', className: 'dd-stats' }, [
          h('div', { key: 'cdp', className: 'dd-stat' }, [
            h('span', { key: 'dot', className: 'dd-dot' + (st.cdpAlive ? ' dd-dot-on' : '') }),
            h('div', { key: 'b' }, [
              h('div', { key: 'k', className: 'dd-stat-k' }, '豆包 CDP'),
              h('div', { key: 'v', className: 'dd-stat-v' }, (st.cdpAlive ? '在线' : '离线') + ' · 端口 ' + st.port),
            ]),
          ]),
          h('div', { key: 'own', className: 'dd-stat' }, [
            h('span', { key: 'dot', className: 'dd-dot' + (st.owned ? ' dd-dot-on' : '') }),
            h('div', { key: 'b' }, [
              h('div', { key: 'k', className: 'dd-stat-k' }, '豆包进程'),
              h('div', { key: 'v', className: 'dd-stat-v' }, ownedText),
            ]),
          ]),
          h('div', { key: 'act', className: 'dd-stat' }, [
            h('span', { key: 'dot', className: 'dd-dot' + (st.activeCalls > 0 ? ' dd-dot-on' : '') }),
            h('div', { key: 'b' }, [
              h('div', { key: 'k', className: 'dd-stat-k' }, '活跃调用'),
              h('div', { key: 'v', className: 'dd-stat-v' }, String(st.activeCalls || 0)),
            ]),
          ]),
          h('div', { key: 'fb', className: 'dd-stat' }, [
            h('span', { key: 'dot', className: 'dd-dot' + ((st.fallback && (st.fallback.used + st.fallback.reserved) > 0) ? ' dd-dot-on' : '') }),
            h('div', { key: 'b' }, [
              h('div', { key: 'k', className: 'dd-stat-k' }, 'WorkBuddy 兜底预算'),
              h('div', { key: 'v', className: 'dd-stat-v' }, '已用 ' + (st.fallback ? st.fallback.used : 0) + ' / ' + (st.fallback ? st.fallback.max : 3) + (st.fallback && st.fallback.reserved ? '（预留 ' + st.fallback.reserved + '）' : '')),
            ]),
          ]),
          h('div', { key: 'today', className: 'dd-stat' }, [
            h('span', { key: 'dot', className: 'dd-dot' + ((st.today && (st.today.video + st.today.draw) > 0) ? ' dd-dot-on' : '') }),
            h('div', { key: 'b' }, [
              h('div', { key: 'k', className: 'dd-stat-k' }, '今日生成'),
              h('div', { key: 'v', className: 'dd-stat-v' }, '视频 ' + (st.today ? st.today.video : 0) + ' · 生图 ' + (st.today ? st.today.draw : 0)),
            ]),
          ]),
        ]) : null,

        (tab === 'overview' || tab === 'director') ? h('div', { key: 'card', className: 'dd-card' }, [
          tab === 'director' ? h('div', { key: 'sec0', className: 'dd-sec' }, [
            h('span', { key: 't', className: 'dd-sec-t' }, '导演设定'),
            h('span', { key: 'n', className: 'dd-sec-n' }, '策略 / 风格 / 画风锚定'),
          ]) : null,
          h('div', { key: 'grid', className: 'dd-grid' }, [
            h('label', { key: 'f1', className: 'dd-field' }, [
              h('span', { key: 'l', className: 'dd-label' }, 'CDP 端口'),
              h('input', { key: 'i', className: 'dd-input', type: 'number', value: draft.cdpPort, onChange: function (e) { set('cdpPort', Number(e.target.value)) } }),
            ]),
            h('label', { key: 'f2', className: 'dd-field' }, [
              h('span', { key: 'l', className: 'dd-label' }, '任务超时（毫秒）'),
              h('input', { key: 'i', className: 'dd-input', type: 'number', value: draft.timeoutMs, onChange: function (e) { set('timeoutMs', Number(e.target.value)) } }),
            ]),
            h('label', { key: 'f3', className: 'dd-field dd-field-wide' }, [
              h('span', { key: 'l', className: 'dd-label' }, '豆包主程序路径（appExe）'),
              h('input', { key: 'i', className: 'dd-input', type: 'text', value: draft.appExe, onChange: function (e) { set('appExe', e.target.value) } }),
            ]),
            h('label', { key: 'f3b', className: 'dd-field dd-field-wide' }, [
              h('span', { key: 'l', className: 'dd-label' }, '输出目录（空 = 默认 <DSH_HOME>/doubao-director/outputs）'),
              h('input', { key: 'i', className: 'dd-input', type: 'text', placeholder: '留空用默认，或填绝对路径', value: draft.outputsDir || '', onChange: function (e) { set('outputsDir', e.target.value) } }),
            ]),
            h('label', { key: 'f4', className: 'dd-field' }, [
              h('span', { key: 'l', className: 'dd-label' }, '闲置自动关（毫秒）'),
              h('input', { key: 'i', className: 'dd-input', type: 'number', value: draft.idleCloseMs, onChange: function (e) { set('idleCloseMs', Number(e.target.value)) } }),
              h('span', { key: 'h', className: 'dd-hint' }, '0 = 禁用；只关插件自己启动的豆包'),
            ]),
            h('label', { key: 'f5', className: 'dd-field' }, [
              h('span', { key: 'l', className: 'dd-label' }, '生图顺序（仅保存/预留）'),
              h('select', { key: 's', className: 'dd-select', value: draft.prefer, onChange: function (e) { set('prefer', e.target.value) } }, [
                h('option', { key: 'a', value: 'studio-first' }, 'studio-first（默认）'),
                h('option', { key: 'b', value: 'doubao-first' }, 'doubao-first（实验）'),
              ]),
            ]),
            h('label', { key: 'f6', className: 'dd-field' }, [
              h('span', { key: 'l', className: 'dd-label' }, 'WorkBuddy 兜底（豆包失败时）'),
              h('select', { key: 's', className: 'dd-select', value: draft.fallbackEnabled ? 'on' : 'off', onChange: function (e) { set('fallbackEnabled', e.target.value === 'on') } }, [
                h('option', { key: 'a', value: 'on' }, '开启'),
                h('option', { key: 'b', value: 'off' }, '关闭'),
              ]),
            ]),
            h('label', { key: 'f7', className: 'dd-field' }, [
              h('span', { key: 'l', className: 'dd-label' }, '兜底预算上限（≤3，跨重启累计）'),
              h('input', { key: 'i', className: 'dd-input', type: 'number', min: 0, max: 3, value: draft.fallbackBudget, onChange: function (e) { set('fallbackBudget', Number(e.target.value)) } }),
            ]),
            h('label', { key: 'f8', className: 'dd-field dd-field-wide' }, [
              h('span', { key: 'l', className: 'dd-label' }, 'WorkBuddy API Key（兜底用，留空 = 不改）'),
              h('input', { key: 'i', className: 'dd-input', type: 'password', placeholder: cfg.workbuddyKey ? '已填：' + cfg.workbuddyKey : '未填', value: draft.workbuddyKey, onChange: function (e) { set('workbuddyKey', e.target.value) } }),
            ]),
            h('label', { key: 'f15', className: 'dd-field' }, [
              h('span', { key: 'l', className: 'dd-label' }, '豆包生图策略'),
              h('select', { key: 's', className: 'dd-select', value: draft.drawPolicy, onChange: function (e) { set('drawPolicy', e.target.value) } }, [
                h('option', { key: 'a', value: 'manual' }, '仅点名（不用豆包主动出图）'),
                h('option', { key: 'b', value: 'balanced' }, '平衡（关键帧主动出图，默认）'),
                h('option', { key: 'c', value: 'proactive' }, '积极（积极配图）'),
              ]),
            ]),
            h('label', { key: 'f16', className: 'dd-field' }, [
              h('span', { key: 'l', className: 'dd-label' }, '导演风格叠加'),
              h('select', { key: 's', className: 'dd-select', value: draft.directorStyle, onChange: function (e) { set('directorStyle', e.target.value) } },
                Object.keys((state.options && state.options.directorStyles) || {}).map(function (k) {
                  return h('option', { key: k, value: k }, state.options.directorStyles[k])
                })),
              h('span', { key: 'd', className: 'dd-hint' }, (state.options && state.options.directorStyleDesc && state.options.directorStyleDesc[draft.directorStyle]) || 'auto：不叠加固定风格，由模型按剧情自选镜头语言'),
            ]),
            h('label', { key: 'f17', className: 'dd-field' }, [
              h('span', { key: 'l', className: 'dd-label' }, '画风锚定（防多参考图画风漂移）'),
              h('select', { key: 's', className: 'dd-select', value: draft.artStyle, onChange: function (e) { set('artStyle', e.target.value) } },
                Object.keys((state.options && state.options.artStyles) || {}).map(function (k) {
                  return h('option', { key: k, value: k }, state.options.artStyles[k])
                })),
              h('span', { key: 'd', className: 'dd-hint' }, (state.options && state.options.artStyleDesc && state.options.artStyleDesc[draft.artStyle]) || 'auto：不锁定画风'),
            ]),
            h('div', { key: 'sec2', className: 'dd-sec dd-field-wide' }, [
              h('span', { key: 't', className: 'dd-sec-t' }, '生视频 / 生图参数'),
              h('span', { key: 'n', className: 'dd-sec-n' }, '比例 / 时长 / 模型 / 冷却 / 上限'),
            ]),
            h('label', { key: 'f9', className: 'dd-field' }, [
              h('span', { key: 'l', className: 'dd-label' }, '视频模型（空 = 豆包自动）'),
              h('input', { key: 'i', className: 'dd-input', type: 'text', placeholder: '如 seedance 2.0 mini', value: draft.videoModel, onChange: function (e) { set('videoModel', e.target.value) } }),
            ]),
            h('label', { key: 'f10', className: 'dd-field' }, [
              h('span', { key: 'l', className: 'dd-label' }, '视频时长（秒，0 = 自动）'),
              h('input', { key: 'i', className: 'dd-input', type: 'number', min: 0, max: 30, value: draft.videoSeconds, onChange: function (e) { set('videoSeconds', Number(e.target.value)) } }),
            ]),
            h('label', { key: 'f11', className: 'dd-field' }, [
              h('span', { key: 'l', className: 'dd-label' }, '视频比例'),
              h('select', { key: 's', className: 'dd-select', value: draft.videoAspect, onChange: function (e) { set('videoAspect', e.target.value) } }, [
                h('option', { key: 'a', value: 'auto' }, 'auto（不指定，豆包自定=3:2 可能失败）'),
                h('option', { key: 'b', value: '16:9' }, '16:9 横屏'),
                h('option', { key: 'c', value: '9:16' }, '9:16 竖屏'),
                h('option', { key: 'd', value: '4:3' }, '4:3'),
                h('option', { key: 'e', value: '3:4' }, '3:4'),
                h('option', { key: 'f', value: '1:1' }, '1:1'),
                h('option', { key: 'g', value: '21:9' }, '21:9'),
              ]),
            ]),
            h('label', { key: 'f12', className: 'dd-field' }, [
              h('span', { key: 'l', className: 'dd-label' }, '豆包生图比例'),
              h('select', { key: 's', className: 'dd-select', value: draft.drawAspect, onChange: function (e) { set('drawAspect', e.target.value) } }, [
                h('option', { key: 'a', value: 'auto' }, 'auto'),
                h('option', { key: 'b', value: '1:1' }, '1:1'),
                h('option', { key: 'c', value: '3:4' }, '3:4'),
                h('option', { key: 'd', value: '4:3' }, '4:3'),
                h('option', { key: 'e', value: '16:9' }, '16:9'),
                h('option', { key: 'f', value: '9:16' }, '9:16'),
              ]),
            ]),
            h('label', { key: 'f18', className: 'dd-field dd-field-wide' }, [
              h('span', { key: 'l', className: 'dd-label' }, '豆包生图模型（空 = 豆包自动选择）'),
              h('input', { key: 'i', className: 'dd-input', type: 'text', placeholder: '如 seedream 4.0 / 豆包实际模型名', value: draft.drawModel, onChange: function (e) { set('drawModel', e.target.value) } }),
            ]),
            h('label', { key: 'f13', className: 'dd-field' }, [
              h('span', { key: 'l', className: 'dd-label' }, '主动发图/发视频冷却（分钟，0 = 不限）'),
              h('input', { key: 'i', className: 'dd-input', type: 'number', min: 0, max: 240, value: draft.cooldownMin, onChange: function (e) { set('cooldownMin', Number(e.target.value)) } }),
            ]),
            h('label', { key: 'f14', className: 'dd-field' }, [
              h('span', { key: 'l', className: 'dd-label' }, '每日视频上限（0 = 不限）'),
              h('input', { key: 'i', className: 'dd-input', type: 'number', min: 0, max: 1000, value: draft.dailyLimit, onChange: function (e) { set('dailyLimit', Number(e.target.value)) } }),
            ]),
            h('span', { key: 'hint2', className: 'dd-hint dd-field dd-field-wide' }, '确认方案比例不被图生视频支持时（如 3:2）会自动降级为 16:9 / 9:16；参考图也会先加边归一化。'),
          ]),
          h('div', { key: 'act', className: 'dd-actions' }, [
            h('button', { key: 'save', type: 'button', className: 'dd-btn dd-btn-primary', disabled: saving, onClick: save }, saving ? '保存中…' : '保存'),
            h('button', { key: 'clear', type: 'button', className: 'dd-btn', onClick: clearKey }, '清除 Key'),
            h('button', { key: 'refresh', type: 'button', className: 'dd-btn', onClick: load }, '刷新状态'),
            toast ? h('span', { key: 'ok', className: 'dd-msg dd-msg-ok' }, toast) : null,
            error ? h('span', { key: 'err', className: 'dd-msg dd-msg-err' }, error) : null,
          ]),
        ]) : null,

        tab === 'library' ? h(LibraryCard, { key: 'lib', state: state, setState: setState, toast: showLibToast }) : null,

        tab === 'history' ? h('div', { key: 'hist', className: 'dd-card' }, [
          h('div', { key: 'h', className: 'dd-htop' }, [
            h('span', { key: 't', className: 'dd-label', style: { fontWeight: 600, fontSize: '13px' } }, '生成记录'),
            h('span', { key: 's', className: 'dd-hint' }, '最近 ' + ((state.history && state.history.length) || 0) + ' 条'),
            h('span', { key: 'g', style: { flex: '1' } }),
            h('button', { key: 'o', type: 'button', className: 'dd-btn dd-btn-sm', onClick: function () { apiPost('/open', { target: 'outputs' }).catch(function (e) { setError(e.message) }) } }, '📂 输出文件夹'),
            h('button', { key: 'cp', type: 'button', className: 'dd-btn dd-btn-sm', title: '复制输出目录绝对路径', onClick: function () { copyText(String(state.outputsRoot || '')).then(function () { setToast('已复制输出目录路径') }).catch(function () { setToast('复制失败', true) }) } }, '⧉ 复制路径'),
          ]),
          (!state.history || !state.history.length)
            ? h('div', { key: 'e', className: 'dd-hint' }, '还没有记录')
            : h('div', { key: 'l', className: 'dd-grid-cards' }, state.history.map(function (r) {
              var full = String((r.files && r.files[0]) || '')
              var name = full ? full.split(/[\\/]/).pop() : ''
              var isVideo = /\.mp4$/i.test(name)
              var src = (name && r.fileExists !== false) ? (API + '/file?name=' + encodeURIComponent((isVideo ? 'videos/' : 'images/') + name)) : ''
              var when = localTime(r.at)
              var media = r.ok && !src
                ? h('div', { className: 'dd-card-status' }, [
                    h('b', { key: 't' }, '文件已不存在'),
                    h('button', { key: 'r', type: 'button', className: 'dd-btn dd-btn-sm', onClick: function () { retryRec(r.id) } }, '重试'),
                  ])
                : r.ok && src
                ? (isVideo
                  ? h('video', { src: src, controls: true })
                  : h('img', { src: src, alt: r.prompt, onClick: function () { setLight({ src: src, caption: r.prompt }) } }))
                : h('div', { className: 'dd-card-status' }, [
                  h('b', { key: 't', style: { color: r.ok ? 'var(--dd-fg)' : 'var(--dd-err)' } }, r.ok ? '成功' : errorKind(r.error)),
                  (!r.ok && r.error) ? h('span', { key: 'e' }, errorKind(r.error) + '：' + String(r.error).slice(0, 100)) : null,
                  h('button', { key: 'r', type: 'button', className: 'dd-btn dd-btn-sm', onClick: function () { retryRec(r.id) } }, '重试'),
                ])
              return h('div', { key: r.id, className: 'dd-card-tile' }, [
                h('div', { key: 'm', className: 'dd-card-media' }, media),
                h('div', { key: 'b', className: 'dd-card-body' }, [
                  h('div', { key: 't', className: 'dd-htop' }, [
                    h('span', { key: 'tool' }, r.tool === 'doubao_make_video' ? '视频' : '生图'),
                    h('span', { key: 'tag', className: 'dd-htag ' + (r.ok ? 'dd-htag-ok' : 'dd-htag-err') }, r.ok ? '成功' : errorKind(r.error)),
                    (r.ok && r.seconds) ? h('span', { key: 's', className: 'dd-htime' }, r.seconds + ' 秒') : null,
                  ]),
                  h('div', { key: 'p', className: 'dd-card-desc', title: r.prompt || '' }, r.prompt || ''),
                  h('div', { key: 'f', className: 'dd-card-foot' }, [
                    h('span', { key: 'w', className: 'dd-htime', style: { flex: '1', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' } }, when),
                    name ? h('button', { key: 'c', type: 'button', className: 'dd-icon-btn', title: '复制带目录的相对路径（可让模型基于它修改）', onClick: function () { var rel = (isVideo ? 'videos/' : 'images/') + name; copyText(rel).then(function () { setToast('已复制 ' + rel) }).catch(function () { setToast('复制失败', true) }) } }, '⧉') : null,
                    r.ok && name && r.fileExists !== false ? h('button', { key: 'o', type: 'button', className: 'dd-icon-btn', title: '打开位置', onClick: function () { apiPost('/open', { historyId: r.id }).catch(function (e) { setError(e.message) }) } }, '📂') : null,
                    r.ok && name && r.fileExists !== false ? h('button', { key: 'pa', type: 'button', className: 'dd-icon-btn', title: '复制完整绝对路径', onClick: function () { var sep = String(state.outputsRoot || '').includes('\\') ? '\\' : '/'; var abs = String(state.outputsRoot || '') + sep + (isVideo ? 'videos' : 'images') + sep + name; copyText(abs).then(function () { setToast('已复制完整路径') }).catch(function () { setToast('复制失败', true) }) } }, '📋') : null,
                    h('button', { key: 'd', type: 'button', className: 'dd-icon-btn dd-icon-btn-danger', title: '删除记录', onClick: function () { removeRec(r.id) } }, '🗑'),
                  ]),
                ]),
              ])
            })),
          light ? h(Lightbox, { src: light.src, caption: light.caption, onClose: function () { setLight(null) } }) : null,
        ]) : null,
      ])
    }

    var LIB_LABEL = { characters: '人物', outfits: '服饰', scenes: '场景', props: '道具' }
    function formOf(entry) {
      return {
        name: entry ? entry.name || '' : '',
        aliases: entry && entry.aliases ? entry.aliases.join('，') : '',
        tags: entry && entry.tags ? entry.tags.join('，') : '',
        description: entry ? entry.description || '' : '',
        persona: entry ? entry.persona || '' : '',
        traits: entry ? entry.traits || '' : '',
      }
    }

    /** 条目编辑页（对齐生图工作室：导入后也可改元数据/图片/封面/生成三视图）。 */
    function EntryEditor(props) {
      var entry = props.entry
      var cat = props.category
      var refresh = props.refresh
      var toast = props.toast
      var [form, setForm] = useState(function () { return formOf(entry) })
      var [busy, setBusy] = useState(false)
      var split = (s) => String(s || '').split(/[,，、\n]/).map(function (x) { return x.trim() }).filter(Boolean)
      var imgUrlOf = (f) => API + '/library/file?c=' + encodeURIComponent(cat) + '&id=' + encodeURIComponent(entry.id) + '&f=' + encodeURIComponent(f)
      var saveEdit = function () {
        setBusy(true)
        apiPost('/library/save', {
          category: cat, id: entry.id, name: form.name.trim() || entry.id,
          aliases: split(form.aliases), tags: split(form.tags),
          description: form.description.trim(), persona: form.persona.trim(), traits: form.traits.trim(),
          cover: entry.cover,
        }).then(function (s) { refresh(s); toast('已保存修改') }).catch(function (e) { toast('保存失败：' + e.message, true) }).then(function () { setBusy(false) })
      }
      var uploadToEdit = function (files) {
        var list = Array.prototype.slice.call(files || [])
        if (!list.length) return
        setBusy(true)
        Promise.all(list.map(function (f) {
          return new Promise(function (resolve, reject) {
            var r = new FileReader()
            r.onload = function () { resolve({ name: f.name, data: String(r.result) }) }
            r.onerror = function () { reject(r.error || new Error('读取失败')) }
            r.readAsDataURL(f)
          })
        })).then(function (imgs) {
          return apiPost('/library/add-image', { category: cat, id: entry.id, files: imgs })
        }).then(function (s) { refresh(s); toast('已上传 ' + ((s && s.saved && s.saved.length) || 0) + ' 张') })
          .catch(function (e) { toast('上传失败：' + e.message, true) }).then(function () { setBusy(false) })
      }
      return h('div', { className: 'dd-card' }, [
        h('div', { key: 'h', className: 'dd-edit-head' }, [
          h('button', { key: 'b', type: 'button', className: 'dd-btn dd-btn-sm', onClick: props.onBack }, '← 返回素材库'),
          h('span', { key: 't', className: 'dd-label', style: { fontWeight: 700, fontSize: '14px' } }, '编辑「' + entry.name + '」'),
        ]),
        h('div', { key: 'grid', className: 'dd-grid' }, [
          h('label', { key: 'n', className: 'dd-field' }, [
            h('span', { className: 'dd-label' }, '名字'),
            h('input', { className: 'dd-input', value: form.name, onChange: function (e) { setForm(Object.assign({}, form, { name: e.target.value })) } }),
          ]),
          h('label', { key: 'a', className: 'dd-field' }, [
            h('span', { className: 'dd-label' }, '别名（逗号分隔）'),
            h('input', { className: 'dd-input', value: form.aliases, onChange: function (e) { setForm(Object.assign({}, form, { aliases: e.target.value })) } }),
          ]),
          h('label', { key: 'tg', className: 'dd-field' }, [
            h('span', { className: 'dd-label' }, '标签（逗号分隔）'),
            h('input', { className: 'dd-input', value: form.tags, onChange: function (e) { setForm(Object.assign({}, form, { tags: e.target.value })) } }),
          ]),
          h('label', { key: 'tr', className: 'dd-field' }, [
            h('span', { className: 'dd-label' }, '神态特点 / traits（写进提示词）'),
            h('input', { className: 'dd-input', value: form.traits, onChange: function (e) { setForm(Object.assign({}, form, { traits: e.target.value })) } }),
          ]),
          h('label', { key: 'd', className: 'dd-field dd-field-wide' }, [
            h('span', { className: 'dd-label' }, '外观描述（写进生图提示词）'),
            h('textarea', { className: 'dd-input', rows: 3, value: form.description, onChange: function (e) { setForm(Object.assign({}, form, { description: e.target.value })) } }),
          ]),
          h('label', { key: 'p', className: 'dd-field dd-field-wide' }, [
            h('span', { className: 'dd-label' }, '人设 / persona（只给你看，不发给生图）'),
            h('textarea', { className: 'dd-input', rows: 3, value: form.persona, onChange: function (e) { setForm(Object.assign({}, form, { persona: e.target.value })) } }),
          ]),
        ]),
        h('div', { key: 'imgs', className: 'dd-actions' }, [
          h('span', { className: 'dd-label', style: { fontWeight: 600 } }, '图片（' + entry.images.length + ' 张）'),
          h('label', { key: 'u', className: 'dd-btn dd-btn-sm', style: { cursor: busy ? 'default' : 'pointer' } }, [
            h('input', { type: 'file', accept: 'image/*', multiple: true, style: { display: 'none' }, disabled: busy, onChange: function (e) { uploadToEdit(e.target.files); e.target.value = '' } }),
            h('span', null, '+ 上传图片'),
          ]),
          h('button', { key: 'g', type: 'button', className: 'dd-btn dd-btn-sm', disabled: busy, onClick: function () {
            setBusy(true)
            apiPost('/library/generate', { category: cat, id: entry.id, name: entry.name, description: form.description.trim() }).then(function (s) {
              refresh(s); toast('已生成并加入条目')
            }).catch(function (e) { toast('生成失败：' + e.message, true) }).then(function () { setBusy(false) })
          } }, '生成三视图/设定图'),
        ]),
        entry.images.length ? h('div', { key: 'thumbs', className: 'dd-edit-thumbs' }, entry.images.map(function (f) {
          var src = imgUrlOf(f)
          return h('div', { key: f, className: 'dd-edit-tile' }, [
            h('img', { src: src, alt: f, onClick: function () { props.onLight({ src: src, caption: entry.name + ' · ' + f, images: entry.images.map(imgUrlOf), index: entry.images.indexOf(f) }) } }),
            entry.cover === f ? h('span', { className: 'dd-edit-cover' }, '封面') : null,
            h('div', { className: 'dd-edit-tile-b' }, [
              entry.cover !== f ? h('button', { type: 'button', onClick: function () { apiPost('/library/cover', { category: cat, id: entry.id, cover: f }).then(function (s) { refresh(s); toast('已设为封面') }) } }, '★ 封面') : null,
              h('button', { type: 'button', onClick: function () { if (!window.confirm('删除图片「' + f + '」？')) return; apiPost('/library/image/delete', { category: cat, id: entry.id, image: f }).then(function (s) { refresh(s); toast('已删除图片') }).catch(function (e) { toast(e.message, true) }) } }, '删除'),
            ]),
          ])
        })) : null,
        h('div', { key: 'act', className: 'dd-actions' }, [
          h('button', { key: 's', type: 'button', className: 'dd-btn dd-btn-primary', disabled: busy, onClick: saveEdit }, '保存修改'),
          h('button', { key: 'o', type: 'button', className: 'dd-btn', onClick: function () { apiPost('/open', { category: cat, id: entry.id }).catch(function (e) { toast(e.message, true) }) } }, '📂 打开文件夹'),
        ]),
        props.light ? h(Lightbox, { src: props.light.src, caption: props.light.caption, images: props.light.images, index: props.light.index, onClose: function () { props.onLight(null) } }) : null,
      ])
    }

    /** 导演自有参考库：分类查看、导入生图工作室条目、新建条目、删除。 */
    function LibraryCard(props) {
      var state = props.state
      var setState = props.setState
      var toast = props.toast
      var [cat, setCat] = useState('characters')
      var [newName, setNewName] = useState('')
      var [newDesc, setNewDesc] = useState('')
      var [importId, setImportId] = useState('')
      var [busy, setBusy] = useState(false)
      var [q, setQ] = useState('')
      var [light, setLight] = useState(null)
      var [gallery, setGallery] = useState({}) // id → 当前查看的图片索引
      var [editing, setEditing] = useState(null) // 条目 id，进入编辑页

      var libAll = (state.library && state.library[cat]) || []
      var kw = q.trim().toLowerCase()
      var lib = kw ? libAll.filter(function (e) {
        return (e.name + ' ' + (e.aliases || []).join(' ') + ' ' + (e.description || '')).toLowerCase().indexOf(kw) >= 0
      }) : libAll
      var studio = (state.studioLibrary && state.studioLibrary[cat]) || []
      var existing = {}
      libAll.forEach(function (e) { existing[e.id] = true })

      function refresh(s) {
        setState(function (prev) {
          var n = Object.assign({}, prev)
          if (s && s.library) n.library = s.library
          return n
        })
      }
      function doImport() {
        if (!importId) return
        setBusy(true)
        apiPost('/library/import', { category: cat, id: importId }).then(function (s) {
          refresh(s); setImportId(''); toast('已导入「' + importId + '」')
        }).catch(function (e) { toast('导入失败：' + e.message, true) }).then(function () { setBusy(false) })
      }
      function doImportAll() {
        setBusy(true)
        apiPost('/library/import', { category: cat }).then(function (s) {
          refresh(s)
          var n = (s && s.imported) || 0
          var f = (s && s.failed && s.failed.length) || 0
          toast(f ? ('已导入 ' + n + ' 条，失败 ' + f + ' 条') : ('已导入全部 ' + n + ' 条'), !!f)
        }).catch(function (e) { toast('全部导入失败：' + e.message, true) }).then(function () { setBusy(false) })
      }
      function doCreate() {
        if (!newName.trim()) return
        setBusy(true)
        apiPost('/library/save', { category: cat, name: newName.trim(), description: newDesc.trim() }).then(function (s) {
          refresh(s); setNewName(''); setNewDesc(''); toast('已新建条目')
        }).catch(function (e) { toast('新建失败：' + e.message, true) }).then(function () { setBusy(false) })
      }
      /** 用文字生成三视图/设定图（走豆包生图），生成后直接入库。 */
      function doGenerate() {
        if (!newName.trim()) return
        setBusy(true)
        apiPost('/library/generate', { category: cat, name: newName.trim(), description: newDesc.trim() }).then(function (s) {
          refresh(s)
          if (s && s.today) setState(function (prev) { var n = Object.assign({}, prev); n.status = Object.assign({}, n.status, { today: s.today }); return n })
          toast('已生成「' + newName.trim() + '」并入库（约 1 分钟）')
          setNewName(''); setNewDesc('')
        }).catch(function (e) { toast('生成失败：' + e.message, true) }).then(function () { setBusy(false) })
      }
      /** 上传本地图片（多张）：名字空则用第一张文件名；条目不存在会自动建。 */
      function doUpload(files) {
        var list = Array.prototype.slice.call(files || [])
        if (!list.length) return
        var name = newName.trim() || (list[0].name || 'item').replace(/\.[^.]+$/, '')
        setBusy(true)
        Promise.all(list.map(function (f) {
          return new Promise(function (resolve, reject) {
            var r = new FileReader()
            r.onload = function () { resolve({ name: f.name, data: String(r.result) }) }
            r.onerror = function () { reject(r.error || new Error('读取失败')) }
            r.readAsDataURL(f)
          })
        })).then(function (imgs) {
          return apiPost('/library/save', { category: cat, name: name, description: newDesc.trim() }).then(function (s) {
            return apiPost('/library/add-image', { category: cat, id: (s.entry && s.entry.id) || name, files: imgs }).then(function (s2) {
              refresh(s2); toast('已上传 ' + ((s2 && s2.saved && s2.saved.length) || 0) + ' 张图到「' + name + '」')
              setNewName(''); setNewDesc('')
            })
          })
        }).catch(function (e) { toast('上传失败：' + e.message, true) }).then(function () { setBusy(false) })
      }
      function doDelete(id) {
        if (!window.confirm('确定把「' + id + '」移进回收站？')) return
        apiPost('/library/delete', { category: cat, id: id }).then(function (s) { refresh(s); if (editing === id) setEditing(null) }).catch(function (e) { toast('删除失败：' + e.message, true) })
      }

      var editingEntry = editing ? libAll.find(function (e) { return e.id === editing }) : null
      if (editingEntry) {
        return h(EntryEditor, {
          key: cat + '/' + editingEntry.id,
          category: cat, entry: editingEntry, refresh: refresh, toast: toast,
          onBack: function () { setEditing(null) },
          onLight: setLight, light: light,
        })
      }

      return h('div', { className: 'dd-card' }, [
        h('div', { key: 'h', className: 'dd-htop' }, [
          h('span', { key: 't', className: 'dd-label', style: { fontWeight: 600, fontSize: '13px' } }, '自有参考库'),
          h('span', { key: 's', className: 'dd-hint' }, '导演工具专用；出图与图→视频共用'),
        ]),
        h('div', { key: 'tabs', className: 'dd-actions' }, ['characters', 'outfits', 'scenes', 'props'].map(function (c) {
          return h('button', {
            key: c, type: 'button',
            className: 'dd-btn dd-btn-sm' + (c === cat ? ' dd-btn-primary' : ''),
            onClick: function () { setCat(c); setImportId(''); setQ('') },
          }, LIB_LABEL[c] + ' (' + ((state.library && state.library[c] || []).length) + ')')
        })),
        // 搜索
        h('div', { key: 'search', className: 'dd-actions' }, [
          h('input', { key: 'q', className: 'dd-input', style: { flex: '1 1 200px' }, placeholder: '搜索名字 / 别名 / 描述', value: q, onChange: function (e) { setQ(e.target.value) } }),
        ]),
        // 导入生图工作室已有条目
        studio.length ? h('div', { key: 'imp', className: 'dd-actions' }, [
          h('select', { key: 's', className: 'dd-select', style: { flex: '1 1 180px', maxWidth: 'calc(100% - 100px)' }, value: importId, onChange: function (e) { setImportId(e.target.value) } }, [
            h('option', { key: 'none', value: '' }, '从生图工作室导入…'),
          ].concat(studio.map(function (e) {
            return h('option', { key: e.id, value: e.id }, e.name + (existing[e.id] ? '（已导入，将覆盖）' : ''))
          }))),
          h('button', { key: 'b', type: 'button', className: 'dd-btn dd-btn-sm', disabled: busy || !importId, onClick: doImport }, '导入'),
          h('button', { key: 'all', type: 'button', className: 'dd-btn dd-btn-sm', disabled: busy, onClick: doImportAll }, '全部导入'),
        ]) : null,
        // 新建条目
        h('div', { key: 'new', className: 'dd-actions' }, [
          h('input', { key: 'n', className: 'dd-input', style: { flex: '1 1 120px', maxWidth: 'calc(50% - 50px)' }, placeholder: '新条目名字', value: newName, onChange: function (e) { setNewName(e.target.value) } }),
          h('input', { key: 'd', className: 'dd-input', style: { flex: '1 1 200px', maxWidth: 'calc(50% - 50px)' }, placeholder: '外观描述（可选，写进生图提示词）', value: newDesc, onChange: function (e) { setNewDesc(e.target.value) } }),
          h('button', { key: 'b', type: 'button', className: 'dd-btn dd-btn-sm', disabled: busy || !newName.trim(), onClick: doCreate }, '新建'),
          h('button', { key: 'g', type: 'button', className: 'dd-btn dd-btn-sm', disabled: busy || !newName.trim(), onClick: doGenerate, title: '用豆包按描述画三视图/设定图并入库' }, '生成三视图'),
          h('label', { key: 'u', className: 'dd-btn dd-btn-sm', style: { cursor: busy ? 'default' : 'pointer' } }, [
            h('input', { key: 'f', type: 'file', accept: 'image/*', multiple: true, style: { display: 'none' }, disabled: busy, onChange: function (e) { doUpload(e.target.files); e.target.value = '' } }),
            h('span', { key: 't' }, '上传图片'),
          ]),
        ]),
        // 条目列表（对齐生图工作室：网格卡片 + 点击放大 + 复制/打开/删除）
        lib.length ? h('div', { key: 'list', className: 'dd-grid-cards' }, lib.map(function (e) {
          var imgs = e.images && e.images.length ? e.images : []
          var idx = Math.min(gallery[e.id] || 0, Math.max(0, imgs.length - 1))
          var imgUrl = (f) => API + '/library/file?c=' + encodeURIComponent(cat) + '&id=' + encodeURIComponent(e.id) + '&f=' + encodeURIComponent(f)
          var cur = imgs[idx] || e.cover || ''
          var src = cur ? (API + '/library/file?c=' + encodeURIComponent(cat) + '&id=' + encodeURIComponent(e.id) + '&f=' + encodeURIComponent(cur)) : ''
          return h('div', { key: e.id, className: 'dd-card-tile' }, [
            h('div', { key: 'm', className: 'dd-card-media' },
              src ? h('img', { src: src, alt: e.name, onClick: function () { setEditing(e.id) } })
                : h('span', { className: 'dd-hint' }, '无封面')),
            h('div', { key: 'b', className: 'dd-card-body' }, [
              h('div', { key: 'n', className: 'dd-card-name' }, e.name + ' · ' + imgs.length + ' 张图'),
              h('div', { key: 'd', className: 'dd-card-desc', title: e.description || '' }, e.description || '—'),
              imgs.length > 1 ? h('div', { key: 'gal', className: 'dd-card-foot' }, [
                h('button', { key: 'prev', type: 'button', className: 'dd-icon-btn', title: '上一张', onClick: function () { setGallery(Object.assign({}, gallery, { [e.id]: (idx - 1 + imgs.length) % imgs.length })) } }, '‹'),
                h('span', { key: 'i', className: 'dd-htime', style: { flex: '1', textAlign: 'center' } }, (idx + 1) + '/' + imgs.length),
                h('button', { key: 'next', type: 'button', className: 'dd-icon-btn', title: '下一张', onClick: function () { setGallery(Object.assign({}, gallery, { [e.id]: (idx + 1) % imgs.length })) } }, '›'),
                h('button', { key: 'cover', type: 'button', className: 'dd-icon-btn', title: '把当前这张设为封面', onClick: function () {
                  apiPost('/library/cover', { category: cat, id: e.id, cover: cur }).then(function (s) { refresh(s); toast('已设为封面') }).catch(function (err) { toast(err.message, true) })
                } }, '★'),
              ]) : null,
              h('div', { key: 'f', className: 'dd-card-foot' }, [
                h('span', { key: 'g', style: { flex: '1' } }),
                imgs.length > 1 ? h('button', { key: 'v', type: 'button', className: 'dd-icon-btn', title: '预览全部图片', onClick: function () { setLight({ src: src, caption: e.name + ' · ' + (idx + 1) + '/' + imgs.length, images: imgs.map(imgUrl), index: idx }) } }, '🖼') : null,
                h('button', { key: 'e', type: 'button', className: 'dd-icon-btn', title: '编辑条目', onClick: function () { setEditing(e.id) } }, '✎'),
                h('button', { key: 'c', type: 'button', className: 'dd-icon-btn', title: '复制条目名', onClick: function () { copyText(e.id).then(function () { toast('已复制 ' + e.id) }).catch(function () { toast('复制失败', true) }) } }, '⧉'),
                h('button', { key: 'o', type: 'button', className: 'dd-icon-btn', title: '打开条目文件夹', onClick: function () { apiPost('/open', { category: cat, id: e.id }).catch(function (err) { toast(err.message, true) }) } }, '📂'),
                h('button', { key: 'd', type: 'button', className: 'dd-icon-btn dd-icon-btn-danger', title: '删除', onClick: function () { doDelete(e.id) } }, '🗑'),
              ]),
            ]),
          ])
        })) : h('div', { key: 'e', className: 'dd-hint' }, kw ? '没有匹配的条目' : '这一库还没有条目。可从生图工作室导入、用文字生成三视图、上传图片或手动新建。'),
        light ? h(Lightbox, { src: light.src, caption: light.caption, images: light.images, index: light.index, onClose: function () { setLight(null) } }) : null,
      ])
    }

    function parseArgs(block) {
      var raw = (block && block.call && block.call.argsRaw) || (block && block.argsRaw) || ''
      try {
        var p = raw ? JSON.parse(raw) : null
        return (p && typeof p === 'object' && !Array.isArray(p)) ? p : {}
      } catch (e) { return {} }
    }

    /** 聊天里的视频卡片（tool.call.toolview，key = doubao_make_video）。 */
    function VideoCard(props) {
      var block = (props && props.block) || {}
      var done = typeof block === 'object' && 'kind' in block
      var args = parseArgs(block)
      var prompt = typeof args.prompt === 'string' ? args.prompt : ''
      var head = h('div', { key: 'h', className: 'ddv-head' }, [
        h('span', { key: 'i', className: 'ddv-title' }, '豆包视频'),
        h('span', { key: 'p', className: 'ddv-prompt', title: prompt }, prompt),
      ])
      if (!done) {
        return h('div', { className: 'ddv-card' }, [
          head,
          h('div', { key: 'w', className: 'ddv-msg' }, '正在生成视频…（约 2~3 分钟）'),
        ])
      }
      var meta = (block.meta && typeof block.meta === 'object') ? block.meta : {}
      if (block.isError || meta.ok === false) {
        var text = ''
        var content = Array.isArray(block.content) ? block.content : []
        for (var i = 0; i < content.length; i++) if (content[i] && content[i].type === 'text') text += content[i].text
        return h('div', { className: 'ddv-card' }, [
          head,
          h('div', { key: 'e', className: 'ddv-msg ddv-msg-err' }, meta.message || text || '没有生成视频'),
        ])
      }
      var full = typeof meta.path === 'string' ? meta.path : ''
      var name = full ? full.split(/[\\/]/).pop() : ''
      var src = name ? (API + '/file?name=' + encodeURIComponent(name)) : ''
      return h('div', { className: 'ddv-card' }, [
        head,
        src ? h('video', { key: 'v', className: 'ddv-video', src: src, controls: true, preload: 'metadata', playsInline: true }) : null,
        h('div', { key: 'f', className: 'ddv-row' }, [
          h('span', { key: 's', className: 'ddv-msg ddv-msg-ok' }, (meta.seconds ? meta.seconds + ' 秒 · ' : '') + (meta.provider === 'workbuddy' ? 'WorkBuddy' : '豆包 CDP')),
          name ? h('button', { key: 'o', type: 'button', className: 'dd-btn dd-btn-sm', onClick: function () { apiPost('/open', { name: name }).catch(function () {}) } }, '打开位置') : null,
        ]),
      ])
    }

    function apply(ctx) {
      // 注入样式（设置页主题变量走宿主的 --dsw-alias-*，深浅主题通吃）
      if (typeof document !== 'undefined' && document.createElement) {
        var injectStyles = function () {
          var id = 'dsh-doubao-director-styles'
          var style = document.getElementById(id)
          if (style === null) {
            style = document.createElement('style')
            style.id = id
            style.setAttribute('data-plugin', 'dsh-doubao-director')
            document.head.appendChild(style)
          }
          style.textContent = CSS
          return function () { var el = document.getElementById(id); if (el && el.parentNode) el.parentNode.removeChild(el) }
        }
        if (typeof ctx.effect === 'function') ctx.effect(injectStyles, 'doubao-director: styles')
        else injectStyles()
      }
      ctx.slots.inject('settings.section', function () {
        return ctx.slots.register({
          name: 'settings.section',
          id: 'doubao-director',
          order: 48,
          label: function () { return '豆包导演' },
        }, function (props) { return h(SettingsSection, props || {}) })
      })
      // 设置侧栏菜单图标：场记板（线稿，跟随菜单文字色 currentColor）
      ctx.slots.inject('settings.section.icon', function () {
        return ctx.slots.register({ name: 'settings.section.icon', id: 'doubao-director' }, function (p) {
          var size = (p && p.size) || 16
          return h('svg', { width: size, height: size, viewBox: '0 0 64 64', fill: 'none', 'aria-hidden': 'true' }, [
            h('path', { key: 'flap', d: 'M9 25L55 16V26L9 35Z', stroke: 'currentColor', strokeWidth: 4, strokeLinejoin: 'round' }),
            h('path', { key: 'board', d: 'M9 35H55V52A3 3 0 0 1 52 55H12A3 3 0 0 1 9 52Z', stroke: 'currentColor', strokeWidth: 4, strokeLinejoin: 'round' }),
            h('path', { key: 'play', d: 'M27 40L39 45.5L27 51Z', fill: 'currentColor' }),
          ])
        })
      })

      // 聊天里的视频卡片（tool.call.toolview，key = doubao_make_video）
      try {
        ctx.slots.inject('tool.call.toolview', function () {
          return ctx.slots.register({ name: 'tool.call.toolview', key: 'doubao_make_video' }, function (props) {
            return h(VideoCard, props || {})
          })
        })
      } catch (e) {
        try { console.warn('[dsh-doubao-director] 视频卡片注册失败（不影响生成）：', e) } catch (x) { /* 忽略 */ }
      }
    }

    module.exports = {
      name: 'doubao-director',
      inject: ['slots'],
      apply: apply,
    }
    return module.exports
  },
})
