# 数学建模竞赛论文流水线——架构

> 对齐 dsh-mcmp 3.4.0 / DeepSeek Harness 0.2.2-rc.5
>
> 核心:上传赛题直接启动 + 插件页配置 + 索引 + 中控台双重质疑 + 阶段级回滚 + 教训持久化 + 兜底定稿

## 1. 目标与边界

用户上传或粘贴赛题后,可以直接说“帮我做”,由 agent 调用 `mcmp_start` 启动;也可以发 `/loopbegin`。子智能体完成五个阶段、22 个子阶段,最终在工作区生成可直接提交的 `Final_Paper.md`。

- **宿主只做编排**:解析参数、启动子智能体、读取 `_report.yaml`、维护进度、执行回滚调度与兜底定稿。
- **产出由子智能体写**:论文正文、图表、代码、索引、教训全部落在工作区文件里,宿主不代写论文内容。
- **中控台是唯一评级机构**:执行 Agent 只上报事实,扫描验证模块只负责发现与初步评估,评审决策模块负责 P0-P3 最终评级和处置。
- **防崩溃优先**:执行失败重试、阶段回滚上限、强制锁定、兜底定稿,尽量保证论文最终出得来。
- **断点可续**:进度写在工作区 `.mcmp-progress.json`,与会话日志解耦。

宿主依赖:`commands`、`subagents`;可选 `tools`、`attachments`、`fs`、`webServer`、`systemPrompt`、`workingDirectory`、`sandboxPolicy`、`agentDefaultModel`、`configEditor`、`connection`。

## 2. 五阶段 × 22 子阶段

| 阶段 | 子阶段 | 主要产出 |
|---|---|---|
| 阶段零 初始化 | 0.1 创建目录 · 0.2 加载数据 · 0.3 初始化索引 · 0.4 初始化教训文件 | `config/`、`raw_data/`、`FILE_INDEX.yaml`、`ROLLBACK_LESSONS.yaml` |
| 阶段一 EDA | 1.1 清洗 · 1.2 特征工程 · 1.3 EDA可视化 | 清洗/变换数据、EDA 图表与报告 |
| 阶段二 建模 | 2.1 模型筛选 · 2.2 模型建立 · 2.3 模型求解 · 2.4 图表生成 · 2.5 检验与质疑 | 假设与公式、`code/`、模型图表、检验质疑报告 |
| 阶段三 撰写 | 3.1 重述与背景 · 3.2 假设与符号 · 3.3 建模与求解章节 · 3.4 结果分析 · 3.5 摘要 · 3.6 参考文献 · 3.7 附录代码 | `stage_03_outputs/01~07` |
| 阶段四 排版 | 4.1 合并 · 4.2 修正路径 · 4.3 最终产出 | `merged_draft.md`、`merged_with_figures.md`、`Final_Paper.md` |

每个子阶段的固定流程:

```
执行 Agent → 写 _report.yaml → 中控台扫描验证(SUCCESS)
                              └→ 评审决策(HAS_ISSUES / NEEDS_REVIEW / 扫描发现问题)
→ 通过:进度+1 → 下一子阶段
→ 回滚:删除根源阶段及之后产出 → 从根源阶段重跑
→ P3:中控台定点修改 → 继续
```

4.3 完成后,宿主通过文件服务核验 `Final_Paper.md`:确认缺失时启动兜底定稿;无法核验时明确标记未确认,不报告为已落盘。执行失败或中止时也会尝试兜底定稿。

## 3. 中控台

| 模块 | 触发 | 职责 |
|---|---|---|
| 扫描验证模块 | 执行 Agent 上报 `SUCCESS` | 按六维度扫描产出,维护索引状态;发现问题转交评审 |
| 评审决策模块 | 上报 `HAS_ISSUES` / `NEEDS_REVIEW`,或扫描发现问题 | 唯一评级机构:评级、追溯根源、回滚、P3 定点修改、写教训 |

**职责边界**

| 层级 | 发现问题 | 评级 | 定位根源 | 删除产出 | 维护索引 | 写教训 |
|---|---|---|---|---|---|---|
| 执行 Agent | ✅ | ❌ | ❌ | ❌ | 只读 | 只读 |
| 中控台 | ✅ | ✅ 唯一 | ✅ 唯一 | 由评审子智能体执行 | ✅ 唯一 | ✅ 唯一 |
| 宿主代码 | ❌ | ❌ | ❌ | 只调度,不代删 | ❌ | ❌ |

**评级与处置**

| 等级 | 定义 | 处置 |
|---|---|---|
| P0 阻断 | 流程无法继续或结论完全错误 | 回滚,对应阶段计数 +1 |
| P1 严重 | 严重影响论文质量 | 回滚,对应阶段计数 +1 |
| P2 一般 | 局部质量,不伤核心 | 回滚,对应阶段计数 +1 |
| P3 轻微 | 润色层面 | 精确定点修改(≤3 行代码 / 1 个句子 / 3 个参数),不回滚 |

