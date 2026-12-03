# RETAIL-06 经营分析 Agent 节点验收回执

- 日期：2026-12-03
- 分支：`feat/retail-06`
- 基线：`4a09e84eee7a6e4145dd6b187b1f6de773f8ab98`
- 起始 PR HEAD：`e2dfcfcc427447353658f7cb1eebbd38e6ececc5`
- 当前节点：N1、N2 合成验收通过；R21 已补齐旧终态输入恢复门禁并压缩模型可见结果；N3 仍为 PARTIAL，用户已批准请求上限从 12 提至 14，原账本仍为 7 笔 confirmed，待同一隔离实例复核启动恢复后再执行两场景真实验收；N4–N6 未完成
证据边界：本回执分别记录合成 Provider 工程验证与 N3 真实模型运行；真实运行及其 UNKNOWN 费用见 R20 和 G 节。R21 终态恢复与上下文修订以及请求额度更新测试未发送 Provider 请求。

## 节点结论

| 节点 | 结论 | 说明 |
|---|---|---|
| N0 | PASS | 基线、输入、隔离模式、文件范围及测试范围按 R18 审查冻结。 |
| N1 | PASS | Analysis Profile/Skill、Decision、NO_ACTION、可信 Tool Result 绑定及草案提交已实现并通过定向测试。 |
| N2 | PASS（合成产品入口） | 正式 Product API 和 Node Durable 入口完成一条确定性工具—草案—最终回复链；不代表真实模型自主规划。 |
| N3 | PARTIAL | 临期真实任务已启动；4 次请求 confirmed。下一次模型请求因累计输入预算预约被拒，任务未完成；非临期场景未运行。 |
| N4–N6 | NOT_RUN | 依赖真实业务情景和完整回归，未宣称完成。 |

## 本轮实现

- Analysis Agent Profile 与 Skill 定义证据导向、按观察选工具、明确 NO_ACTION、只创建 DRAFTED 提案的行为边界。
- Draft 与 DraftRevision 允许且只允许显式 `NO_ACTION` 使用空 Operations；可执行候选绑定宿主验证过的 markdown 计算结果、Operation、Evidence 和规范摘要。
- 历史 Draft/Revision 不带新字段时保持旧形状；Legacy Revision 的规范摘要输入回归固定为 `sha256:39c2e862930395df7434316a2aaeadd68098af675b321d9965cd8a8751f0c317`。
- 受控提交工具只接收当前 Session/Submission 的宿主 Tool Result 引用，不接受模型提供权威商品数据、价格、成本、库存、Evidence 或 Trace。执行前及 SQLite 事务内再次授权；Draft、Operation 与 Revision 原子提交；稳定幂等键同输入重放不重复写入、同键异输入冲突拒绝。
- NO_ACTION 只有 DRAFTED 初始状态，Revision 生命周期拒绝其进入审批或执行状态。可执行候选只保存为 `PROPOSED` Operation，未授权审批和执行。
- Analysis 模式是显式宿主配置，要求 Linux、Node Durable、一个店铺 allowlist、固定单店单 SKU 实体范围与固定 Provider；非法配置启动失败。工具可见集合精确为四个 RETAIL-04 只读工具及受控草案提交工具，MCP、Shell、Write、Artifact、Memory 和设备工具均未启用。
- Pi Durable 的子 Tool Task ID 会随工具轮次变化。实现使用原生 `productToolSource` 的 Submission 身份绑定同一用户任务，并记录实际 generation Task、Tool Task、Session 和 Tool Call ID；读取前后复核身份不变。此约束由正式产品入口测试验证。
- 模型预算沿用原子预约/结算代码，新增隔离 `retail-06` namespace；00B-02V 和 RETAIL-04 上限及历史账本路径保持不变。

## 测试记录

以下为当前已经实际执行的命令：

| 命令 | 结果 |
|---|---|
| `npm --prefix apps/retailops run typecheck` | 退出码 0 |
| `npm --prefix apps/retailops test` | 退出码 0；23 个文件、213/213 测试通过 |
| `npm --prefix apps/retailops test -- --run test/unit/analysis-agent.test.ts test/unit/submit-analysis-draft.test.ts test/contract/analysis-draft-compatibility.test.ts` | 退出码 0；3 个文件、11/11 测试通过 |
| `npm test -- --run tests/retailops-analysis-runtime.test.ts tests/durable-validation-budget.test.ts` | 退出码 0；2 个文件、17/17 测试通过。`pretest` 同时执行 `apps/retailops` build，退出码 0 |
| `npm test -- --run tests/product-runtime-store.test.ts tests/product-runtime-http.test.ts` | 退出码 0；2 个文件、8/8 测试通过；包括实际服务进程的合成 HTTP Provider Durable 回归 |
| `npm run typecheck:personal-agent` | 退出码 0 |
| `npm run build` | 退出码 0；RetailOps prebuild 与根 TypeScript 构建通过 |
| `npm run typecheck` | 退出码 0；根 TypeScript 与 personal-agent 类型检查通过 |
| `npm run docs:check` | 退出码 0；303 个 Markdown 文件一致性检查通过 |
| `git diff --check` | 退出码 0 |
| `npm --prefix apps/retailops test -- --run test/unit/submit-analysis-draft.test.ts --reporter=dot` | 退出码 0；1 个文件、10/10 测试通过 |
| `npm --prefix apps/retailops test`（R19） | 退出码 0；23 个文件、218/218 测试通过 |
| `npm test -- --run --reporter=dot tests/retailops-analysis-runtime.test.ts tests/durable-validation-budget.test.ts tests/pi-durable-runtime.test.ts` | 退出码 0；3 个文件、26/26 测试通过 |
| `npm run typecheck`（R19） | 退出码 0 |
| `npm run build:all`（R19） | 退出码 1；Backend 与 Web build 通过，Agent Runner 在 `container/agent-runner/src/runtime/pi/pi-runtime.ts:209` 报 TS2322：Pi AI model 类型不兼容。调查到根依赖 `@earendil-works/pi-ai@1.3.0` 与 Pi Coding Agent 0.84.2 的嵌套 `pi-ai@0.84.2` 类型并存；本次未改依赖或 Runner 源码。 |
| `npm test -- --run --reporter=dot`（R19 历史全量） | 退出码 1；历史记录为 9 failed、44 skipped。基线对照已在下方 R20 完成；此行保留历史，不作为本轮结果。 |

定向覆盖包括：NO_ACTION 空操作、非法空操作拒绝、旧 Draft/Revision 形状与规范摘要兼容、跨 Tool Call ID 的业务幂等及异参冲突、未知/跨实体/过期/未持久化 Evidence 拒绝、批次实体变更拒绝、商品或批次质量/到期/库存事实不足拒绝、仅由可信 SIMULATED 计算形成 Operation、事务失败回滚、analysis 模式非法配置拒绝、工具精确 allowlist、正式 Product API 与 Node Durable、原生身份绑定、SIGKILL 后从原生已完成 Tool Result 恢复而不重复读取、DRAFTED Revision/Trace 持久化、独立预算账本、uncertain 保护及旧 namespace 上限不变。

## 合成运行证据与限制

- 隔离临时目录、临时 SQLite 和本机 HTTP Anthropic 兼容合成 Provider；测试退出时清理。没有触碰用户工作区、真实会话或现有服务。
- 正式 Product API 入口按测试 Provider 返回的确定性序列完成：读取一个合成商品事实 → 提交显式 NO_ACTION → 返回最终文本。实际 Provider 请求 3 次、ledger 3 笔 confirmed，合成输出用量共 360 Token；草案和 Revision 各 1 条，均为 DRAFTED、零 Operation。
- 本测试脚本预设调用序列，只验证协议接线、权限、持久化、Trace 与预算，不作为模型自主规划证据。
- 预算单测模拟两个场景各自的合成请求，共 8 次结算、每次 200 输出 Token，累计 1,600 输出 Token；两种场景使用同一隔离实例账本、同一 Session 和同一配置，不代表真实产品入口已完成两个业务任务。
- R19 接受 retail-06 累计输出上限 16,384；保持最多 12 次请求、输入估算 20,000、单次输出 2,048 和零自动重试。单次上限仍在 reservation 阶段实施；预算超限后 fail-closed。
- 双 scope 配置将临期/非临期批次冻结在同一运行配置；运行指纹包含整个实体 allowlist，预算指纹只绑定 namespace 与固定 Provider/model/API/Base URL，因此场景切换不创建新账本。单 scope 和双 scope 配置的预算指纹一致，实体配置顺序不影响运行指纹。没有删除或重置历史账本。
- 这些 token 数值是本地预算保护，不是 Provider 强制金额上限；费用以 Provider usage/账单为准。用户已批准 N3 使用最多 12 次请求、输入估算 20,000 Token、累计输出 16,384 Token、每次输出最多 2,048 Token、零自动重试。该授权不改变本地预算的保护语义。
## 后续 N3 方案

预算边界确认后，在专属隔离实例固定相同 Provider、模型、单店单 SKU scope 和 `retail-06` 账本，运行临期与非临期两项真实任务。由模型根据各自不同的可信事实自行选择查询；记录 Native tool/结果顺序、Session/Submission/Task 身份、草案及 Revision 摘要、Evidence 来源与时效、确认用量。不得预设真实模型工具调用序列。任一账本 uncertain、usage 缺失、预算预约失败或 Evidence 无效时停止。真实测试不批准调价、审批或执行，不触碰 #25 历史预算。

## 未完成与结论

真实临期场景已观察到模型自主选择商品、批次和测算工具，但测算因快照完整性错误被拒绝，未产生草案；非临期场景未执行。两场景差异、有效 ACTION_PROPOSED、真实 Evidence 时效拒绝和完整业务分析质量均未验收。2026-12-02 的根仓库 build:all 退出码 1：backend 与 Web 构建成功，Agent Runner 在未修改的 container/agent-runner/src/runtime/pi/pi-runtime.ts:209 因根与嵌套 pi-ai Model 类型不兼容而报 TS2322。此前一次根全量 npm test 退出码 1，记录为 3,958 passed、9 failed、44 skipped（12 个失败文件，尚未逐项与固定基线对照）；该全量套件未在本次最后快照修订后重跑。本次修改后 RetailOps 包全量 218/218、根 Agent/预算/Durable 定向 26/26、build 与 typecheck 通过。N1/N2 合成工程节点为 PASS。RETAIL-06 整体保持 IN_PROGRESS，不能据此标记 Issue DONE 或解锁 #28。

