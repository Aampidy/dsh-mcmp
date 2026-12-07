/**
 * dsh-mcmp 冒烟测试(v3.2 接口)
 *
 * 用伪造的 Cordis ctx 驱动 apply(),按当前 DSH 0.2.2 的真实接口模拟:
 *  - 子智能体走 subagents.startActivation(spec),spec 直接带 prompt/parent/delivery;
 *  - 会话只提供 deriveMessages(),snapshotEvents() 被调用即失败;
 *  - 断点续跑读工作区 .mcmp-progress.json,不再往会话日志写自定义事件。
 *
 * 覆盖:启动与事件合法性、执行→扫描/评审路由、回滚与强制锁定、P3 定点修改、
 * 失败重试与暂停、断点续跑、重置、--from、赛题提取、--model、中止、兜底定稿、API 路由。
 *
 * 运行:node tests/smoke.mjs
 */
import { apply } from '../lib/index.js'

let failures = 0
function check(name, cond, extra) {
  const ok = Boolean(cond)
  if (!ok) failures++
  console.log((ok ? '  PASS ' : '  FAIL ') + name + (extra !== undefined ? ' :: ' + extra : ''))
}

const PROBLEM = '赛题:生产过程中的决策问题。某企业生产畅销电子产品,需要购买零配件并装配为成品,这是2024年全国大学生数学建模竞赛的B题,需要完成四个子问题的建模与求解。'
const PROBLEM_MESSAGE = { role: 'user', content: [{ type: 'text', text: PROBLEM }] }
const uploadBlock = (name, seed = '1234567890abcdef') => ({
  type: 'file',
  attachment: { attachmentId: 'sha256:' + seed, name, bytes: 2048 },
})
const UPLOAD_BLOCK = uploadBlock('2024国赛B题.pdf')
const UPLOAD_MESSAGE = {
  role: 'user',
  source: { kind: 'user' },
  content: [{ type: 'text', text: '这是一个建模大赛题目请帮我做' }, UPLOAD_BLOCK],
}
const ALLOWED_EVENTS = new Set([
  'tool-workflow/run-start',
  'tool-workflow/agent-start',
  'tool-workflow/agent-end',
  'tool-workflow/run-end',
])

function makeHarness({ messages = [PROBLEM_MESSAGE], progress = null, providers = ['spawn'], behavior, defaultModel, reportContent = null, retryMs = [1, 1, 1], sandboxPolicy, sandboxMode = 'workspace-write', finalPaperMissing = false, noFs = false, denyProgressClear = false, noAttachments = false, noTools = false, config, noConfigEditor = false, noFiber = false, noConnection = false } = {}) {
  const calls = { commands: [], routes: [], sections: [], listeners: [], appends: [], fsWrites: [], fsDeletes: [], fsDeletePolicies: [], sandboxResolves: 0, tools: [], configEdits: [] }
  const requests = []
  const signals = []
  const files = new Map()
  const wsDir = 'C:\\ws\\demo\\数学建模流水线'
  const progressPath = wsDir + '/.mcmp-progress.json'
  if (progress !== null) files.set(progressPath, JSON.stringify({ done: progress }))

  const session = {
    id: 's-test',
    header: { cwd: 'C:\\ws\\demo' },
    append(type, data) { calls.appends.push({ type, data }) },
    deriveMessages() { return messages },
    snapshotEvents() { throw new Error('测试禁止使用已废弃的 snapshotEvents()') },
  }
  const agent = { session }

  const subagents = {
    getProvider(name) { return providers.includes(name) ? { name } : undefined },
    async startActivation(spec) {
      if (!Array.isArray(spec.prompt) || !spec.prompt[0] || spec.prompt[0].type !== 'text') throw new Error('startActivation 需要 prompt 内容块数组')
      if (!spec.parent) throw new Error('startActivation 需要 parent Agent')
      if (spec.delivery !== 'caller') throw new Error('startActivation 需要 delivery=caller')
      const idx = requests.length + 1
      const req = {
        idx,
        provider: spec.provider,
        label: spec.label,
        prompt: spec.prompt,
        parent: spec.parent,
        agentOptions: spec.agentOptions,
        signal: spec.signal,
        delivery: spec.delivery,
      }
      requests.push(req)
      signals.push(spec.signal)
      const result = typeof behavior === 'function' ? (behavior(idx, req) || {}) : {}
      const delay = typeof result.delay === 'number' ? result.delay : 0
      return {
        childId: 'c' + idx,
        result: new Promise((resolve) => {
          let settled = false
          const finish = (reason) => {
            if (settled) return
            settled = true
            resolve({ output: [{ type: 'text', text: result.text || '' }], stopReason: reason })
          }
          if (spec.signal && spec.signal.aborted) { finish('aborted'); return }
          if (spec.signal) spec.signal.addEventListener('abort', () => finish('aborted'), { once: true })
          setTimeout(() => finish(result.stopReason || 'completed'), delay)
        }),
        dispose: async () => {},
      }
    },
  }

  const fs = {
    async resolve(p) { return { path: String(p), displayPath: String(p) } },
    async readText(target) {
      if (files.has(target.path)) return files.get(target.path)
      if (String(target.path).includes('_report.yaml') && reportContent !== null) {
        return typeof reportContent === 'function' ? reportContent(String(target.path)) : reportContent
      }
      throw new Error('ENOENT')
    },
    async writeText(target, content, expected, signal, policy) {
      if (denyProgressClear && String(target.path).endsWith('.mcmp-progress.json')) throw new Error('denied')
      files.set(target.path, content)
      calls.fsWrites.push({ path: target.path, content, policy })
    },
    async deleteFile(target, expected, signal, policy) {
      if (denyProgressClear && String(target.path).endsWith('.mcmp-progress.json')) throw new Error('denied')
      calls.fsDeletes.push(target.path)
      calls.fsDeletePolicies.push(policy)
      files.delete(target.path)
    },
    async listDir() { return [] },
    async stat(target) {
      if (finalPaperMissing && String(target.path).endsWith('Final_Paper.md')) return undefined
      if (String(target.path).endsWith('.mcmp-progress.json') && !files.has(target.path)) return undefined
      return { type: 'file' }
    },
  }

  const ctx = {
    get(name) {
      switch (name) {
        case 'commands': return { register(def) { calls.commands.push(def); return () => {} } }
        case 'subagents': return subagents
        case 'systemPrompt': return { section(section) { calls.sections.push(section); return () => {} } }
        case 'webServer': return { register(route) { calls.routes.push(route); return () => {} } }
        case 'fs': return noFs ? undefined : fs
        case 'tools': return noTools ? undefined : { register(definition) { calls.tools.push(definition); return () => {} } }
        case 'attachments': return noAttachments ? undefined : {
          fileHostPath(ref) { return 'C:\\uploads\\' + ref.name },
        }
        case 'agentDefaultModel': return defaultModel === undefined ? undefined : { currentSelection: () => defaultModel }
        case 'configEditor': return noConfigEditor ? undefined : {
          async edit(entry, change) {
            const next = change({ ...(config || {}) }, {})
            calls.configEdits.push({ entry, next })
            return undefined
          },
        }
        case 'sandboxPolicy': return sandboxPolicy === undefined ? undefined : {
          resolve(request = {}) {
            calls.sandboxResolves += 1
            return { mode: sandboxMode, workspaceRoot: 'C:\\ws\\demo', sessionId: request.session && request.session.id }
          },
        }
        case 'mcmpRetryBackoffMs': return retryMs
        case 'connection': return noConnection ? undefined : {
          requestRejection() { return undefined },
        }
        default: return undefined
      }
    },
    effect(fn) { fn() },
    on(name, fn) { calls.listeners.push({ name, fn }) },
    fiber: noFiber ? undefined : { entry: { id: 'mcmp' } },
  }
  apply(ctx, config)

  const byName = (n) => calls.commands.find((c) => c.name === n)
  return {
    calls, session, agent, byName,
    tool: (n) => calls.tools.find((t) => t.name === n),
    requests: () => requests,
    signals: () => signals,
    files, wsDir, progressPath,
  }
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms))

