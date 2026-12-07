/**
 * dsh-mcmp · 数学建模竞赛自动化论文撰写系统 —— 程序入口(Host)
 *
 * 职责:
 *  - 注册 /loopbegin、/loopabort、/loopreset、/loopstatus 四个斜杠命令;
 *  - 注册 mcmp_start 工具,让 agent 在用户上传/粘贴赛题后直接启动流水线;
 *  - 解析启动参数(--from / --fresh / --model / --provider / --rollback-limit),
 *    读取赛题(优先取用户上传的文件)、选择子任务模型、拦截只读会话,
 *    然后交给主循环(lib/pipeline.js);
 *  - 注册 /mcmp-api 路由,给显示界面(lib/client.js)提供状态、中止、重置接口;
 *  - 读写插件页配置(回滚上限、自动启动、子任务模型),保存走 configEditor;
 *  - 用一小段系统提示说明何时启动、何时先询问。
 *
 * 论文写作主循环见 lib/pipeline.js;浮窗见 lib/client.js。
 */
import { createPipeline, PER_ROUND, DEFAULT_ROLLBACK_LIMIT } from './pipeline.js'

const PROVIDER_PATTERN = /^[A-Za-z0-9_][A-Za-z0-9._-]*$/
const MODEL_PATTERN = /^[A-Za-z0-9_][A-Za-z0-9._-]*(?:\/[A-Za-z0-9._-]+)*$/
const MAX_CONFIG_BODY = 64 * 1024
const MIN_PROBLEM_CHARS = 40
const MAX_PROBLEM_CHARS = 6000
const TRUNCATED = '\n…(原文过长,已截断)'

/** 插件页可配置的默认值;非法字段回退到默认。 */
function normalizeSettings(raw) {
  const source = raw && typeof raw === 'object' ? raw : {}
  const limit = Number(source.rollbackLimit)
  const provider = typeof source.provider === 'string' ? source.provider.trim() : ''
  const model = typeof source.model === 'string' ? source.model.trim() : ''
  const pair = PROVIDER_PATTERN.test(provider) && MODEL_PATTERN.test(model)
  return {
    rollbackLimit: Number.isSafeInteger(limit) && limit >= 1 && limit <= 99 ? limit : DEFAULT_ROLLBACK_LIMIT,
    autoStart: source.autoStart !== false,
    provider: pair ? provider : '',
    model: pair ? model : '',
  }
}

function httpError(status, message) {
  const error = new Error(message)
  error.status = status
  return error
}

export const name = 'mcmp'
// 命令与子智能体服务是硬依赖;tools / attachments / fs / webServer / systemPrompt 按可用情况接线
export const inject = ['commands', 'subagents']

