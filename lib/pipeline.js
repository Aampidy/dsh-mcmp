/**
 * dsh-mcmp · 数学建模竞赛自动化论文撰写系统 —— 论文写作主循环(Host)
 *
 * 五阶段 × 22 个子阶段:阶段零(初始化)→ 阶段一(EDA)→ 阶段二(建模)→
 * 阶段三(撰写)→ 阶段四(排版)。每个子阶段由子智能体执行,执行完先自检,
 * 再由中控台扫描验证;发现问题转评审决策模块按 P0-P3 评级,必要时阶段级回滚。
 *
 * 断点续跑:进度写入工作区内的隐藏文件 `.mcmp-progress.json`(只记已完成子阶段数),
 * 与 DSH 会话解耦,关闭/重启应用、换一个会话都能续跑;`--fresh` 或重置会把它清零。
 *
 * 聊天区的工作流卡片只使用 DSH 已声明的 `tool-workflow/*` 四种事件,
 * 不再向会话日志写入自定义事件类型(未声明类型会让会话日志无法被持久化层读取)。
 */
export const PER_ROUND = 22
// 同一阶段回滚上限(架构 3.7);入口模块解析 --rollback-limit 时使用同一默认值
export const DEFAULT_ROLLBACK_LIMIT = 10

const FLOW_NAME = '数学建模竞赛自动化论文撰写系统v3'
const INDEX_FILE = 'FILE_INDEX.yaml'
const LESSONS_FILE = 'ROLLBACK_LESSONS.yaml'
const TX_LOG = 'transactions.log'
const FINAL_PAPER = 'Final_Paper.md'
const DEPRECATED_DIR = 'deprecated/'
const PROGRESS_FILE = '.mcmp-progress.json'

// ---------- 统一质疑标准(架构 3.3) ----------
const DIM_STANDARD = [
  '【统一质疑标准(3.3,自检/扫描必须覆盖全部六个维度)】',
  '1. 逻辑自洽性:结论是否支持上一阶段假设?段落逻辑是否顺畅?编号体系是否一致?',
  '2. 模型合理性:是否符合常识?有无更优替代方案?模型复杂度与问题是否匹配?',
  '3. 数据敏感性:结论对数据变化是否过于敏感?关键假设放宽后是否稳定?',
  '4. 视觉合理性:图表是否清晰表达数据特征或模型结构?图表类型是否合理?可视化结果是否与数值结论一致?',
  '5. 规范符合性:LaTeX语法、Markdown格式、路径是否存在、引用编号是否连续?',
  '6. 教训对照:是否重复历史教训文件中的错误?逐条比对 AVOIDANCE_GUIDANCE。',
].join('\n')

// ---------- 视觉模块两阶段流程(架构 3.3) ----------
const VISION_FLOW = [
  '【视觉模块调用(涉及图表时,按两阶段流程执行)】',
  '第一阶段——详实描述:调用视觉模块对图表内容进行清晰、完整、有条理的自然语言描述(数据分布、拟合/对比关系、趋势方向与关键转折点、数据密度与重叠遮蔽、分组分离度、坐标轴与标注、视觉特征、背景信息与数据来源偏见、图表叙事与行动建议)。',
  '第二阶段——审阅与质疑:对视觉描述进行系统性质疑(描述合理性、上下文一致性、趋势审阅、密度与遮蔽审阅、分组审阅、背景偏见审阅、叙事与行动审阅、误导性识别、结论验证),发现问题纳入整体质疑结果按 3.4 评级处置。',
  '视觉模块不可用时,必须在产出与 _report.yaml 中标记"待人工确认"。',
].join('\n')