async function waitUntil(cond, timeout = 3000) {
  const started = Date.now()
  while (!cond()) {
    if (Date.now() - started > timeout) return false
    await sleep(5)
  }
  return true
}

function lastRunEnd(h) {
  return h.calls.appends.filter((a) => a.type === 'tool-workflow/run-end').pop()
}

async function settle(h, mark = 0, timeout = 5000) {
  const ok = await waitUntil(() => h.calls.appends.slice(mark).some((a) => a.type === 'tool-workflow/run-end'), timeout)
  await sleep(20)
  return ok
}

function countType(h, type) {
  return h.calls.appends.filter((a) => a.type === type).length
}

function checkEvents(h, label) {
  const bad = h.calls.appends.filter((a) => !ALLOWED_EVENTS.has(a.type))
  check(label + ' 只写入 DSH 已声明的 workflow 事件', bad.length === 0, bad.map((a) => a.type).join(','))
}

const isScan = (req) => String(req.label).startsWith('中控台·扫描验证')
const isReview = (req) => String(req.label).startsWith('中控台·评审决策')
const isFinal = (req) => String(req.label).startsWith('兜底')
const isExec = (req) => !isScan(req) && !isReview(req) && !isFinal(req)
const execSub = (req) => (String(req.label).match(/·(\d+\.\d+) /) || [])[1] || ''

const allPass = (i, req) => {
  if (isExec(req)) return { text: '上报状态: SUCCESS\n工作完成', stopReason: 'completed' }
  if (isScan(req)) return { text: '扫描结论: PASS', stopReason: 'completed' }
  if (isReview(req)) return { text: '决策: NO_ACTION\n评级: P3', stopReason: 'completed' }
  if (isFinal(req)) return { text: '兜底完成', stopReason: 'completed' }
  return { text: 'x', stopReason: 'completed' }
}

function start(h, rawInput, attachments) {
  return h.byName('loopbegin').handler({ agent: h.agent, rawInput, attachments })
}

async function api(h, method, url, payload) {
  const route = h.calls.routes[0]
  if (!route) throw new Error('没有注册 /mcmp-api 路由')
  let status = 0
  let raw = ''
  const req = { method, url }
  if (payload !== undefined) {
    req[Symbol.asyncIterator] = async function* () { yield Buffer.from(JSON.stringify(payload)) }
  }
  await route.handler(req, {
    writeHead(code) { status = code },
    setHeader() {},
    end(body) { raw = body },
  })
  let body = null
  try { body = raw ? JSON.parse(String(raw)) : null } catch (err) { /* 非 JSON 响应 */ }
  return { status, body, raw }
}

function readProgress(h) {
  return JSON.parse(h.files.get(h.progressPath))
}

console.log('== T1 全新运行:22 个子阶段全部 SUCCESS+PASS,事件与会话日志合法 ==')
{
  const h = makeHarness({ behavior: allPass })
  const mark = h.calls.appends.length
  const r = await start(h, '/loopbegin')
  check('T1 启动成功', r && r.kind === 'success', r && r.text)
  await settle(h, mark)
  check('T1 子智能体数=44(22 执行 + 22 扫描)', h.requests().length === 44, 'requests=' + h.requests().length)
  check('T1 卡片事件计数', countType(h, 'tool-workflow/run-start') === 1 && countType(h, 'tool-workflow/agent-start') === 44
    && countType(h, 'tool-workflow/agent-end') === 44 && countType(h, 'tool-workflow/run-end') === 1,
    'start=' + countType(h, 'tool-workflow/agent-start') + ' end=' + countType(h, 'tool-workflow/agent-end'))
  checkEvents(h, 'T1')
  const first = h.requests()[0]
  check('T1 startActivation 直接收到 prompt 数组与 parent', Array.isArray(first.prompt) && first.prompt[0].type === 'text' && first.parent === h.agent)
  check('T1 delivery=caller、provider=spawn', first.delivery === 'caller' && first.provider === 'spawn')
  check('T1 未显式指定模型时不传 agentOptions', first.agentOptions === undefined)
  check('T1 run-end completed', lastRunEnd(h).data.stopReason === 'completed')
  check('T1 工作区进度=22', readProgress(h).done === 22, JSON.stringify(readProgress(h)))
  const snap = await api(h, 'GET', '/mcmp-api/state')
  check('T1 快照:5 阶段打点 4/3/5/7/3,总进度 22/22',
    snap.status === 200 && snap.body.done === 22 && JSON.stringify(snap.body.stages.map((s) => s.done)) === '[4,3,5,7,3]',
    snap.body && JSON.stringify(snap.body.stages.map((s) => s.done)))
  check('T1 快照:中控台 0 回滚未锁定', snap.body.supervisor.rollbackCount === 0 && snap.body.supervisor.forcedFinal === false)
  const status = h.byName('loopstatus').handler()
  check('T1 /loopstatus 显示已完成', status.kind === 'success' && status.text.includes('已完成') && status.text.includes('22/22'), status.text)
}

