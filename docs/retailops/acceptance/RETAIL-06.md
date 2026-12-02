# RETAIL-06 经营分析 Agent 节点验收回执

- 日期：2026-12-02
- 分支：`feat/retail-06`
- 基线：`4a09e84eee7a6e4145dd6b187b1f6de773f8ab98`
- 起始 PR HEAD：`e2dfcfcc427447353658f7cb1eebbd38e6ececc5`
- 当前节点：N1、N2 完成；N3 真实模型验收待单独授权；N4–N6 未完成
证据边界：本回执的运行验证全部使用合成 Provider；没有发送真实模型请求。

## 节点结论

| 节点 | 结论 | 说明 |
|---|---|---|
| N0 | PASS | 基线、输入、隔离模式、文件范围及测试范围按 R18 审查冻结。 |
| N1 | PASS | Analysis Profile/Skill、Decision、NO_ACTION、可信 Tool Result 绑定及草案提交已实现并通过定向测试。 |
| N2 | PASS（合成产品入口） | 正式 Product API 和 Node Durable 入口完成一条确定性工具—草案—最终回复链；不代表真实模型自主规划。 |
| N3 | NOT_RUN | 临期与非临期真实模型动态工具路径尚未执行；等待独立真实调用预算批准。 |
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
| `npm test -- --run --reporter=dot`（R19 全量） | 退出码 1；Vitest 汇总 556 passed、9 failed、44 skipped（4011 tests）；12 个测试文件失败、13 个跳过。失败未与基线逐项对照，不能认定为历史失败。输出中可见 `tests/retailops-product-tools.test.ts` 的一项断言收到 `INVALID_ARGUMENTS`（日期窗口无序或超界），而该测试期待 `DATA_SOURCE_UNAVAILABLE`；其余失败需按原始日志进一步归类。 |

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

真实模型动态规划、两种情景差异、真实 Evidence 时效拒绝和完整业务分析质量尚未验收；根仓库 `build:all` 与全量测试均未通过，且全量失败尚未完成基线归因。N1/N2 的合成工程节点为 PASS；R19 RetailOps 包级回归 218/218、Agent/预算/Durable 定向回归 26/26 通过。RETAIL-06 整体保持 IN_PROGRESS，不能据此标记 Issue DONE 或解锁 #28。

## R19 安全收口及 N3 真实验收准备

R19 在既有 PR #105 上补齐下列工程约束，不创建新的 Runtime、Trace 数据库或计量体系：

- **P0-1 业务事实充分性：** 所有决策都必须引用当前任务的原生 retailops_get_batch Tool Result。商品/批次严格 schema、完整公开快照摘要、Evidence 来源与时间、freshness rule、批次 expiry、quality 与 inventory partition 均对照当前授权实体校验；assessSellability 对未知质量、过期边界和日期基准不一致保持拒绝。NO_ACTION 不再能以商品 Evidence 单独保存。持久化事务开始后再次比较 Product/Batch/Policy 与 Evidence 绑定，覆盖校验和写入间实体变化。
- **P0-2 Durable Evidence 恢复：** 提交工具读取 Pi Durable 原生 Conversation entries 和 GenerationTask/ToolTask checkpoint，按该 Submission 的单一 UserEntry 至当前 Assistant checkpoint 限界检索。逐项核对 ToolTask、父 GenerationTask、Tool Call、ToolResultEntry 与终态 completed，并复核读取前后的原生来源身份。仅重建同 Session/Submission 的原生已完成工具结果；不重跑读取，不从其他 Submission 恢复。隔离测试在 Batch 读取 checkpoint 已提交后、草案写入前 SIGKILL 子进程，重启同一临时实例并以原 Session/Submission 恢复；账本没有在途请求。
- **P0-3 业务幂等：** Draft/Operation/Revision 稳定身份按同一 Session + Native Submission 计算，不随 Tool Call ID 变化。相同调用回放只保留一份 Draft/Revision；同一业务键不同输入冲突。正式入口 ACTION_PROPOSED 集成覆盖持久化失败时 Draft、Operation、Revision 均回滚。
- **P1 产品入口：** 合成 Provider 经正式 Product API 与 Node Durable 完成 NO_ACTION 原生恢复、ACTION_PROPOSED、实际 Batch 读取、临期测算、candidate ordinal、受控 Operation 和 DRAFTED Revision。Markdown fixture 仍将 legacy validation 模式限定在原固定 Batch/Policy；分析模式只有在宿主 scope allowlist 命中后，才允许同一 Product/Policy 下的第二个授权 Batch。两者均是脚本化 Provider 协议/接线证据，不是模型自主规划。Tool allowlist 固定为四个只读 RetailOps 工具和唯一受控草案工具；嵌入式工具结果指令不能扩大 allowlist，Bash、Workspace Read/Write、MCP 等仍被服务端拒绝。单元覆盖缺失/过期/跨任务 Evidence、Batch 变化、未知质量/expiry、跨 scope、重复提交和事务回滚。
- **预算与情景切换：** 同一实例支持冻结的两个 Batch scope；scope 清单影响运行身份但不改变 retail-06 预算指纹。合成预算测试用同一 Session/实例/固定模型依次模拟两个情景，共用一个累计账本。额度为 12 次请求、输入估算 20,000、累计输出 16,384、单次输出 2,048、零自动重试；此为本地 token admission，不是 Provider 金额硬上限。
- **N3 真实任务提案：** 在专用隔离 Linux Node Durable 实例中，使用单店单 SKU、同一商品/政策下的两个不同授权批次（一个临期、一个非临期），将两个 batch ID 一次性冻结在同一 scope allowlist。两次任务在同一实例、同一 Session、同一 Provider 配置、同一 retail-06 账本顺序提交。第一个任务要求根据真实临期事实形成受审查 ACTION_PROPOSED 候选；第二个根据远离到期日期和当前库存/质量事实独立判断是否 NO_ACTION，并可按需要选择历史需求工具。测试端不脚本化模型工具调用。逐笔留存 Native 工具调用/结果顺序、Session/Submission/Task、Evidence source/time/digest、Draft/Revision digest、Provider usage 与账本状态。若实际路径不满足业务证据要求、usage 缺失/非法、预算预约失败、出现 uncertain 或越权尝试，立即停止，保留历史账本，不重置后重试。
- **真实调用状态：** 用户已批准上述 N3 预算并授权执行两个真实任务；截至本回执更新时，尚未发送新的真实模型请求，待专属隔离实例、Provider 与双批次 fixture 核验完成后按序执行。
