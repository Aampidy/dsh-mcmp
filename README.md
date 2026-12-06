# dsh-mcmp

DeepSeek Harness 的 Cordis 插件,做全国大学生数学建模竞赛的论文流水线:粘贴赛题,再发一条 `/loopbegin`,后面的活它自己跑——中控台加五个阶段(初始化 → EDA → 建模 → 撰写 → 排版),一共 22 个子阶段,全部由子智能体执行。每个子阶段跑完先自检,再由中控台扫描验证或评审决策,问题按 P0-P3 分级,该回滚的回滚、该定点改的定点改。进度在右下角浮窗里看。

**不管跑成什么样,最后都会尝试落一份完整的 Markdown 论文:`Final_Paper.md`。**

流程设计见 `ARCHITECTURE.md`,各子智能体的提示词模板见 `PROMPTS.md`(主循环按它逐段拼提示词)。

## 安装

要求 DSH **0.2.2-rc.5 起的 0.2.x**(`package.json` 的 `engines.dsh` 声明了这个兼容范围;0.2.0 的命令/子智能体接口不同,装上也跑不起来)。

> **从 3.1.x 升级**:旧版会把 `tool-workflow/substage-done`、`tool-workflow/rollback`、`tool-workflow/mcmp-reset` 写进会话日志;这些事件在当前 DSH 里没有声明,可能让旧会话无法重新打开。3.2.0 起不再写这些事件,旧会话打不开时请新建会话继续使用(工作区成果还在)。旧版的会话续跑记录也不再读取,新进度从工作区 `.mcmp-progress.json` 开始记。

### 桌面版(推荐)

1. 左侧栏打开 **Plugins**;
2. 点 **Add plugin**(或箭头 → **Install a third-party plugin**);
3. 包名填 `dsh-mcmp`,本地开发则填仓库的绝对路径;
4. 安装完成后确认 bundle 已启用;如果提示需要重启,重启应用。

验证:Plugins 列表里能看到「数学建模竞赛论文流水线」;在会话里发 `/loopstatus` 有返回;浏览器打开当前 DSH Web 地址下的 `/mcmp-api/state`(本机常为 `http://127.0.0.1:2047/mcmp-api/state`)返回 JSON。

### CLI(web profile)

```powershell
dsh plugin --profile web add dsh-mcmp   # 安装
dsh web                                 # 启动
```

> CLI 自身也要 0.2.2-rc.5+;`dsh --version` 低于该版本时先升级 `@deepseek-ai/dsh`,否则命令/子智能体接口不兼容。

升级、卸载:

```powershell
dsh plugin --profile web add dsh-mcmp@latest
dsh plugin --profile web remove dsh-mcmp
```

已安装的第三方 bundle 也可以在 Plugins 页面用 **Versions → Update** 升级。

> npm 上的版本以 registry 为准。仓库版本高于已发布版本时,先用上面的本地目录方式安装测试,发布后再用包名安装。

### 本地开发

```powershell
dsh plugin --profile web add link:D:\WorkProjects\dsh-plugins\dsh-mcmp
```

桌面版直接在 **Add plugin** 里填本地目录。改完代码需要重新加载:Host 侧重启应用,Client 侧刷新页面。

## 用法

1. 把赛题完整粘进对话框发出去;
2. 再发一条 `/loopbegin`;
3. 看右下角浮窗(阶段打点、中控台、回滚、日志、产出文件)和聊天区的工作流卡片。

`/loopbegin` 可以带参数:

| 参数 | 作用 |
|---|---|
| `--rollback-limit=N` | 同一阶段回滚上限,默认 10,可填 1~99;到顶就强制锁定 |
| `--from 题目.txt` | 从文件读赛题,文件名带空格或中文都行,也支持 `--from=题目.txt` |
| `--fresh` | 忽略工作区进度,从头重跑 |
| `--model 提供商/模型` | 显式指定子任务模型,也可拆成 `--provider` 和 `--model` |

一般不需要 `--model`:子任务默认跟随你在对话右下角选的模型,每次启动时读一次当前选择;读不到就不传模型参数,由子智能体继承父会话路由。

辅助命令:`/loopstatus` 看进度,`/loopabort` 中止(已产出的成果都留着),`/loopreset` 清空工作区进度,下次 `/loopbegin` 从头开始。浮窗上的「重置(全新开始)」和 `/loopreset` 是一回事。