console.log('== T2 执行失败重试(架构 3.8):失败 1 次后成功 ==')
{
  let failed = false
  const h = makeHarness({
    behavior: (i, req) => {
      if (isExec(req) && execSub(req) === '0.1' && !failed) { failed = true; return { text: 'x', stopReason: 'failed' } }
      return allPass(i, req)
    },
  })
  const mark = h.calls.appends.length
  await start(h, '/loopbegin')
  await settle(h, mark)
  check('T2 重试后完成(45 个子任务)', h.requests().length === 45, 'requests=' + h.requests().length)
  check('T2 run-end completed', lastRunEnd(h).data.stopReason === 'completed')
}

console.log('== T3 执行失败 4 次(含 3 重试)→ 暂停 + transactions.log + 兜底 ==')
{
  const h = makeHarness({
    behavior: (i, req) => {
      if (isExec(req) && execSub(req) === '0.1') return { text: 'x', stopReason: 'failed' }
      return allPass(i, req)
    },
  })
  const mark = h.calls.appends.length
  await start(h, '/loopbegin')
  await settle(h, mark)
  check('T3 子智能体数=5(0.1 执行 4 次 + 兜底 1 次)', h.requests().length === 5, 'requests=' + h.requests().length)
  check('T3 run-end 为 error', lastRunEnd(h).data.stopReason === 'error', JSON.stringify(lastRunEnd(h).data))
  check('T3 失败写入 transactions.log', h.calls.fsWrites.some((w) => w.path.endsWith('transactions.log') && w.content.includes('执行失败')))
  check('T3 进度停在 0', readProgress(h).done === 0)
  checkEvents(h, 'T3')
}

console.log('== T4 上报 HAS_ISSUES → 评审 ROLLBACK → 阶段级回滚重跑 ==')
{
  let raised = false
  const h = makeHarness({
    behavior: (i, req) => {
      if (isExec(req) && execSub(req) === '2.3' && !raised) { raised = true; return { text: '上报状态: HAS_ISSUES\n问题:求解结果为负', stopReason: 'completed' } }
      if (isReview(req)) return { text: '决策: ROLLBACK\n评级: P2\n回滚目标: 阶段二', stopReason: 'completed' }
      return allPass(i, req)
    },
  })
  const mark = h.calls.appends.length
  await start(h, '/loopbegin')
  await settle(h, mark)
  check('T4 不再写自定义回滚事件', countType(h, 'tool-workflow/rollback') === 0)
  checkEvents(h, 'T4')
  check('T4 回滚后重跑:2.1 执行两次', h.requests().filter((r) => isExec(r) && execSub(r) === '2.1').length === 2)
  check('T4 最终 run-end completed', lastRunEnd(h).data.stopReason === 'completed')
  const snap = await api(h, 'GET', '/mcmp-api/state')
  check('T4 快照:rollbackCount=1 且 issues.P2=1', snap.body.supervisor.rollbackCount === 1 && snap.body.supervisor.issues.P2 === 1, JSON.stringify(snap.body.supervisor))
}

console.log('== T5 评审 P3 → 定点修改,继续推进(不回滚) ==')
{
  const h = makeHarness({
    behavior: (i, req) => {
      if (isExec(req) && execSub(req) === '1.1') return { text: '上报状态: HAS_ISSUES\n小问题', stopReason: 'completed' }
      if (isReview(req)) return { text: '决策: P3_FIX\n评级: P3\n{"p3_fix":{"fixed":true}}', stopReason: 'completed' }
      return allPass(i, req)
    },
  })
  const mark = h.calls.appends.length
  await start(h, '/loopbegin')
  await settle(h, mark)
  check('T5 无回滚事件', countType(h, 'tool-workflow/rollback') === 0)
  check('T5 run-end completed', lastRunEnd(h).data.stopReason === 'completed')
  const snap = await api(h, 'GET', '/mcmp-api/state')
  check('T5 快照:issues.P3=1', snap.body.supervisor.issues.P3 === 1, JSON.stringify(snap.body.supervisor.issues))
}

console.log('== T6 扫描验证发现问题 → 转交评审决策 P3 → 继续 ==')
{
  const h = makeHarness({
    behavior: (i, req) => {
      if (isScan(req) && req.label.includes('2.2')) return { text: '扫描结论: HAS_ISSUES\n{"issues_found":[{"rating":"P3"}]}', stopReason: 'completed' }
      if (isReview(req)) return { text: '决策: P3_FIX\n评级: P3', stopReason: 'completed' }
      return allPass(i, req)
    },
  })
  const mark = h.calls.appends.length
  await start(h, '/loopbegin')
  await settle(h, mark)
  check('T6 评审决策被触发(扫描转交)', h.requests().some(isReview))
  check('T6 run-end completed', lastRunEnd(h).data.stopReason === 'completed')
}

console.log('== T7 同一阶段回滚 10 次 → FORCED_FINAL;锁定后回滚请求降级 P3 ==')
{
  let reviews = 0
  const h = makeHarness({
    behavior: (i, req) => {
      if (isExec(req) && (execSub(req) === '1.1' || execSub(req) === '1.2')) return { text: '上报状态: HAS_ISSUES\n持续问题', stopReason: 'completed' }
      if (isReview(req)) { reviews++; return { text: '决策: ROLLBACK\n评级: P1\n回滚目标: 阶段一', stopReason: 'completed' } }
      return allPass(i, req)
    },
  })
  const mark = h.calls.appends.length
  await start(h, '/loopbegin')
  await settle(h, mark)
  check('T7 评审决策 11 次(10 次回滚 + 1 次降级)', reviews === 11, 'reviews=' + reviews)
  check('T7 锁定后继续完成', lastRunEnd(h).data.stopReason === 'completed')
  const snap = await api(h, 'GET', '/mcmp-api/state')
  check('T7 快照:forcedFinal=true 且 rollbackCount=10', snap.body.supervisor.forcedFinal === true && snap.body.supervisor.rollbackCount === 10, JSON.stringify(snap.body.supervisor))
  check('T7 锁定写入 transactions.log', h.calls.fsWrites.some((w) => w.content.includes('FORCED_FINAL')))
  checkEvents(h, 'T7')
}

console.log('== T8 运行中中止 → cancelled + 兜底定稿 ==')
{
  const h = makeHarness({
    behavior: (i, req) => {
      if (isExec(req) && execSub(req) === '0.1') return { text: '慢任务', stopReason: 'completed', delay: 80 }
      return allPass(i, req)
    },
  })
  const mark = h.calls.appends.length
  await start(h, '/loopbegin')
  await waitUntil(() => h.requests().length > 0)
  await api(h, 'POST', '/mcmp-api/abort')
  await settle(h, mark)
  check('T8 run-end 为 cancelled', lastRunEnd(h).data.stopReason === 'cancelled', JSON.stringify(lastRunEnd(h).data))
  check('T8 兜底定稿已启动', h.requests().some(isFinal))
}