## R19 安全收口及 N3 真实验收准备

R19 在既有 PR #105 上补齐下列工程约束，不创建新的 Runtime、Trace 数据库或计量体系：

- **P0-1 业务事实充分性：** 所有决策都必须引用当前任务的原生 retailops_get_batch Tool Result。商品/批次严格 schema、完整公开快照摘要、Evidence 来源与时间、freshness rule、批次 expiry、quality 与 inventory partition 均对照当前授权实体校验；assessSellability 对未知质量、过期边界和日期基准不一致保持拒绝。NO_ACTION 不再能以商品 Evidence 单独保存。持久化事务开始后再次比较 Product/Batch/Policy 与 Evidence 绑定，覆盖校验和写入间实体变化。
- **P0-2 Durable Evidence 恢复：** 提交工具读取 Pi Durable 原生 Conversation entries 和 GenerationTask/ToolTask checkpoint，按该 Submission 的单一 UserEntry 至当前 Assistant checkpoint 限界检索。逐项核对 ToolTask、父 GenerationTask、Tool Call、ToolResultEntry 与终态 completed，并复核读取前后的原生来源身份。仅重建同 Session/Submission 的原生已完成工具结果；不重跑读取，不从其他 Submission 恢复。隔离测试在 Batch 读取 checkpoint 已提交后、草案写入前 SIGKILL 子进程，重启同一临时实例并以原 Session/Submission 恢复；账本没有在途请求。
- **P0-3 业务幂等：** Draft/Operation/Revision 稳定身份按同一 Session + Native Submission 计算，不随 Tool Call ID 变化。相同调用回放只保留一份 Draft/Revision；同一业务键不同输入冲突。正式入口 ACTION_PROPOSED 集成覆盖持久化失败时 Draft、Operation、Revision 均回滚。
- **P1 产品入口：** 合成 Provider 经正式 Product API 与 Node Durable 完成 NO_ACTION 原生恢复、ACTION_PROPOSED、实际 Batch 读取、临期测算、candidate ordinal、受控 Operation 和 DRAFTED Revision。Markdown fixture 仍将 legacy validation 模式限定在原固定 Batch/Policy；分析模式只有在宿主 scope allowlist 命中后，才允许同一 Product/Policy 下的第二个授权 Batch。两者均是脚本化 Provider 协议/接线证据，不是模型自主规划。Tool allowlist 固定为四个只读 RetailOps 工具和唯一受控草案工具；嵌入式工具结果指令不能扩大 allowlist，Bash、Workspace Read/Write、MCP 等仍被服务端拒绝。单元覆盖缺失/过期/跨任务 Evidence、Batch 变化、未知质量/expiry、跨 scope、重复提交和事务回滚。
- **预算与情景切换：** 同一实例支持冻结的两个 Batch scope；scope 清单影响运行身份但不改变 retail-06 预算指纹。合成预算测试用同一 Session/实例/固定模型依次模拟两个情景，共用一个累计账本。额度为 12 次请求、输入估算 20,000、累计输出 16,384、单次输出 2,048、零自动重试；此为本地 token admission，不是 Provider 金额硬上限。
- **N3 真实任务提案：** 在专用隔离 Linux Node Durable 实例中，使用单店单 SKU、同一商品/政策下的两个不同授权批次（一个临期、一个非临期），将两个 batch ID 一次性冻结在同一 scope allowlist。两次任务在同一实例、同一 Session、同一 Provider 配置、同一 retail-06 账本顺序提交。第一个任务要求根据真实临期事实形成受审查 ACTION_PROPOSED 候选；第二个根据远离到期日期和当前库存/质量事实独立判断是否 NO_ACTION，并可按需要选择历史需求工具。测试端不脚本化模型工具调用。逐笔留存 Native 工具调用/结果顺序、Session/Submission/Task、Evidence source/time/digest、Draft/Revision digest、Provider usage 与账本状态。若实际路径不满足业务证据要求、usage 缺失/非法、预算预约失败、出现 uncertain 或越权尝试，立即停止，保留历史账本，不重置后重试。
- **真实验收记录（2026-12-02，PARTIAL）：** 在专属 loopback 实例 39483、固定 DeepSeek Flash / Anthropic Messages、pi-durable Session 7137e93e-7974-4c03-b52a-8fae7cf8c252（Conversation 1）通过正式 Product API 提交临期任务。Product Input 4c3c3ca0-0d04-4c43-aad8-d90b6f5a2a57、原生 Submission 9（request 1fc5eca4-752b-48f8-ab31-dc77cdd1db19）完成。实际顺序：模型首次生成自主请求 retailops_get_product 与 retailops_get_batch；结果返回授权商品及 batch-r19-near-expiry（到期 2026-12-08、质量 PASS、可售 8 EACH、Evidence 当前且 SIMULATED）；后续模型生成自主请求 retailops_measure_markdown，宿主返回 REJECTED / DATA_INTEGRITY_ERROR、无候选 ordinal。模型随后拒绝生成草案。三个 GenerationTask（10、17、21）和三个 ToolTask（13、14、19）均为 terminal；未调用草案提交工具。RetailOps DB 中 Draft、Operation 均为 0；未审批、未执行调价。
- **计量与预算：** 首次真实任务共 3/12 笔 Provider 请求，均 confirmed；账本汇总 input 2,721、cache read 4,352、output 1,507 Token（单次输出分别 142、231、1,134；totalTokens 字段合计 8,580）。本地 cost 字段为 0，不能解释为免费或 Provider 账单金额；实际金额保持 UNKNOWN。没有 reserved、dispatched 或 uncertain 请求；账本未清除或重置。真实数据仅为隔离数据库中的 SIMULATED fixture，未接入真实商超数据。
- **故障定位与修订：** createRetailOpsValidationMarkdownSnapshot 的政策来源曾写死 R11 fixture ID/revision；动态授权的 r19-simulated-v1 因领域 Schema 的精确 Policy 绑定检查而被拒绝。已在本 PR 改为从宿主传入的当前 Policy ID/revision 生成来源，并增加不同 ID/revision 的回归测试。修订后 RetailOps 包全量 218/218、根目录 Agent/预算/Durable 定向 26/26、根 build、typecheck 通过；使用更新后的本地函数直接对隔离库两个 SIMULATED 批次测算均返回 CALCULATED/ordinal 0，此确定性调用不计作真实模型或 Product Runtime 验收；未以修订代码再次调用真实模型。
- **停止与证据保存：** 因真实工具路径出现完整性错误，按原验收停止条件停止真实 N3；未启动非临期第二任务，也未重试临期任务。Session/Submission/Task 原生记录及隔离 SQLite 位于 /home/szz_user/.local/state/opendot-retailops-r19-analysis/app/data/db/，服务日志位于该实例 logs/analysis-server.log（权限 0600）；以上均为本机证据，不含凭据且未纳入 Git。RETAIL-06 整体保持 IN_PROGRESS，N3 仍为 PARTIAL。

## R20 持久化证据收口与工程回归对照（2026-12-02）

本节记录 R20 对现有 PR #105 的增量结果。基线为 `4a09e84eee7a6e4145dd6b187b1f6de773f8ab98`，执行分支为 `feat/retail-06`。没有执行新的真实模型调用，未改依赖、锁文件、Pi SDK、Agent Runner 源码或测试断言。

### A. 当前 Submission 的持久化 Evidence

- 移除了进程生命周期 `Map` 作为可信来源。草案提交时仅从 `adapter.productToolResults` 返回的当前原生 Submission 持久化结果集合重建本地可信引用；仍验证 Submission/Task/Session 身份、工具参数摘要、结果摘要与当前授权范围。
- 对四个只读工具分别校验其成功状态（商品/批次 `FOUND`、需求估算 `COMPLETED`、临期测算 `PROPOSAL`）。允许列表中的结构化 `REJECTED` 结果会被排除，不能成为 Evidence；未识别状态、成功结果缺少可信绑定或绑定不符仍 fail-closed。
- 新增确定性产品入口回归：当前任务的正常 `DATA_SOURCE_UNAVAILABLE` 失败结果不会被当成 Evidence，也不会使同一任务已持久化的有效 Batch 结果失效。提交仅凭持久化 Batch 结果完成 NO_ACTION。另有单测断言结构化 `NOT_FOUND` 失败结果不能保存 Draft。未引入新的持久化系统。

### B. 正式 Product Runtime 的合成临期链

- 通过正式 Product Runtime 和 Node Durable 合成 Provider 执行 ACTION_PROPOSED 产品路径；运行所用 Policy ID/revision 明确非原 R11 legacy fixture 绑定。
- 集成断言覆盖 Batch 内容与实体 allowlist 一致、临期测算成功并给出合法 candidate ordinal `0`、受控提交成功、Operation 为 `PROPOSED`、DraftRevision 为 `DRAFTED`，以及 Evidence 来源/摘要/任务绑定、Trace 和 Canonical Digest。
- 此证据是确定性合成 Provider 的正式产品链验证，不是模型自主规划或真实模型运行。该测试文件 2/2 通过，包含非 legacy 政策来源下的 ACTION_PROPOSED 路径。

### C. 固定基线与功能分支回归

固定基线 worktree 与功能 worktree 使用相同 Node v24.22.3、相同 lockfile、同一已安装 node_modules（通过 worktree 间软链接复用），没有依赖版本差异。基线提交为本节所列正式集成 SHA。