// ---------- 五阶段 × 22 子阶段(PROMPTS.md 三) ----------
const STAGES = [
  { key: '阶段零', name: '初始化', dir: 'stage_00_outputs', subs: [
    { id: '0.1', name: '创建目录', task: '创建标准化目录结构', outputs: 'config/、raw_data/、stage_XX_outputs/、deprecated/、code/、figures/', focusDims: '规范符合性', focusItems: '目录结构完整?权限正确?', vision: false },
    { id: '0.2', name: '加载数据', task: '读取竞赛附件数据', outputs: '数据加载报告(文件名、行数、列数、编码)', focusDims: '规范符合性、逻辑自洽性', focusItems: '完整读取?编码正确?隐藏Sheet?', vision: false },
    { id: '0.3', name: '初始化索引', task: '创建FILE_INDEX.yaml', outputs: '含PROJ-001和DATA-001记录', focusDims: '规范符合性', focusItems: '格式正确?准确记录所有初始文件?', vision: false },
    { id: '0.4', name: '初始化教训文件', task: '创建ROLLBACK_LESSONS.yaml', outputs: '空框架(LESSONS: [])', focusDims: '规范符合性', focusItems: '创建成功?格式正确?', vision: false },
  ] },
  { key: '阶段一', name: 'EDA', dir: 'stage_01_outputs', subs: [
    { id: '1.1', name: '清洗', task: '处理缺失值、异常值', outputs: '清洗后数据集(CSV)、清洗报告', focusDims: '逻辑自洽性、数据敏感性、教训对照', focusItems: '插补方法合理?剔除有依据?无未来信息?按3.3教训对照维度逐条比对AVOIDANCE_GUIDANCE', vision: false },
    { id: '1.2', name: '特征工程', task: '特征缩放、编码、新特征构造', outputs: '变换后数据集、特征工程报告', focusDims: '逻辑自洽性、模型合理性、教训对照', focusItems: '标准化方法合理?特征有业务意义?按3.3教训对照维度逐条比对AVOIDANCE_GUIDANCE', vision: false },
    { id: '1.3', name: 'EDA可视化', task: '生成EDA图表', outputs: '热力图、直方图、箱线图等', focusDims: '视觉合理性、规范符合性', focusItems: '图表清晰?类型合理?标尺标注单位?', vision: 'must' },
  ] },
  { key: '阶段二', name: '建模', dir: 'stage_02_outputs', subs: [
    { id: '2.1', name: '模型筛选', task: '根据问题类型筛选候选模型', outputs: '候选模型列表、适用性分析', focusDims: '模型合理性、逻辑自洽性、教训对照', focusItems: '模型贴切问题?考虑更优方案?按3.3教训对照维度逐条比对AVOIDANCE_GUIDANCE', vision: false },
    { id: '2.2', name: '模型建立', task: '建立数学模型,声明假设,推导公式', outputs: '假设清单、公式推导(含LaTeX)', focusDims: '逻辑自洽性、模型合理性、规范符合性', focusItems: '假设合理?推导正确?LaTeX语法正确?', vision: false },
    { id: '2.3', name: '模型求解', task: '编写代码,执行计算', outputs: '求解代码(/code/)、计算结果表', focusDims: '规范符合性、数据敏感性', focusItems: '代码可执行?结果合理?含注释?', vision: false },
    { id: '2.4', name: '图表生成', task: '生成数据对比图、结构示意图、流程图、结果可视化图', outputs: '图表文件(/stage_02_outputs/figures/),索引中有FILE_ID', focusDims: '视觉合理性、规范符合性', focusItems: '图表清晰表达?类型合理?坐标轴标注完整?无截断误导?', vision: 'must' },
    { id: '2.5', name: '检验与质疑', task: '按3.3标准对模型系统性质疑', outputs: '检验与质疑报告(含模板中的表格)', focusDims: '全部六个维度', focusItems: '覆盖六个质疑维度(逻辑自洽性、模型合理性、数据敏感性、视觉合理性、规范符合性、教训对照)?发现问题仅事实上报?报告本身作为阶段产出接受中控台扫描验证', vision: 'if',
      extra: '检验与质疑报告模板:\n# 检验与质疑报告\n## 1. 被质疑的模型/图表\n## 2. 质疑依据(表格:维度/检查结果/说明)\n## 3. 结论(是否发现严重问题,仅事实上报)\n## 4. 改进方向' },
  ] },
  { key: '阶段三', name: '撰写', dir: 'stage_03_outputs', subs: [
    { id: '3.1', name: '重述与背景', task: '撰写问题重述与背景', outputs: '/stage_03_outputs/01_problem_restatement.md', focusDims: '逻辑自洽性、教训对照', focusItems: '准确理解题目?背景充分?按3.3教训对照维度逐条比对AVOIDANCE_GUIDANCE', vision: false },
    { id: '3.2', name: '假设与符号', task: '撰写假设与符号说明', outputs: '/stage_03_outputs/02_assumptions.md', focusDims: '逻辑自洽性、规范符合性、教训对照', focusItems: '假设对应模型?符号清晰定义?按3.3教训对照维度逐条比对AVOIDANCE_GUIDANCE', vision: false },
    { id: '3.3', name: '建模与求解章节', task: '撰写建模与求解(含图表嵌入)', outputs: '/stage_03_outputs/03_modeling_solution.md', focusDims: '逻辑自洽性、规范符合性、视觉合理性', focusItems: '图表嵌入正确?编号与正文一致?图表在索引中存在?', vision: 'if' },
    { id: '3.4', name: '结果分析', task: '撰写结果分析与模型评价', outputs: '/stage_03_outputs/04_analysis.md', focusDims: '逻辑自洽性、数据敏感性、教训对照', focusItems: '分析充分?评价客观?按3.3教训对照维度逐条比对AVOIDANCE_GUIDANCE', vision: 'if' },
    { id: '3.5', name: '摘要', task: '撰写摘要(最后进行)', outputs: '/stage_03_outputs/05_abstract.md', focusDims: '逻辑自洽性、规范符合性', focusItems: '覆盖核心贡献?含关键数值?', vision: false },
    { id: '3.6', name: '参考文献', task: '整理参考文献', outputs: '/stage_03_outputs/06_references.md', focusDims: '规范符合性', focusItems: '编号连续?格式统一?', vision: false },
    { id: '3.7', name: '附录代码', task: '将/code/核心代码整理为附录', outputs: '/stage_03_outputs/07_appendix_code.md', focusDims: '规范符合性', focusItems: '代码完整?注释清晰?变量名与正文一致?引用的代码文件在索引中存在对应记录', vision: false,
      extra: '代码筛选标准:仅核心求解代码,排除测试/调试代码,单段≤100行。' },
  ] },
  { key: '阶段四', name: '排版', dir: 'stage_04_outputs', subs: [
    { id: '4.1', name: '合并', task: '合并各章节', outputs: '/stage_04_outputs/merged_draft.md', focusDims: '规范符合性', focusItems: '章节顺序正确?无遗漏?', vision: false },
    { id: '4.2', name: '修正路径', task: '修正图表路径', outputs: '/stage_04_outputs/merged_with_figures.md', focusDims: '规范符合性、视觉合理性', focusItems: '路径存在?引用格式正确?', vision: 'if' },
    { id: '4.3', name: '最终产出', task: '生成Final_Paper.md', outputs: '/Final_Paper.md', focusDims: '全部六个维度', focusItems: '格式符合6.1?引用正确?所有图表路径有效?编号连续?', vision: 'must' },
  ] },
]

const FLAT = []
STAGES.forEach((st, si) => { st.subs.forEach((_, ii) => { FLAT.push({ s: si, i: ii }) }) })
// 每阶段在 FLAT 中的起始下标(阶段级回滚与阶段打点用)
const STAGE_OFFSETS = []
{ let offset = 0; for (const st of STAGES) { STAGE_OFFSETS.push(offset); offset += st.subs.length } }
if (FLAT.length !== PER_ROUND) throw new Error('STAGES 子阶段数(' + FLAT.length + ')与 PER_ROUND(' + PER_ROUND + ')不一致')

// 执行失败重试(架构 3.8):初始 1 次 + 重试 3 次,指数退避
const DEFAULT_RETRY_DELAYS = [5000, 10000, 20000]
// 子智能体提供方:随 DSH 附带 spawn / fork 两种后端
const PROVIDER_NAMES = ['spawn', 'fork']

/**
 * 创建论文写作主循环实例。
 * @param {object} services 宿主服务:{ fs?, subagents, sandboxPolicy? } + 可选 retryBackoffMs(测试用)
 */