console.log('== T9 _report.yaml 优先于回复文本 ==')
{
  let reportSub = ''
  const h = makeHarness({
    reportContent: () => 'agent_id: "' + reportSub + '"\nstatus: "NEEDS_REVIEW"\nissues: []\n',
    behavior: (i, req) => {
      if (isExec(req)) reportSub = execSub(req)
      if (isExec(req)) return { text: '上报状态: SUCCESS\n回复说成功', stopReason: 'completed' }
      if (isReview(req)) return { text: '决策: NO_ACTION\n评级: P3', stopReason: 'completed' }
      return allPass(i, req)
    },
  })
  const mark = h.calls.appends.length
  await start(h, '/loopbegin')
  await settle(h, mark)
  check('T9 22 次都走评审', h.requests().filter(isReview).length === 22, 'reviews=' + h.requests().filter(isReview).length)
  check('T9 run-end completed', lastRunEnd(h).data.stopReason === 'completed')
}

console.log('== T10 断点续跑:工作区进度=5 → 从第 6 个继续 ==')
{
  const h = makeHarness({ progress: 5, behavior: allPass })
  const mark = h.calls.appends.length
  const r = await start(h, '/loopbegin')
  check('T10 启动提示含跳过 5 个', r && r.kind === 'success' && r.text.includes('跳过已完成的 5 个子阶段'), r && r.text)
  await settle(h, mark)
  check('T10 只跑 (22-5)*2=34 个子任务', h.requests().length === 34, 'requests=' + h.requests().length)
  const snap = await api(h, 'GET', '/mcmp-api/state')
  check('T10 续跑后阶段打点 4/3/5/7/3,进度 22/22',
    snap.body.done === 22 && JSON.stringify(snap.body.stages.map((s) => s.done)) === '[4,3,5,7,3]',
    snap.body && JSON.stringify({ done: snap.body.done, stages: snap.body.stages.map((s) => s.done) }))
  check('T10 进度文件写到 22', readProgress(h).done === 22)
}

console.log('== T11 完成后拒绝重复;重置清空进度后再跑 ==')
{
  const h = makeHarness({ behavior: allPass })
  let mark = h.calls.appends.length
  await start(h, '/loopbegin')
  await settle(h, mark)
  const again = await start(h, '/loopbegin')
  check('T11 不重置时提示已完成 22', again.kind === 'error' && /已完成全部 22/.test(again.text), again.text)
  const reset = await api(h, 'POST', '/mcmp-api/reset')
  check('T11 POST /reset 成功', reset.status === 200 && reset.body.ok === true, JSON.stringify(reset.body))
  check('T11 进度文件已删除', !h.files.has(h.progressPath), h.calls.fsDeletes.join(','))
  mark = h.calls.appends.length
  const fresh = await start(h, '/loopbegin')
  check('T11 重置后为全新运行', fresh.kind === 'success' && fresh.text.includes('全新运行'), fresh.text)
  await settle(h, mark)
  check('T11 再跑一遍后共 88 个子任务', h.requests().length === 88, 'requests=' + h.requests().length)
}

console.log('== T12 --from 路径解析(含空格且后跟其他参数) ==')
{
  const h = makeHarness({ behavior: allPass })
  const mark = h.calls.appends.length
  const r = await start(h, '/loopbegin --from C:\\problems\\题目 b.md --rollback-limit=5')
  check('T12 启动成功', r && r.kind === 'success', r && r.text)
  await waitUntil(() => h.requests().length > 0)
  const prompt = h.requests()[0].prompt[0].text
  check('T12 文件路径未被参数污染', prompt.includes('赛题原文文件: C:\\problems\\题目 b.md') && !prompt.includes('赛题原文文件: C:\\problems\\题目 b.md --rollback-limit'), prompt.split('\n').find((l) => l.includes('赛题原文文件')))
  await settle(h, mark)
}

console.log('== T13 五阶段提示词:六维度、教训/索引、视觉自检 ==')
{
  const h = makeHarness({ behavior: allPass })
  const mark = h.calls.appends.length
  await start(h, '/loopbegin')
  await settle(h, mark)
  const exec13 = h.requests().find((r) => isExec(r) && execSub(r) === '1.3')
  const text = exec13 ? exec13.prompt[0].text : ''
  check('T13 1.3 提示词含六维度标准', text.includes('教训对照') && text.includes('视觉合理性'))
  check('T13 1.3 提示词含教训/索引必读', text.includes('ROLLBACK_LESSONS.yaml') && text.includes('FILE_INDEX.yaml'))
  check('T13 1.3 提示词要求必须审阅图表', text.includes('【视觉要求】') && text.includes('两阶段流程'))
  check('T13 视觉模块不可用时标记待确认', text.includes('视觉模块不可用时') && text.includes('待人工确认'))
  check('T13 执行提示词要求 _report.yaml 与首行协议', text.includes('_report.yaml') && text.includes('上报状态: SUCCESS|HAS_ISSUES|NEEDS_REVIEW'))
}

console.log('== T14 子任务模型路由 ==')
{
  const h = makeHarness({ behavior: allPass, defaultModel: { provider: 'deepseek-account', model: 'deepseek-flash' } })
  let mark = h.calls.appends.length
  await start(h, '/loopbegin --model glm-vision/glm-4.7-Flash')
  await waitUntil(() => h.requests().length > 0)
  check('T14 --model 覆盖当前选择', h.requests()[0].agentOptions.provider === 'glm-vision' && h.requests()[0].agentOptions.model === 'glm-4.7-Flash', JSON.stringify(h.requests()[0].agentOptions))
  await settle(h, mark)

  const h2 = makeHarness({ behavior: allPass, defaultModel: { provider: 'deepseek-account', model: 'deepseek-flash', reasoningEffort: 'max' } })
  mark = h2.calls.appends.length
  await start(h2, '/loopbegin')
  await waitUntil(() => h2.requests().length > 0)
  check('T14 默认跟随父对话当前选择(含推理强度)', h2.requests()[0].agentOptions.provider === 'deepseek-account' && h2.requests()[0].agentOptions.model === 'deepseek-flash' && h2.requests()[0].agentOptions.reasoningEffort === 'max', JSON.stringify(h2.requests()[0].agentOptions))
  await settle(h2, mark)

  const h3 = makeHarness({ behavior: allPass })
  mark = h3.calls.appends.length
  await start(h3, '/loopbegin')
  await waitUntil(() => h3.requests().length > 0)
  check('T14 读不到选择时不传 agentOptions(继承父会话)', h3.requests()[0].agentOptions === undefined)
  await settle(h3, mark)

  const badModel = await start(makeHarness({ behavior: allPass }), '/loopbegin --model --provider glm')
  check('T14 --model 缺值时报错', badModel.kind === 'error' && badModel.text.includes('--model 需要写成'))

  const h4 = makeHarness({ behavior: allPass })
  const mark4 = h4.calls.appends.length
  await start(h4, '/loopbegin --provider open-router --model meta-llama/Llama-3')
  await waitUntil(() => h4.requests().length > 0)
  check('T14 显式 --provider 优先,模型名可带斜杠',
    h4.requests()[0].agentOptions.provider === 'open-router' && h4.requests()[0].agentOptions.model === 'meta-llama/Llama-3',
    JSON.stringify(h4.requests()[0].agentOptions))
  await settle(h4, mark4)
}