`/loopbegin` 必须作为斜杠命令发送,由 DSH 的命令系统执行,不会进入模型;消息正文里出现 `/loopbegin` 不会触发。

## 流水线

| 阶段 | 子阶段 | 主要产出 |
|---|---|---|
| 阶段零 初始化 | 0.1 创建目录 · 0.2 加载数据 · 0.3 初始化索引 · 0.4 初始化教训文件 | `config/`、`raw_data/`、`FILE_INDEX.yaml`、`ROLLBACK_LESSONS.yaml` |
| 阶段一 EDA | 1.1 清洗 · 1.2 特征工程 · 1.3 EDA可视化 | 清洗/变换后的数据、EDA 图表和报告 |
| 阶段二 建模 | 2.1 模型筛选 · 2.2 模型建立 · 2.3 模型求解 · 2.4 图表生成 · 2.5 检验与质疑 | 假设与公式推导、`code/` 求解代码、模型图表、检验质疑报告 |
| 阶段三 撰写 | 3.1 重述与背景 · 3.2 假设与符号 · 3.3 建模与求解 · 3.4 结果分析 · 3.5 摘要 · 3.6 参考文献 · 3.7 附录代码 | `stage_03_outputs/01~07` 各章节 |
| 阶段四 排版 | 4.1 合并 · 4.2 修正路径 · 4.3 最终产出 | `merged_draft.md`、`merged_with_figures.md`、`Final_Paper.md` |

每个子阶段完成后,执行 Agent 会按同一套六维度标准(逻辑自洽性、模型合理性、数据敏感性、视觉合理性、规范符合性、教训对照)先自检,写一份 `_report.yaml`;中控台看报告决定是走扫描验证还是走评审决策。

中控台是唯一的评级机构。P0/P1/P2 顺着 `DEPENDENCIES` 找到根源阶段做阶段级回滚:产出物理移进 `deprecated/`,索引状态置 `OBSOLETE`,教训写进 `ROLLBACK_LESSONS.yaml`,然后重跑。P3 直接定点改,最多 3 行代码、1 个句子或 3 个参数。同一阶段回滚到上限次数就锁成 `FORCED_FINAL` 并通知人工,剩下的问题降级按 P3 处理——这条兜底是为了保证论文一定出得来。

涉及到图表或视觉判断的子阶段会由子智能体按自己的工具列表调用视觉模块:先让它把图表描述清楚,再对描述做一轮系统性质疑。视觉模块用不了就在产出和 `_report.yaml` 里标「待人工确认」。宿主不再探测有没有识图插件。

执行失败和回滚不是一回事。失败(比如子智能体调用出错)按 5s/10s/20s 退避重试 3 次,仍然失败就停下来等人工,不占回滚计数,记录写进 `transactions.log`。

## 断点续跑

流水线把已完成子阶段数写进工作区根目录的隐藏文件 `.mcmp-progress.json`(不放进会话日志,也不参与论文)。下次 `/loopbegin` 读它,从断点继续;关闭应用、换一个会话都能接上。`--fresh`、`/loopreset` 和浮窗「重置」会把它清零。同一工作区里两个会话共享这一份进度。

进度文件只记数字,不能替代 `deprecated/`、索引和教训文件;断点续跑依赖这些文件还在。

## 输出目录

工作区下建一个 `数学建模流水线/`:

```
数学建模流水线/
├── .mcmp-progress.json        # 断点续跑游标(隐藏文件,可删)
├── config/                    # 项目配置(Project_Config.yaml 等)
├── raw_data/                  # 原始数据
├── FILE_INDEX.yaml            # 索引:全部产出物的位置/状态/依赖
├── ROLLBACK_LESSONS.yaml      # 教训文件,执行 Agent 启动必须完整读一遍
├── transactions.log           # 事务日志:执行失败、强制锁定、DAG 阻断
├── stage_00_outputs/          # 阶段零产出(含 _report.yaml)
├── stage_01_outputs/          # 阶段一产出(清洗/特征/EDA 图表与报告)
├── stage_02_outputs/          # 阶段二产出(建模文档、code、figures)
├── stage_03_outputs/          # 阶段三产出(01~07 各章节 Markdown)
├── stage_04_outputs/          # 阶段四产出(合并稿、修正稿)
├── code/                      # 建模求解核心代码(附录代码从这里挑)
├── figures/                   # 全部图表
├── deprecated/                # 回滚废弃的文件,只移不删;比赛结束后可以自己清
└── Final_Paper.md             # 最终论文,无论成败都会尝试生成
```