- 回滚目标:按 `DEPENDENCIES` 追溯到的根源阶段,或当前阶段;不允许指向未来阶段。
- 删除范围:根源阶段及之后所有阶段的全部产出,移入 `deprecated/`,索引置 `OBSOLETE`。
- 回滚后递归检查未删除文件,将指向 `OBSOLETE` 的依赖标为 `OBSOLETE_DEPENDENCY`。
- 教训:回滚前写入/更新 `ROLLBACK_LESSONS.yaml`,相同根因去重。
- 回滚计数按**被回滚到的阶段**独立累计;同一阶段达到上限(默认 10,`--rollback-limit=1..99`)后置 `FORCED_FINAL`,该阶段不再回滚、不再计数,后续回滚请求降级为 P3,流水线继续推进。
- P3 若无法安全定点修改,标记「待人工 P3 修改」并继续;修改前为 `STAGING` 的直接升级为 `VALIDATED`,修改前为 `VALIDATED` 的保持不变。

## 4. 文件与状态

工作区目录:`<cwd>/数学建模流水线/`。

| 文件 | 作用 |
|---|---|
| `FILE_INDEX.yaml` | 全部产出的位置、摘要、状态、依赖;状态 `STAGING` / `VALIDATED` / `OBSOLETE` / `FORCED_FINAL` |
| `ROLLBACK_LESSONS.yaml` | 教训;执行 Agent 启动时必须完整读取 ACTIVE+RESOLVED |
| `stage_XX_outputs/_report.yaml` | 执行 Agent 上报;中控台处理后移入 `deprecated/` |
| `transactions.log` | 执行失败、强制锁定、DAG 阻断 |
| `.mcmp-progress.json` | 断点游标,只记已完成子阶段数;可删,删了从头开始 |
| `Final_Paper.md` | 最终论文 |
| `deprecated/` | 回滚废弃文件,只移不删 |
| `code/`、`figures/`、`config/`、`raw_data/` | 代码、图表、配置、原始数据 |

**上报文件格式**

```yaml
agent_id: "2.3"
timestamp: "2026-12-06 15:00:00"
status: "SUCCESS | HAS_ISSUES | NEEDS_REVIEW"
issues:
  - problem: "问题描述(仅事实)"
    location: "发生位置"
    involved_files: ["FILE_ID"]
    impact: "影响范围"
```

无问题时 `issues: []`。报告必须包含与当前子阶段一致的 `agent_id` 和有效 `status`;缺失或不匹配时暂停流水线。文件不可读取时才回退到 Agent 回复首行。

**机器可读首行**(文件读取失败时兜底):

- 执行 Agent:`上报状态: SUCCESS|HAS_ISSUES|NEEDS_REVIEW`
- 扫描验证:`扫描结论: PASS|HAS_ISSUES`
- 评审决策:`决策: ROLLBACK|P3_FIX|NO_ACTION`

## 5. 六维度与视觉审阅

| 维度 | 检查内容 |
|---|---|
| 逻辑自洽性 | 结论是否支持上游假设,段落与编号是否一致 |
| 模型合理性 | 是否符合常识,是否有更优模型,复杂度是否匹配 |
| 数据敏感性 | 结论对数据波动与假设放宽是否稳定 |
| 视觉合理性 | 图表是否清晰、类型是否合理、是否与数值结论一致 |
| 规范符合性 | LaTeX / Markdown / 路径 / 引用编号 |
| 教训对照 | 逐条比对教训中的 `AVOIDANCE_GUIDANCE` |

执行 Agent 自检与中控台扫描使用同一套标准,形成双重验证。

涉及图表的子阶段(1.3、2.4、2.5、3.3、3.4、4.2、4.3)按两阶段调用视觉工具:

1. **描述**:让视觉工具完整描述数据分布、拟合关系、趋势与拐点、密度与遮蔽、分组、坐标轴、误导性表达。
2. **质疑**:对描述做一致性、趋势、密度、分组、背景偏见、叙事与结论验证,发现问题按 P0-P3 处理。

视觉工具以子智能体自身工具列表为准;宿主不探测识图插件。不可用时在产出和 `_report.yaml` 中标记「待人工确认」。

## 6. 宿主实现

| 模块 | 职责 |
|---|---|
| `lib/index.js` | 注册 `/loopbegin`、`/loopabort`、`/loopreset`、`/loopstatus` 与 `mcmp_start` 工具;解析参数与赛题(上传文件优先);选择子任务模型;只读模式拦截;插件页配置的读写;注册 `/mcmp-api` |
| `lib/pipeline.js` | 五阶段数据与提示词;启动子智能体;扫描/评审调度;回滚与锁定;进度文件;失败重试;兜底定稿;`Final_Paper.md` 校验 |
| `lib/client.js` | `shell.overlay` 浮窗;插件页配置表单;轮询 `/mcmp-api/state`;中止/重置 |

**启动入口**

| 入口 | 触发 | 赛题来源 |
|---|---|---|
| `mcmp_start` 工具 | agent 在对话中调用,通常不带参数 | 最近用户消息中的上传文件;没有文件时取长文本 |
| `/loopbegin` | 用户发送斜杠命令 | 命令附件;否则同工具 |