console.log('== T15 命令与 API 路由 ==')
{
  const h = makeHarness({})
  const state = await api(h, 'GET', '/mcmp-api/state')
  check('T15 GET /state 返回 200 + 空闲', state.status === 200 && state.body.status === 'idle', String(state.status))
  const reset = await api(h, 'POST', '/mcmp-api/reset')
  check('T15 POST /reset 空闲时返回 ok', reset.status === 200 && reset.body.ok === true)
  const nf = await api(h, 'GET', '/mcmp-api/nope')
  check('T15 未知路由返回 404', nf.status === 404)
  const abort = h.byName('loopabort').handler()
  check('T15 /loopabort 无任务时提示', abort.kind === 'error' && abort.text.includes('没有运行中的流水线'))
  const rReset = await h.byName('loopreset').handler({ agent: h.agent })
  check('T15 /loopreset 空闲可重置', rReset.kind === 'success' && rReset.text.includes('从头开始'))
  const status = h.byName('loopstatus').handler()
  check('T15 /loopstatus 空闲提示', status.kind === 'success' && status.text.includes('流水线空闲'))
  check('T15 注册了模型侧兜底提示', h.calls.sections.length === 1 && h.calls.sections[0].text.includes('/loopbegin'), 'sections=' + h.calls.sections.length)
}

console.log('== T16 兜底定稿阶段也能中止 ==')
{
  const h = makeHarness({
    behavior: (i, req) => {
      if (isExec(req) && execSub(req) === '0.1') return { text: 'x', stopReason: 'failed' }
      if (isFinal(req)) return { text: 'paper', stopReason: 'completed', delay: 200 }
      return allPass(i, req)
    },
  })
  const mark = h.calls.appends.length
  await start(h, '/loopbegin')
  const reached = await waitUntil(() => h.requests().some(isFinal), 3000)
  check('T16 兜底定稿已启动', reached)
  const finalIdx = h.requests().findIndex(isFinal)
  await api(h, 'POST', '/mcmp-api/abort')
  await settle(h, mark)
  check('T16 兜底定稿的 signal 被中止', h.signals()[finalIdx] && h.signals()[finalIdx].aborted === true)
  check('T16 run-end 为 cancelled', lastRunEnd(h).data.stopReason === 'cancelled', JSON.stringify(lastRunEnd(h).data))
}

console.log('== T17 上报缺失 → 按 SUCCESS 交扫描复核 ==')
{
  const h = makeHarness({
    behavior: (i, req) => {
      if (isExec(req)) return { text: '工作完成(无状态行)', stopReason: 'completed' }
      if (isReview(req)) return { text: '决策: NO_ACTION', stopReason: 'completed' }
      return allPass(i, req)
    },
  })
  const mark = h.calls.appends.length
  await start(h, '/loopbegin')
  await settle(h, mark)
  check('T17 评审 0 次', h.requests().filter(isReview).length === 0)
  check('T17 扫描 22 次', h.requests().filter(isScan).length === 22)
  check('T17 run-end completed', lastRunEnd(h).data.stopReason === 'completed')
}

console.log('== T18 旧报告残留(agent_id 不匹配)→ 暂停流水线 ==')
{
  const h = makeHarness({
    reportContent: 'agent_id: "0.1"\nstatus: "NEEDS_REVIEW"\nissues: []\n',
    behavior: (i, req) => {
      if (isExec(req)) return { text: '上报状态: SUCCESS\n完成', stopReason: 'completed' }
      if (isReview(req)) return { text: '决策: NO_ACTION\n评级: P3', stopReason: 'completed' }
      return allPass(i, req)
    },
  })
  const mark = h.calls.appends.length
  await start(h, '/loopbegin')
  await settle(h, mark)
  check('T18 仅 0.1 走评审', h.requests().filter(isReview).length === 1, 'reviews=' + h.requests().filter(isReview).length)
  check('T18 不匹配报告使流水线暂停', lastRunEnd(h).data.stopReason === 'error', JSON.stringify(lastRunEnd(h).data))
  check('T18 后续子阶段不再扫描', h.requests().filter(isScan).length === 0)
  check('T18 兜底定稿执行一次', h.requests().filter(isFinal).length === 1)
}

console.log('== T19 --rollback-limit 参数化与校验 ==')
{
  let reviews = 0
  const h = makeHarness({
    behavior: (i, req) => {
      if (isExec(req) && (execSub(req) === '1.1' || execSub(req) === '1.2')) return { text: '上报状态: HAS_ISSUES\n持续问题', stopReason: 'completed' }
      if (isReview(req)) { reviews++; return { text: '决策: ROLLBACK\n评级: P1\n回滚目标: 阶段一', stopReason: 'completed' } }
      return allPass(i, req)
    },
  })
  const mark = h.calls.appends.length
  await start(h, '/loopbegin --rollback-limit=2')
  await settle(h, mark)
  check('T19 评审 3 次(2 回滚 + 1 降级)', reviews === 3, 'reviews=' + reviews)
  const snap = await api(h, 'GET', '/mcmp-api/state')
  check('T19 快照:rollbackLimit=2 且 forcedFinal', snap.body.supervisor.rollbackLimit === 2 && snap.body.supervisor.forcedFinal === true && snap.body.supervisor.rollbackCount === 2, JSON.stringify(snap.body.supervisor))
  const bad1 = await start(makeHarness({ behavior: allPass }), '/loopbegin --rollback-limit=0')
  const bad2 = await start(makeHarness({ behavior: allPass }), '/loopbegin --rollback-limit=100')
  const bad3 = await start(makeHarness({ behavior: allPass }), '/loopbegin --rollback-limit=1.5')
  const bad4 = await start(makeHarness({ behavior: allPass }), '/loopbegin --rollback-limit')
  check('T19 越界/非整数/缺省值被拒绝', bad1.kind === 'error' && bad2.kind === 'error' && bad3.kind === 'error' && bad4.kind === 'error'
    && bad1.text.includes('1~99') && bad2.text.includes('1~99') && bad3.text.includes('1~99') && bad4.text.includes('1~99'))
}

