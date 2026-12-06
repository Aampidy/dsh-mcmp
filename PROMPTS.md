# 提示词契约

> 对齐 dsh-mcmp 3.4.0。完整提示词文本由 `lib/pipeline.js` 的 `buildExecPrompt` / `buildScanPrompt` / `buildReviewPrompt` / `buildFinalizePrompt` 生成;本文件只固定角色边界、上报格式和机器可读协议,避免文档与代码各写一份后漂移。

## 1. 执行 Agent 提示词组装顺序

`buildExecPrompt` 按固定顺序拼接:

1. **角色与职责**:子阶段执行 Agent;先读教训,再读索引,执行任务,自检,写 `_report.yaml`。
2. **约束**:索引与教训只读;只引用 `VALIDATED` / `FORCED_FINAL`,同阶段可读 `STAGING`,禁止跨阶段读 `STAGING`;不评级、不建议回滚;执行失败按重试处理。
3. **当前子阶段**:`阶段X · y.z 名称`、任务目标、产出物要求、重点维度、重点检查项、补充要求。
4. **上报格式**:见第 4 节。
5. **执行步骤**:读教训 → 读索引 → 验证上游状态 → 执行 → 视觉审阅 → 六维度自检 → 写报告。
6. **统一质疑标准**:六维度全文。
7. **视觉两阶段流程**:涉及图表时使用。
8. **Harness 上下文**:工作区绝对路径、赛题原文或赛题文件、索引/教训路径、报告路径、0.1 建目录要求、论文去内部痕迹要求。
9. **首行协议**:`上报状态: SUCCESS|HAS_ISSUES|NEEDS_REVIEW`。

各子阶段的 `task` / `outputs` / `focusDims` / `focusItems` / `vision` / `extra` 配置在 `lib/pipeline.js` 的 `STAGES`,以代码为准。

## 2. 六维度标准

执行 Agent 自检与中控台扫描使用同一套标准,必须覆盖全部六个维度:**逻辑自洽性、模型合理性、数据敏感性、视觉合理性、规范符合性、教训对照**。各维度的具体检查内容见 `ARCHITECTURE.md` 第 5 节;提示词里的完整文本是 `lib/pipeline.js` 的 `DIM_STANDARD`。

## 3. 视觉两阶段

涉及图表的子阶段(1.3、2.4、2.5、3.3、3.4、4.2、4.3)先让视觉工具详实描述图表,再对描述做系统性质疑;发现问题按 P0-P3 处置。视觉工具以子智能体自身工具列表为准,宿主不探测识图插件;不可用时标记「待人工确认」。详细审阅项见 `ARCHITECTURE.md` 第 5 节。

## 4. 执行 Agent 上报

写入 `<stage_dir>/_report.yaml`,字段与状态含义见 `ARCHITECTURE.md` 第 4 节。额外约定:

- `SUCCESS`:自检通过,交扫描验证。
- `HAS_ISSUES`:自检发现问题,交评审决策。
- `NEEDS_REVIEW`:不确定,交评审决策。
- 无问题时 `issues: []`;无论是否有问题都必须写报告。
- 回复第一行必须写 `上报状态: ...`,与文件一致;宿主读文件失败时用它兜底。

## 5. 扫描验证模块

触发:执行 Agent 上报 `SUCCESS`。

职责:读取产出 → 按六维度扫描 → 含图表时按两阶段审阅 → 发现问题做初步评估并转交评审 → 无问题更新索引为 `VALIDATED`。

边界:只发现和初步评估,不修改、不删除、不自行处置;发现问题必须转交评审决策。

回复首行:`扫描结论: PASS|HAS_ISSUES`,随后输出:

```json
{"module":"扫描验证模块","scan_result":"PASS|HAS_ISSUES","status_update":{"files_affected":["FILE_ID"],"new_status":"VALIDATED"},"issues_found":[{"file_id":"FILE_ID","problem":"问题描述","rating":"P0|P1|P2|P3","location":"具体位置"}]}
```

## 6. 评审决策模块

触发:

1. 执行 Agent 上报 `HAS_ISSUES` / `NEEDS_REVIEW`;
2. 扫描验证模块发现问题转交。