| 命令 | 基线 `4a09e84` | R20 功能分支 | 判定 |
|---|---|---|---|
| `npm run build:all` | 退出码 1 | 退出码 1 | 两边均由未修改的 `container/agent-runner/src/runtime/pi/pi-runtime.ts:209` 报 TS2322；根 `pi-ai@1.3.0` 的 Model 含 Mistral compat 类型，而 Pi Coding Agent 内嵌 `pi-ai@0.84.2` 的 Model 不含该成员。Backend/Web 构建通过。已复现为固定基线问题，本 PR 不改 Runner 或依赖。 |
| `npm test -- --run --reporter=dot` | 退出码 1；12 文件失败、552 通过、13 跳过；9 个失败测试，3,938 通过、44 跳过 | 退出码 1；13 文件失败、555 通过、13 跳过；11 个失败测试，3,957 通过、44 跳过 | 两边共有的 9 个失败测试签名一致；功能分支新增 21 项测试中 19 项通过。额外 2 项为 brand-assets 像素摘要失败；对固定基线及功能分支分别单独运行同一测试后均以相同 `icon-128`/ICNS `ic07` 像素摘要差异失败，故归为已有资产/测试顺序环境问题，不是 R20 改动导致。保留失败，不修改断言。 |
| `npm test -- --run tests/brand-assets.test.ts --reporter=dot`（两 worktree 各运行一次） | 退出码 1；2 项失败 | 退出码 1；2 项失败 | 两边均为相同 `45974f…` 与 `ec44b2…` 渲染像素摘要差异；全量套件中的基线运行未出现该失败，单文件运行可在两边复现，具有测试顺序/环境差异。 |
| `npm run typecheck` | — | 退出码 0 | 当前根类型检查通过。 |
| `npm run build` | — | 退出码 0 | 根构建通过。 |
| `npm --prefix apps/retailops test -- --run --reporter=dot` | — | 退出码 0；23 文件、218/218 测试通过 | RetailOps 包回归通过。 |
| `npm test -- --run tests/retailops-analysis-runtime.test.ts` | — | 退出码 0；2/2 测试通过 | 正式 Product Runtime 合成路径通过。 |
| `npm --prefix apps/retailops test -- --run test/unit/submit-analysis-draft.test.ts --reporter=dot` | — | 退出码 0；10/10 测试通过 | 失败结果不作为 Evidence 的定向回归通过。 |
| `npm run docs:check` | — | 退出码 0；303 个 Markdown 文件 | 文档一致性通过。 |
| `git diff --check` | — | 退出码 0 | 空白检查通过。 |

全量日志保存在本机 `/tmp/r20-baseline-full-test.log`、`/tmp/r20-feature-full-test.log`、`/tmp/r20-baseline-build-all.log`、`/tmp/r20-feature-build-all-recheck.log`；未将大型原始日志或环境生成的 PNG/ICNS/manifest 产物加入 PR。共同失败清单保留原始记录：套件加载失败为 cloud-goal-admission、routes-personal-goals、device-nodes、github-goals、routes-team-overview；进程/Handoff 超时为 coding-observability-product-http、mem0-coding-product-http、runner-openai-conversation-http（2 项）；跨进程锁为 browser-target-policy；IPC 观察为 mem0-coding-ipc-watch-product（2 项）；另有 pocket-features 与 RetailOps 日期窗口断言。`retailops-product-tools.test.ts` 仍是期望 `DATA_SOURCE_UNAVAILABLE`、实际收到日期窗口 `INVALID_ARGUMENTS`；该签名在固定基线与 PR 两边一致。

### D. N3 预算可行性与当前状态（追加预算批准前快照）

- 保留首次真实失败 Submission 和三笔 confirmed 请求；本轮未新增真实调用。账本仍为 3/12 次请求，费用 `UNKNOWN`。已确认用量为输入 2,721、缓存读取 4,352、输出 1,507 Token；本地预算将缓存读取计入输入累计，因此已消费输入 7,073，剩余请求 9 次、输入 12,927、输出 14,877，单次输出上限 2,048，自动重试 0。
- 这三次请求分别预留输入估算 3,394、5,836、6,693（合计 15,923），最终确认用量低于预留。此前三次只完成商品/批次读取和失败的 Markdown 测算，尚未生成 Draft。完整临期 ACTION_PROPOSED 链至少还需提交草案及终态响应；另一个非临期任务还需独立完成工具选择、必要查询、草案/NO_ACTION 提交和终态响应。
- 现有账本剩余输入额度不足以证明两项完整任务可在不触及中途预算拒绝的情况下完成：仅把先前失败尝试的已确认输入用量按两场景各一份估算就为 14,146，已超过剩余 12,927，且尚未计入两个成功收尾所需的额外上下文。因为真实模型会自主决定工具轮次，不能精确预知额外输入预约；本次停止，不发起新的 Submission，不重放旧 Submission，不切换实例/账本来扩大额度。
- **继续申请建议：** 在原实例、原 `retail-06` 累计账本和剩余 9 次请求上限下，将累计输入上限从 20,000 提高到 32,000（追加 12,000 输入 Token）；累计输出上限仍为 16,384、每次 2,048、零自动重试。该额度只是本地 Token admission，不是供应商费用保证；实际费用仍可能为 `UNKNOWN`。此变更必须由用户单独批准后才能继续真实验收。模型自主工具路径、两个场景的成功草案、真实 Trace/Evidence 和数据完整性仍未验收。

## R20 节点矩阵及结论

| 节点 | 当前结论 | 本轮说明 |
|---|---|---|
| N1–N2 | PASS（合成/工程范围） | 保留此前节点证据；R20 补齐当前 Submission 持久化 Evidence 与正式合成 ACTION 路径。 |
| N3 | PARTIAL / 等待授权 | 首次真实临期 Submission 失败记录保留；两项新真实任务未运行，等待追加输入预算批准。 |
| N4 | PARTIAL | 结构化 Draft/Operation/Revision 及摘要绑定的合成行为已验证；真实动态情景尚未通过。 |
| N5 | PARTIAL | 218/218 RetailOps 包测试及定向测试通过；全量回归保留固定基线失败，build:all 保留固定基线 TS2322。 |
| N6 | NOT_READY | PR #105 仍为 Draft；须待真实 N3 完成或按主控审查接受的验收范围调整后再进入最终 Review。 |

RETAIL-06 整体保持 `IN_PROGRESS`，Issue 不标 DONE，#28 不解锁。


### E. 追加预算批准后的真实临期尝试（2026-12-02）

- 用户批准将同一 retail-06 累计输入上限由 20,000 提高到 32,000；请求上限保持 12、累计输出 16,384、单次输出 2,048、自动重试 0。只修改 retail-06 上限；00B-02V 通用预算保持 20,000。durable-validation-budget.test.ts 精确验证 32,000 可预约、32,001 被拒绝，旧命名空间 20,001 仍被拒绝；该测试 16/16 通过。随后根 npm run build 退出码 0。
- 复用原隔离服务和 retail-06 账本。服务第一次重启触发旧会话恢复提示后立即停止；没有新增 Provider 请求、预算预约或账本状态。保留系统恢复提示。第二次启动由既有恢复幂等逻辑跳过旧任务重放，健康检查 200。未清理旧会话或历史账本。
- 在产品 UI 创建新的 Node Durable Session 4791a7de-2a40-4816-8eba-0df71ee0b3b8，Provider 固定为 DeepSeek deepseek-flash。新 Product Input 4bcf6f3f-047f-43ba-bfcf-7cc1832cfe58，Request b434f2e4-ed44-47cb-8545-6fd7356a8e93，原生 Conversation 1 / Submission 9。只提交一条临期分析任务；没有重放历史 Submission。
- 该 Product Input 最终为 failed / MODEL_ADMISSION_FAILED。此前 4 次真实 Provider 请求均 confirmed；其后一次请求在预算预约阶段被拒绝，账本诊断为 budget_exceeded，没有 dispatch，未触发自动重试。Node Durable 的 Generation/Tool Task 均终态；零 Draft、零 Operation、零 Revision，无审批或价格执行副作用。实际工具名称/结构化结果未从本次失败终态证据中核验，因此不宣称成功测算、提交草案或完成业务分析。
- 四笔新确认 usage（输入、缓存读取、输出）：393/1,024/171、1,887/1,536/485、2,391/3,840/194、243/6,272/1,047。加上历史三笔，账本共 7/12 次 confirmed；累计输入（含缓存读写）24,659/32,000，输出 3,404/16,384；剩余 5 次、输入 7,341、输出 12,980。无 reserved、dispatched 或 uncertain 项。账本金额字段为 0 不能证明供应商未计费，历史与本轮实际金额均保持 UNKNOWN。
- 预算门禁拒绝了当前上下文的下一次预约；诊断仅保留 budget_exceeded，未保存被拒绝请求的精确 Token 估算值。非临期场景未启动。不得点选产品 UI 的“重试”，不得新建实例/账本规避门禁。
- 续测预算申请建议：仍在同一实例、同一配置和账本上，将累计输入上限从 32,000 提高到 64,000（新增 32,000）；请求上限仍 12 次（当前仅剩 5 次）、输出上限仍 16,384（剩余 12,980）、单次 2,048、零自动重试。该建议按剩余 5 次且每次输出上限计，峰值时段按官方当前未缓存输入 $0.30/M、输出 $1.20/M 粗算，未来最多可使用的本地剩余额度对应约 $0.0241；费用并非 Provider 强制封顶，历史 UNKNOWN 不含在内，且官方价格可能调整。参考 DeepSeek 官方价格表：https://api-docs.deepseek.com/quick_start/pricing/。此申请未获新授权前不发起后续模型请求。

### F. 最新节点矩阵

| 节点 | 当前结论 | 本轮状态 |
|---|---|---|
| N1–N2 | PASS（工程/合成范围） | 既有实现与合成产品入口证据保留。 |
| N3 | PARTIAL / 输入预算门禁 | 新临期任务 4 次真实请求 confirmed 后，下一次预约被 budget_exceeded 拒绝；无草案。非临期任务未运行。 |
| N4 | PARTIAL | 业务草案生命周期已有合成证据；没有真实有效 ACTION_PROPOSED / NO_ACTION。 |
| N5 | PARTIAL | 最新预算边界、分析 Runtime、提交草案定向测试通过；根全量测试与 build:all 的固定基线失败仍按 R20 对照记录。 |
| N6 | NOT_READY | 真实双场景验收未完成，PR #105 保持 Draft / Review 前状态。 |