console.log('== T20 --fresh 忽略旧进度 ==')
{
  const h = makeHarness({ progress: 22, behavior: allPass })
  const refused = await start(h, '/loopbegin')
  check('T20 旧进度 22 时拒绝重复', refused.kind === 'error' && refused.text.includes('已完成全部 22'))
  const mark = h.calls.appends.length
  const fresh = await start(h, '/loopbegin --fresh')
  check('T20 --fresh 从头开始', fresh.kind === 'success' && fresh.text.includes('全新运行'), fresh.text)
  await settle(h, mark)
  check('T20 完整跑 44 个子任务', h.requests().length === 44, 'requests=' + h.requests().length)
}

console.log('== T21 子智能体提供方选择与缺失提示 ==')
{
  const h = makeHarness({ providers: ['fork'], behavior: allPass })
  const mark = h.calls.appends.length
  await start(h, '/loopbegin')
  await waitUntil(() => h.requests().length > 0)
  check('T21 回退到 fork 提供方', h.requests()[0].provider === 'fork')
  await settle(h, mark)

  const none = makeHarness({ providers: [], behavior: allPass })
  const r = await start(none, '/loopbegin')
  check('T21 无提供方时启动即报错', r.kind === 'error' && r.text.includes('没有可用的子智能体提供方'), r.text)
}

console.log('== T22 赛题提取:从历史消息中取最后一条足够长的用户消息 ==')
{
  const history = Array.from({ length: 40 }, (_, i) => ({ role: 'user', content: [{ type: 'text', text: '闲聊 ' + i }] }))
  let firstPrompt = ''
  const h = makeHarness({
    messages: [...history, PROBLEM_MESSAGE],
    behavior: (i, req) => { if (i === 1) firstPrompt = req.prompt[0].text; return allPass(i, req) },
  })
  const mark = h.calls.appends.length
  await start(h, '/loopbegin')
  await settle(h, mark)
  check('T22 提示词内嵌赛题原文', firstPrompt.includes('生产过程中的决策问题'))
  check('T22 不把历史闲聊当赛题', !firstPrompt.includes('闲聊 0') && !firstPrompt.includes('闲聊 39'))
}

console.log('== T23 不再注册 session/event 触发器 ==')
{
  const h = makeHarness({})
  check('T23 没有 session/event 全局监听', h.calls.listeners.length === 0, 'listeners=' + h.calls.listeners.length)
}

console.log('== T24 --from 相对路径按工作区解析 ==')
{
  const h = makeHarness({ behavior: allPass })
  const mark = h.calls.appends.length
  const r = await start(h, '/loopbegin --from 题目.txt')
  check('T24 启动成功', r && r.kind === 'success')
  await waitUntil(() => h.requests().length > 0)
  check('T24 相对路径补全到工作区', h.requests()[0].prompt[0].text.includes('赛题原文文件: C:\\ws\\demo/题目.txt'))
  await settle(h, mark)
  const missing = await start(makeHarness({ behavior: allPass }), '/loopbegin --from')
  check('T24 --from 缺路径时报错', missing.kind === 'error' && missing.text.includes('--from 需要指定赛题文件路径'))
  const noPath = await start(makeHarness({ behavior: allPass }), '/loopbegin --from --fresh')
  check('T24 --from 后跟参数时不把参数当路径', noPath.kind === 'error' && noPath.text.includes('--from 需要指定赛题文件路径'))
}

console.log('== T25 宿主 fs 写入带上当前会话的沙箱策略 ==')
{
  const h = makeHarness({ sandboxPolicy: {}, behavior: allPass })
  const mark = h.calls.appends.length
  await start(h, '/loopbegin')
  await settle(h, mark)
  check('T25 进度/事务写入携带 workspace-write 策略',
    h.calls.fsWrites.some((w) => w.policy && w.policy.mode === 'workspace-write' && w.policy.sessionId === 's-test'),
    JSON.stringify(h.calls.fsWrites.map((w) => w.policy && w.policy.mode)))
  check('T25 策略按会话解析一次', h.calls.sandboxResolves === 1, 'resolves=' + h.calls.sandboxResolves)
  await api(h, 'POST', '/mcmp-api/reset')
  check('T25 重置删除进度也携带策略', h.calls.fsDeletePolicies.some((p) => p && p.mode === 'workspace-write'))
}

console.log('== T26 4.3/兜底定稿报告成功但没有 Final_Paper.md → 判为失败 ==')
{
  const h = makeHarness({ finalPaperMissing: true, behavior: allPass })
  const mark = h.calls.appends.length
  await start(h, '/loopbegin')
  await settle(h, mark)
  check('T26 4.3 后补跑兜底定稿(45 个子任务)', h.requests().length === 45, 'requests=' + h.requests().length)
  check('T26 未产出论文时 run-end 为 error', lastRunEnd(h).data.stopReason === 'error', JSON.stringify(lastRunEnd(h).data))
  const snap = await api(h, 'GET', '/mcmp-api/state')
  check('T26 快照错误说明未产出 Final_Paper.md', snap.body.error.includes('Final_Paper.md'), snap.body.error)
}

console.log('== T27 没有宿主 fs 时标记无法核验 ==')
{
  const h = makeHarness({ noFs: true, behavior: allPass })
  const mark = h.calls.appends.length
  await start(h, '/loopbegin')
  await settle(h, mark)
  check('T27 fs 缺失时仍跑满 44 个子任务', h.requests().length === 44, 'requests=' + h.requests().length)
  check('T27 fs 缺失时 run-end error', lastRunEnd(h).data.stopReason === 'error', JSON.stringify(lastRunEnd(h).data))
  const snap = await api(h, 'GET', '/mcmp-api/state')
  check('T27 快照标记无法核验', snap.body.error.includes('无法核验'), snap.body.error)
}

console.log('== T28 只读会话拒绝启动 ==')
{
  const h = makeHarness({ sandboxPolicy: {}, sandboxMode: 'read-only', behavior: allPass })
  const r = await start(h, '/loopbegin')
  check('T28 只读模式直接报错', r.kind === 'error' && r.text.includes('只读模式'), r.text)
  check('T28 不启动任何子任务', h.requests().length === 0)
}

