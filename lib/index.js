/**
 * dsh-mcmp · 数学建模竞赛自动化论文撰写系统 —— 程序入口(Host)
 *
 * 职责:
 *  - 注册 /loopbegin、/loopabort、/loopreset、/loopstatus 四个斜杠命令;
 *  - 解析启动参数(--from / --fresh / --model / --provider / --rollback-limit),
 *    读取赛题、选择子任务模型、拦截只读会话,然后交给主循环(lib/pipeline.js);
 *  - 注册 /mcmp-api 路由,给显示界面(lib/client.js)提供状态、中止、重置接口;
 *  - 用一小段系统提示兜底:命令没生效时提醒模型不要自己跑流水线。
 *
 * 论文写作主循环见 lib/pipeline.js;浮窗见 lib/client.js。
 */
import { createPipeline, PER_ROUND, DEFAULT_ROLLBACK_LIMIT } from './pipeline.js'

export const name = 'mcmp'
// 命令与子智能体服务是硬依赖;fs / webServer / systemPrompt 按可用情况接线
export const inject = ['commands', 'subagents']

export function apply(ctx) {
  const fs = ctx.get('fs')
  const commands = ctx.get('commands')
  const subagents = ctx.get('subagents')
  const systemPrompt = ctx.get('systemPrompt')
  const webServer = ctx.get('webServer')
  const workingDirectory = ctx.get('workingDirectory')
  const sandboxPolicy = ctx.get('sandboxPolicy')
  // 仅测试/特殊部署用:覆盖执行失败重试的退避间隔
  let retryBackoffMs
  try { retryBackoffMs = ctx.get('mcmpRetryBackoffMs') } catch (err) { /* 使用默认值 */ }

  const pipeline = createPipeline({ fs, subagents, sandboxPolicy, retryBackoffMs })

  function sessionCwd(session) {
    try {
      const dir = workingDirectory && typeof workingDirectory.get === 'function' ? workingDirectory.get(session) : undefined
      if (typeof dir === 'string' && dir) return dir
    } catch (err) { /* 回退到会话创建目录 */ }
    const fallback = session && session.header ? session.header.cwd : undefined
    return typeof fallback === 'string' && fallback ? fallback : undefined
  }

  // 子任务模型:优先读父对话当前选择(右下角模型选择器),读不到就不传 agentOptions,
  // 由子智能体继承父会话路由;--model 可显式覆盖。
  function resolveForcedModel() {
    try {
      const adm = ctx.get('agentDefaultModel')
      const sel = adm && typeof adm.currentSelection === 'function' ? adm.currentSelection() : null
      if (sel && typeof sel.provider === 'string' && sel.provider && typeof sel.model === 'string' && sel.model) {
        const options = { provider: sel.provider, model: sel.model }
        if (typeof sel.reasoningEffort === 'string' && sel.reasoningEffort) options.reasoningEffort = sel.reasoningEffort
        return options
      }
    } catch (err) { /* 读不到就不强制 */ }
    return undefined
  }

  // 从当前会话可见历史里提取赛题:只取 user/message 的文本,过滤斜杠命令行。
  // deriveMessages() 是 DSH 当前的模型历史投影,不依赖已废弃的 snapshotEvents()。
  // 赛题取最后一条足够长的用户消息,避免把前面的闲聊当成赛题。
  function extractProblem(session) {
    let messages = []
    try { messages = session && typeof session.deriveMessages === 'function' ? session.deriveMessages() : [] } catch (err) { /* 按无历史处理 */ }
    if (!Array.isArray(messages) || messages.length === 0) return ''
    const texts = []
    for (const message of messages) {
      if (!message || message.role !== 'user' || !Array.isArray(message.content)) continue
      let text = ''
      for (const block of message.content) {
        if (block && block.type === 'text' && typeof block.text === 'string') text += block.text
      }
      if (text.trim()) texts.push(text.trim())
    }
    const stripCommands = (text) => text
      .split(/\r?\n/)
      .filter((line) => !/^\s*\/[a-z][a-z0-9_-]*\b/i.test(line))
      .join('\n')
      .trim()
    for (let i = texts.length - 1; i >= 0; i--) {
      const text = stripCommands(texts[i])
      if (text.length >= 40) return text
    }
    return stripCommands(texts.join('\n'))
  }

  async function startPipeline(agent, rawInput) {
    try {
      if (pipeline.isRunning()) {
        return { kind: 'error', text: '已有流水线正在运行(当前进度 ' + pipeline.progressPercent() + '%)。可点浮窗「中止」或运行 /loopabort 后再启动。' }
      }
      if (!subagents) return { kind: 'error', text: '子智能体服务不可用,无法启动流水线。' }
      if (!pipeline.hasProvider()) return { kind: 'error', text: '没有可用的子智能体提供方(需要启用 spawn 或 fork 后端),无法启动流水线。' }
      const session = agent && agent.session
      const cwd = sessionCwd(session)
      if (!cwd) return { kind: 'error', text: '无法确定当前会话的工作区目录,无法启动流水线。' }
      let resolvedSandboxPolicy
      if (sandboxPolicy && typeof sandboxPolicy.resolve === 'function') {
        try {
          resolvedSandboxPolicy = sandboxPolicy.resolve({ session })
          if (resolvedSandboxPolicy.mode === 'read-only') {
            return { kind: 'error', text: '当前会话是只读模式,流水线需要写入工作区。请先在输入框或权限设置里切到 workspace-write / danger-full-access。' }
          }
        } catch (err) { /* 策略解析失败时交给后续写入报错 */ }
      }

      const raw = rawInput || ''
      const fresh = /(?:^|\s)--fresh\b/i.test(raw)

      // 同一阶段回滚上限(架构 3.7):默认 10,可用 --rollback-limit=N 配置(1~99)
      let rollbackLimit = DEFAULT_ROLLBACK_LIMIT
      const limitMatch = /(?:^|\s)--rollback-limit\s*[=:]?\s*(\S+)/i.exec(raw)
      if (!limitMatch && /(?:^|\s)--rollback-limit\b/i.test(raw)) {
        return { kind: 'error', text: '--rollback-limit 需为 1~99 的整数(同一阶段回滚上限,默认 ' + DEFAULT_ROLLBACK_LIMIT + ')。' }
      }
      if (limitMatch) {
        const value = Number(limitMatch[1])
        if (!Number.isSafeInteger(value) || value < 1 || value > 99) {
          return { kind: 'error', text: '--rollback-limit 需为 1~99 的整数(同一阶段回滚上限,默认 ' + DEFAULT_ROLLBACK_LIMIT + ')。' }
        }
        rollbackLimit = value
      }

      // 子任务模型:--model 提供商/模型 或 --provider + --model 显式覆盖
      let explicitAgentOptions
      const providerMatch = /(?:^|\s)--provider\s*[=:]?\s*([A-Za-z0-9_][A-Za-z0-9._\-]*)/i.exec(raw)
      const modelMatch = /(?:^|\s)--model\s*[=:]?\s*([A-Za-z0-9_][A-Za-z0-9._\-]*(?:\/[A-Za-z0-9._\-]+)*)/i.exec(raw)
      if (!modelMatch && /(?:^|\s)--model\b/i.test(raw)) {
        return { kind: 'error', text: '--model 需要写成 提供商/模型,例如 --model glm-vision/glm-4.7-Flash;也可用 --provider 提供商 --model 模型。' }
      }
      if (!providerMatch && /(?:^|\s)--provider\b/i.test(raw)) {
        return { kind: 'error', text: '--provider 必须配合 --model 使用,例如 --provider glm-vision --model glm-4.7-Flash。' }
      }
      if (modelMatch) {
        const rawModel = modelMatch[1]
        if (providerMatch) {
          // 显式 --provider 优先,模型名里可以继续带斜杠
          explicitAgentOptions = { provider: providerMatch[1], model: rawModel }
        } else {
          const slash = rawModel.indexOf('/')
          if (slash > 0 && slash < rawModel.length - 1) {
            explicitAgentOptions = { provider: rawModel.slice(0, slash), model: rawModel.slice(slash + 1) }
          } else {
            return { kind: 'error', text: '--model 需要写成 提供商/模型,例如 --model glm-vision/glm-4.7-Flash;也可用 --provider 提供商 --model 模型。' }
          }
        }
      } else if (providerMatch) {
        return { kind: 'error', text: '--provider 必须配合 --model 使用,例如 --provider glm-vision --model glm-4.7-Flash。' }
      }
      const agentOptions = explicitAgentOptions || resolveForcedModel()

      // --from 路径允许含空格,遇到下一个 -- 标志或行尾结束
      const fromMatch = /(?:^|\s)--from(?:=)?\s*([^\r\n]+?)(?=\s+--|\r?$)/i.exec(raw)
      if (!fromMatch && /(?:^|\s)--from\b/i.test(raw)) {
        return { kind: 'error', text: '--from 需要指定赛题文件路径。' }
      }
      let problem
      if (fromMatch) {
        const given = fromMatch[1].trim().replace(/^["']|["']$/g, '')
        if (!given || given.startsWith('--')) return { kind: 'error', text: '--from 需要指定赛题文件路径。' }
        const absolute = /^[A-Za-z]:[\\/]/.test(given) || given.indexOf('/') === 0 || given.indexOf('\\') === 0
          ? given
          : cwd.replace(/[\\/]+$/, '') + '/' + given
        problem = { kind: 'file', path: absolute }
      } else {
        const text = extractProblem(session)
        if (text.length < 40) {
          return { kind: 'error', text: '未能从对话中提取到赛题。请先把完整赛题粘贴到对话框并发送,再发送 /loopbegin;或用 /loopbegin --from 题目.txt 指定赛题文件。' }
        }
        problem = { kind: 'text', text: text.length > 6000 ? text.slice(0, 6000) + '\n…(原文过长,已截断)' : text }
      }

      const base = cwd.replace(/[\\/]+$/, '')
      const wsDir = base + '/数学建模流水线'

      // 断点续跑:读工作区里的进度文件,跳过已完成的子阶段
      const resumeCount = fresh ? 0 : await pipeline.readProgress(wsDir)
      if (resumeCount >= PER_ROUND) {
        return { kind: 'error', text: '本工作区已完成全部 ' + PER_ROUND + ' 个子阶段。\n- 如需从头重跑,请用 /loopbegin --fresh(或先 /loopreset)。' }
      }

      const args = { rollbackLimit, wsDir, problem, agentOptions }
      await pipeline.start({ session, agent, args, resumeCount, explicitModel: !!explicitAgentOptions, sandboxPolicy: resolvedSandboxPolicy })
      return {
        kind: 'success',
        text: '数学建模论文流水线已启动。\n输出目录: ' + wsDir
          + (resumeCount > 0
            ? '\n断点续跑:跳过已完成的 ' + resumeCount + ' 个子阶段,从第 ' + (resumeCount + 1) + ' 个继续。'
            : '\n全新运行:五阶段共 ' + PER_ROUND + ' 个子阶段,问题按 P0-P3 回滚重跑,结束会尝试兜底生成 Final_Paper.md。')
          + '\n进度: 右下角浮窗或 /loopstatus;中止 /loopabort;重置 /loopreset。',
      }
    } catch (err) {
      return { kind: 'error', text: '启动失败: ' + String((err && err.message) || err) }
    }
  }

  function statusText() {
    const snap = pipeline.snapshot()
    if (snap.status === 'idle') {
      return { kind: 'success', text: '流水线空闲。粘贴赛题后发送 /loopbegin(可带 --from 文件或 --rollback-limit=N)即可启动。' }
    }
    const label = { running: '运行中', completed: '已完成', error: '出错', cancelled: '已中止' }[snap.status] || snap.status
    let text = '状态: ' + label
    if (snap.cur) {
      text += '\n当前: ' + snap.cur.stageKey + ' ' + snap.cur.stageName + ' · 子阶段 ' + (snap.cur.subIdx + 1) + '/' + snap.cur.subTotal + ' ' + snap.cur.subName
    }
    text += '\n进度: ' + snap.done + '/' + snap.total + '(' + snap.pct + '%)'
    const sup = snap.supervisor
    if (sup) {
      if (sup.module) text += '\n中控台: ' + sup.module
      text += '\n回滚: 共 ' + (sup.rollbackCount || 0) + ' 次(每阶段上限 ' + (sup.rollbackLimit || DEFAULT_ROLLBACK_LIMIT) + ')' + (sup.forcedFinal ? '(有阶段已强制锁定,请人工介入)' : '')
      const q = sup.issues || {}
      text += '\n问题: P0 ' + (q.P0 || 0) + ' · P1 ' + (q.P1 || 0) + ' · P2 ' + (q.P2 || 0) + ' · P3 ' + (q.P3 || 0)
    }
    if (snap.agentLabel) text += '\n子任务: ' + snap.agentLabel
    if (snap.error) text += '\n错误: ' + snap.error
    text += '\n输出目录: ' + (snap.wsDir || '-')
    return { kind: 'success', text }
  }

  // ---------- 斜杠命令(用 ctx.effect 注册,插件重载时自动注销) ----------
  const definitions = [
    {
      name: 'loopbegin',
      description: '启动数学建模竞赛论文流水线(中控台 + 五阶段 22 个子阶段,成果落盘并兜底生成 Final_Paper.md)',
      input: { hint: '可选 --from 题目文件 | --fresh | --model 提供商/模型 | --rollback-limit=1..99' },
      handler: (invocation) => startPipeline(invocation.agent, invocation.rawInput),
    },
    {
      name: 'loopabort',
      description: '中止运行中的数学建模论文流水线',
      handler: () => {
        const result = pipeline.abort('用户通过 /loopabort 中止')
        if (!result.ok) return { kind: 'error', text: '当前没有运行中的流水线。' }
        return { kind: 'success', text: '已发送中止请求,当前子任务结束后停止,已产出的成果保留。\n续跑:再次 /loopbegin;重来:/loopreset 后 /loopbegin。' }
      },
    },
    {
      name: 'loopreset',
      description: '清空流水线状态与工作区进度(下次 /loopbegin 从头开始)',
      handler: async () => {
        const result = await pipeline.reset()
        if (!result.ok) return { kind: 'error', text: result.reason }
        return { kind: 'success', text: '已清空流水线状态与工作区进度。下次 /loopbegin 从头开始(工作区旧成果保留)。' }
      },
    },
    {
      name: 'loopstatus',
      description: '查看数学建模论文流水线的当前进度',
      handler: statusText,
    },
  ]
  for (const definition of definitions) {
    try {
      if (typeof ctx.effect === 'function') ctx.effect(() => commands.register(definition))
      else commands.register(definition)
    } catch (err) {
      console.warn('dsh-mcmp: ' + definition.name + ' 注册失败: ' + String((err && err.message) || err))
    }
  }

  // ---------- 模型侧兜底提示:命令没生效时不要自己跑流水线 ----------
  if (systemPrompt) {
    try {
      const register = () => systemPrompt.section({
        name: 'mcmp-pipeline',
        order: 130,
        text: '数学建模流水线说明:dsh-mcmp 已注册 /loopbegin、/loopstatus、/loopabort、/loopreset。若用户消息以 /loopbegin 开头却没有被命令执行,说明插件未生效:不要自己执行建模流水线,提示用户检查插件是否启用。',
      })
      if (typeof ctx.effect === 'function') ctx.effect(register)
      else register()
    } catch (err) {
      console.warn('dsh-mcmp: systemPrompt 注册失败: ' + String((err && err.message) || err))
    }
  }

  // ---------- 面板 API:webServer 路由 ----------
  if (webServer && typeof webServer.register === 'function') {
    try {
      const handler = async (req, res) => {
        const json = (code, body) => {
          res.writeHead(code, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' })
          res.end(JSON.stringify(body))
        }
        try {
          const raw = (req.url || '/').split('?')[0] || '/'
          const path = raw === '/mcmp-api' ? '/' : raw.startsWith('/mcmp-api/') ? raw.slice('/mcmp-api'.length) : raw
          if (req.method === 'GET' && (path === '/' || path === '/state')) return json(200, pipeline.snapshot())
          if (req.method === 'POST' && path === '/abort') return json(200, pipeline.abort())
          if (req.method === 'POST' && path === '/reset') return json(200, await pipeline.reset())
          res.writeHead(404)
          res.end('not found')
        } catch (err) {
          try { res.writeHead(500); res.end(String((err && err.message) || err)) } catch (err2) { /* ignore */ }
        }
      }
      const register = () => webServer.register({ kind: 'prefix', path: '/mcmp-api', handler })
      if (typeof ctx.effect === 'function') ctx.effect(register)
      else register()
    } catch (err) {
      console.warn('dsh-mcmp: /mcmp-api 路由注册失败: ' + String((err && err.message) || err))
    }
  }
}