RETAIL-06 继续 IN_PROGRESS，不标记 DONE，不解锁 #28。



### H. R21 终态恢复、上下文成本与预算评估（2026-12-03）

#### P0-1 旧失败任务终态恢复

- 对 Session `4791a7de-2a40-4816-8eba-0df71ee0b3b8` 只读核对：Product Input `4bcf6f3f-047f-43ba-bfcf-7cc1832cfe58` 为 `failed/MODEL_ADMISSION_FAILED`；原生 Submission 9 为 `unanswered/model_error`，关联 Generation/Tool Tasks 均已终态。旧消息仍落在未提交游标之后，因此单靠消息游标及 recovery notice 会再次入队。
- 没有对隔离服务数据库做任何写入。实现改为在启动恢复判定时读取持久化 Product Input，将 `completed/failed` 的 receipt ID 与 `payload.origin.messageId` 作为终态消息排除；`admitted/submitted` 不排除，仍交由现有 Product Runtime 原生 reconciliation。该处理只避免再次入队，不删除或改写消息、失败记录、Submission 或预算账本。
- 确定性产品入口测试使用合成 Anthropic Provider 返回非重试 401，产生 failed Durable Product Input；重启服务后 Provider 请求仍为 1 笔、Product Input 与 Submission 数量及 ID 不变。已有服务级测试继续验证合法未完成 Durable Submission 在 SIGKILL 后沿同一 Submission 恢复。定向回归覆盖 terminal-only 不重放、terminal+新消息仍恢复。

#### P0-2 第二次真实任务的只读回读

- Submission 9 的 4 次 confirmed 调用按原生 Pi Tool Call/Tool Result 记录核验：
  1. 第一次模型响应自主调用 `retailops_get_product` 一次、`retailops_get_batch` 两次；三笔 Tool Result 成功。两次相同批次读取是重复上下文。
  2. 第二次响应调用 `retailops_measure_markdown`；Tool Result 成功，返回 `PROPOSAL`，真实结果中存在合法 candidate `inputOrdinal=0`。宿主没有拒绝该候选。
  3. 第三次响应调用 `retailops_submit_analysis_draft` 但传入空对象；工具因缺少 `disposition/rationale/uncertainties/resultRefs` 及 proposal 参数拒绝。
  4. 第四次响应再次提交，但 disposition 使用 `PROPOSE_DRAFT_OPERATION`，工具只接受 `ACTION_PROPOSED` 或 `NO_ACTION`；proposal 同时包含 schema 不接受的额外字段。该调用也被拒绝。
- 之后的 Generation Task 31 因预算门禁以 `MODEL_ADMISSION_FAILED` 终止，未产生第五次已 dispatch 请求。Submission 9 为 `unanswered`。没有成功提交草案，也没有审批或价格执行副作用。旧 R20 中“实际工具结果未核验”的结论由本节只读证据更新；不改变原失败状态。
- 本轮无任何真实模型调用；7 笔历史 confirmed、UNKNOWN 费用与原始失败状态保持不变。

#### P0-3 模型可见上下文压缩

- 锁定 Pi Durable 0.84.2 的 ToolExecutionResult `details` 通道：原始完整 RetailOps Tool Result、完整分析绑定与 digest 作为 Native ToolResultEntry 的 details 持久化；模型消息只包含输出文本。当前 Submission 证据读取同时带回该 details，草案提交按 details 中的原始结果继续验证 Session/Submission/Task/Tool Call、参数摘要和结果 digest。旧会话没有标记 details 时仍读取原本完整的 outputText；遇到新格式 details 标记但 payload 无效则 fail-closed。
- `retailops_measure_markdown` 的模型可见结果压缩为状态、SIMULATED 分类、resultRef/digest、Evidence 来源/时效、授权批次与政策身份、候选 ordinal/价格/折扣/硬规则结果及决策所需指标；原始完整计算快照、来源和绑定仍存于 Native details。合成 Product Runtime 已成功使用该原生 details 创建 ACTION_PROPOSED 草案，Operation 为 PROPOSED、Revision 为 DRAFTED，Evidence/Trace/Digest 检查继续通过；并非真实模型验收。
- 原真实 Markdown 工具输出为 7,417 字符。合成回归断言模型可见 Markdown projection 小于 2,000 字符且不含完整授权绑定；两者是不同运行样本，故这里只报告上限与保留渠道，不把字符差直接换算成 Token 节省。
- Profile 另明确草案工具合法 disposition 和 proposal 参数形状，避免已观察到的两次无效提交再次消耗模型轮次。模型仍自主选择工具，不固定真实工具调用序列。

#### P0-4 请求预算评估与 N3 状态

- 当前原账本为 7 笔 confirmed、0 reserved、0 dispatched、0 uncertain；用户已批准 `retail-06` 请求上限从 12 提至 14，剩余 7 次。输入 24,659/64,000（剩余 39,341，包含缓存读取口径），输出 3,404/16,384（剩余 12,980），单次最多 2,048，零自动重试，费用 UNKNOWN。更新限额不重置账本或历史记录。
- 四笔已确认真实请求分别计为：input/cache-read/output = 393/1,024/171、1,887/1,536/485、2,391/3,840/194、243/6,272/1,047；按本地累计口径共消耗 input 17,586、output 1,897。最后一笔输入与缓存上下文已显著增加。
- 保守估算临期 ACTION_PROPOSED 需约 4 个模型请求（业务事实读取、Markdown 候选、草案提交、最终回复）；非临期 NO_ACTION 需约 3 个请求（必要事实读取、草案提交、最终回复）。实际请求轮数依模型自主规划而变。用户批准新增 2 次后，额度刚好覆盖估算下限，没有额外重试余量；若实际调用超出剩余额度或出现 usage/账本异常，立即停止并保留失败状态。
- **一次性额度已批准：** 在同一隔离实例和原 `retail-06` 账本上将请求上限调整为 14；累计输入 64,000、累计输出 16,384、单次输出 2,048、零自动重试保持不变。代码门限与合成测试已更新；对原账本只读核对仍为 7 笔 confirmed、0 reserved/dispatched/uncertain，更新前后记录不删除、不重置。费用 UNKNOWN，本地请求/token 门禁不是 Provider 金额硬上限。

#### R21 验证结果

| 命令 | 退出码 | 结果 |
|---|---:|---|
| `npm run build` | 0 | 根项目与 RetailOps 构建通过 |
| `npm run typecheck` | 0 | 根与 personal-agent 类型检查通过 |
| `npm test -- --run --reporter=dot tests/durable-validation-budget.test.ts tests/ipc-delivery-startup-recovery.test.ts tests/product-runtime-store.test.ts tests/product-runtime-http.test.ts tests/retailops-analysis-runtime.test.ts` | 0 | 5 个文件、35/35 测试通过；含 14 次零售预算门限、failed input 重启不重放、合法原生恢复及两类完整合成业务链 |
| `npm --prefix apps/retailops test -- --run --reporter=dot` | 0 | 23 个文件、218/218 测试通过 |
| `npm run docs:check` | 0 | 303 个 Markdown 文件通过 |
| `git diff --check` | 0 | 通过 |

本轮没有重跑根全量测试或 `build:all`；R20 固定基线失败仍按历史记录保留。N3 继续 PARTIAL，N4–N6 未完成，Issue #27 保持 IN_PROGRESS；不标记 DONE、不解锁 #28。


### G. 64,000 输入预算批准与旧输入恢复阻塞（2026-12-03）

- 用户批准在同一实例、同一 retail-06 账本上将累计输入上限从 32,000 提至 64,000（新增 32,000）；请求仍最多 12 次，当前余 5 次；累计输出仍 16,384、余 12,980；每次最多 2,048；自动重试 0。
- 仅将 RETAILOPS_ANALYSIS_MAX_INPUT_TOKENS 调至 64,000；DURABLE_VALIDATION_MAX_INPUT_TOKENS 保持 20,000。tests/durable-validation-budget.test.ts 增加 64,000 正向与 64,001 负向边界，并继续验证旧 namespace 的 20,001 被拒绝。定向预算测试 16/16 通过，npm run build、npm run typecheck、npm run docs:check（303 个 Markdown 文件）与 git diff --check 均退出码 0。
- 为加载新编译产物重启隔离实例时，recoverConversationAgents 将此前 failed 的 Session 4791a7de-2a40-4816-8eba-0df71ee0b3b8 中同一旧 Product Input 重新排队（日志 pendingCount=1）。本轮未发送新用户消息，也未重新提交旧 Submission。重启日志写入 system-recover 与随后 run-failure 消息；我在观察到重新排队后即停止 PID 370786 的隔离服务。
- 停止后核验 retail-06 账本仍为 7 笔 confirmed、0 reserved、0 dispatched、0 uncertain；累计用量仍为输入 24,659、输出 3,404，没有新增 Provider 请求。旧 Product Input 保持 failed，没有新 Draft/Operation/Revision；相关历史与 UNKNOWN 费用均保留。
- 现有启动恢复判断会比较最新 pending message 与 recovery notice。此次 run-failure 晚于 system-recover notice；再次启动是否会重新排队尚未安全验证。因此当前不重启服务、不发送新的真实任务、不删除或改写旧输入/消息/账本，也不通过直接编辑数据库、竞速 stop 请求或 NODE_ENV=test 绕过。
- 需要先确认一种不会重放旧 Submission、不会删除历史且能安全终结该 pending conversation input 的既有产品操作。此运行路径已构成 N3 阻塞；非临期场景未运行，Issue 仍 IN_PROGRESS，不解锁 #28。

### G.1 请求额度更新后的预算状态（R21 临期续测前）