console.log('== T29 进度文件清不掉时重置失败并保留状态 ==')
{
  const h = makeHarness({ progress: 5, denyProgressClear: true, behavior: allPass })
  const mark = h.calls.appends.length
  await start(h, '/loopbegin')
  await settle(h, mark)
  const reset = await api(h, 'POST', '/mcmp-api/reset')
  check('T29 重置返回失败', reset.body.ok === false && reset.body.reason.includes('没能清空'), JSON.stringify(reset.body))
  const snap = await api(h, 'GET', '/mcmp-api/state')
  check('T29 状态保留,便于切到可写后重试', snap.body.status === 'completed', snap.body.status)
  check('T29 进度文件仍在', h.files.has(h.progressPath))
}

console.log('== T30 注册 mcmp_start 与上传赛题提示 ==')
{
  const h = makeHarness({})
  check('T30 注册 mcmp_start 工具', h.tool('mcmp_start') !== undefined)
  const text = h.calls.sections[0].text
  check('T30 提示上传后自动启动并先询问', text.includes('mcmp_start') && text.includes('上传') && text.includes('询问'), text)
}

function runTool(h, args = {}) {
  const tool = h.tool('mcmp_start')
  if (!tool) throw new Error('没有注册 mcmp_start')
  return tool.execute(args, { agent: h.agent, signal: new AbortController().signal })
}

console.log('== T31 工具自动取上传文件启动 ==')
{
  const h = makeHarness({ messages: [UPLOAD_MESSAGE], behavior: allPass })
  const mark = h.calls.appends.length
  const r = await runTool(h, {})
  check('T31 工具启动成功', r && typeof r.text === 'string' && r.text.includes('已启动'), JSON.stringify(r))
  await waitUntil(() => h.requests().length > 0)
  const prompt = h.requests()[0].prompt[0].text
  check('T31 赛题使用上传文件路径', prompt.includes('赛题原文文件: C:\\uploads\\2024国赛B题.pdf'), prompt.split('\n').find((l) => l.includes('赛题原文文件')))
  check('T31 不把用户指令当赛题', !prompt.includes('这是一个建模大赛题目请帮我做'))
  await settle(h, mark)
}

console.log('== T32 多个上传文件都进入赛题依据 ==')
{
  const message = {
    role: 'user',
    source: { kind: 'user' },
    content: [
      { type: 'text', text: '题目和附件都在这里,帮我做' },
      uploadBlock('题目.pdf', 'aaaaaaaaaaaaaaaa'),
      uploadBlock('数据.xlsx', 'bbbbbbbbbbbbbbbb'),
    ],
  }
  const h = makeHarness({ messages: [message], behavior: allPass })
  const mark = h.calls.appends.length
  await runTool(h, {})
  await waitUntil(() => h.requests().length > 0)
  const prompt = h.requests()[0].prompt[0].text
  check('T32 第一个文件作为赛题', prompt.includes('赛题原文文件: C:\\uploads\\题目.pdf'))
  check('T32 其余文件作为附件', prompt.includes('赛题附件: C:\\uploads\\数据.xlsx'))
  await settle(h, mark)
}

console.log('== T33 工具也可直接使用对话中的赛题文本 ==')
{
  const h = makeHarness({ messages: [PROBLEM_MESSAGE], behavior: allPass })
  const mark = h.calls.appends.length
  await runTool(h, {})
  await waitUntil(() => h.requests().length > 0)
  const prompt = h.requests()[0].prompt[0].text
  check('T33 文本赛题被嵌入', prompt.includes('生产过程中的决策问题'))
  await settle(h, mark)
}

console.log('== T34 没有赛题时工具报错且不启动 ==')
{
  const h = makeHarness({ messages: [{ role: 'user', content: [{ type: 'text', text: '你好' }] }] })
  let error
  try { await runTool(h, {}) } catch (err) { error = err }
  check('T34 报错提示上传或粘贴赛题', error && error.message.includes('未能从对话中提取到赛题'), error && error.message)
  check('T34 没有启动子任务', h.requests().length === 0)
}

console.log('== T35 /loopbegin 支持随命令上传赛题文件 ==')
{
  const h = makeHarness({ messages: [{ role: 'user', content: [{ type: 'text', text: '只有一句说明' }] }], behavior: allPass })
  const mark = h.calls.appends.length
  const r = await start(h, '/loopbegin', [UPLOAD_BLOCK])
  check('T35 命令启动成功', r && r.kind === 'success', r && r.text)
  await waitUntil(() => h.requests().length > 0)
  const prompt = h.requests()[0].prompt[0].text
  check('T35 命令附件作为赛题', prompt.includes('赛题原文文件: C:\\uploads\\2024国赛B题.pdf'))
  await settle(h, mark)
}

console.log('== T36 工具显式参数:路径、fresh、回滚上限、模型 ==')
{
  const h = makeHarness({ behavior: allPass })
  const mark = h.calls.appends.length
  const r = await runTool(h, { path: '题目.txt', fresh: true, rollback_limit: 2, model: 'glm-vision/glm-4.7-Flash' })
  check('T36 工具启动成功', r && r.text.includes('全新运行'), JSON.stringify(r))
  await waitUntil(() => h.requests().length > 0)
  check('T36 相对路径按工作区解析', h.requests()[0].prompt[0].text.includes('赛题原文文件: C:\\ws\\demo/题目.txt'))
  check('T36 模型参数生效', h.requests()[0].agentOptions.provider === 'glm-vision' && h.requests()[0].agentOptions.model === 'glm-4.7-Flash', JSON.stringify(h.requests()[0].agentOptions))
  await settle(h, mark)
  const snap = await api(h, 'GET', '/mcmp-api/state')
  check('T36 回滚上限参数生效', snap.body.supervisor.rollbackLimit === 2, JSON.stringify(snap.body.supervisor))
}

console.log('== T37 缺少附件服务时明确报错 ==')
{
  const h = makeHarness({ messages: [UPLOAD_MESSAGE], noAttachments: true })
  let error
  try { await runTool(h, {}) } catch (err) { error = err }
  check('T37 报错无法定位上传文件', error && error.message.includes('无法定位上传文件'), error && error.message)
  check('T37 不启动子任务', h.requests().length === 0)
}

console.log('== T38 没有 tools 服务时退回 /loopbegin 提示 ==')
{
  const h = makeHarness({ noTools: true })
  check('T38 不注册 mcmp_start', h.tool('mcmp_start') === undefined)
  const text = h.calls.sections[0].text
  check('T38 提示改用 /loopbegin', text.includes('/loopbegin') && !text.includes('mcmp_start'), text)
}

