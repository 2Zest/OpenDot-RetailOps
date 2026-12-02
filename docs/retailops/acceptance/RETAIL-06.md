# RETAIL-06 经营分析 Agent 节点验收回执

- 日期：2026-12-02
- 分支：`feat/retail-06`
- 基线：`4a09e84eee7a6e4145dd6b187b1f6de773f8ab98`
- 起始 PR HEAD：`e2dfcfcc427447353658f7cb1eebbd38e6ececc5`
- 当前节点：N1、N2 完成；N3 待真实模型授权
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

定向覆盖包括：NO_ACTION 空操作、非法空操作拒绝、旧 Draft/Revision 形状与规范摘要兼容、同键幂等及异参冲突、未知/跨实体/过期/未持久化 Evidence 拒绝、仅由可信 SIMULATED 计算形成 Operation、事务失败回滚、analysis 模式非法配置拒绝、工具精确 allowlist、正式 Product API 与 Node Durable、原生身份绑定、DRAFTED Revision/Trace 持久化、独立预算账本、uncertain 保护及旧 namespace 上限不变。

## 合成运行证据与限制

- 隔离临时目录、临时 SQLite 和本机 HTTP Anthropic 兼容合成 Provider；测试退出时清理。没有触碰用户工作区、真实会话或现有服务。
- 正式 Product API 入口按测试 Provider 返回的确定性序列完成：读取一个合成商品事实 → 提交显式 NO_ACTION → 返回最终文本。实际 Provider 请求 3 次、ledger 3 笔 confirmed，合成输出用量共 360 Token；草案和 Revision 各 1 条，均为 DRAFTED、零 Operation。
- 本测试脚本预设调用序列，只验证协议接线、权限、持久化、Trace 与预算，不作为模型自主规划证据。
- 预算单测模拟非临期 3 轮及临期 5 轮，共 8 次合成结算、每次 200 输出 Token，累计 1,600 输出 Token；该组仅验证账本算法，不代表产品入口真实完成两个业务任务。
- 另测每次预留 2,048 输出 Token 且两笔真实用量各为 2,048 时，第 3 笔会被 `retail-06` 累计上限拒绝。4,096 上限可支持低实际输出的合成八轮样例，但不能保证 8 笔均使用到每笔 2,048 上限。
- 为避免真实业务任务在最终回复前遭累计输出预算拒绝，建议单独审查将 retail-06 累计输出上限提高到 16,384（覆盖 8 笔请求的最坏预留）；保持每请求 2,048、12 次请求、20,000 输入估算和零自动重试不变。当前实现仍保留 4,096，不改预算、不重置账本。真实模型调用及任何预算调整均等待用户批准。按当前 DeepSeek 官方峰值价估算，提案额度 token 费用上限约为 $0.025661（20,000 输入 cache-miss + 16,384 输出）；该价格会变动，本地 token 限制不是 Provider 强制费用上限。

## 后续 N3 方案

预算边界确认后，在专属隔离实例固定相同 Provider、模型、单店单 SKU scope 和 `retail-06` 账本，运行临期与非临期两项真实任务。由模型根据各自不同的可信事实自行选择查询；记录 Native tool/结果顺序、Session/Submission/Task 身份、草案及 Revision 摘要、Evidence 来源与时效、确认用量。不得预设真实模型工具调用序列。任一账本 uncertain、usage 缺失、预算预约失败或 Evidence 无效时停止。真实测试不批准调价、审批或执行，不触碰 #25 历史预算。

## 未完成与结论

真实模型动态规划、两种情景差异、真实 Evidence 时效拒绝和完整业务分析质量尚未验收；根仓库全量测试及 `build:all` 尚未执行。N1/N2 的合成工程节点为 PASS，213 项 RetailOps 包级回归及 8 项相关 Product Runtime 回归通过；RETAIL-06 整体保持 IN_PROGRESS，不能据此标记 Issue DONE 或解锁 #28。