工具参数:`path`(赛题文件)、`problem`(赛题原文)、`fresh`、`rollback_limit`、`model`。参数省略时自动取赛题,通常不需要 agent 传值。

**启动参数**

| 参数 | 作用 |
|---|---|
| `--from 题目文件` | 从文件读赛题(相对路径按工作区解析) |
| `--fresh` | 忽略工作区进度,从头跑 |
| `--model 提供商/模型` | 显式指定子任务模型;也可 `--provider` + `--model` |
| `--rollback-limit=N` | 单阶段回滚上限,1~99,默认取插件页配置(初始 10) |

**插件页配置**

插件页的 `plugins.bundle.config` 槽(键为包名 `dsh-mcmp`)渲染一份默认值表单,数据走 `/mcmp-api/config`:

| 字段 | 默认 | 生效方式 |
|---|---|---|
| `rollbackLimit` | 10 | `--rollback-limit` / 工具参数优先 |
| `autoStart` | true | 控制系统提示与工具描述:关闭后 agent 先询问再启动;直接发 `/loopbegin` 不受影响 |
| `provider` + `model` | 空 | 子任务默认模型;`--model` 优先;留空跟随当前对话选择 |

- 所有 `/mcmp-api` 路由都要求认证:WebServer 提供 `auth` 保护时由它处理,否则使用 `connection.requestRejection()`;两者都不可用时拒绝请求。
- GET 返回规范化后的配置、`canSave` 和 `running`;POST 校验后调用 `ctx.configEditor.edit(ctx.fiber.entry, ...)` 写入当前 profile 的插件行。
- 写入是完整配置覆盖,保留行内其他字段;保存后插件重载,因此流水线运行中返回 409,拒绝保存。
- 配置模型不带推理强度;需要推理强度时仍由当前对话选择提供。
- 没有 `configEditor` 或找不到当前行时,`canSave=false`,页面禁用保存。

**赛题文件解析**

- 上传文件在用户消息里是 `file` 内容块,宿主直接读结构化块,不解析模型可见的 `[File "..."]` 文本。
- `attachments.fileHostPath()` 给出宿主只读路径,再用 `fs.processPathFromHostPath()` 映射到子智能体的执行环境。
- 多个文件按顺序作为赛题与附件;第一份是赛题原文,其余是赛题附件,都会写进子阶段提示词。
- 附件服务不可用时明确报错,提示改用 `/loopbegin --from`。

**子智能体调用**

- 使用 `subagents.startActivation`,直接传 `provider`、`label`、`prompt`、`parent`、`signal`、`delivery: 'caller'`;需要时带 `agentOptions`。
- provider 从 `spawn` / `fork` 中探测;都没有时启动即报错。
- 子任务模型优先级:`--model` / 工具 `model` → 插件页配置 → 父对话当前选择(含推理强度);都没有时不传 `agentOptions`,继承父会话路由。
- 子智能体结果只回传本流水线,不向父会话投递完成通知。

**聊天区卡片**

只写入 DSH 已声明的四种事件,避免持久化读取拒绝未知事件:

- `tool-workflow/run-start`、`agent-start`、`agent-end`、`run-end`

不再写 `substage-done`、`rollback`、`mcmp-reset` 等自定义事件。

**进度与沙箱**

- `writeProgress` / `clearProgress` / `txLog` 会把当前会话的 `sandboxPolicy` 传给宿主 fs;没有策略时使用部署默认值。`/loopreset` 按命令所在会话的工作区定位进度文件,无法确定目录时拒绝重置。
- 会话为 `read-only` 时 `mcmp_start` / `/loopbegin` 直接拒绝,提示切到 `workspace-write` / `danger-full-access`。
- 进度按工作区共享,不按会话隔离。

**失败与中止**

- 执行失败:初始 1 次 + 重试 3 次,退避 5s/10s/20s;全失败暂停人工介入,不占回滚计数,写 `transactions.log`。
- 中止:当前子任务结束后停止;保留已有成果,仍尝试一次兜底定稿。
- 文件服务确认 `Final_Paper.md` 缺失时启动兜底定稿;无法访问或没有文件服务时记录“无法核验”,不伪报文件存在。

## 7. 已知限制

- 自动启动依赖 agent 能调用 `mcmp_start`;工具被限制时仍可用 `/loopbegin`。
- 上传文件依赖 `attachments` 服务;图片附件不会自动 OCR 成赛题文本。
- 插件页保存配置会重载插件,流水线运行中拒绝保存;配置模型不含推理强度。
- 回滚计数和 `FORCED_FINAL` 锁定不跨进程重启持久化;重启后计数归零。
- 断点按工作区共享;两个会话同时跑同一工作区会互相覆盖进度文件。
- 子智能体 provider 只识别 `spawn` / `fork`;重命名 provider 的部署需调整代码。
- 3.1.x 旧版写入的未声明会话事件可能导致旧会话无法重新打开;新版不再写,旧会话建议新建。
- 浮窗只在 Web GUI 出现,文案目前为中文。