同一账本已按批准更新至最多 14 次请求，当前仍为 7 笔 confirmed、剩余 7 次；输入额度余 39,341，输出额度余 12,980，单次最多 2,048、零重试。此次 cap 更新未改写调用历史或用量，真实验收下一步仍需先验证隔离实例恢复路径；费用 UNKNOWN，验收继续 PARTIAL。

### I. R21 新临期任务真实运行结果（2026-12-03）

- 使用原隔离实例 `127.0.0.1:39483`、固定 DeepSeek `deepseek-flash` / Anthropic Messages 配置及原 `retail-06` 账本。新建 Node Durable Session `02f9957d-322b-41fb-9f55-5803c65b51c3`（Conversation 1），只提交一条针对合成授权商品 `product-r19-analysis-fixture`、批次 `batch-r19-near-expiry` 的临期分析任务。Product Input `569fd29b-40b8-4bb5-b181-fe779877b64a`、Request `773a5d7d-c21e-4f86-92a5-1d8aa1e2a7d1`、原生 Submission 9。
- 模型实际自主选择了 `retailops_get_product` 与 `retailops_get_batch`；两项 Tool Result 均成功。随后模型选择 `retailops_measure_markdown`，返回 `PROPOSAL`、`SIMULATED`，有效候选 ordinal 0 为 `CALCULATED` 且 `hardRulesPassed=true`。本次未由测试程序注入工具调用顺序。
- 模型随后尝试调用受控草案工具。首次请求缺少必需字段，第二次参数仍不符合 Schema；第三次 `ACTION_PROPOSED` 参数包含三个当前任务结果引用和 ordinal 0，但服务端拒绝：`SOURCE_MISMATCH` / “Evidence records do not share one canonical source snapshot”。只读核对发现当前合成商品、批次、政策 Evidence 分别绑定 `snapshot-r19-product`、`snapshot-r19-batch-near`、`snapshot-r19-policy`；草案提交要求这些必需 Evidence 属于同一 canonical snapshot。安全校验未放宽，Draft/Operation/Revision 计数均为 0，没有审批或价格执行副作用。
- 第六个模型请求超时且缺少 Provider usage，Product Input 最终为 `failed/MODEL_ACCOUNTING_UNCERTAIN`，Submission 9 为 `unanswered`。账本记录该请求为 `uncertain`，诊断码 `timeout`、`usage_missing`，预估输入 20,195 Token、预留输出 2,048 Token；Native Conversation 中只留有未完整的 `retailops_submit_analysis_draft` 工具调用片段，没有对应 Tool Task 或最终回复。任务由 12 个 Generation/Tool Tasks 组成，全部为终态；没有点击 UI“重试”。
- 本次新增 5 笔 confirmed：累计 usage 为 input 3,708、cache-read 12,288、output 3,011 Token。当前实例账本总计 12 confirmed、1 uncertain、0 reserved、0 dispatched；confirmed 用量为 input 11,343（含 cache-read 29,312，共计 40,655/64,000）和 output 6,415/16,384 Token。请求上限 14，尚有 1 个名义额度，但存在 uncertain 记录，预算 fail-closed，不能继续使用。费用仍为 `UNKNOWN`；没有重置账本或新增模型请求。
- 非临期任务未启动。临期场景没有形成有效草案，N3 保持 `PARTIAL`；N4–N6 未完成，Issue 不标 DONE，#28 不解锁。下一步需先对 SIMULATED fixture 的 canonical snapshot 一致性提出最小修订并通过合成产品入口验证；保留本次失败输入、工具结果、uncertain 账本和未知费用，不从 UI 重试。


### J. R23 合成验收前置检查（2026-12-03）

本轮只使用本地合成 Anthropic Messages Provider，不发送真实模型请求，不追加或重置任何预算，也未写入隔离实例的历史账本。

#### P0-1：业务快照 Evidence 契约

- 更新后的 SIMULATED fixture 使用 canonical snapshot `snapshot-retailops-r23-simulated-2026-12-03`。商品、临期批次、非临期批次和政策分别使用独立 Evidence ID；均保留各自实体 Evidence 引用，属于同一 snapshot。临期批次到期日为 `2026-12-08`，非临期批次到期日为 `2027-06-30`，业务日期为 `2026-12-02`。
- 正向测试使用真实 Product/Batch/Policy Repository 保存这些实体与 Evidence；临期 ACTION_PROPOSED 校验商品、批次、政策三组 Evidence 的 canonical digest 与 snapshot ID。负向测试把政策 Evidence 放入另一 snapshot，草案提交返回 `Evidence records do not share one canonical source snapshot`，Draft、Operation、Revision 均为零。生产快照一致性校验未放宽。

#### P0-2：Anthropic Tool Schema 与历史参数回归

- `retailops_submit_analysis_draft` 的 Pi 参数定义改为顶层 `Object`，`disposition` 为 `NO_ACTION` / `ACTION_PROPOSED` 显式枚举，`proposal` 为可选对象。业务端仍由严格 Zod 判别联合校验，不接受额外字段、不合法 disposition 或缺失的 ACTION proposal。
- Product Runtime 合成集成测试捕获了实际发送给 Provider 的 Anthropic Messages JSON 请求体，断言 `input_schema` 顶层为 Object、没有 `anyOf`/`oneOf`、disposition 枚举值准确、proposal 未列为必填字段。它证明 Pi SDK 生成的线上请求 schema 形状，不代表真实 DeepSeek 调用。
- 回归覆盖历史失败形状 `{}` 及 `ACTION_PROPOSED` 中 `uncertainties` 被传成字符串；两者均在写入前拒绝，Draft、Operation、Revision 不产生。

#### P0-3：正式 Product Runtime 合成双场景

- 通过正式 `/api/messages` Product Runtime、Node Durable、限定 RetailOps 工具集、正式 Profile、同一 Store/SKU/Product/Policy 授权和独立近/远期 Batch scope 运行完整合成链。Provider 是脚本化合成服务；预设工具序列仅用于协议与产品集成控制，不作为模型自主规划证据。
- 非临期链读取商品与非临期批次，收到缺失需求窗口的 `DATA_SOURCE_UNAVAILABLE` 后提交 `NO_ACTION`。在草案工具提交前中断隔离服务，再以相同 SQLite、Session、Submission 原生恢复已持久化的 Batch Tool Result；无已完成读取重复执行，最终 Draft 与 Revision 均为 `DRAFTED`，Operations 为零。
- 临期链读取商品、临期批次，调用 SIMULATED markdown 测算并引用 ordinal 0 的合法候选，提交 `ACTION_PROPOSED`。最终 Draft、Operation、Revision 在同一产品事务链持久化；Operation 保持 `PROPOSED`，Revision 保持 `DRAFTED`，Evidence digests 与 canonical revision digest 核对通过。
- 两条链共享同一 snapshot；无审批或价格执行能力暴露。可见工具仍仅限四个 RetailOps 只读工具及受控草案提交工具。合成账本 10/10 请求 confirmed；这只是测试账本，和历史真实账本分离。

#### P0-4：不确定历史账本只读核验

- 历史隔离实例仍为 12 笔 confirmed、1 笔 uncertain、0 笔 reserved/dispatched。confirmed 输入预算口径 40,655/64,000（其中输入 11,343、cache-read 29,312）、输出 6,415/16,384；费用继续 `UNKNOWN`。
- uncertain 请求因超时、未取得 usage，预约输入 20,195、输出 2,048；该条保持 uncertain，不能推导成零用量或零费用。本轮没有改变其账本记录。
- 只读检查 `src/personal-agent/durable-validation-budget.ts`：预约入口在存在非 confirmed 调用时 fail-closed；结算仅接受 `dispatched`，并只能落为 confirmed 或 uncertain；代码中没有针对 uncertain 的计量核对、终结或人工对账入口。仓库内其他 `resolveUncertain...` 属于 channel outbox，不适用于模型预算账本。现有机制不足以合法解除该门禁；不得改写 ledger 或通过新实例绕过。真实调用保持 BLOCKED，后续需由主控另行决定可审计的对账/终结策略及是否授权新验收。

#### R23 工程验证

| 命令 | 退出码 | 结果 |
|---|---:|---|
| `npm --prefix apps/retailops run typecheck` | 0 | 通过 |
| `npm --prefix apps/retailops test -- --run --reporter=dot` | 0 | 23 个文件、221/221 通过 |
| `npm test -- --run tests/retailops-analysis-runtime.test.ts` | 0 | 1 个文件、2/2 通过；含捕获 Provider 请求 schema 及 Product Runtime 双场景 |
| `npm run build` | 0 | 根项目与 RetailOps 编译通过 |
| `npm run typecheck` | 0 | 根与 personal-agent 类型检查通过 |
| `npm run build:all` | 1 | backend 与 Web build 成功；Agent Runner 在原有 `container/agent-runner/src/runtime/pi/pi-runtime.ts:209` 仍报 TS2322，Pi AI 版本类型重复冲突；该路径未修改，属于 R20 以来记录的固定基线失败 |
| `npm run docs:check` | 0 | 303 个 Markdown 文件通过 |
| `git diff --check` | 0 | 通过 |

本轮未运行根全量测试，R20 已记录的根全量固定失败保持原样，不宣称全量通过。真实临期 ACTION_PROPOSED 与非临期 NO_ACTION 均未完成；RETAIL-06 / #27 仍为 IN_PROGRESS，N3 保持 `PARTIAL`，#28 不解锁。


### K. R24 新批次授权与预算门禁预检（2026-12-03）