console.log('== T39 插件页配置:读取、保存与校验 ==')
{
  const h = makeHarness({ config: { rollbackLimit: 7, autoStart: false, provider: 'glm-vision', model: 'glm-4.7-Flash' } })
  const got = await api(h, 'GET', '/mcmp-api/config')
  check('T39 GET 返回有效配置', got.status === 200 && got.body.config.rollbackLimit === 7 && got.body.config.autoStart === false && got.body.canSave === true, JSON.stringify(got.body))
  const bad = await api(h, 'POST', '/mcmp-api/config', { rollbackLimit: 0, autoStart: true, provider: '', model: '' })
  check('T39 非法回滚上限被拒绝', bad.status === 400 && bad.body.message.includes('1~99'), JSON.stringify(bad.body))
  const half = await api(h, 'POST', '/mcmp-api/config', { rollbackLimit: 5, autoStart: true, provider: 'glm-vision', model: '' })
  check('T39 提供商/模型未成对被拒绝', half.status === 400, JSON.stringify(half.body))
  const ok = await api(h, 'POST', '/mcmp-api/config', { rollbackLimit: 5, autoStart: true, provider: 'glm-vision', model: 'glm-4.7-Flash' })
  check('T39 保存成功', ok.status === 200 && ok.body.saved === true && ok.body.config.rollbackLimit === 5, JSON.stringify(ok.body))
  check('T39 通过 configEditor 写入当前行', h.calls.configEdits.length === 1 && h.calls.configEdits[0].entry.id === 'mcmp' && h.calls.configEdits[0].next.rollbackLimit === 5 && h.calls.configEdits[0].next.autoStart === true)
}

console.log('== T40 插件页配置作为流水线默认值 ==')
{
  const h = makeHarness({ config: { rollbackLimit: 3, autoStart: false, provider: 'glm-vision', model: 'glm-4.7-Flash' }, behavior: allPass })
  const mark = h.calls.appends.length
  await start(h, '/loopbegin')
  await waitUntil(() => h.requests().length > 0)
  check('T40 配置模型生效', h.requests()[0].agentOptions.provider === 'glm-vision' && h.requests()[0].agentOptions.model === 'glm-4.7-Flash', JSON.stringify(h.requests()[0].agentOptions))
  await settle(h, mark)
  const snap = await api(h, 'GET', '/mcmp-api/state')
  check('T40 配置回滚上限生效', snap.body.supervisor.rollbackLimit === 3, JSON.stringify(snap.body.supervisor))
  check('T40 autoStart=false 时系统提示先询问', h.calls.sections[0].text.includes('先用一句话询问') && !h.calls.sections[0].text.includes('直接调用 mcmp_start'), h.calls.sections[0].text)
}

console.log('== T41 命令参数覆盖插件页配置 ==')
{
  const h = makeHarness({ config: { rollbackLimit: 3, autoStart: true, provider: 'glm-vision', model: 'glm-4.7-Flash' }, behavior: allPass })
  const mark = h.calls.appends.length
  await start(h, '/loopbegin --rollback-limit=5 --model deepseek-account/deepseek-flash')
  await waitUntil(() => h.requests().length > 0)
  check('T41 --model 覆盖配置模型', h.requests()[0].agentOptions.provider === 'deepseek-account' && h.requests()[0].agentOptions.model === 'deepseek-flash', JSON.stringify(h.requests()[0].agentOptions))
  await settle(h, mark)
  const snap = await api(h, 'GET', '/mcmp-api/state')
  check('T41 --rollback-limit 覆盖配置上限', snap.body.supervisor.rollbackLimit === 5, JSON.stringify(snap.body.supervisor))
}

console.log('== T42 不能保存配置时明确提示 ==')
{
  const h = makeHarness({ noConfigEditor: true })
  const got = await api(h, 'GET', '/mcmp-api/config')
  check('T42 canSave=false', got.status === 200 && got.body.canSave === false, JSON.stringify(got.body))
  const res = await api(h, 'POST', '/mcmp-api/config', { rollbackLimit: 5, autoStart: true, provider: '', model: '' })
  check('T42 POST 返回 503', res.status === 503 && res.body.message.includes('不能保存'), JSON.stringify(res.body))
}

console.log('== T43 流水线运行中拒绝保存配置 ==')
{
  const h = makeHarness({
    behavior: (i, req) => (isExec(req) && execSub(req) === '0.1'
      ? { text: '上报状态: SUCCESS\n完成', delay: 200 }
      : allPass(i, req)),
  })
  const mark = h.calls.appends.length
  await start(h, '/loopbegin')
  check('T43 流水线已开始', await waitUntil(() => h.requests().length > 0))
  const res = await api(h, 'POST', '/mcmp-api/config', { rollbackLimit: 5, autoStart: true, provider: '', model: '' })
  check('T43 运行中保存返回 409', res.status === 409 && res.body.message.includes('运行中'), JSON.stringify(res.body))
  check('T43 运行中不写配置', h.calls.configEdits.length === 0)
  await api(h, 'POST', '/mcmp-api/abort')
  await settle(h, mark)
}

console.log('== T44 客户端注册插件页配置槽 ==')
{
  const fs = await import('node:fs')
  const vm = await import('node:vm')
  let factory
  const previousWindow = globalThis.window
  globalThis.window = { __ModuleLoader__: { load(options) { factory = options.factory } } }
  try {
    vm.runInThisContext(fs.readFileSync(new URL('../lib/client.js', import.meta.url), 'utf8'))
    const React = { createElement() { return null }, useState() { return [null, () => {}] }, useEffect() {} }
    const mod = factory((name) => (name === 'react' ? React : {}))
    const registrations = []
    const ctx = {
      effect(fn) { return fn() },
      slots: {
        inject(_name, register) { return register() },
        register(options) { registrations.push(options); return () => {} },
      },
    }
    mod.apply(ctx)
    check('T44 注册 plugins.bundle.config', registrations.some((r) => r.name === 'plugins.bundle.config' && r.key === 'dsh-mcmp'), JSON.stringify(registrations))
    check('T44 仍注册浮窗', registrations.some((r) => r.name === 'shell.overlay'))
  } finally {
    if (previousWindow === undefined) delete globalThis.window
    else globalThis.window = previousWindow
  }
}

console.log('== T45 没有认证能力时 API 拒绝访问 ==')
{
  const h = makeHarness({ noConnection: true })
  const state = await api(h, 'GET', '/mcmp-api/state')
  check('T45 无 peer/connection 时返回 503', state.status === 503, String(state.status))
}

console.log(failures === 0 ? '\n全部通过 ✓' : '\n' + failures + ' 项失败 ✗')
process.exit(failures === 0 ? 0 : 1)