export function apply(ctx, config = {}) {
  const settings = normalizeSettings(config)
  const fs = ctx.get('fs')
  const commands = ctx.get('commands')
  const subagents = ctx.get('subagents')
  const systemPrompt = ctx.get('systemPrompt')
  const webServer = ctx.get('webServer')
  const workingDirectory = ctx.get('workingDirectory')
  const sandboxPolicy = ctx.get('sandboxPolicy')
  const tools = ctx.get('tools')
  const attachments = ctx.get('attachments')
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

  function pipelineDirectory(cwd) {
    const separator = cwd.includes('\\') ? '\\' : '/'
    const base = cwd.replace(/[\\/]+$/, '') || separator
    return base + (base.endsWith(separator) ? '' : separator) + '数学建模流水线'
  }

  // 子任务模型:--model > 插件页配置 > 父对话当前选择;都读不到就不传 agentOptions,
  // 由子智能体继承父会话路由。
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

  // 插件页配置的子任务模型;命令/工具的 --model 优先于它。
  function configuredAgentOptions() {
    return settings.provider && settings.model
      ? { provider: settings.provider, model: settings.model }
      : undefined
  }

  // ---- 赛题来源:优先用户上传的文件,其次对话里的长文本 ----
  // DSH 把上传文件作为 file 内容块放进用户消息;这里直接读结构化块,
  // 不解析模型可见的 [File "..."] 文本,避免路径格式变化导致失效。
  function messageText(message) {
    let text = ''
    const content = message && Array.isArray(message.content) ? message.content : []
    for (const block of content) {
      if (block && block.type === 'text' && typeof block.text === 'string') text += block.text
    }
    return text
  }

  function stripCommands(text) {
    return text
      .split(/\r?\n/)
      .filter((line) => !/^\s*\/[a-z][a-z0-9_-]*\b/i.test(line))
      .join('\n')
      .trim()
  }

  function userMessages(session) {
    let messages = []
    try { messages = session && typeof session.deriveMessages === 'function' ? session.deriveMessages() : [] } catch (err) { /* 按无历史处理 */ }
    if (!Array.isArray(messages)) return []
    return messages.filter((message) => message && message.role === 'user' && (!message.source || message.source.kind === 'user'))
  }

  // 把文件块解析成只读路径;解析不了就明确报错,不悄悄丢掉用户上传的赛题。
  function problemFromFiles(blocks) {
    const files = (Array.isArray(blocks) ? blocks : []).filter((block) => block && block.type === 'file' && block.attachment)
    if (files.length === 0) return undefined
    const paths = []
    for (const block of files) {
      let hostPath
      try { hostPath = attachments && typeof attachments.fileHostPath === 'function' ? attachments.fileHostPath(block.attachment) : undefined } catch (err) { /* 统一在下面报错 */ }
      if (!hostPath) return { kind: 'error', text: '无法定位上传文件的只读路径,请改用 /loopbegin --from 题目文件。' }
      // 把宿主路径映射到子智能体所在的执行环境;本机部署下就是原路径。
      let path = hostPath
      try {
        const mapped = fs && typeof fs.processPathFromHostPath === 'function' ? fs.processPathFromHostPath(hostPath) : undefined
        if (mapped) path = mapped
      } catch (err) { /* 映射失败时退回宿主路径 */ }
      paths.push(path)
    }
    return paths.length === 1 ? { kind: 'file', path: paths[0] } : { kind: 'files', paths }
  }

  function textProblem(text) {
    const trimmed = stripCommands(text)
    if (trimmed.length < MIN_PROBLEM_CHARS) return undefined
    return { kind: 'text', text: trimmed.length > MAX_PROBLEM_CHARS ? trimmed.slice(0, MAX_PROBLEM_CHARS) + TRUNCATED : trimmed }
  }

  function problemFromMessage(message) {
    const fromFiles = problemFromFiles(message && message.content)
    if (fromFiles) return fromFiles
    return textProblem(messageText(message))
  }

  // 命令附件优先;否则从最近一条用户消息往前找文件或足够长的文本。
  // 向前找而不是只取最后一条,是为了容忍用户在赛题后补一句“开始吧”。
  function findProblem(session, blocks) {
    const fromAttachments = problemFromFiles(blocks)
    if (fromAttachments) return fromAttachments
    const messages = userMessages(session)
    for (let i = messages.length - 1; i >= 0; i--) {
      const problem = problemFromMessage(messages[i])
      if (problem) return problem
    }
    const joined = stripCommands(messages.map(messageText).join('\n'))
    if (joined.length < MIN_PROBLEM_CHARS) return { kind: 'error', text: '未能从对话中提取到赛题。请先上传赛题文件或在对话框粘贴完整赛题,再让 agent 启动;也可用 /loopbegin --from 题目.txt 指定文件。' }
    return { kind: 'text', text: joined.length > MAX_PROBLEM_CHARS ? joined.slice(0, MAX_PROBLEM_CHARS) + TRUNCATED : joined }
  }

  function resolveGivenPath(cwd, given) {
    return /^[A-Za-z]:[\\/]/.test(given) || given.indexOf('/') === 0 || given.indexOf('\\') === 0
      ? given
      : cwd.replace(/[\\/]+$/, '') + '/' + given
  }

  // options.attachments:命令提交时随行上传的文件块
  // options.problem:工具显式传入的赛题(文件名或原文)
  async function startPipeline(agent, rawInput, options = {}) {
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

      // 同一阶段回滚上限:插件页配置是默认值,命令/工具参数优先
      let rollbackLimit = settings.rollbackLimit
      const limitMatch = /(?:^|\s)--rollback-limit\s*[=:]?\s*(\S+)/i.exec(raw)
      if (!limitMatch && /(?:^|\s)--rollback-limit\b/i.test(raw)) {
        return { kind: 'error', text: '--rollback-limit 需为 1~99 的整数(同一阶段回滚上限,默认 ' + settings.rollbackLimit + ')。' }
      }
      if (limitMatch) {
        const value = Number(limitMatch[1])
        if (!Number.isSafeInteger(value) || value < 1 || value > 99) {
          return { kind: 'error', text: '--rollback-limit 需为 1~99 的整数(同一阶段回滚上限,默认 ' + settings.rollbackLimit + ')。' }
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
      const configModel = configuredAgentOptions()
      const agentOptions = explicitAgentOptions || configModel || resolveForcedModel()

      // --from 路径允许含空格,遇到下一个 -- 标志或行尾结束
      const fromMatch = /(?:^|\s)--from(?:=)?\s*([^\r\n]+?)(?=\s+--|\r?$)/i.exec(raw)
      if (!fromMatch && /(?:^|\s)--from\b/i.test(raw)) {
        return { kind: 'error', text: '--from 需要指定赛题文件路径。' }
      }
      let problem
      if (options.problem) {
        problem = options.problem
      } else if (fromMatch) {
        const given = fromMatch[1].trim().replace(/^["']|["']$/g, '')
        if (!given || given.startsWith('--')) return { kind: 'error', text: '--from 需要指定赛题文件路径。' }
        problem = { kind: 'file', path: resolveGivenPath(cwd, given) }
      } else {
        problem = findProblem(session, options.attachments)
        if (problem.kind === 'error') return problem
      }

      const wsDir = pipelineDirectory(cwd)

      // 断点续跑:读工作区里的进度文件,跳过已完成的子阶段
      const resumeCount = fresh ? 0 : await pipeline.readProgress(wsDir)
      if (resumeCount >= PER_ROUND) {
        return { kind: 'error', text: '本工作区已完成全部 ' + PER_ROUND + ' 个子阶段。\n- 如需从头重跑,请用 /loopbegin --fresh(或先 /loopreset)。' }
      }

      const args = { rollbackLimit, wsDir, problem, agentOptions }
      await pipeline.start({ session, agent, args, resumeCount, explicitModel: !!explicitAgentOptions, configuredModel: !!configModel, sandboxPolicy: resolvedSandboxPolicy })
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
      return { kind: 'success', text: '流水线空闲。上传赛题后直接说“帮我做”,或粘贴赛题后发送 /loopbegin(可带 --from 文件或 --rollback-limit=N)即可启动。' }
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
      input: { hint: '可选 直接附带赛题文件 | --from 题目文件 | --fresh | --model 提供商/模型 | --rollback-limit=1..99', attachments: true },
      handler: (invocation) => startPipeline(invocation.agent, invocation.rawInput, { attachments: invocation.attachments }),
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
      handler: async (invocation) => {
        const session = invocation && invocation.agent && invocation.agent.session
        const cwd = sessionCwd(session)
        if (!cwd) return { kind: 'error', text: '无法确定当前会话的工作区目录,未重置流水线。' }
        let policy
        if (sandboxPolicy && typeof sandboxPolicy.resolve === 'function') {
          try {
            policy = sandboxPolicy.resolve({ session })
            if (policy && policy.mode === 'read-only') {
              return { kind: 'error', text: '当前会话是只读模式,无法清除工作区进度。' }
            }
          } catch (err) { /* 后续由文件服务检查写入权限 */ }
        }
        const wsDir = pipelineDirectory(cwd)
        const result = await pipeline.reset({ wsDir, sandboxPolicy: policy })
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

  // ---------- 模型侧工具:用户上传/粘贴赛题后由 agent 直接启动 ----------
  let hasTool = !!(tools && typeof tools.register === 'function')
  if (hasTool) {
    try {
      const definition = {
        name: 'mcmp_start',
        description: '启动数学建模竞赛论文流水线(中控台 + 五阶段 22 个子阶段,成果写入工作区并生成 Final_Paper.md)。'
          + (settings.autoStart
            ? '用户上传或粘贴赛题并明确要求完成、建模或写论文时调用;只上传赛题、没有明确要求时先询问用户。'
            : '调用前先询问用户是否启动;用户确认后再调用。')
          + '不传参数时自动读取最近用户消息中的赛题文件或长文本。启动后立即返回,进度显示在右下角浮窗。',
        parameters: {
          type: 'object',
          additionalProperties: false,
          properties: {
            path: { type: 'string', description: '赛题文件路径(绝对路径,或相对当前工作区)。省略时自动取最近用户消息中的上传文件。' },
            problem: { type: 'string', description: '赛题原文。path 存在时忽略;省略且无上传文件时自动取最近用户消息中的长文本。' },
            fresh: { type: 'boolean', description: '忽略工作区已有进度,从头开始。' },
            rollback_limit: { type: 'integer', description: '同一阶段最大回滚次数(1~99);省略时用插件页配置(初始 10)。' },
            model: { type: 'string', description: '子任务模型,格式 提供商/模型;省略时用插件页配置,没有配置则跟随当前对话。' },
          },
        },
        output: {
          schema: {
            type: 'object',
            additionalProperties: false,
            required: ['text'],
            properties: { text: { type: 'string' } },
          },
          render: (_args, value) => [{ type: 'text', text: value.text }],
        },
        async execute(rawArgs, exec) {
          const args = rawArgs && typeof rawArgs === 'object' ? rawArgs : {}
          const agent = exec && exec.agent
          if (!agent) throw new Error('mcmp_start 需要在一个会话中运行。')
          const cwd = sessionCwd(agent.session)
          if (!cwd) throw new Error('无法确定当前会话的工作区目录。')
          let problem
          if (typeof args.path === 'string' && args.path.trim()) {
            problem = { kind: 'file', path: resolveGivenPath(cwd, args.path.trim()) }
          } else if (typeof args.problem === 'string' && args.problem.trim()) {
            const text = args.problem.trim()
            problem = { kind: 'text', text: text.length > MAX_PROBLEM_CHARS ? text.slice(0, MAX_PROBLEM_CHARS) + TRUNCATED : text }
          }
          const parts = []
          if (args.fresh === true) parts.push('--fresh')
          if (args.rollback_limit !== undefined) parts.push('--rollback-limit=' + args.rollback_limit)
          if (typeof args.model === 'string' && args.model.trim()) parts.push('--model', args.model.trim())
          const result = await startPipeline(agent, parts.join(' '), { problem })
          if (result.kind === 'error') throw new Error(result.text)
          return { text: result.text }
        },
      }
      const register = () => tools.register(definition)
      if (typeof ctx.effect === 'function') ctx.effect(register)
      else register()
    } catch (err) {
      hasTool = false
      console.warn('dsh-mcmp: mcmp_start 注册失败: ' + String((err && err.message) || err))
    }
  }

  // ---------- 模型侧提示:何时自动启动,何时先询问 ----------
  if (systemPrompt) {
    try {
      const lines = ['数学建模竞赛(dsh-mcmp):']
      if (settings.autoStart) {
        lines.push('- 用户上传赛题文件或粘贴完整赛题,并明确要求完成、建模或写论文时,'
          + (hasTool ? '直接调用 mcmp_start 工具启动流水线;不要自己解题、写论文或先复述题目。' : '提示用户发送 /loopbegin 启动流水线。'))
        lines.push('- 用户只上传了赛题、没有明确要求开始时,先用一句话询问是否启动 dsh-mcmp 流水线;同意后再启动。')
      } else {
        lines.push('- 用户上传或粘贴赛题后,先用一句话询问是否启动 dsh-mcmp 流水线;用户确认后再'
          + (hasTool ? '调用 mcmp_start,不要自己解题或写论文。' : '提示用户发送 /loopbegin。'))
      }
      lines.push(hasTool
        ? '- mcmp_start 不传参数时会自动取最近用户消息中的赛题文件或长文本;上传文件在消息里显示为 [File "..."] 的只读路径。'
        : '- /loopbegin 不带参数时会自动取最近用户消息中的赛题;上传文件可直接附在命令输入框,也可用 --from 路径。')
      lines.push('- 启动后立即返回,进度在右下角浮窗;中止 /loopabort,重置 /loopreset。')
      lines.push('- 若 /loopbegin 没有被命令执行,说明插件未生效:不要自己执行建模流水线,提示用户检查插件。')
      const text = lines.join('\n')
      const register = () => systemPrompt.section({
        name: 'mcmp-pipeline',
        order: 130,
        text,
      })
      if (typeof ctx.effect === 'function') ctx.effect(register)
      else register()
    } catch (err) {
      console.warn('dsh-mcmp: systemPrompt 注册失败: ' + String((err && err.message) || err))
    }
  }

  // ---------- 插件页配置:GET/POST /mcmp-api/config ----------
  function configState() {
    const editor = ctx.get('configEditor')
    return {
      config: { ...settings },
      canSave: !!(ctx.fiber && ctx.fiber.entry && editor && typeof editor.edit === 'function'),
      running: pipeline.isRunning(),
    }
  }

  function validateConfig(body) {
    const rollbackLimit = Number(body.rollbackLimit)
    if (!Number.isSafeInteger(rollbackLimit) || rollbackLimit < 1 || rollbackLimit > 99) {
      throw httpError(400, '回滚上限需为 1~99 的整数。')
    }
    if (typeof body.autoStart !== 'boolean') throw httpError(400, '自动启动需为布尔值。')
    const provider = typeof body.provider === 'string' ? body.provider.trim() : ''
    const model = typeof body.model === 'string' ? body.model.trim() : ''
    if (!!provider !== !!model) throw httpError(400, '子任务提供商和模型需同时填写或同时留空。')
    if (provider && !PROVIDER_PATTERN.test(provider)) throw httpError(400, '子任务提供商格式不正确。')
    if (model && !MODEL_PATTERN.test(model)) throw httpError(400, '子任务模型格式不正确。')
    return { rollbackLimit, autoStart: body.autoStart, provider, model }
  }

  async function readJsonBody(req) {
    const chunks = []
    let size = 0
    for await (const chunk of req) {
      const buffer = Buffer.from(chunk)
      size += buffer.length
      if (size > MAX_CONFIG_BODY) throw httpError(413, '请求体过大。')
      chunks.push(buffer)
    }
    const text = Buffer.concat(chunks).toString('utf8').trim()
    if (!text) throw httpError(400, '请求体不能为空。')
    let parsed
    try { parsed = JSON.parse(text) } catch (err) { throw httpError(400, '请求体不是有效 JSON。') }
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) throw httpError(400, '请求体必须是 JSON 对象。')
    return parsed
  }

  async function saveConfig(req) {
    if (pipeline.isRunning()) throw httpError(409, '流水线运行中,请先中止再改配置。')
    const next = validateConfig(await readJsonBody(req))
    const entry = ctx.fiber && ctx.fiber.entry
    const editor = ctx.get('configEditor')
    if (!entry || !editor || typeof editor.edit !== 'function') throw httpError(503, '当前环境不能保存插件配置。')
    await editor.edit(entry, current => ({ ...current, ...next }))
    return { config: next, saved: true }
  }

  // ---------- 面板 API:webServer 路由 ----------
  if (webServer && typeof webServer.register === 'function') {
    try {
      const handler = async (req, res, peer) => {
        const json = (code, body) => {
          res.writeHead(code, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' })
          res.end(JSON.stringify(body))
        }
        try {
          const raw = (req.url || '/').split('?')[0] || '/'
          const path = raw === '/mcmp-api' ? '/' : raw.startsWith('/mcmp-api/') ? raw.slice('/mcmp-api'.length) : raw
          let rejection
          if (!peer) {
            rejection = 503
            try {
              const connection = ctx.get('connection')
              if (connection && typeof connection.requestRejection === 'function') {
                rejection = connection.requestRejection(req)
              }
            } catch (err) { /* 认证能力不可用时保持拒绝 */ }
          }
          if (rejection !== undefined) {
            res.writeHead(rejection)
            res.end()
            return
          }
          if (path === '/config') {
            if (req.method === 'GET') return json(200, configState())
            if (req.method === 'POST') return json(200, await saveConfig(req))
            res.writeHead(405)
            res.end('method not allowed')
            return
          }
          if (req.method === 'GET' && (path === '/' || path === '/state')) return json(200, pipeline.snapshot())
          if (req.method === 'POST' && path === '/abort') return json(200, pipeline.abort())
          if (req.method === 'POST' && path === '/reset') return json(200, await pipeline.reset())
          res.writeHead(404)
          res.end('not found')
        } catch (err) {
          try {
            const status = err && Number.isSafeInteger(err.status) ? err.status : 500
            json(status, { message: String((err && err.message) || err) })
          } catch (err2) { /* ignore */ }
        }
      }
      const register = () => webServer.register({ kind: 'prefix', path: '/mcmp-api', auth: 'required', handler })
      if (typeof ctx.effect === 'function') ctx.effect(register)
      else register()
    } catch (err) {
      console.warn('dsh-mcmp: /mcmp-api 路由注册失败: ' + String((err && err.message) || err))
    }
  }
}