- 用户已批准创建独立最终验收批次：DeepSeek deepseek-flash，最多 12 次请求、累计输入估算 96,000 Token、累计输出 24,576 Token、单次输出最多 2,048 Token、零自动重试。该本地预算不构成供应商美元硬上限；缺失 usage 时费用仍为 UNKNOWN。
- 旧批次未改动。旧账本路径为 /home/szz_user/.local/state/opendot-retailops-r19-analysis/app/data/db/retailops/retail-06/model-budgets/instance.json，文件权限 0600，本轮只读 SHA-256 为 723633adfe0b0107490b8d567d9146dfef2fbc3d1740b959f010478c46b2e1ae。保留 12 笔 confirmed、1 笔 uncertain；confirmed 输入 40,655（含 cache-read），输出 6,415；实际费用 UNKNOWN。旧实例 127.0.0.1:39483 只读健康检查通过，未停止、重启或复用。
- 固定源码当前只为 retail-06 提供 14 次 / 64,000 输入 / 16,384 输出 / 2,048 单次输出上限，未发现受支持的实例级限额覆盖。用现有限额创建 R24 账本会超过用户授权边界，因此本轮没有创建新预算账本、没有启动新实例、没有注入 Provider、没有发起模型请求。
- 现有 R23 SIMULATED 夹具的业务日期为 2026-12-02、数据观察日为 2026-12-01；商品、临期批次、非临期批次及政策拥有独立 Evidence ID，并属于同一 canonical snapshot。临期批次到期日 2026-12-08，非临期批次到期日 2027-06-30。这是已通过的合成产品入口输入，不代表已部署至新的 R24 隔离实例；新实例部署和按实际业务日期的 freshness 校验仍待完成。
- 继续执行需增加一个固定限额的 retail-06-r24 专属命名空间：仅该明确命名空间可用 12 / 96,000 / 24,576 / 2,048 限额，独立账本和配置指纹；既有 retail-06 限额、旧账本和普通会话语义保持不变。该方案不是通用可调额度或对账系统。当前因共享预算安全门禁尚未支持此范围，R24 真实验收保持 BLOCKED；需确认该最小、专属的实现范围后才能继续。

### L. R24 专属预算门禁实现与回归（2026-12-03）

- 用户确认上述最小实现范围。新增固定预算命名空间 `retail-06-r24`：12 次请求、96,000 累计输入 Token、24,576 累计输出 Token、单次 2,048 输出 Token。普通 `retail-06` 限额仍为 14 / 64,000 / 16,384 / 2,048。
- 只有 Linux Node Durable 的 RetailOps Analysis mode 可配置 `MINICLAW_RETAILOPS_ANALYSIS_BUDGET_NAMESPACE=retail-06-r24`；未知值、该变量脱离 Analysis mode 均拒绝配置。预算指纹包含 namespace 与固定 Provider 身份。R24 与默认 namespace 在同一实例内绑定到相同账本文件路径，namespace/Provider 配置切换会因指纹不一致而 fail-closed；R24 运行数据目录将由独立 worktree 隔离，绝不复用旧实例数据目录。
- 定向测试覆盖配置拒绝、R24 精确额度和越界、12 次/24,576 输出、累计输入超限、namespace 切换后账本身份拒绝，以及正式 Product Runtime 在两个合成场景中经 R24 namespace 预约和结算。定向结果 21/21 通过；该合成测试不证明真实模型自主规划。

#### R24 实现回归结果

| 命令 | 退出码 | 实际结果 |
|---|---:|---|
| `npm test -- --run tests/durable-validation-budget.test.ts tests/retailops-analysis-runtime.test.ts` | 0 | 2 个文件，21/21 通过 |
| `npm run build` | 0 | 根构建通过 |
| `npm run typecheck` | 0 | 根与 personal-agent 类型检查通过 |
| `npm --prefix apps/retailops test -- --run --reporter=dot` | 0 | 23 个文件，221/221 通过 |
| `npm run build:all` | 1 | Backend/Web 构建成功；Agent Runner 原有 `container/agent-runner/src/runtime/pi/pi-runtime.ts:209` TS2322 Pi AI 类型冲突。本轮未修改该路径或依赖；构建生成的图标差异已还原 |
| `npm test -- --run --reporter=dot` | 1 | 581 个文件：556 通过、12 失败、13 跳过；4,020 项：3,967 通过、9 失败、44 跳过 |
| `npm run docs:check`、`git diff --check` | 0 | 通过；详见最终提交回执 |

全量失败保持原样。9 个失败测试与本报告固定基线对照中记录的 Hono 路由导入、跨进程/IPC 时序、Pocket 子进程文案及 RetailOps 日期窗口签名相同；RetailOps 日期窗口仍是 `retailops-product-tools.test.ts` 期望 `DATA_SOURCE_UNAVAILABLE`、实得 `INVALID_ARGUMENTS`。本轮没有重跑固定基线全量套件，因此引用既有对照证据，不声称本轮做了新基线复测；没有修改失败测试、断言或相关运行逻辑。

此阶段仅证明 R24 预算门禁和合成 Product Runtime 预检通过。新隔离 worktree、实例、Provider、SIMULATED 数据部署及实际业务日期 freshness 检查尚待完成；没有发送任何真实模型请求。临期与非临期真实决策仍未验收，N3 保持 `PARTIAL`。


### M. R24 隔离快照部署与合成产品入口预检（2026-12-03）

- 代码分支 `feat/retail-06` 当前 HEAD 为 `97c75054b54f69e7ec4bcfa1bcd07fd06c235e32`。R24 真实验收运行于独立 worktree `/home/szz_user/projects/OpenDot-RetailOps-R24-final-batch`，同一源码 SHA，Node v24.22.3、npm 11.19.1、Git 2.43.0、WSL2 Linux x86_64。未使用 Windows `node_modules`。
- R24 服务 `127.0.0.1:39484` 仅监听 loopback；`GET /api/health` 返回 healthy。Provider 配置页面仍在初始管理员步骤，`/api/auth/status` 为 `initialized=false`。本次没有创建真实模型账本，也没有发送任何 Provider 请求。旧实例 39483 与旧账本未触碰。
- 新隔离数据根为 worktree 内的 `data/`（目录权限 0700）；RetailOps 数据库 `data/retailops/retailops.sqlite` 权限 0600，SHA-256 `82074c4109f81cf704479fdd8c324d63be7555bab8838f944cdcc0257d58d519`。旧批次 ledger SHA-256 仍为 `723633adfe0b0107490b8d567d9146dfef2fbc3d1740b959f010478c46b2e1ae`；R24 ledger 当前为 NOT_CREATED。
- 使用已批准的 FreshRetailNet 固定快照原始目录 `/mnt/d/workSpace/codeAgent/OpenDot-RetailOps-02/data/retail-02/freshretailnet-c374e85975c82816c495acfa904cc55ab14a47d3-2026-11-27-01`，并通过正式 `importPublicHistory` 用例导入新隔离 SQLite。revision `c374e85975c82816c495acfa904cc55ab14a47d3`；train 6,660 行 / 74 SKU / 2024-03-28 至 2024-06-25，SHA-256 `4b1f0c5922d54b991eca9cef3b7a5cb98f1878097cd320fbe6f2af44b6a5e005`；eval 518 行 / 74 SKU / 2024-06-26 至 2024-07-02，SHA-256 `0934c95835208fdd32938ba3e4b69b7c4389d6eca5f4560e0b648866c3bb47d2`。查询回读共 7,178 行。该历史数据是固定公开历史快照，不代表当前门店实况或实体销量。
- 同一 R24 canonical snapshot `snapshot-retailops-r24-simulated-2026-12-03` 下写入商品、临期批次、非临期批次和政策；四者分别绑定独立 Evidence ID，均标记 SIMULATED，观测时间为 2026-12-03。授权 scope 固定为 store 0 / SKU 4 / 单一商品与政策及两个批次。业务日期 2026-12-03，临期批次到期 2026-12-08，非临期批次到期 2027-06-30；库存守恒为实物 8 = 不可售 1 + 可售 6 + 预留 1。按仓储读取的实际 fixture 与 Evidence 做排序 canonical SHA-256 得到 `743d8600a39af38064363070247e74a51a2c8eeda51fc011ad881f20f5266377`。
- 在该实例数据库和 scope 上执行无模型的确定性工具预检：商品及两个批次均 FOUND；固定历史需求估算 COMPLETED，完整 90/90 天样本，值语义为 `PROVIDER_NORMALIZED_SALE_AMOUNT`；临期及非临期 SIMULATED 测算均返回一个候选，ordinal 0 为 CALCULATED；store 1 的需求读取被拒绝为 OUT_OF_SCOPE。此处为受控工具层直接调用，不作为模型或 Product Runtime 证据。
- 另运行临时合成 Product Runtime 集成预检：以 R24 实际 RetailOps SQLite 的副本启动正式 Node Durable Product API，由脚本化 Anthropic SSE Provider 驱动 NO_ACTION 与 ACTION_PROPOSED 两条产品链；检查到固定历史需求结果、归一化金额语义、DRAFTED Revision、ACTION 的 PROPOSED Operation 及 canonical digest，未触发审批或价格执行。此 Provider 预设了工具调用序列，**只证明产品协议、授权、写入与持久化控制，不证明真实模型自主规划**。临时测试首次失败是临时断言仍只列出两个 NO_ACTION Evidence binding；加入本场景显式引用的 Demand binding 后重跑通过：1 项通过、另 1 项因名称过滤跳过，退出码 0。源 R24 数据库 SHA-256 测试前后均为 `82074c4109f81cf704479fdd8c324d63be7555bab8838f944cdcc0257d58d519`。脱敏日志保存在隔离 worktree `data/logs/retail-06-r24-synthetic-product-preflight.log`；临时 harness 未提交。
- R24 真实验收仍 BLOCKED，等待用户在 loopback UI 完成专用管理员和 DeepSeek Provider 配置，并将单次模型输出上限设为已批准的 2,048 Token。配置前不启动分析模式、不创建预算预约、不发送消息。后续真实任务仍需模型自主选择路径并通过原授权工具；合成结果不能替代该验收。


### M.1 R24 管理员初始化状态更新（2026-12-03）

- R24 服务只读回读仍为 healthy，监听在 `127.0.0.1:39484`。在用户完成初始化后，`GET /api/auth/status` 从 `initialized=false` 变为 `initialized=true`。
- 该回读只确认管理员初始化；尚未核实 Provider 的非敏感公开字段或 2,048 Token 输出上限。未创建 R24 预算账本，真实模型请求数仍为 0。Provider 配置完成前不启动 Analysis mode。
### N. R24 真实模型双场景结果（2026-12-03）