export function createPipeline({ fs, subagents, sandboxPolicy, retryBackoffMs }) {
  const RETRY_DELAYS = Array.isArray(retryBackoffMs) && retryBackoffMs.length > 0 ? retryBackoffMs : DEFAULT_RETRY_DELAYS

  function freshState() {
    return {
      status: 'idle', runId: '', total: 0, done: 0,
      agentLabel: '', logs: [], files: [], error: '',
      wsDir: '', startedAt: 0, endedAt: 0,
    }
  }
  let state = freshState()
  let active = null
  const recording = new Map()
  let stageDone = new Array(STAGES.length).fill(0)
  let supervisor = null
  let lastSandboxPolicy
  let progressWriteWarned = false

  // 宿主 fs 写入按会话的沙箱策略放行;没有策略时由后端使用部署默认值
  function policyFor(session) {
    if (!sandboxPolicy || typeof sandboxPolicy.resolve !== 'function') return undefined
    try { return sandboxPolicy.resolve({ session }) } catch (err) { return undefined }
  }

  function fmtTime(ts) {
    const d = new Date(ts)
    const p = (n) => (n < 10 ? '0' + n : String(n))
    return p(d.getHours()) + ':' + p(d.getMinutes()) + ':' + p(d.getSeconds())
  }

  function pushLog(m) {
    state.logs.push({ t: fmtTime(Date.now()), m })
    if (state.logs.length > 60) state.logs.splice(0, state.logs.length - 60)
  }

  function mintRunId() {
    return 'run-' + Date.now().toString(36) + '-' + Math.floor(Math.random() * 1679616).toString(36)
  }

  function pickProvider() {
    if (!subagents) return undefined
    for (const name of PROVIDER_NAMES) {
      try { if (subagents.getProvider(name)) return name } catch (err) { /* ignore */ }
    }
    return undefined
  }

  function sleep(ms, signal) {
    return new Promise((resolve) => {
      if (signal && signal.aborted) { resolve(); return }
      const timer = setTimeout(done, ms)
      function done() {
        clearTimeout(timer)
        if (signal) signal.removeEventListener('abort', done)
        resolve()
      }
      if (signal) signal.addEventListener('abort', done, { once: true })
    })
  }

  // ---------- 断点续跑:工作区内的进度文件 ----------
  async function readProgress(wsDir) {
    if (!fs || !wsDir) return 0
    try {
      const target = await fs.resolve(wsDir + '/' + PROGRESS_FILE)
      const data = JSON.parse(await fs.readText(target))
      const done = Number(data && data.done)
      return Number.isSafeInteger(done) && done > 0 && done <= PER_ROUND ? done : 0
    } catch (err) {
      return 0
    }
  }

  async function writeProgress(wsDir, done, policy, quiet = false) {
    if (!fs || !wsDir) return
    const value = Math.min(PER_ROUND, Math.max(0, Number.isSafeInteger(done) ? done : 0))
    try {
      const target = await fs.resolve(wsDir + '/' + PROGRESS_FILE)
      await fs.writeText(target, JSON.stringify({ done: value, updatedAt: Date.now() }) + '\n', undefined, undefined, policy)
    } catch (err) {
      // 首次启动时工作区目录可能还没由 0.1 创建,静默跳过;后续写入失败才提示
      if (!quiet && !progressWriteWarned) {
        progressWriteWarned = true
        pushLog('进度文件写入失败,断点续跑可能不准确(检查工作区写权限)')
      }
    }
  }

  async function clearProgress(wsDir, policy) {
    if (!wsDir) return false
    if (!fs) return true
    let target
    try {
      target = await fs.resolve(wsDir + '/' + PROGRESS_FILE)
      await fs.deleteFile(target, undefined, undefined, policy)
      return true
    } catch (err) {
      // 后端不支持删除时退化为写 0,保证下次启动不会误续跑
      if (target) {
        try {
          await fs.writeText(target, JSON.stringify({ done: 0, updatedAt: Date.now() }) + '\n', undefined, undefined, policy)
          return true
        } catch (err2) {
          // 文件本来就不存在(还没跑出 0.1)也算清空成功
          return (await fileState(target.displayPath || wsDir + '/' + PROGRESS_FILE)) === false
        }
      }
      return false
    }
  }

  // ---------- 事务日志(架构 3.8):尽力写入,失败静默 ----------
  async function txLog(args, line) {
    if (!fs || !args.wsDir) return
    try {
      const target = await fs.resolve(args.wsDir + '/' + TX_LOG)
      let prev = ''
      try { prev = await fs.readText(target) } catch (err) { /* 首次写入 */ }
      await fs.writeText(target, prev + line + '\n', undefined, undefined, args.sandboxPolicy)
    } catch (err) { /* 宿主 fs 不支持写入时忽略(面板日志仍可见) */ }
  }

  // ---------- 读取 _report.yaml(agent_id 与当前子阶段一致才有效) ----------
  async function readReportText(args, stage, expectId) {
    if (!fs || !args.wsDir) return null
    try {
      const target = await fs.resolve(args.wsDir + '/' + stage.dir + '/_report.yaml')
      const txt = await fs.readText(target)
      const m = /^\s*agent_id\s*:\s*(?:"([^"\r\n]+)"|'([^'\r\n]+)'|([^\s#]+))\s*$/m.exec(txt)
      const reportId = m && (m[1] || m[2] || m[3])
      if (reportId !== expectId) return false // 缺失或不匹配的 ID 都视为无效报告
      return txt
    } catch (err) {
      return null
    }
  }

  async function readReportStatus(args, stage, expectId) {
    const txt = await readReportText(args, stage, expectId)
    if (txt === false) return false
    if (!txt) return null
    const m = /^\s*status\s*:\s*"?([A-Z_]+)"?\s*$/m.exec(txt)
    const status = m && m[1]
    return ['SUCCESS', 'HAS_ISSUES', 'NEEDS_REVIEW'].includes(status) ? status : false
  }

  async function fileState(path) {
    if (!fs || !path) return null
    try {
      const target = await fs.resolve(path)
      const info = await fs.stat(target)
      return !!info && info.type === 'file'
    } catch (err) {
      return err && err.code === 'ENOENT' ? false : null
    }
  }

  async function listOutputs(args, stage) {
    if (!fs || !args.wsDir) return []
    try {
      const target = await fs.resolve(args.wsDir + '/' + stage.dir)
      const entries = await fs.listDir(target)
      return (entries || []).map((e) => e.name).slice(0, 40)
    } catch (err) {
      return []
    }
  }

  // 由已完成子阶段数还原各阶段计数(续跑时让面板阶段打点与总进度一致)
  function seedStageDone(done) {
    const counts = new Array(STAGES.length).fill(0)
    const upto = Math.min(Math.max(0, done | 0), PER_ROUND)
    for (let k = 0; k < upto; k++) {
      const flat = FLAT[k]
      if (flat) counts[flat.s] += 1
    }
    return counts
  }

  function snapshot() {
    const done = state.done
    const total = state.total
    const pct = total > 0 ? Math.min(100, Math.floor((done * 100) / total)) : 0
    let cur = null
    if (state.status === 'running' && total > 0 && done < total) {
      const flat = FLAT[done]
      const st = STAGES[flat.s]
      cur = { stageKey: st.key, stageIdx: flat.s, stageName: st.name, subIdx: flat.i, subName: st.subs[flat.i].name, subTotal: st.subs.length }
    }
    const stages = STAGES.map((st, si) => ({
      key: st.key, name: st.name, subTotal: st.subs.length,
      done: stageDone[si] || 0,
      active: cur !== null && cur.stageIdx === si,
    }))
    return {
      status: state.status, runId: state.runId, done, total, pct,
      stages, cur,
      supervisor: supervisor ? { ...supervisor, issues: { ...supervisor.issues } } : null,
      agentLabel: state.agentLabel,
      logs: state.logs.slice(-12), files: state.files.slice(0, 80),
      error: state.error, wsDir: state.wsDir,
      startedAt: state.startedAt, endedAt: state.endedAt,
    }
  }

  async function refreshFiles() {
    if (!fs || !state.wsDir) return
    try {
      const rootT = await fs.resolve(state.wsDir)
      const rootL = await fs.listDir(rootT)
      const files = []
      for (const entry of rootL) {
        if (files.length >= 80) break
        if (entry.name.startsWith('.')) continue
        files.push({ name: entry.name, type: entry.type === 'directory' ? 'dir' : 'file' })
        if (entry.type !== 'directory') continue
        try {
          const sub = await fs.listDir(entry.target)
          for (const se of sub) {
            if (files.length >= 80) break
            if (se.name.startsWith('.')) continue
            files.push({ name: entry.name + '/' + se.name, type: se.type === 'directory' ? 'dir' : 'file' })
          }
        } catch (err) { /* 子目录读取失败忽略 */ }
      }
      state.files = files
    } catch (err) { /* 目录尚不存在时忽略 */ }
  }

  // 执行Agent提示词(PROMPTS.md 2.1 / 2.2 + 三、各阶段配置)
  function visionNote(sub) {
    return sub.vision === 'must' ? '【视觉要求】本子阶段的图表必须按上方两阶段流程审阅。' : null
  }

  function problemBlock(args) {
    if (args.problem.kind === 'file') {
      return ['赛题原文文件: ' + args.problem.path + ' —— 先用文件工具读取全文,作为唯一赛题依据。']
    }
    if (args.problem.kind === 'files') {
      const [first, ...rest] = args.problem.paths
      return [
        '赛题原文文件: ' + first + ' —— 先用文件工具读取全文,作为唯一赛题依据。',
        ...rest.map((path) => '赛题附件: ' + path + ' —— 同样先读取;与赛题一起构成题目依据。'),
      ]
    }
    return ['赛题原文(已完整嵌入,请逐字精读):', args.problem.text]
  }

  function buildExecPrompt(args, stage, sub, si, ii, reportPath) {
    const p = []
    p.push('你是数学建模论文流水线的子阶段执行Agent。')
    p.push('')
    p.push('【约束】')
    p.push('1. ' + INDEX_FILE + ' 与 ' + LESSONS_FILE + ' 只读;仅引用 VALIDATED / FORCED_FINAL 文件,同阶段可读 STAGING,禁止跨阶段读取 STAGING。')
    p.push('2. 引用 FORCED_FINAL 文件时,说明系统接受了其已标注瑕疵,且不以此为阻断条件。')
    p.push('3. 只报告事实,不评级、不建议回滚;执行失败按重试机制处理。')
    p.push('')
    p.push('【当前子阶段】' + stage.key + ' · ' + sub.id + ' ' + sub.name)
    p.push('【任务目标】' + sub.task)
    p.push('【产出物要求】' + sub.outputs)
    p.push('【重点提示维度】' + sub.focusDims + '(其余维度仍须检查)')
    p.push('【重点检查项】' + sub.focusItems)
    p.push('【相关教训】完整读取 ' + LESSONS_FILE + ' 的 ACTIVE 与 RESOLVED 内容。')
    if (sub.extra) p.push('【补充要求】' + sub.extra)
    p.push('')
    p.push('【执行步骤】')
    p.push('1. 阅读 ' + INDEX_FILE + ',定位上游文件,核实状态后读取内容。')
    p.push('2. 执行任务并生成产出;生成最终产出前再次核实上游状态。若已变为 OBSOLETE,停止并上报;若为 FORCED_FINAL,说明已知瑕疵后继续。')
    p.push('3. 按下方六维度标准自检;涉及图表时执行视觉审阅。')
    p.push('4. 在产出目录写入 ' + reportPath + ',如实记录结果;无论有无问题都必须上报。')
    p.push('')
    p.push('【上报文件格式】')
    p.push('agent_id: "' + sub.id + '"')
    p.push('timestamp: "当前时间"')
    p.push('status: "SUCCESS | HAS_ISSUES | NEEDS_REVIEW"')
    p.push('issues:')
    p.push('  - problem: "问题描述(仅事实)"')
    p.push('    location: "发生位置"')
    p.push('    involved_files: ["FILE_ID"]')
    p.push('    impact: "影响范围"')
    p.push('(无问题时 issues 为空数组)')
    p.push('')
    p.push('【执行失败处理】非质量问题最多重试 3 次(指数退避: ' + RETRY_DELAYS.map((ms) => Math.round(ms / 1000) + 's').join('/') + ');仍失败则暂停流水线并写入 /' + TX_LOG + ',不计入回滚次数。')
    p.push('')
    p.push(DIM_STANDARD)
    p.push('')
    p.push(VISION_FLOW)
    const vn = visionNote(sub)
    if (vn) { p.push(''); p.push(vn) }
    p.push('')
    p.push('【Harness 上下文】')
    p.push('工作区(绝对路径): ' + args.wsDir + ' —— 所有读写都在该目录内。')
    problemBlock(args).forEach((line) => p.push(line))
    p.push('索引文件: ' + args.wsDir + '/' + INDEX_FILE + '(只读);教训文件: ' + args.wsDir + '/' + LESSONS_FILE + '(只读)')
    p.push('上报文件: ' + reportPath + '(必须写入,格式见上)')
    if (si === 0 && ii === 0) {
      p.push('本子阶段需创建标准目录: config/、raw_data/、stage_00_outputs/ 至 stage_04_outputs/、' + DEPRECATED_DIR + '、code/、figures/。')
    }
    p.push('论文文件不得出现流水线内部痕迹("FILE_INDEX"、"_report.yaml"、"中控台"、"子阶段"等),证据表述为"支撑材料/附录"。')
    p.push('回复第一行必须写「上报状态: SUCCESS|HAS_ISSUES|NEEDS_REVIEW」,与报告文件一致;结尾附不超过 200 字的完成摘要与产出路径。')
    return p.join('\n')
  }

  // 中控台·扫描验证模块提示词(PROMPTS.md 4.1)
  function buildScanPrompt(args, stage, sub, reportPath, outputFiles) {
    const p = []
    p.push('你是中控台的【扫描验证模块】。')
    p.push('【触发时机】执行Agent的 _report.yaml 状态为 SUCCESS 时启动。')
    p.push('【职责边界】只负责发现问题与初步评估,不修改、不删除、不自行处置;发现问题必须交评审决策模块。')
    p.push('')
    p.push('【待扫描产出】')
    p.push('- Agent ID: ' + sub.id + ' ' + sub.name)
    p.push('- 报告文件: ' + reportPath + '(先读取)')
    p.push('- 当前阶段: ' + stage.key + ' ' + stage.name)
    p.push('- 产出物: ' + (outputFiles.length > 0 ? outputFiles.join(', ') : '从索引文件定位 ' + stage.dir + '/ 下本次产出'))
    p.push('')
    p.push('【执行步骤】')
    p.push('1. 完整读取教训文件和索引,按索引定位产出;必要时登记 STAGING。更新索引状态前先执行 DAG 环检测。')
    p.push('2. 按下方六维度标准扫描产出;涉及图表时执行视觉审阅。')
    p.push('3. 发现问题时按 3.4 做初步评级并转交评审;全部通过时将索引更新为 VALIDATED,记录时间与当前阶段。')
    p.push('4. 跨阶段循环依赖警告写入 ' + args.wsDir + '/' + TX_LOG + ' 并阻断验证,等待人工处理。')
    p.push('5. 处理完成后将 ' + reportPath + ' 移入 deprecated/ 并加时间戳,避免误读旧报告。')
    p.push('')
    p.push(DIM_STANDARD)
    p.push('')
    p.push(VISION_FLOW)
    p.push('')
    p.push('【Harness 上下文】')
    p.push('工作区(绝对路径): ' + args.wsDir)
    p.push('索引文件: ' + args.wsDir + '/' + INDEX_FILE + '(扫描模块维护状态)')
    p.push('教训文件: ' + args.wsDir + '/' + LESSONS_FILE + '(只读,先完整读取)')
    p.push('发现循环依赖时将验证警告写入 ' + args.wsDir + '/' + TX_LOG + '。')
    p.push('回复第一行必须写「扫描结论: PASS|HAS_ISSUES」;随后输出 JSON:')
    p.push('{"module":"扫描验证模块","scan_result":"PASS|HAS_ISSUES","status_update":{"files_affected":["FILE_ID"],"new_status":"VALIDATED"},"issues_found":[{"file_id":"FILE_ID","problem":"问题描述","rating":"P0|P1|P2|P3","location":"具体位置"}]}')
    p.push('回复结尾附不超过 200 字总结。')
    return p.join('\n')
  }

  // 中控台·评审决策模块提示词(PROMPTS.md 5.1)
  function buildReviewPrompt(args, stage, source, issueText, countsText, limit) {
    const p = []
    p.push('你是中控台唯一的【评审决策模块】。')
    p.push('【触发时机】执行Agent上报 HAS_ISSUES / NEEDS_REVIEW,或扫描模块转交问题时。')
    p.push('【评级标准】P0 阻断级、P1 严重问题、P2 局部问题均回滚;P3 润色问题做定点修改。')
    p.push('')
    p.push('【P3 定点修改规则】')
    p.push('修改范围最多为 3 行代码、1 个句子或 3 个参数;超出范围默认升级 P2。只改问题直接涉及的内容,不重写整段或扩展范围。')
    p.push('STAGING 文件修改后升级为 VALIDATED;VALIDATED 文件保持不变。无法安全定位时标记"待人工P3修改"并继续。')
    p.push('')
    p.push('【问题】')
    p.push('来源: ' + source)
    p.push(issueText || '(问题报告缺失,请读取索引与教训文件核对当前阶段产出)')
    p.push('')
    p.push('【阶段回滚计数】' + countsText)
    p.push('【当前阶段】' + stage.key + ' ' + stage.name)
    p.push('')
    p.push('【评审步骤】')
    p.push('1. 阅读索引、DEPENDENCIES 链和教训文件,确定评级、根源阶段及受影响文件。')
    p.push('2. P3 执行上方定点修改规则;P0/P1/P2 按目标阶段计数处理:未达 ' + limit + ' 次则回滚,达到上限则标记 FORCED_FINAL。')
    p.push('3. 回滚时将根源阶段及之后产出移入 deprecated/,索引标记 OBSOLETE,递归处理失效依赖,并在重跑前写入去重后的教训。')
    p.push('4. NO_ACTION 时将本次产出在索引中标记 VALIDATED;处理完成后归档当前 _report.yaml。')
    p.push('')
    p.push('【Harness 上下文】')
    p.push('工作区(绝对路径): ' + args.wsDir)
    p.push('索引: ' + args.wsDir + '/' + INDEX_FILE + '(读取全文并维护文件状态)')
    p.push('教训: ' + args.wsDir + '/' + LESSONS_FILE + '(回滚前查重;已有同根因 ACTIVE 教训时更新 TIMESTAMP 和 AFFECTED_STAGES)')
    p.push('将需回滚的产出移入 ' + args.wsDir + '/' + DEPRECATED_DIR + ' 由你使用文件工具执行;回滚计数和重跑调度由宿主代码维护。')
    p.push('')
    p.push('回复第一行必须写「决策: ROLLBACK|P3_FIX|NO_ACTION」;随后输出 JSON:')
    p.push('{"module":"评审决策模块","rating":"P0|P1|P2|P3","decision":"ROLLBACK|P3_FIX|NO_ACTION","rollback_target":"阶段X|null","reasoning":"...","root_cause_stage":"阶段X|null","affected_files":["FILE_ID"],"p3_fix":{"fixed":true,"files_modified":["FILE_ID"],"status_change":"STAGING→VALIDATED|保持不变|null","fix_summary":"...","deferred_to_human":false},"lesson_written":true,"lesson_id":"LSN-XXX|null","lesson_deduplicated":true,"stage_rollback_counts_after":{"阶段X":1}}')
    p.push('回复结尾附不超过 200 字总结。')
    return p.join('\n')
  }

  // 兜底定稿(防崩溃优先:不论成败都产出一版 Final_Paper.md)
  function buildFinalizePrompt(args, reason) {
    const p = []
    p.push('你正在参与「全国大学生数学建模竞赛论文」自动化撰写系统的**兜底定稿**环节。此前流水线提前结束(原因:' + reason + '),但交付要求是"不论最终结果如何,都必须产出一版完整的论文"。现在由你仅凭现有文件完成这个承诺。')
    p.push('')
    p.push('【工作区(绝对路径)】' + args.wsDir + ' —— 所有读写都在该目录内。')
    problemBlock(args).forEach((line) => p.push(line))
    p.push('')
    p.push('【现有材料(全部先读,能用的必须用)】')
    p.push('- 索引 ' + INDEX_FILE + ' 与教训文件 ' + LESSONS_FILE + '(只读,定位各阶段产出物与已知问题;以索引最新状态为准)')
    p.push('- stage_00_outputs/ ~ stage_04_outputs/ 下各子阶段产出(章节、报告、图表、清洗/变换数据)')
    p.push('- code/ 下求解代码、figures/ 与各阶段 figures 下全部图表(论文插图用相对路径引用)')
    p.push('')
    p.push('【任务(必须完成)】')
    p.push('1. 若 stage_04_outputs/ 已有完整 merged_with_figures.md 或 ' + FINAL_PAPER + ':以其为底稿做最终校对后写入 ' + FINAL_PAPER + ';否则依据上述全部材料从头撰写完整论文,写入 ' + FINAL_PAPER + '。')
    p.push('2. ' + FINAL_PAPER + ' 必须是可直接提交的完整 Markdown:标题、摘要(含关键词)、问题重述与背景、假设与符号说明、建模与求解(公式编号、图表嵌入)、结果分析与模型评价、参考文献、附录(程序清单);公式行间 $$...$$、行内 $...$,图表 ![描述](./path.png),表格 GFM,参考文献 [1](架构 6.1)。')
    p.push('3. 全文不得出现流水线内部痕迹(索引/教训/_report.yaml/中控台/子阶段等)与参赛者信息;数值只采用各阶段已验证结论,材料不足处明确标注"待补充"并给出推导,严禁编造。')
    p.push('4. 将《提交材料清单》与《遗留问题清单》(教训文件中 ACTIVE 教训、待人工P3修改、未闭环问题)写入 stage_04_outputs/ 的一节或单独文件,供使用者参考,不得进入论文正文。')
    p.push('5. 回复结尾附不超过 200 字总结。')
    return p.join('\n')
  }

  function appendRec(runId, session, type, data) {
    const rec = recording.get(runId)
    if (!rec || !rec.ok) return false
    try {
      session.append(type, data)
      return true
    } catch (err) {
      rec.ok = false
      return false
    }
  }

  function finishRun(runId, stopReason, errorMsg) {
    const rec = recording.get(runId)
    if (rec) {
      if (rec.ok) {
        try { rec.session.append('tool-workflow/run-end', { runId, stopReason }) } catch (err) { /* ignore */ }
      }
      recording.delete(runId)
    }
    if (state.runId === runId) {
      state.status = stopReason
      state.endedAt = Date.now()
      if (stopReason === 'error') state.error = errorMsg || '流水线执行出错'
      if (stopReason === 'cancelled') state.error = '已被用户中止(兜底定稿已尝试生成)'
      state.agentLabel = ''
      if (supervisor) supervisor.module = null
    }
    void refreshFiles()
  }

  function doAbort(reason) {
    if (!active) return { ok: false, reason: '没有运行中的流水线' }
    try { active.controller.abort(new Error(reason || '用户在进度面板中中止')) } catch (err) { /* ignore */ }
    return { ok: true }
  }

  async function doReset(options) {
    if (state.status === 'running') return { ok: false, reason: '流水线运行中,不能重置' }
    const wsDir = (options && options.wsDir) || state.wsDir
    const policy = (options && options.sandboxPolicy) || lastSandboxPolicy
    // 空闲且还没有工作区状态时没有进度可清,直接视为成功
    const cleared = wsDir ? await clearProgress(wsDir, policy) : true
    if (!cleared) return { ok: false, reason: '进度文件没能清空(当前沙箱可能禁止写入),请切到可写模式后重试' }
    state = freshState()
    active = null
    stageDone = new Array(STAGES.length).fill(0)
    supervisor = null
    lastSandboxPolicy = undefined
    progressWriteWarned = false
    return { ok: true }
  }

  // 启动一个子智能体并返回 { outcome, text }
  async function runChild(provider, agent, controller, label, promptText, onStarted, agentOptions) {
    let child = null
    try {
      child = await subagents.startActivation({
        provider,
        label,
        prompt: [{ type: 'text', text: promptText }],
        parent: agent,
        signal: controller.signal,
        delivery: 'caller',
        ...(agentOptions && agentOptions.provider && agentOptions.model ? { agentOptions } : {}),
      })
      if (onStarted) { try { onStarted(child) } catch (err) { /* ignore */ } }
      const res = await child.result
      const text = Array.isArray(res.output)
        ? res.output.filter((b) => b && b.type === 'text').map((b) => b.text).join('')
        : ''
      // 只有 controlling signal 被中止才算用户取消;子任务自己被 provider 中止按失败重试
      const outcome = res.stopReason === 'completed' ? 'completed' : controller.signal.aborted ? 'cancelled' : 'failed'
      return { outcome, text: text || '' }
    } catch (err) {
      return { outcome: controller.signal.aborted ? 'cancelled' : 'failed', text: '', err }
    } finally {
      if (child) { try { await child.dispose() } catch (err) { /* ignore */ } }
    }
  }

  // ---------- Host 侧编排器:五阶段 × 中控台双模块,含回滚/锁定/重试/兜底 ----------
  async function runPipeline(runId, session, agent, args, controller) {
    let cancelled = false
    let finalizationResolved = false
    let stopReason = 'completed'
    let errorMsg
    const provider = pickProvider()
    if (!provider) {
      finishRun(runId, 'error', '没有可用的子智能体提供方(需要 spawn 或 fork 后端)')
      if (active && active.runId === runId) active = null
      return
    }
    const limit = Number.isSafeInteger(args.rollbackLimit) && args.rollbackLimit >= 1 ? args.rollbackLimit : DEFAULT_ROLLBACK_LIMIT
    const stageCounts = {}
    const issues = { P0: 0, P1: 0, P2: 0, P3: 0 }
    supervisor = { module: null, rollbackCount: 0, rollbackLimit: limit, forcedFinal: false, issues }
    let totalRollbacks = 0
    let attemptSeq = 0

    async function spawn(label, phase, promptText) {
      attemptSeq += 1
      const seq = attemptSeq
      let started = false
      const res = await runChild(provider, agent, controller, label, promptText, (child) => {
        started = true
        appendRec(runId, session, 'tool-workflow/agent-start', { runId, seq, label, phase, childId: String(child.childId) })
      }, args.agentOptions)
      if (started) appendRec(runId, session, 'tool-workflow/agent-end', { runId, seq, outcome: res.outcome })
      return res
    }

    // 执行失败处理(架构 3.8):重试 3 次指数退避,全失败暂停人工介入,不计入回滚计数器
    async function runAgent(kindName, label, phase, promptText) {
      state.agentLabel = label
      let last = null
      for (let attempt = 0; attempt <= RETRY_DELAYS.length; attempt++) {
        if (controller.signal.aborted) return { outcome: 'cancelled', text: '' }
        const res = await spawn(label, phase, promptText)
        if (res.outcome === 'completed') return res
        last = res
        if (controller.signal.aborted) return { outcome: 'cancelled', text: '' }
        if (attempt < RETRY_DELAYS.length) {
          const ms = RETRY_DELAYS[attempt]
          pushLog(kindName + '执行失败,' + Math.round(ms / 1000) + 's 后重试(' + (attempt + 1) + '/' + RETRY_DELAYS.length + ')')
          await sleep(ms, controller.signal)
        }
      }
      pushLog(kindName + '重试 ' + RETRY_DELAYS.length + ' 次仍失败,流水线暂停,请人工介入(不计入回滚计数器)')
      await txLog(args, fmtTime(Date.now()) + ' [执行失败] ' + kindName + '(' + label + ') 重试' + RETRY_DELAYS.length + '次仍失败,流水线暂停,人工介入')
      return { outcome: 'failed', text: (last && last.text) || '' }
    }

    let cursor = args.startIndex || 0
    while (cursor < PER_ROUND) {
      if (controller.signal.aborted) { cancelled = true; break }
      const flat = FLAT[cursor]
      const si = flat.s
      const sub = STAGES[si].subs[flat.i]
      const stage = STAGES[si]
      const execLabel = stage.key + '·' + sub.id + ' ' + sub.name
      const reportPath = args.wsDir + '/' + stage.dir + '/_report.yaml'
      pushLog('开始: ' + execLabel)

      // ---- ① 流水线执行Agent ----
      const exec = await runAgent('执行Agent', execLabel, stage.key + ' ' + stage.name, buildExecPrompt(args, stage, sub, si, flat.i, reportPath))
      if (exec.outcome === 'cancelled') { cancelled = true; break }
      if (exec.outcome !== 'completed') {
        stopReason = 'error'
        errorMsg = '执行Agent连续失败(含重试),流水线暂停,请人工介入(架构 3.8,不计入回滚计数器)'
        break
      }

      // ---- 读取 _report.yaml 上报状态(文件优先,回复第一行兜底) ----
      let reportStatus = await readReportStatus(args, stage, sub.id)
      if (reportStatus === false) {
        stopReason = 'error'
        errorMsg = '执行Agent的 _report.yaml 缺少当前子阶段的 agent_id 或有效 status,流水线暂停'
        pushLog(errorMsg)
        break
      }
      if (reportStatus === null) {
        const m = /上报状态[:：]\s*(SUCCESS|HAS_ISSUES|NEEDS_REVIEW)/.exec(exec.text || '')
        reportStatus = m ? m[1] : null
      }
      if (reportStatus === null) pushLog('未读取到 _report.yaml 上报,按 SUCCESS 处理并交扫描验证模块复核')

      // ---- ② 中控台:SUCCESS → 扫描验证模块;HAS_ISSUES/NEEDS_REVIEW → 评审决策模块 ----
      let needReview = reportStatus !== null && reportStatus !== 'SUCCESS'
      let issueText = ''
      if (needReview) {
        const repTxt = await readReportText(args, stage, sub.id)
        issueText = (repTxt || exec.text || '').slice(0, 2000)
      }
      if (!needReview) {
        supervisor.module = '扫描验证模块'
        const outputs = await listOutputs(args, stage)
        const scan = await runAgent('扫描验证模块', '中控台·扫描验证·' + sub.id, '中控台·扫描验证', buildScanPrompt(args, stage, sub, reportPath, outputs))
        if (scan.outcome === 'cancelled') { cancelled = true; break }
        if (scan.outcome !== 'completed') {
          stopReason = 'error'
          errorMsg = '扫描验证模块连续失败(含重试),流水线暂停,请人工介入(架构 3.8,不计入回滚计数器)'
          break
        }
        const verdict = ((/扫描结论[:：]\s*(PASS|HAS_ISSUES)/.exec(scan.text || '') || [])[1]) || 'HAS_ISSUES'
        pushLog('扫描验证: ' + (verdict === 'PASS' ? '通过,索引已更新为 VALIDATED' : '发现问题,转交评审决策模块'))
        if (verdict !== 'PASS') {
          needReview = true
          issueText = '扫描验证模块发现问题(转交评审决策模块):\n' + (scan.text || '').slice(0, 2000)
        }
      }

      // ---- ③ 中控台:评审决策模块(唯一评级机构) ----
      if (needReview) {
        supervisor.module = '评审决策模块'
        const countsText = STAGES.map((st, idx) => st.key + ': ' + (stageCounts[idx] || 0) + ' 次').join(', ')
        const source = issueText.indexOf('扫描验证模块发现问题') === 0 ? '扫描验证模块转交' : 'Agent上报'
        const review = await runAgent('评审决策模块', '中控台·评审决策·' + sub.id, '中控台·评审决策', buildReviewPrompt(args, stage, source, issueText, countsText, limit))
        if (review.outcome === 'cancelled') { cancelled = true; break }
        if (review.outcome !== 'completed') {
          stopReason = 'error'
          errorMsg = '评审决策模块连续失败(含重试),流水线暂停,请人工介入(架构 3.8,不计入回滚计数器)'
          break
        }
        const txt = review.text || ''
        const rating = (/评级[:：]\s*(P[0-3])/.exec(txt) || /"rating"\s*:\s*"(P[0-3])"/.exec(txt) || [])[1]
        const decision = (/决策[:：]\s*(ROLLBACK|P3_FIX|NO_ACTION)/.exec(txt) || /"decision"\s*:\s*"(ROLLBACK|P3_FIX|NO_ACTION)"/.exec(txt) || [])[1]
        if (!rating || !decision) {
          stopReason = 'error'
          errorMsg = '评审决策模块缺少有效评级或决策,流水线暂停且未推进当前子阶段'
          pushLog(errorMsg)
          break
        }
        issues[rating] += 1
        pushLog('评审决策: ' + rating + ' · ' + decision + (decision === 'P3_FIX' && /"deferred_to_human"\s*:\s*true/.test(txt) ? ' · 已标记待人工P3修改' : ''))
        if (decision === 'ROLLBACK') {
          const targetKey = (/回滚目标[:：]\s*(阶段[零一二三四])/.exec(txt) || /"rollback_target"\s*:\s*"(阶段[零一二三四])"/.exec(txt) || [])[1]
          const found = targetKey ? STAGES.findIndex((st) => st.key === targetKey) : -1
          // 回滚目标只允许当前阶段或更早阶段;解析失败或指向未来阶段时保守回滚到当前阶段
          const targetIdx = found >= 0 && found <= si ? found : si
          if ((stageCounts[targetIdx] || 0) >= limit) {
            // 已锁定:回滚请求降级为 P3 处理,继续推进
            pushLog('评审决策: 回滚目标 ' + STAGES[targetIdx].key + ' 已 FORCED_FINAL 锁定,本次降级为 P3 处理,继续推进')
          } else {
            stageCounts[targetIdx] = (stageCounts[targetIdx] || 0) + 1
            totalRollbacks += 1
            supervisor.rollbackCount = totalRollbacks
            if (stageCounts[targetIdx] >= limit) {
              supervisor.forcedFinal = true
              pushLog('强制锁定: ' + STAGES[targetIdx].key + ' 回滚已达 ' + limit + ' 次,状态 FORCED_FINAL,请人工介入(问题降级为 P3 处理,流水线继续推进)')
              await txLog(args, fmtTime(Date.now()) + ' [强制锁定] ' + STAGES[targetIdx].key + ' 回滚≥' + limit + ' 次,FORCED_FINAL,通知人工')
            } else {
              cursor = STAGE_OFFSETS[targetIdx]
              pushLog('阶段级回滚: 根源定位 ' + STAGES[targetIdx].key + ',删除该阶段及之后全部产出(评审决策模块已执行物理删除),从该阶段重跑(第 ' + stageCounts[targetIdx] + ' 次回滚)')
              state.done = cursor
              for (let k = targetIdx; k < stageDone.length; k++) stageDone[k] = 0
              supervisor.module = null
              await writeProgress(args.wsDir, cursor, args.sandboxPolicy)
              continue // 回滚重跑,不记子阶段完成
            }
          }
        }
      }
      supervisor.module = null

      // ---- 子阶段通过:推进游标、落进度 ----
      stageDone[si] = (stageDone[si] || 0) + 1
      if (sub.id === '4.3') {
        const paperState = await fileState(args.wsDir + '/' + FINAL_PAPER)
        finalizationResolved = paperState !== false
        if (paperState === false) {
          pushLog('4.3 未找到 ' + FINAL_PAPER + ',结束时执行兜底定稿')
        } else if (paperState === null) {
          stopReason = 'error'
          errorMsg = '4.3 已完成,但当前环境无法核验 ' + FINAL_PAPER + ' 是否落盘'
          pushLog(errorMsg)
        }
      }
      cursor += 1
      state.done = cursor
      await writeProgress(args.wsDir, cursor, args.sandboxPolicy)
      void refreshFiles()
      pushLog('完成: ' + execLabel)
    }

    if (cancelled) { stopReason = 'cancelled'; errorMsg = '已被用户中止' }
    // ---------- 兜底定稿:流程未确认最终论文时补一次 ----------
    if (!finalizationResolved) {
      pushLog('正在执行兜底定稿:生成 ' + FINAL_PAPER + '(不论前序结果如何)')
      state.agentLabel = '兜底·论文定稿'
      const freshController = new AbortController()
      // 把兜底定稿的控制器登记为当前活跃控制器,否则面板「中止」与 /loopabort 无法中止兜底定稿
      if (active && active.runId === runId) active.controller = freshController
      const reason = stopReason === 'cancelled' ? '用户中止' : stopReason === 'error' ? errorMsg : '正常流程已结束但最终产出未完成'
      const fres = await runChild(provider, agent, freshController, '兜底·论文定稿(不论成败)', buildFinalizePrompt(args, reason), undefined, args.agentOptions)
      if (fres.outcome === 'completed') {
        const paperState = await fileState(args.wsDir + '/' + FINAL_PAPER)
        if (paperState === true) {
          pushLog('兜底定稿完成: ' + FINAL_PAPER + ' 已生成')
        } else if (paperState === false) {
          pushLog('兜底定稿报告完成,但未找到 ' + FINAL_PAPER)
          if (stopReason === 'completed') {
            stopReason = 'error'
            errorMsg = '兜底定稿未产出 ' + FINAL_PAPER
          }
        } else {
          pushLog('兜底定稿报告完成,但当前环境无法核验 ' + FINAL_PAPER + ' 是否落盘')
          if (stopReason === 'completed') {
            stopReason = 'error'
            errorMsg = '兜底定稿已报告完成,但当前环境无法核验 ' + FINAL_PAPER + ' 是否落盘'
          }
        }
      } else {
        pushLog('兜底定稿未能完成: ' + (fres.text || '').trim().slice(0, 80) + ' —— 请查看工作区已有成果')
        if (fres.outcome === 'cancelled') {
          stopReason = 'cancelled'
          errorMsg = '已被用户中止(兜底定稿未完成)'
        } else if (stopReason === 'completed') {
          stopReason = 'error'
          errorMsg = '流水线子阶段已完成,但兜底定稿生成失败'
        }
      }
    }
    finishRun(runId, stopReason, errorMsg)
    if (active && active.runId === runId) active = null
  }

  // 启动一次运行:初始化状态、写工作流卡片、后台执行(立即返回)
  async function start({ session, agent, args, resumeCount, explicitModel, configuredModel, sandboxPolicy: resolvedPolicy }) {
    args.startIndex = resumeCount
    args.sandboxPolicy = resolvedPolicy || policyFor(session)
    lastSandboxPolicy = args.sandboxPolicy
    progressWriteWarned = false
    const runId = mintRunId()
    recording.set(runId, { session, ok: true })
    state = freshState()
    state.status = 'running'
    state.runId = runId
    state.total = PER_ROUND
    state.done = resumeCount
    state.startedAt = Date.now()
    state.wsDir = args.wsDir
    stageDone = seedStageDone(resumeCount)
    const limit = Number.isSafeInteger(args.rollbackLimit) && args.rollbackLimit >= 1 ? args.rollbackLimit : DEFAULT_ROLLBACK_LIMIT
    supervisor = { module: null, rollbackCount: 0, rollbackLimit: limit, forcedFinal: false, issues: { P0: 0, P1: 0, P2: 0, P3: 0 } }
    const controller = new AbortController()
    active = { runId, controller }
    try {
      session.append('tool-workflow/run-start', { runId, name: FLOW_NAME })
    } catch (err) {
      recording.delete(runId)
    }
    await writeProgress(args.wsDir, resumeCount, args.sandboxPolicy, true)
    pushLog('流水线已启动: 五阶段 ' + PER_ROUND + ' 个子阶段(扫描验证 + 评审决策;回滚上限 ' + limit + ' 次),输出目录 ' + args.wsDir + (resumeCount > 0 ? '(断点续跑:从第 ' + (resumeCount + 1) + ' 个继续)' : ''))
    if (explicitModel && args.agentOptions) pushLog('子任务模型: ' + args.agentOptions.provider + '/' + args.agentOptions.model + '(--model 显式指定)')
    else if (configuredModel && args.agentOptions) pushLog('子任务模型: ' + args.agentOptions.provider + '/' + args.agentOptions.model + '(插件页配置)')
    else if (args.agentOptions) pushLog('子任务模型: 跟随父对话当前选择 ' + args.agentOptions.provider + '/' + args.agentOptions.model)
    else pushLog('子任务模型: 继承父会话路由(未读取到右下角模型选择)')
    void refreshFiles()
    void runPipeline(runId, session, agent, args, controller).catch((err) => {
      pushLog('流水线异常: ' + String((err && err.message) || err))
      finishRun(runId, 'error', '流水线异常: ' + String((err && err.message) || err))
      if (active && active.runId === runId) active = null
    })
  }

  return {
    // 是否正在运行
    isRunning: () => state.status === 'running',
    // 当前是否有可用的子智能体提供方(入口在启动前校验)
    hasProvider: () => !!pickProvider(),
    // 当前进度百分比
    progressPercent: () => (state.total > 0 ? Math.floor((state.done * 100) / state.total) : 0),
    // 读取工作区进度(入口模块据此决定起始子阶段)
    readProgress,
    // 进度快照(供 /mcmp-api/state 与 /loopstatus)
    snapshot,
    // 启动一次运行
    start,
    // 中止运行中的流水线
    abort: doAbort,
    // 清空状态与工作区进度
    reset: doReset,
  }
}