职责:唯一评级机构;按 `DEPENDENCIES` 追溯根源阶段;P0/P1/P2 回滚,P3 定点修改;维护索引状态;回滚前写教训;检查阶段级回滚计数,达到上限时置 `FORCED_FINAL`,该阶段后续回滚请求降级为 P3 并继续推进。

边界:物理删除由本模块使用文件工具执行(移入 `deprecated/`);回滚计数器、重跑调度、锁定判定由宿主代码执行。

P3 定点修改:

- 范围 ≤3 行代码 / 1 个句子 / 3 个参数;超出边界默认升级 P2。
- 修改前 `STAGING` → 直接升级 `VALIDATED`;修改前 `VALIDATED` → 保持不变。
- 无法安全修改时标记「待人工 P3 修改」,继续推进。

回复首行:`决策: ROLLBACK|P3_FIX|NO_ACTION`,随后输出:

```json
{"module":"评审决策模块","rating":"P0|P1|P2|P3","decision":"ROLLBACK|P3_FIX|NO_ACTION","rollback_target":"阶段X|null","reasoning":"...","root_cause_stage":"阶段X|null","affected_files":["FILE_ID"],"p3_fix":{"fixed":true,"files_modified":["FILE_ID"],"status_change":"STAGING→VALIDATED|保持不变|null","fix_summary":"...","deferred_to_human":false},"lesson_written":true,"lesson_id":"LSN-XXX|null","lesson_deduplicated":true,"stage_rollback_counts_after":{"阶段X":1}}
```

## 7. 兜底定稿

触发:执行失败、被中止,或 4.3 结束后未找到 `Final_Paper.md`。

要求:仅凭现有文件补出完整 Markdown 论文;优先以 `merged_with_figures.md` / 已有 `Final_Paper.md` 为底稿;材料不足处标注「待补充」并给出推导,严禁编造;不得出现流水线内部痕迹;把《提交材料清单》《遗留问题清单》写到 `stage_04_outputs/` 或单独文件,不进入正文。

宿主在定稿子智能体完成后校验 `Final_Paper.md` 是否存在;报告完成但文件不存在时判为失败。

## 8. 提示词变更原则

- 角色、约束、协议、六维度、视觉流程改动必须同步本文件和 `lib/pipeline.js`。
- 单纯调整措辞或阶段任务细节,以 `lib/pipeline.js` 为准,不必重复写进文档。
- 新增子阶段或改变阶段顺序,同时更新 `STAGES`、`ARCHITECTURE.md` 的阶段表和进度文件兼容说明。

## 9. 对话入口提示词

这部分由 `lib/index.js` 注册,不属于流水线子智能体提示词。

**系统提示段**(`systemPrompt.section`,名称 `mcmp-pipeline`):

- 用户上传赛题文件或粘贴完整赛题,并明确要求完成、建模或写论文时,直接调用 `mcmp_start`;不要自己解题、写论文或先复述题目。
- 只上传了赛题、没有明确要求开始时,先用一句话询问是否启动,同意后再启动。
- 插件页关闭「上传赛题后自动启动」时,即使明确要求也先询问,用户确认后再启动;直接发 `/loopbegin` 不受影响。
- `mcmp_start` 不带参数时自动取最近用户消息中的赛题文件或长文本。
- 启动后立即返回,进度在右下角浮窗;中止 `/loopabort`,重置 `/loopreset`。
- `/loopbegin` 没有被命令执行,说明插件未生效;不要自己跑流水线,提示用户检查插件。

**工具契约**(`mcmp_start`):

| 参数 | 说明 |
|---|---|
| `path` | 赛题文件路径,绝对或相对当前工作区;省略时自动取上传文件 |
| `problem` | 赛题原文;`path` 存在时忽略 |
| `fresh` | 忽略已有进度 |
| `rollback_limit` | 单阶段回滚上限,1~99 |
| `model` | 子任务模型,`提供商/模型` |

**赛题优先级**:命令附件 → 从最近一条用户消息往前找,优先该条消息里的上传文件,其次该条消息里的长文本。多个文件时第一份是赛题原文,其余作为赛题附件写入子阶段提示词。

**插件页配置**:`rollbackLimit`(默认 10)、`autoStart`(默认开)、`provider` + `model`。工具参数和 `--model` / `--rollback-limit` 优先;配置模型留空时跟随当前对话选择。