#### 运行范围与安全边界

- 用户在隔离实例安全 UI 保存 Provider 后，核验到 DeepSeek Anthropic Messages、模型 deepseek-flash；API Key 仅确认已配置，不读取、输出或复制。单次输出上限 2,048 Token，零自动重试。
- 两项任务均由正式 Product API / Node Durable 执行，运行源码基线 97c75054b54f69e7ec4bcfa1bcd07fd06c235e32，为 feat/retail-06 后续提交的祖先。隔离实例 127.0.0.1:39484 仅监听 loopback，健康检查 healthy。运行日志：data/logs/retail-06-r24-analysis-server-restart.log。
- 两项任务使用同一 SIMULATED snapshot：snapshot-retailops-r24-simulated-2026-12-03，观测时间 2026-12-03T00:00:00Z。商品、两个批次和政策仍分别有独立 Evidence ID，均为 SIMULATED。只读回读确认商品、批次、政策身份及业务事实：近效期批次到期日 2026-12-08、非临期批次 2027-06-30，质量 PASS；两批次库存均满足 8 = 1 不可售 + 6 可售 + 1 预留。业务数据库 SHA-256 从预检值 82074c4109f81cf704479fdd8c324d63be7555bab8838f944cdcc0257d58d519 变为 e6ba2942253924d41539b1a48b8bb7a70b8edb8fbcd21ff5da732f6b06337477，数据库包含新增 Draft、Revision、Operation，因此整库摘要变化不作为 fixture 被修改的证据；隔离库位置为 data/retailops/retailops.sqlite。
- 两次请求均由模型按情景自主选择工具，测试程序未注入工具序列。没有审批或价格执行副作用。

#### 两个真实任务及持久化结果

| 场景 | Session / Product Input | 原生状态 | 模型实际工具轨迹 | 业务结果 |
|---|---|---|---|---|
| 临期 | Session 326dc744-23a6-408a-a23c-793b2b3b39bf；Input 648a95e1-c446-456d-9205-5805be2aa4a8 | Input completed；该会话 SQLite 中 Submission 9 done；4 次模型请求均 confirmed | retailops_get_product + retailops_get_batch；retailops_measure_markdown；retailops_submit_analysis_draft | ACTION_PROPOSED，Draft analysis-draft-c2d4b5e1ebe8b5f2558fc89d8e91370eb12b9cb6d27b7c95a7390d2253eba4d6 / DRAFTED rev 1；Draft digest sha256:b72ec8253f938700541fc05030b9fdf0c97c08c9408a382c5a07b500d3d54d39；Revision canonical digest sha256:2ffccdfcbb3fa087daf7fff67b88f334d5267ecd20214ccbe3ca2f788b076f5a。Operation analysis-operation-b0db119e40b19446a9c8d26752fce7355c13f09716282e0bf0cf8ebad48bfaa7 为 MARKDOWN_PROPOSAL / PROPOSED。 |
| 非临期 | Session d10171ab-13ea-42b3-867f-df09f5cbdb18；Input 1df58ebe-95aa-43b3-82f9-3a74487b5410 | Input completed；该会话 SQLite 中 Submission 9 done；5 次模型请求均 confirmed | retailops_get_batch + retailops_get_product；retailops_measure_markdown；首次 retailops_submit_analysis_draft 因 Evidence 不属于 Draft snapshot 被拒；模型修正引用后再次提交成功 | NO_ACTION，空 Operations；Draft analysis-draft-65e43fdf0d403758ece7765a8479fd729d9395fcbe487d4105991be51b65d7fd / DRAFTED rev 1；Draft digest sha256:1262e6107692db5bf116693300d2a09e7639e6440d6307cc633d3490fe15b60b；Revision canonical digest sha256:f0c73902e5ab157ac264a1a0486c5cc33eb8817ca27624d95012aa4aaac9b97e。 |

- 临期测算实际返回候选 ordinal 0，resultRef=744e7294-0d32-4384-9a85-4cf0942e01e3，折扣 50 分、建议价 650 分；基准价 700 分、成本 500 分，hardRulesPassed=true。Operation 仅为 PROPOSED，不具备批准或执行状态。
- 两份草案的 Tool Result、Evidence、Native Trace 与 Revision digest 均可从隔离数据库回读。临期草案绑定商品、批次、政策 Evidence；非临期草案绑定商品与批次 Evidence，Draft 中保存相同 policy ID/revision。失败的非临期提交调用保留在 Native Trace 中，错误后模型恢复并成功保存；没有第三份草案。
- 临期测算结果说明需求/损耗参数来自输入中的 SIMULATED 场景假设，并非已验证的实体销量、实际需求或价格弹性。两个场景都使用了 retailops_measure_markdown；非临期模型最终因缺少宿主需求/阈值证据而选择 NO_ACTION。归一化公开销售额未被解释为实体销售数量。
- 两个最终模型回复都出现“未写库”表述，但 SQLite 回读确认 Draft 与 Revision 已持久化。这是回复事实表述不一致；以产品状态和持久化记录为准。
- 成功的 NO_ACTION 修订保存了 policy ID/revision，但 Evidence binding 只有商品与非临期批次；该事实保留供 Review，不表述为政策 Evidence 已绑定。

#### 预算、旧批次与费用

- 新 R24 ledger：data/db/retailops/retail-06/model-budgets/instance.json，权限 0600。12 次授权中已使用 9 次且均 confirmed；reserved、dispatched、uncertain 均为 0，diagnostics 为空。用量：input 5,409、cache-read 25,088、cache-write 0、output 4,379 Token；本地预算口径 input 30,497 / 96,000、output 4,379 / 24,576。未超过单次 2,048 输出上限，无自动重试。
- Provider usage 的 cost 字段为 0，但不是供应商账单证明，不能说免费；本批次实际费用仍为 UNKNOWN。
- 旧批次仍为 12 confirmed + 1 uncertain；确认输入 40,655（含 cache-read）、输出 6,415，费用 UNKNOWN。本轮只读 SHA-256 仍为 723633adfe0b0107490b8d567d9146dfef2fbc3d1740b959f010478c46b2e1ae，没有清除或修改旧账本。

#### 节点矩阵与结论

| 节点 | 结论 | 依据 |
|---|---|---|
| N0 | PASS | R17 冻结的基线、依赖、隔离范围、工具及预算约束；本轮复核旧账本摘要与运行实例。 |
| N1 | PASS | Analysis Profile/Skill、严格草案契约及代码层规则已完成，见前序回执。 |
| N2 | PASS | 正式 Product Runtime、精确 RetailOps 工具权限、Trace 与受控 DRAFTED 提交已通过合成入口及前序真实工具层验收。 |
| N3 | PARTIAL | 两个不同场景都由真实模型自主产生工具调用，并保存不同 disposition 的草案；但两场景实际核心工具集合相同（商品、批次、Markdown、草案提交），未满足“工具路径差异”标准。不能把调用顺序不同或决策结果不同等同于路径不同。 |
| N4 | PASS（已验证部分） | 两个 Draft/Revision、Evidence/Trace 与 canonical digest 可复核；一个 PROPOSED Operation、一个 NO_ACTION 空 Operation 集合正确；Evidence 引用错误被拒后模型恢复。没有审批/执行副作用。其余确定性负向覆盖见前序回执。 |
| N5 | PARTIAL | 本轮未改业务源码，仅补验收文档。R24 工程结果沿用 Section L：RetailOps 包测试 221/221 通过；build:all 因既有 Agent Runner TS2322 失败；根全量测试的 9 项失败/12 文件失败本轮未重跑，保留此前基线归类、不声称全量通过。本轮仅重跑 docs:check（退出码 0，303 个 Markdown 文件）与 git diff --check（退出码 0）。 |
| N6 | IN_PROGRESS | 更新现有 PR #105 的验收记录和说明，保持 Draft、Issue #27 OPEN/IN_PROGRESS，等待主控 Review。 |

**最终结论：PARTIAL。** 临期 ACTION_PROPOSED 与非临期 NO_ACTION 的真实产品链及持久化均已有可复核证据；N3 的不同工具路径标准未满足，因此 #27 未完成、Issue 不关闭、#28 不解锁。本轮不追加真实调用、不扩大批准预算，也不把草案生成结果表述为完整经营分析验收。

### O. R25 最终回复与草案状态一致性收口（2026-12-03）

#### 回读范围与原始回复

- 只读回读隔离实例 `127.0.0.1:39484` 的两份 Durable Session 数据库：`data/db/durable-sessions/326dc744-23a6-408a-a23c-793b2b3b39bf.sqlite` 与 `data/db/durable-sessions/d10171ab-13ea-42b3-867f-df09f5cbdb18.sqlite`；并与 `data/retailops/retailops.sqlite` 中的 Draft、DraftRevision、Evidence 和 Operation 交叉核对。没有读取 Provider 凭据文件，没有发起模型请求，也没有修改这些历史数据库。
- 临期 Session 的原生最终 Assistant 回复在 entries.commit_seq=122；开头为“已保存：DRAFTED（初始草案，未审批、未执行）”，列出 ACTION_PROPOSED、候选 ordinal 0、结果引用 `744e7294-0d32-4384-9a85-4cf0942e01e3`，末尾为“本次未审批、未调价、未写库”。
- 非临期 Session 的原生最终 Assistant 回复在 entries.commit_seq=164；开头为“已保存，状态为 DRAFTED。”，列出 NO_ACTION、proposal 未填、无 Operations；解释首次提交因 Evidence 不在 Draft snapshot 被拒，且从成功提交中移除政策 Evidence；末尾为“本草案仅为初始 DRAFTED，未审批、未执行、未写库”。
- 两份完整原始回复仍保留于各自 Native Durable SQLite。“未审批/未执行/未调价”与实际状态一致；“未写库”究竟意指模型未直接写数据库，还是误述草案状态，现有证据无法证明其主观含义。按用户可见的状态断言，它与可信持久化回执矛盾，应标记为不准确。历史文本不改写。