索引里的状态只有四种:`STAGING`(刚产出待验证)、`VALIDATED`(通过)、`OBSOLETE`(被回滚废弃)、`FORCED_FINAL`(强制锁定后的定稿)。

## 架构

```
用户输入 /loopbegin
   │  DSH 命令系统(commands)
   ▼
程序入口模块 lib/index.js
   ├─ 解析参数(--rollback-limit/--fresh/--model/--from)与赛题
   ├─ 模型选择:父对话当前选择 / --model 覆盖
   └─ 注册 /mcmp-api 面板路由
   ▼
论文写作主循环模块 lib/pipeline.js
   ├─ 五阶段 × 22 子阶段,逐个启动执行 Agent(提示词由 PROMPTS.md 拼出)
   ├─ 中控台·扫描验证模块:收到 SUCCESS 上报后按六维度扫描
   ├─ 中控台·评审决策模块:P0-P3 评级、根源定位、回滚裁定、P3 定点修改
   ├─ 回滚计数器、阶段级删除调度、强制锁定、重跑、工作区进度文件
   ├─ 执行失败重试(3 次指数退避)+ transactions.log
   └─ 兜底定稿:不论成败补一版 Final_Paper.md
   ▼
显示界面模块 lib/client.js(标准 __ModuleLoader__ bundle)
   ├─ shell.overlay 浮窗,每 1.2s 拉一次 /mcmp-api/state
   └─ 阶段打点/子阶段/中控台模块/回滚计数/评级/强制锁定提示/日志/文件/中止与重置
```

浮窗的数据和按钮走 `/mcmp-api/{state,abort,reset}`,这三个路由由入口模块注册并转发给主循环。

## 文件说明

仓库根目录就是插件包本体。发到 npm 的内容是 `lib/`、`locale/`、`cordis.patch.yml`、`icon.svg` 和 `package.json`,`tests/` 不随包发布。

| 文件 | 内容 |
| --- | --- |
| `package.json` | 包清单:`dsh.bundle` 与 `dsh.client` 声明、`engines.dsh`、`exports` 入口(`.` 给 Host,`./client` 给面板 bundle,`./locale/*.json` 给展示元信息) |
| `cordis.patch.yml` | bundle 补丁,安装时自动插入插件行(`insert: mcmp`) |
| `ARCHITECTURE.md` | 流程架构设计书:中控台两个模块、五阶段、评级与回滚机制、教训和索引的约束 |
| `PROMPTS.md` | 提示词模板:执行 Agent、扫描验证模块、评审决策模块 |
| `lib/index.js` | 入口模块:斜杠命令、参数解析、赛题提取、模型选择、`/mcmp-api` 面板路由 |
| `lib/pipeline.js` | 主循环:阶段元数据与提示词构造、扫描与评审调度、回滚与锁定、工作区进度、进度快照、中止与重置 |
| `lib/client.js` | 浮窗面板:轮询、显示与交互 |
| `locale/en.json`、`locale/zh.json` | 插件列表里的标题与描述,按界面语言取用 |
| `icon.svg` | 插件列表卡片的图标 |
| `tests/smoke.mjs` | 冒烟测试:伪造 Cordis ctx 按当前 DSH 接口(会话走 `deriveMessages()`、子智能体走 `startActivation`)驱动插件,覆盖启动与事件合法性、扫描评审、回滚与强制锁定、P3 定点修改、失败重试、工作区断点续跑与 `--fresh`、重置、中止、兜底定稿、`--from`、赛题提取、模型路由、API 路由。`node tests/smoke.mjs` |
| `tests/meta-check.mjs` | 展示与打包元信息自检:locale 字段、图标、bundle 补丁、`engines.dsh`、`exports` 与发布文件清单。`node tests/meta-check.mjs` |

## 已知限制

- 只认 `/loopbegin` 斜杠命令;在消息正文里提一句 `/loopbegin` 不会触发。
- 子智能体需要 `spawn` 或 `fork` 提供方;两者都没有时 `/loopbegin` 会直接报错。
- 断点进度按工作区共享,不按会话隔离;两个会话同时跑同一工作区会互相覆盖进度文件。
- 浮窗只在 Web GUI 中出现;CLI/TUI 环境仍可用命令和 `/loopstatus`,但没有浮窗。
- 浮窗文案目前是中文,未接入 Client 多语言字典。

## License

MIT
