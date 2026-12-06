/**
 * dsh-mcmp · 显示界面模块(Client 半,标准 __ModuleLoader__ 客户端 bundle)
 *
 * 右下角浮窗:每 1.2s 轮询 /mcmp-api/state,显示五阶段进度、中控台模块、
 * 回滚计数、P0-P3 评级、日志与产出文件;中止/重置通过 POST /mcmp-api/abort|reset。
 * 插件页配置:plugins.bundle.config 表单,读写 /mcmp-api/config。
 * 拖拽只绑定标题文字。程序入口见 lib/index.js,主循环见 lib/pipeline.js。
 */
window.__ModuleLoader__.load({
  id: 'dsh-mcmp',
  factory: (require) => {
    const module = { exports: {} }
    const exports = module.exports
    Object.defineProperty(exports, Symbol.toStringTag, { value: 'Module' })
    const react = require('react')
    const h = react.createElement

    const CSS = [
      '.mcmp-panel { position: fixed; right: 16px; bottom: 16px; z-index: 9990; width: 344px; max-width: calc(100vw - 32px); max-height: 78vh; display: flex; flex-direction: column; pointer-events: auto; background: var(--dsw-alias-bg-overlay); color: var(--dsw-alias-label-primary); border: 1px solid var(--dsw-alias-border-l1); border-radius: 12px; box-shadow: 0 16px 48px rgba(0,0,0,0.4); font-size: 12px; line-height: 1.55; overflow: hidden; font-family: system-ui, -apple-system, "Segoe UI", "Microsoft YaHei", sans-serif; }',
      '.mcmp-head { display: flex; align-items: center; gap: 8px; padding: 8px 10px; background: var(--dsw-alias-bg-layer-1); border-bottom: 1px solid var(--dsw-alias-border-l1); user-select: none; }',
      '.mcmp-title { font-weight: 600; font-size: 13px; flex: 1; min-width: 0; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; cursor: grab; padding: 2px 0; }',
      '.mcmp-title:active { cursor: grabbing; }',
      '.mcmp-chip { padding: 2px 9px; border-radius: 999px; font-size: 11px; color: #ffffff; flex-shrink: 0; text-shadow: 0 1px 1px rgba(0,0,0,0.3); font-weight: 600; }',
      '.mcmp-chip-run { background: var(--dsw-alias-brand-primary); animation: mcmp-pulse 1.6s ease-in-out infinite; }',
      '.mcmp-chip-ok { background: var(--dsw-alias-state-success-primary); }',
      '.mcmp-chip-err { background: var(--dsw-alias-state-error-primary); }',
      '.mcmp-chip-warn { background: var(--dsw-alias-state-warn-primary); }',
      '@keyframes mcmp-pulse { 0%, 100% { opacity: 1; } 50% { opacity: 0.55; } }',
      '.mcmp-btn { border: none; background: transparent; color: var(--dsw-alias-label-primary); cursor: pointer; font-size: 14px; padding: 4px 9px; border-radius: 6px; line-height: 1; min-width: 26px; }',
      '.mcmp-btn:hover { background: var(--dsw-alias-bg-layer-2); }',
      '.mcmp-body { padding: 10px; display: flex; flex-direction: column; gap: 8px; overflow-y: auto; }',
      '.mcmp-row { display: flex; justify-content: space-between; align-items: baseline; gap: 8px; }',
      '.mcmp-label { color: var(--dsw-alias-label-secondary); }',
      '.mcmp-bar { height: 8px; border-radius: 999px; background: var(--dsw-alias-bg-layer-2); overflow: hidden; }',
      '.mcmp-fill { height: 100%; border-radius: 999px; background: var(--dsw-alias-brand-primary); transition: width 0.5s ease; }',
      '.mcmp-pct { font-weight: 700; font-size: 14px; }',
      '.mcmp-cur { font-size: 12px; }',
      '.mcmp-steps { display: flex; flex-direction: column; gap: 3px; }',
      '.mcmp-step { display: flex; align-items: center; gap: 6px; padding: 2px 6px; border-radius: 6px; }',
      '.mcmp-step.active { background: var(--dsw-alias-bg-layer-1); }',
      '.mcmp-step .mname { flex: 1; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }',
      '.mcmp-dots { color: var(--dsw-alias-label-secondary); letter-spacing: 1px; font-size: 11px; flex-shrink: 0; }',
      '.mcmp-done-dot { color: var(--dsw-alias-state-success-primary); }',
      '.mcmp-logs { font-family: ui-monospace, Consolas, monospace; font-size: 11px; color: var(--dsw-alias-label-secondary); background: var(--dsw-alias-bg-layer-1); border: 1px solid var(--dsw-alias-border-l1); border-radius: 8px; padding: 6px 8px; max-height: 96px; overflow-y: auto; white-space: pre-wrap; word-break: break-all; }',
      '.mcmp-files { max-height: 140px; overflow-y: auto; background: var(--dsw-alias-bg-layer-1); border: 1px solid var(--dsw-alias-border-l1); border-radius: 8px; padding: 6px 8px; font-size: 11px; }',
      '.mcmp-file { white-space: nowrap; overflow: hidden; text-overflow: ellipsis; color: var(--dsw-alias-label-secondary); }',
      '.mcmp-error { color: var(--dsw-alias-state-error-primary); }',
      '.mcmp-actions { display: flex; gap: 8px; justify-content: flex-end; }',
      '.mcmp-actions .mcmp-btn { border: 1px solid var(--dsw-alias-border-l1); padding: 4px 12px; font-size: 12px; }',
      '.mcmp-abort { color: var(--dsw-alias-state-error-primary); border-color: var(--dsw-alias-state-error-primary); }',
      '.mcmp-super { color: var(--dsw-alias-brand-primary); font-weight: 600; }',
      '.mcmp-lock { color: var(--dsw-alias-state-error-primary); font-weight: 600; }',
      '.mcmp-config { display: flex; flex-direction: column; gap: 10px; max-width: 680px; padding: 2px 0 6px; }',
      '.mcmp-config-title { margin: 0; font-size: 13px; font-weight: 600; }',
      '.mcmp-config-row { display: flex; flex-direction: column; gap: 4px; }',
      '.mcmp-config-row > label, .mcmp-config-check { font-size: 12px; font-weight: 600; }',
      '.mcmp-config-check { display: flex; align-items: center; gap: 8px; }',
      '.mcmp-config-input { box-sizing: border-box; width: 100%; padding: 5px 8px; border: 1px solid var(--dsw-alias-border-l1); border-radius: 6px; background: var(--dsw-alias-bg-layer-1); color: var(--dsw-alias-label-primary); font: inherit; font-size: 12px; }',
      '.mcmp-config-input:focus { outline: none; border-color: var(--dsw-alias-brand-primary); }',
      '.mcmp-config-input:disabled { opacity: 0.6; }',
      '.mcmp-config-hint { margin: 0; font-size: 11px; color: var(--dsw-alias-label-secondary); }',
      '.mcmp-config-actions { display: flex; align-items: center; gap: 8px; }',
      '.mcmp-config-btn { border: 1px solid var(--dsw-alias-border-l1); background: transparent; color: var(--dsw-alias-label-primary); border-radius: 6px; padding: 5px 12px; font-size: 12px; cursor: pointer; }',
      '.mcmp-config-btn:hover:not(:disabled) { background: var(--dsw-alias-bg-layer-2); }',
      '.mcmp-config-btn:disabled { opacity: 0.5; cursor: default; }',
      '.mcmp-config-btn-primary { background: var(--dsw-alias-brand-primary); border-color: var(--dsw-alias-brand-primary); color: #fff; }',
      '.mcmp-config-ok { color: var(--dsw-alias-state-success-primary); }',
    ].join('\n')

    const STATUS_TEXT = { running: '运行中', completed: '已完成', error: '出错', cancelled: '已中止', idle: '空闲' }
    const STATUS_CLASS = { running: 'run', completed: 'ok', error: 'err', cancelled: 'warn', idle: '' }
    const CONFIG_URL = '/mcmp-api/config'

    // 插件页里的流水线默认值;命令/工具参数仍然优先。
    function ConfigCard(props) {
      const [saved, setSaved] = react.useState(null)
      const [draft, setDraft] = react.useState(null)
      const [loading, setLoading] = react.useState(true)
      const [saving, setSaving] = react.useState(false)
      const [canSave, setCanSave] = react.useState(false)
      const [running, setRunning] = react.useState(false)
      const [message, setMessage] = react.useState('')
      const [messageError, setMessageError] = react.useState(false)

      react.useEffect(() => {
        let alive = true
        fetch(CONFIG_URL, { cache: 'no-store' })
          .then(async (res) => {
            const body = await res.json().catch(() => ({}))
            if (!res.ok) throw new Error(body.message || ('读取配置失败(' + res.status + ')'))
            if (!alive) return
            setSaved(body.config)
            setDraft(body.config)
            setCanSave(Boolean(body.canSave))
            setRunning(Boolean(body.running))
            setLoading(false)
          })
          .catch((err) => {
            if (!alive) return
            setMessage(String((err && err.message) || err))
            setMessageError(true)
            setLoading(false)
          })
        return () => { alive = false }
      }, [])

      if (props.view !== 'page') return null
      if (loading) return h('div', { className: 'mcmp-config-hint' }, '读取配置中…')
      if (!draft || !saved) return h('div', { className: 'mcmp-error' }, message || '配置不可用')

      const disabled = !canSave || saving
      const dirty = Number(draft.rollbackLimit) !== Number(saved.rollbackLimit)
        || Boolean(draft.autoStart) !== Boolean(saved.autoStart)
        || String(draft.provider || '') !== String(saved.provider || '')
        || String(draft.model || '') !== String(saved.model || '')
      const update = (key, value) => {
        setDraft(current => ({ ...current, [key]: value }))
        setMessage('')
        setMessageError(false)
      }
      const reset = () => {
        setDraft(saved)
        setMessage('')
        setMessageError(false)
      }
      const save = async () => {
        if (saving) return
        const rollbackLimit = Number(draft.rollbackLimit)
        const provider = String(draft.provider || '').trim()
        const model = String(draft.model || '').trim()
        if (!Number.isSafeInteger(rollbackLimit) || rollbackLimit < 1 || rollbackLimit > 99) {
          setMessage('回滚上限需为 1~99 的整数。')
          setMessageError(true)
          return
        }
        if (Boolean(provider) !== Boolean(model)) {
          setMessage('提供商和模型需同时填写或同时留空。')
          setMessageError(true)
          return
        }
        setSaving(true)
        setMessage('')
        setMessageError(false)
        try {
          const res = await fetch(CONFIG_URL, {
            method: 'POST',
            headers: { 'content-type': 'application/json' },
            body: JSON.stringify({ rollbackLimit, autoStart: Boolean(draft.autoStart), provider, model }),
          })
          const body = await res.json().catch(() => ({}))
          if (!res.ok) throw new Error(body.message || ('保存失败(' + res.status + ')'))
          setSaved(body.config)
          setDraft(body.config)
          setRunning(false)
          setMessage('已保存,插件已重新载入。')
          setMessageError(false)
        } catch (err) {
          setMessage(String((err && err.message) || err))
          setMessageError(true)
        } finally {
          setSaving(false)
        }
      }

      return h('div', { className: 'mcmp-config' },
        h('h4', { className: 'mcmp-config-title' }, '流水线设置'),
        h('p', { className: 'mcmp-config-hint' }, '这里的值作为默认值;命令或工具参数会覆盖。'),
        h('div', { className: 'mcmp-config-row' },
          h('label', { htmlFor: 'mcmp-config-rollback' }, '同一阶段回滚上限'),
          h('input', {
            id: 'mcmp-config-rollback',
            className: 'mcmp-config-input',
            type: 'number', min: 1, max: 99, step: 1,
            disabled,
            value: String(draft.rollbackLimit),
            onChange: (e) => { update('rollbackLimit', e.target.value === '' ? '' : Number(e.target.value)) },
          }),
          h('p', { className: 'mcmp-config-hint' }, '1~99,初始 10;--rollback-limit 优先。'),
        ),
        h('label', { className: 'mcmp-config-check' },
          h('input', {
            type: 'checkbox',
            checked: Boolean(draft.autoStart),
            disabled,
            onChange: (e) => { update('autoStart', e.target.checked) },
          }),
          h('span', {}, '上传赛题后自动启动'),
        ),
        h('p', { className: 'mcmp-config-hint' }, '关闭后 agent 会先询问,再启动流水线;直接发 /loopbegin 不受影响。'),
        h('div', { className: 'mcmp-config-row' },
          h('label', { htmlFor: 'mcmp-config-provider' }, '子任务提供商'),
          h('input', {
            id: 'mcmp-config-provider',
            className: 'mcmp-config-input',
            type: 'text',
            disabled,
            value: String(draft.provider || ''),
            placeholder: '留空则跟随当前对话',
            onChange: (e) => { update('provider', e.target.value) },
          }),
        ),
        h('div', { className: 'mcmp-config-row' },
          h('label', { htmlFor: 'mcmp-config-model' }, '子任务模型'),
          h('input', {
            id: 'mcmp-config-model',
            className: 'mcmp-config-input',
            type: 'text',
            disabled,
            value: String(draft.model || ''),
            placeholder: '例如 deepseek-flash',
            onChange: (e) => { update('model', e.target.value) },
          }),
        ),
        h('p', { className: 'mcmp-config-hint' }, '提供商和模型要同时填写;留空则跟随当前对话的模型选择。'),
        h('div', { className: 'mcmp-config-actions' },
          h('button', {
            className: 'mcmp-config-btn mcmp-config-btn-primary',
            disabled: disabled || !dirty,
            onClick: save,
          }, saving ? '保存中…' : '保存'),
          h('button', {
            className: 'mcmp-config-btn',
            disabled: disabled || !dirty,
            onClick: reset,
          }, '撤销修改'),
        ),
        message ? h('p', { className: messageError ? 'mcmp-error' : 'mcmp-config-ok' }, message) : null,
        !canSave ? h('p', { className: 'mcmp-config-hint' }, '当前环境不能保存插件配置。') : null,
        running ? h('p', { className: 'mcmp-error' }, '流水线运行中,保存会失败;请先中止或等它跑完。') : null,
      )
    }

    function Panel() {
      const [snap, setSnap] = react.useState(null)
      const [minimized, setMinimized] = react.useState(false)
      const [dismissedRun, setDismissedRun] = react.useState(null)
      const [resetError, setResetError] = react.useState('')
      const [pos, setPos] = react.useState(null)
      const [drag, setDrag] = react.useState(null)

      react.useEffect(() => {
        let unmounted = false
        const tick = async () => {
          try {
            const res = await fetch('/mcmp-api/state', { cache: 'no-store' })
            if (!res.ok) return
            const next = await res.json()
            if (!unmounted && next) setSnap(next)
          } catch (err) { /* 面板未连接时忽略 */ }
        }
        tick()
        const timer = setInterval(tick, 1200)
        return () => { unmounted = true; clearInterval(timer) }
      }, [])

      // 新一轮运行时清掉上一轮的重置错误
      react.useEffect(() => { setResetError('') }, [snap && snap.runId])

      if (!snap || snap.status === 'idle' || dismissedRun === snap.runId) return null
      const status = snap.status
      const pct = Number.isFinite(snap.pct) ? snap.pct : 0

      // 拖拽只绑定在标题文字上,避免指针捕获吞掉同栏按钮的点击
      const onTitleDown = (e) => {
        if (e.button !== 0) return
        const head = e.currentTarget.parentElement
        const box = head && head.parentElement
        if (!box) return
        const rect = box.getBoundingClientRect()
        box.setPointerCapture(e.pointerId)
        setPos({ x: rect.left, y: rect.top })
        setDrag({ dx: e.clientX - rect.left, dy: e.clientY - rect.top })
      }
      const onMove = (e) => {
        if (!drag) return
        setPos({ x: e.clientX - drag.dx, y: e.clientY - drag.dy })
      }
      const onUp = (e) => {
        setDrag(null)
        try { e.currentTarget.releasePointerCapture(e.pointerId) } catch (err) { /* ignore */ }
      }

      const elapsed = snap.startedAt ? Math.max(0, (snap.endedAt || Date.now()) - snap.startedAt) : 0
      const mm = Math.floor(elapsed / 60000)
      const ss = Math.floor((elapsed % 60000) / 1000)
      const elapsedText = mm > 0 ? mm + '分' + (ss < 10 ? '0' : '') + ss + '秒' : ss + '秒'

      const stageRows = (snap.stages || []).map((stage) => {
        const done = Math.max(0, Math.min(stage.subTotal, stage.done || 0))
        const dots = '●'.repeat(done) + '○'.repeat(stage.subTotal - done)
        return h('div', { key: stage.key, className: 'mcmp-step' + (stage.active ? ' active' : '') },
          h('span', { className: 'mname' }, stage.key + ' ' + stage.name),
          h('span', { className: 'mcmp-dots' + (done > 0 ? ' mcmp-done-dot' : '') }, dots),
          h('span', { className: 'mcmp-label' }, done + '/' + stage.subTotal),
        )
      })

      const curLine = snap.cur
        ? snap.cur.stageKey + ' ' + snap.cur.stageName + ' · 子阶段 ' + (snap.cur.subIdx + 1) + '/' + snap.cur.subTotal + ' 「' + snap.cur.subName + '」'
        : status === 'completed' ? '🎉 全部子阶段已完成'
        : status === 'cancelled' ? '已中止,已产出的成果保留'
        : status === 'error' ? '已停止,原因见下方错误'
        : '等待中…'
      const logLines = (snap.logs || []).map((line) => line.t + ' ' + line.m).join('\n')
      const fileRows = (snap.files || []).map((file, index) => h('div', { key: 'f' + index, className: 'mcmp-file' },
        (file.type === 'dir' ? '📁 ' : '📄 ') + file.name))

      const children = []
      children.push(h('div', { key: 'head', className: 'mcmp-head' },
        h('span', { className: 'mcmp-title', title: '按住拖动面板', onPointerDown: onTitleDown }, '数学建模论文撰写系统'),
        h('span', { className: 'mcmp-chip mcmp-chip-' + (STATUS_CLASS[status] || '') }, STATUS_TEXT[status] || status),
        h('button', { key: 'min', className: 'mcmp-btn', title: minimized ? '展开面板' : '最小化面板', onClick: () => setMinimized(!minimized) }, minimized ? '□' : '—'),
        h('button', { key: 'close', className: 'mcmp-btn', title: '关闭面板', onClick: () => setDismissedRun(snap.runId) }, '×'),
      ))
      if (!minimized) {
        const body = []
        body.push(h('div', { key: 'pct', className: 'mcmp-row' },
          h('span', { className: 'mcmp-label' }, '总体进度'),
          h('span', { className: 'mcmp-pct' }, pct + '%'),
        ))
        body.push(h('div', { key: 'bar', className: 'mcmp-bar' },
          h('div', { className: 'mcmp-fill', style: { width: pct + '%' } }),
        ))
        body.push(h('div', { key: 'meta', className: 'mcmp-label' }, '已完成 ' + snap.done + '/' + snap.total + ' 个子阶段 · ' + elapsedText))
        body.push(h('div', { key: 'cur', className: 'mcmp-cur' }, curLine))
        const sup = snap.supervisor
        if (sup) {
          if (sup.module) {
            body.push(h('div', { key: 'super', className: 'mcmp-row' },
              h('span', { className: 'mcmp-label' }, '中控台'),
              h('span', { className: 'mcmp-super' }, sup.module),
            ))
          }
          const q = sup.issues || {}
          body.push(h('div', { key: 'rb', className: 'mcmp-row' },
            h('span', { className: 'mcmp-label' }, '回滚共 ' + (sup.rollbackCount || 0) + ' 次'),
            h('span', { className: 'mcmp-label' }, '上限 ' + (sup.rollbackLimit || 10) + '/阶段'),
          ))
          body.push(h('div', { key: 'iss', className: 'mcmp-row' },
            h('span', { className: 'mcmp-label' }, '问题'),
            h('span', { className: 'mcmp-label' }, 'P0 ' + (q.P0 || 0) + ' · P1 ' + (q.P1 || 0) + ' · P2 ' + (q.P2 || 0) + ' · P3 ' + (q.P3 || 0)),
          ))
          if (sup.forcedFinal) {
            body.push(h('div', { key: 'lock', className: 'mcmp-lock' }, '🔒 有阶段回滚已达上限,已强制锁定(请人工介入)'))
          }
        }
        if (snap.agentLabel && status === 'running') {
          body.push(h('div', { key: 'agent', className: 'mcmp-label' }, '子任务: ' + snap.agentLabel))
        }
        body.push(h('div', { key: 'steps', className: 'mcmp-steps' }, stageRows))
        if (logLines) body.push(h('div', { key: 'logs', className: 'mcmp-logs' }, logLines))
        if (fileRows.length > 0) body.push(h('div', { key: 'files', className: 'mcmp-files' }, fileRows))
        if (snap.error) body.push(h('div', { key: 'err', className: 'mcmp-error' }, snap.error))
        if (resetError) body.push(h('div', { key: 'reseterr', className: 'mcmp-error' }, resetError))
        const actions = []
        if (status === 'running') {
          actions.push(h('button', { key: 'abort', className: 'mcmp-btn mcmp-abort', onClick: () => { fetch('/mcmp-api/abort', { method: 'POST' }).catch(() => {}) } }, '中止'))
        } else {
          actions.push(h('button', { key: 'reset', className: 'mcmp-btn', title: '清空状态与工作区进度,下次 /loopbegin 从头开始', onClick: () => { fetch('/mcmp-api/reset', { method: 'POST' }).then((res) => res.json()).then((body) => { if (body && body.ok) setDismissedRun(snap.runId); else setResetError((body && body.reason) || '重置失败') }).catch(() => setResetError('重置请求失败')) } }, '重置(全新开始)'))
        }
        actions.push(h('button', { key: 'hide', className: 'mcmp-btn', onClick: () => setDismissedRun(snap.runId) }, '关闭'))
        body.push(h('div', { key: 'actions', className: 'mcmp-actions' }, actions))
        children.push(h('div', { key: 'body', className: 'mcmp-body' }, body))
      }

      return h('div', {
        className: 'mcmp-panel',
        style: pos ? { left: pos.x, top: pos.y, right: 'auto', bottom: 'auto' } : undefined,
        onPointerMove: onMove,
        onPointerUp: onUp,
        onPointerCancel: onUp,
      }, children)
    }

    function apply(ctx) {
      const effect = typeof ctx.effect === 'function' ? ctx.effect.bind(ctx) : (fn) => { fn() }
      effect(() => {
        if (typeof document === 'undefined') return undefined
        const tag = document.createElement('style')
        tag.dataset.plugin = 'dsh-mcmp'
        tag.dataset.pluginCss = 'dsh-mcmp/panel.css'
        tag.textContent = CSS
        document.head.appendChild(tag)
        return () => tag.remove()
      })
      effect(() => ctx.slots.inject('plugins.bundle.config', () => ctx.slots.register(
        { name: 'plugins.bundle.config', key: 'dsh-mcmp' },
        (props) => h(ConfigCard, props),
      )))
      effect(() => ctx.slots.inject('shell.overlay', () => ctx.slots.register(
        { name: 'shell.overlay', id: 'mcmp-pipeline-panel', order: 50, label: '数学建模论文流水线进度面板' },
        () => h(Panel),
      )))
    }

    exports.apply = apply
    exports.inject = ['slots']
    return module.exports
  },
})