#### 可信工具回执、Evidence、Trace 与持久化状态

- 临期 Submission 9 的原生工具调用顺序与结果：商品 `retailops_get_product` → FOUND（call `call_00_ET_xkD9q5MuINsiPqIlQriO4604`，resultRef `8cd8d638-9a3c-4b71-a084-cc0cfd8182cf`）；批次 `retailops_get_batch` → FOUND（`call_01_ET_Nxm14I1VcWMcbOI0yE5H1260`，`1f73e46f-b501-48a9-825f-f84eea5d2832`）；测算 `retailops_measure_markdown` → PROPOSAL（`call_00_Hkt6heOYnEN94qcDFWLS0879`，`744e7294-0d32-4384-9a85-4cf0942e01e3`）；提交 `retailops_submit_analysis_draft` → DRAFTED（`call_00_aCQWEhgeXwUXlYD55OgW9576`）。工具结果及调用 ID 均在该 Submission 的原生记录中。
- 临期已保存 Draft `analysis-draft-c2d4b5e1ebe8b5f2558fc89d8e91370eb12b9cb6d27b7c95a7390d2253eba4d6` 状态 DRAFTED、Revision 1 的 canonical digest 为 `sha256:2ffccdfcbb3fa087daf7fff67b88f334d5267ecd20214ccbe3ca2f788b076f5a`；Draft digest 为 `sha256:b72ec8253f938700541fc05030b9fdf0c97c08c9408a382c5a07b500d3d54d39`。Operation `analysis-operation-b0db119e40b19446a9c8d26752fce7355c13f09716282e0bf0cf8ebad48bfaa7` 为 MARKDOWN_PROPOSAL / PROPOSED。Evidence binding 对应商品、临期批次和 Markdown 结果，Trace 绑定 Session、Submission 9 与四个调用 ID；Operation 未审批、未执行。
- 非临期 Submission 9 的原生工具调用与结果：批次 `retailops_get_batch` → FOUND（call `call_00_ET_xlEU5rt2qQLn6CXrbwUe6406`，resultRef `2e426d55-0d3b-4984-927a-b29df91c4641`）；商品 `retailops_get_product` → FOUND（`call_01_ET_AcvBD7pFVdByid9qnwiA5727`，`514db692-982e-4f8d-a8d5-7c875742fd5c`）；Markdown 测算返回 PROPOSAL（`call_00_4ykkypH2Tur9610aW7Dt4424`，`9b37081f-9784-445d-8c87-6c24d748aeb6`）。第一次提交 call `call_00_aN5eYx8nxa6tS2bGLrtE8702` 被宿主以 “Bound Evidence must be in the Draft snapshot” 拒绝；成功重提 call `call_00_kNYb8HUFakqbyqUEMo010035` 返回 DRAFTED。两次结果都保留在原生记录。
- 非临期 Draft `analysis-draft-65e43fdf0d403758ece7765a8479fd729d9395fcbe487d4105991be51b65d7fd` 为 DRAFTED，Revision 1 canonical digest 为 `sha256:f0c73902e5ab157ac264a1a0486c5cc33eb8817ca27624d95012aa4aaac9b97e`，Draft digest 为 `sha256:1262e6107692db5bf116693300d2a09e7639e6440d6307cc633d3490fe15b60b`；Operations 为空。成功 Revision 的 Evidence digest/binding 仅含商品 `evidence-retailops-r24-product` 和非临期批次 `evidence-retailops-r24-batch-non-expiring`，Trace 绑定该 Session、Submission 9 及商品/批次/成功提交调用。Draft 保存了 policy ID/revision，但成功 NO_ACTION Revision 没有政策 Evidence binding；没有以未绑定政策 Evidence 声称政策已验证。Markdown Tool Result 曾存在，但不属于该成功 Draft 的 Evidence binding。
- 两个真实场景最终使用了相同核心工具集合（商品、批次、Markdown 测算、草案提交）；只存在顺序/结果/disposition 差异，没有达到工具路径不同的原验收标准。NO_ACTION 保持空 Operations 且仅 DRAFTED；未产生审批或执行副作用。

#### 原生草案工具提交回执

- 临期成功 Tool Result（commit_seq=101，call_00_aCQWEhgeXwUXlYD55OgW9576）原文：{"status":"DRAFTED","draftId":"analysis-draft-c2d4b5e1ebe8b5f2558fc89d8e91370eb12b9cb6d27b7c95a7390d2253eba4d6","revision":1,"canonicalDigest":"sha256:2ffccdfcbb3fa087daf7fff67b88f334d5267ecd20214ccbe3ca2f788b076f5a","disposition":"ACTION_PROPOSED","idempotentReplay":false}
- 非临期首次提交 Tool Result（commit_seq=92）被拒绝，原始错误为 Bound Evidence must be in the Draft snapshot；成功重提 Tool Result（commit_seq=140，call_00_kNYb8HUFakqbyqUEMo010035）原文：{"status":"DRAFTED","draftId":"analysis-draft-65e43fdf0d403758ece7765a8479fd729d9395fcbe487d4105991be51b65d7fd","revision":1,"canonicalDigest":"sha256:f0c73902e5ab157ac264a1a0486c5cc33eb8817ca27624d95012aa4aaac9b97e","disposition":"NO_ACTION","idempotentReplay":false}

#### 产品最终结果修正及回归

- `src/personal-agent/product-runtime.ts` 现在只在已完成 Product Runtime 结果投影时，使用本次 `waitForInputResult` 返回的原生 Submission ID 查找同一 Session/Submission 的 DraftRevision。仅当 Revision 与 Draft 均为当前 DRAFTED，NO_ACTION 的 Operations 为空，或 ACTION_PROPOSED 的唯一 Operation 为 PROPOSED 时，附加宿主生成的状态、revision 和 canonical digest 回执；未找到或无法校验时明确显示未确认/无法验证，不接受模型自述作为保存证明。
- 原生 Assistant 回复及 `bindProductTaskSource` 输入保持原样，未更改历史会话；产品可见结果增加可信宿主回执，明确“已保存 DRAFTED”以及“未审批/未执行调价”。本回执没有把未执行误说成未保存。
- 新增的正式 Product API 合成回归断言两种情景的用户可见最终结果均含相符的宿主回执，并验证 Native Durable SQLite 内原始合成 Assistant 最终文本仍保持原值。首次测试发现 monitor 收到的 ProductInput 是提交前快照，其 `submission_id` 仍为 null；实现已改用 monitor 的原生 Submission ID，随后定向测试通过。测试不发送真实模型请求。
- NO_ACTION 的政策 Evidence 限制按上节如实保留；本修正不扩大 Evidence 绑定，不增加工具或状态能力。

#### 最新 N0–N6 验收矩阵

| 节点 | 状态 | R25 最新结论 |
|---|---|---|
| N0 | PASS | 复核既有隔离实例、R24 批次和历史记录；运行仅做只读回读，无新预算、无新请求。 |
| N1 | PASS | Analysis Profile/Skill、结构化决策、硬规则及受控草案提交保持已验收。 |
| N2 | PASS | 真实 Product Runtime、精确工具集、Native Trace 与 Draft 提交链已有真实及合成证据。 |
| N3 | PARTIAL | 临期 ACTION_PROPOSED 与非临期 NO_ACTION 均由真实模型自主调用工具并成功保存；两个场景核心工具集合相同，原“情景相关工具路径差异”标准未通过。用户已批准将该差异作为 #39 Agent Eval 后续量化指标；批准调整不改变本节点 PARTIAL，也不改写原始同路径证据。 |
| N4 | PASS（范围注明） | 两份 Draft/Revision、Evidence binding、Trace、Digest、PROPOSED/空 Operations 状态已回读。NO_ACTION 未绑定政策 Evidence，此点不表述为已验证；拒绝审批与调价执行能力的既有约束保持。 |
| N5 | PARTIAL | 本轮 R25 变更的 targeted Product API 2/2、`npm run build`、`npm run typecheck`、`npm run docs:check` 和 `git diff --check` 均通过。总体全量回归仍非全绿：保留既有 `npm run build:all` 的 Agent Runner TS2322 基线失败及根全量测试历史失败，不扩展基线例外；本轮未重跑根全量测试。 |
| N6 | DONE（R26 收口） | PR #105 已合并，merge SHA 7bf5b99d41c4a67f24f0250465f37c6d3f785a41；Issue #27 CLOSED/DONE，Project 状态 Done。N3 仍为 PARTIAL；未重跑或重写真实验收证据。 |

**R25 结论：PARTIAL。** 两份真实草案及其持久化事实已核实；此前“未写库”属于错误/矛盾的最终回复措辞，已在正式产品结果投影中增加可验证宿主回执，原始模型记录保持不变。R24 真实模型预算、9 笔 confirmed 和 UNKNOWN 费用不变；旧 uncertain 账本不变。用户已批准把工具路径差异作为 #39 Agent Eval 后续量化指标；原 N3 结果仍为 PARTIAL，不伪称通过。PR #105 转为 Ready for review，Issue #27 保持 Open 并同步 REVIEW；不关闭 #27、不解锁 #28。

#### R25 变更范围与证据位置

- 本轮代码/测试：`src/personal-agent/product-runtime.ts`、`tests/retailops-analysis-runtime.test.ts`。
- 本轮文档：`docs/retailops/acceptance/RETAIL-06.md`、`docs/retailops/plans/RETAIL-06-EXECUTION-PLAN.md`。原始 Issue 验收标准未改写。
- 完整原始模型回复、Native Tool Call/Result 和 Session Trace 保留在上述 R24 隔离 worktree 的两个 Durable Session SQLite 文件；草案、Revision、Evidence 和 Operation 保留于同 worktree 的 `data/retailops/retailops.sqlite`。日志：`data/logs/retail-06-r24-analysis-server-restart.log`。本轮未截取截图。凭据文件未读取、复制或提交。
