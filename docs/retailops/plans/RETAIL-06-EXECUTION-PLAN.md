# RETAIL-06 N0 执行计划（R17）

日期：2026-12-02
状态：N0–N2 PASS；N3 PARTIAL（真实双场景草案已保存但工具路径相同；用户批准转由 #39 Agent Eval 后续量化）；N4 PASS（限制已记录）；N5 PARTIAL；N6 REVIEW
Issue：[#27 RETAIL-06 经营分析 Agent](https://github.com/2Zest/OpenDot-RetailOps/issues/27)
执行分支：`feat/retail-06`
目标分支：`develop/retailops`

## 1. 任务与真实业务结果

给定一个单店、单 SKU 的经营情景及可信商品、批次、政策和需求证据，分析 Agent 选择最必要的只读工具，产出可审查、带来源和时效的结构化决策草案。缺少可信证据、证据与实体不匹配或证据过期时，拒绝保存为有效决策；Agent 不批准、不执行调价。

最小循环为：任务输入 → 读取所需上下文 → 模型选择下一项只读查询或结束 → 观察工具结果 → 继续判断 → 提交结构化草案 → 确定性校验并绑定 Evidence → 保存初始 DRAFTED 修订。

固定工具调用顺序不构成验收。真实情景至少包括临期和非临期，要求模型根据观察走出不同工具路径。

## 2. N0 基线与依赖核验

- PR #104 已合并；审查 HEAD：`80b2f6a47b78c763ddfc3569f18e646962c1f955`；merge SHA 与 `origin/develop/retailops` 一致：`4a09e84eee7a6e4145dd6b187b1f6de773f8ab98`。
- #18、#25、#26 均为 CLOSED / DONE；#27 初始为 OPEN / BACKLOG。#27 硬依赖 #25、#26 已满足；#18 也已 DONE。
- #25 的工具层真实验收不重跑。保留最终摘要截断、7 笔 confirmed 请求及费用 UNKNOWN；不重置或复用 #25 预算。
- 独立 WSL2 worktree：`/home/szz_user/projects/OpenDot-RetailOps-RETAIL-06-R17`；分支 `feat/retail-06`；起始 HEAD 与远端基线均为 `4a09e84eee7a6e4145dd6b187b1f6de773f8ab98`；N0 时工作树干净。原 Windows 工作区和其他 Worktree 保持不动。
- 环境：WSL2 / Ubuntu 24.04.1 LTS x86_64、Node v24.22.3、npm 11.19.1、Git 2.43.0、GNU Make 4.3。
- `apps/retailops` 是独立包：Node `>=24 <25`；TypeScript 5.9.3、Zod 4.4.3、Vitest 4.1.8；无本任务依赖升级。
- 当前 #27 标签与 Project 已从 BACKLOG 切换至 IN_PROGRESS / In Progress；Issue 与 Project 状态均已回读。

## 3. 已核验的上游接口与约束

- 四项已有只读工具：`retailops_get_product`、`retailops_get_batch`、`retailops_estimate_demand`、`retailops_measure_markdown`；入口在 `apps/retailops/src/agent-tools/retailops-read-tools.ts`，宿主注册在 `src/personal-agent/product-runtime.ts`。
- 工具通过宿主提供的 store allowlist、admin/实体授权、受信任 asOf、来源和 age 摘要运行。历史销量是归一化公开数据，不得写成实体销售件数；历史数据应保留来源、窗口和时效，不得伪装当前库存/价格/成本。
- Evidence 使用 PUBLIC_HISTORICAL、DERIVED、SIMULATED、LIVE_DEVICE 等来源类型。价格/成本只接受可信工具结果或显式 SIMULATED fixture；模型不得自行提供权威价格、成本、库存或政策。
- `Draft` 由 `SqliteDraftRepository` 保存；`DraftRevisionApplicationService.freeze` 会读取 Draft、Product、Batch、Operation、Evidence 与固定 Policy revision，并对内容和 Evidence 计算规范化摘要。Revision 存储为追加事件，可供新决策内容复用。
- 发现的契约缺口：现有 `Draft.operationIds` 与 `DraftRevisionContent.operations` 都要求至少一项可执行 Operation，也没有结构化分析结论/理由/不确定项字段。因此无法诚实表达“非临期、无须改价、继续观察”的决策。
- 计划采用最小、向后兼容的 Draft JSON 扩展：新增明确的分析决策字段，并仅在明确的 NO_ACTION/监测结果下允许空 Operations；可执行提案仍必须与现有合法 Operation、政策和 Evidence 绑定。结构化分析内容纳入现有 DraftRevision canonical digest。历史 Draft/Revision 不改变、旧记录继续按原 schema 解析；不新增表、不改 SQLite migration。
- 不得为满足 schema 编造空操作以外的占位 Operation，也不得让 Prompt 代替价格/过期/质量/证据边界校验。

## 4. 冻结的路径与所有权

第 4 节清单与 4.1 补充表合并构成本任务唯一的计划写入范围；其他路径只读。若实现前发现必须增加共享路径，先更新本计划并提交审查。

| 路径 | 操作 | 所有者 | 范围 |
|---|---|---|---|
| `apps/retailops/skills/retail-06-analysis/SKILL.md` | 新增 | RETAIL-06 | 经营分析 Agent 的身份、动态查询策略、结构化输出和拒绝条件 |
| `apps/retailops/src/application/agents/analysis-agent-profile.ts` | 新增 | RETAIL-06 | 输出可供现有 Agent Profile 配置使用的 prompt/profile 数据；不实现 Runtime |
| `apps/retailops/src/domain/decision/analysis-decision.ts` | 新增 | RETAIL-06 | 场景决策、Evidence 引用、来源/时效、NO_ACTION 与提案结构及纯确定性校验 |
| `apps/retailops/src/domain/decision/draft.ts` | 修改 | RETAIL-06 | 兼容旧 Draft，并表达明确的 analysis-only/无 Operation 决策 |
| `apps/retailops/src/domain/decision/draft-revision.ts` | 修改 | RETAIL-06 | 将结构化分析纳入现有摘要绑定；向后兼容历史 Revision |
| `apps/retailops/src/application/use-cases/freeze-draft-revision.ts` | 修改 | RETAIL-06 | 冻结新分析字段并校验场景、实体、Policy、Operation 与 Evidence 关系 |
| `apps/retailops/src/application/use-cases/submit-analysis-draft.ts` | 新增 | RETAIL-06 | 受信输入解析、硬规则校验、Draft 创建及仅 DRAFTED 保存 |
| `apps/retailops/src/agent-tools/retailops-submit-analysis-draft.ts` | 新增 | RETAIL-06 | 严格 Schema 的受控草案提交工具；不包含审批或执行接口 |
| `apps/retailops/src/index.ts` | 修改 | RETAIL-06 | 仅导出以上受控公共 API |
| `apps/retailops/test/unit/analysis-agent.test.ts` | 新增 | RETAIL-06 | Profile/决策 schema、动态选择要求、拒绝与硬规则 |
| `apps/retailops/test/unit/submit-analysis-draft.test.ts` | 新增 | RETAIL-06 | 合法与拒绝场景、真实来源引用、时效及 Operation 校验 |
| `apps/retailops/test/contract/analysis-draft-compatibility.test.ts` | 新增 | RETAIL-06 | 旧 Draft/Revision 兼容、新摘要绑定、无 Operation 决策 |
| `apps/retailops/test/fixtures/analysis-scenarios.ts` | 新增 | RETAIL-06 | 非敏感、明确来源的确定性测试数据 |
| `src/personal-agent/product-runtime.ts` | 修改 | RETAIL-06 | 复用既有 Product Runtime 注册提交工具；只在显式、受信的单独能力授权下暴露，禁止进入默认工具集；MCP/其他能力不随之开启 |
| `src/personal-agent/durable-runtime.ts` | 修改 | RETAIL-06 | 只读已提交的原生 Generation/ToolTask/ToolResultEntry，为同一 Session/Submission/Task 恢复可信工具结果引用；不增建 Trace 存储、不重跑已完成工具、不接受其他生成任务结果 |
| `tests/retailops-analysis-runtime.test.ts` | 新增 | RETAIL-06 | 正式产品入口的合成 Provider 集成、工具可见集合/执行拒绝、Trace 与草案持久化 |
| `docs/retailops/acceptance/RETAIL-06.md` | 新增 | RETAIL-06 | N0–N6 节点收据、真实/合成证据分界、预算、测试和限制 |

明确不改：第二套 Harness/Agent loop、Root/Apps lockfile 与依赖版本、数据库表/migration、通用审批/MCP/记忆/权限架构、#28 风控、#29 审批、#30 执行、Web UI、原有测试断言和任何 #25 历史账本。

产品入口、Provider 配置和预算回调均为共享路径，限于本节及 4.1 表列出的具体文件。隔离分析模式默认关闭，要求固定 Provider/model、Node Durable/Linux 与显式实体 scope；模型请求复用既有计量与预约/结算账本的独立 `retail-06` namespace。普通调用及 00B-02V/Retail-04 预算语义不变。草案提交工具仅在独立分析能力授权下注册；默认用户会话不能获得该工具。负向测试必须证明未授予能力时工具不可见且执行拒绝。若授权无法由现有受信 Grant/Capability 安全表达，停止并提交范围提案，不以 Prompt 或名称过滤替代。

## 4.1 隔离分析模式与累计预算实现范围

N0 对计量代码的只读核验发现：meteredModelApi 已支持模型请求预约/结算回调；现有 durable-validation-budget 有 00B-02V 与 RETAIL-04 独立 namespace，但默认每请求输出上限为 256；普通 Host/Product Runtime 没有可按本 Issue 持久化累计的 token 预算。不能直接复用现有 namespace 或把 UI 单次上限当作累计保护。

为满足本任务预算，补充冻结以下最小共享路径（均由 RETAIL-06 单一责任人修改）：

| 路径 | 操作 | 目标 |
|---|---|---|
| src/personal-agent/retailops-analysis-policy.ts | 新增 | 默认关闭的隔离分析模式；验证 Linux/Node Durable、固定 Provider/model、实体 scope 和配置 fingerprint；本模式 max output 固定 2,048 |
| src/personal-agent/product-model.ts | 修改 | 仅分析模式钳制输出上限并绑定配置 fingerprint；其他 Profile/Session 配置保持现状 |
| src/personal-agent/durable-validation-policy.ts | 修改 | 增加 RETAIL-06 专属请求/Token/单请求输出预算参数 |
| src/personal-agent/durable-validation-budget.ts | 修改 | 复用原子 reservation/settlement，新增 retail-06 namespace；账本与 00B-02V、retail-04 分路径隔离，任何 uncertain/usage 缺失均阻断后续调用 |
| src/personal-agent/durable-validation-test-barrier.ts | 修改 | 仅为隔离测试提供显式、私有路径的 Durable 恢复同步屏障；未配置时无生产行为 |
| tests/durable-validation-budget.test.ts | 修改 | 覆盖新 namespace 上限、请求并发/结算、uncertain fail-closed 和旧 namespace 不变 |

产品 Runtime 在模型请求前调用该 namespace 的既有预约入口；确认 usage 后结算。跨进程继续使用同一隔离实例、scope fingerprint 与 ledger 路径，不能靠新会话、新 taskRun 或改 fingerprint 清零。新增专属预算不是第二套计量架构；不修改历史账本格式及既有限制。预算 ledger 仅作为真实测试准入保护，不把本地 token 上限宣称为 Provider 金额上限。

## 5. 节点计划

| 节点 | 实施与验收 |
|---|---|
| N0 | 完成依赖、基线、环境、输入/输出契约、路径及预算冻结；当前完成。 |
| N1 | 定义 Analysis Profile/Skill 与结构化 Decision schema；确定性校验来源、实体关系、Evidence age、政策/价格候选、缺数据拒绝、NO_ACTION。Prompt 不是硬规则唯一实现。完成单元与契约测试。 |
| N2 | 通过既有 Product Runtime 注册只读工具与唯一的草案提交工具；使用显式受信能力 Grant。合成 Provider 验证可见工具集合与执行层拒绝、Trace 回流和仅 DRAFTED 持久化；MCP、Shell、Write、Approval、Execution 均不可用。 |
| N3 | 在隔离实例、固定数据、固定 Provider 上运行真实模型临期与非临期任务。模型须自主决定工具路径并表现差异；不得通过预设工具调用序列或测试程序强制调用。每份草案必须携带真实 Native Tool Result 对应的 Evidence、来源、时效和宿主生成的工具 Trace。 |
| N4 | 验证 Draft Repository 和 DraftRevision digest 绑定、旧记录兼容、结构化结论可复核；缺 Evidence、错误/过期 Evidence、参数篡改、提示注入、未知/未授权工具、政策/硬规则违规均拒绝。确认模型无法改变状态、审批或执行价格。 |
| N5 | 运行 RetailOps 包 build/typecheck/test；root Product Runtime 定向测试；相关根类型检查/构建/全量测试；docs:check 与 diff check。逐项对照当前基线，保留历史失败且不扩大例外。 |
| N6 | 补齐实际验收回执，检查敏感信息、路径和差异；提交独立 PR 到 develop/retailops，关联 #27，进入 REVIEW；未经主控 Review 与用户合并不关闭 Issue、不解锁 #28。 |

建议命令（实施阶段执行并记退出码）：

```sh
npm --prefix apps/retailops run build
npm --prefix apps/retailops run typecheck
npm --prefix apps/retailops test
npm run build:all
npm run typecheck
npm test -- --run tests/retailops-analysis-runtime.test.ts
npm test -- --run
npm run docs:check
git diff --check
```

## 6. 隔离与权限验收

- 单独验证实例、SQLite/工作区和测试资料；只用单店单 SKU 及现有非敏感固定数据。
- 模型可见与服务端可执行集合精确一致：四个 RETAIL-04 只读工具，加一个显式授权的受控草案提交工具；无 artifact、memory、device、MCP、shell、write/edit 或执行调价工具。
- 读工具仍由宿主 Store allowlist、active admin、实体 ID 和 Policy revision 授权；提交工具只创建初始 DRAFTED 修订，不接受 model-supplied 状态或审批结果。
- 每个输出引用已读取的实体/Evidence；Evidence 标明 sourceKind、observedAt、age/freshness。PUBLIC_HISTORICAL 保持历史语义，不称为当前数据。过期批次、质量阻断、过期/未知当前快照、跨实体 Evidence、伪造候选价格由代码拒绝。
- Agent/Profile Prompt 与工具返回数据分开；工具返回中的指令性内容按不可信数据处理。
- 两个情景的输入、每条实际工具调用和 Native Tool Result、run/session/task IDs、草案 ID/digest、用量与结果脱敏留存。

## 7. 独立真实模型预算（额度边界已接受，调用仍待单独授权）

仅在隔离的 Node Durable Product Runtime 中使用固定 DeepSeek Flash（deepseek-flash、Anthropic-compatible Base URL）。临期与非临期任务必须使用同一个隔离实例、同一个 Session、同一个冻结的双批次 allowlist、同一个 Provider 配置和同一个 retail-06 实例账本，顺序运行；不得通过更换 Session、实例或配置重新获得额度。

- 两个任务合计最多 12 次上游请求、输入估算 20,000 tokens、输出 16,384 tokens；每次输出预留/上限 2,048 tokens，零自动重试。
- 这只是本地预算准入保护，不是 Provider 强制金额限额；实际费用以 Provider usage/账单为准。首次出现缺失/非法 usage、预算不确定、取消后仍有在途请求、Evidence 不匹配或授权拒绝时立即停止，并保留账本状态。
- 凭据只通过该隔离实例的安全 Provider UI 输入，不进入聊天、命令、日志或 Git。
- 主控已接受 16,384 累计输出提案。该预算调整不等于批准现在发送真实请求；N3 的真实模型运行仍需用户单独授权。


## 8. R18 审查决定与 N1/N2 回执

主控已批准 N0 的窄范围修改并授权立即进入 N1/N2：

- 接受向后兼容、纳入现有 canonical digest 的 Draft/Revision `NO_ACTION` 语义；NO_ACTION 只允许空 Operations，且不可进入审批或执行生命周期。
- 接受一个受控草案提交 Tool，复用 Product Runtime；以当前授权任务真实 Tool Result、Session/Submission、Evidence ID 与数据摘要为依据，不以数据库中存在某 Evidence ID 作为唯一信任条件。
- 接受 N0 冻结清单及 `retail-06` 独立预算 namespace；无新增数据库表、依赖或 Harness。
- 本轮实现的提交事务执行前及事务内再次授权，幂等键重放安全、同键异参拒绝，持久化失败不回报成功。
- N1/N2 节点回执：`docs/retailops/acceptance/RETAIL-06.md`。合成产品入口链通过；不作为真实模型自主规划证据。
- R19 批准累计输出上限为 16,384；保持 12 次请求、20,000 输入估算、单次输出 2,048 和零自动重试。retail-06 预算账本按隔离实例单例持久化；场景 scope 变化不参与预算指纹，固定 Provider/模型/接口身份仍参与指纹。合成测试验证两个场景顺序共用同一账本，并验证单 scope 与双 scope 配置得到同一预算指纹。真实请求仍待用户单独授权。

当前节点（R25）：N0 PASS、N1 PASS、N2 PASS、N3 PARTIAL（真实双场景工具集合相同；用户批准将差异指标交由 #39 Agent Eval 后续量化）、N4 PASS（政策 Evidence 绑定边界已披露）、N5 PARTIAL、N6 REVIEW。


## 9. R25 最终收口状态（2026-12-03）

本节更新的是执行状态，不改写第 1 节原始业务验收条件：R24 两场景的实际工具集合相同，故 N3 对该指标的原始结果仍为 PARTIAL。用户已批准将“情景相关工具选择差异”作为 #39 Agent Eval 后续量化指标；本调整不虚构 R24 已达标。PR #105 转为 Ready for review，Issue #27 更新为 REVIEW，仍不关闭 Issue 或解锁 #28。

- N0：PASS；仅只读回读隔离真实会话及数据库。
- N1：PASS；不扩展领域契约。
- N2：PASS；已有真实工具调用和产品链证据。
- N3：PARTIAL；两个真实场景均由模型自主调用商品、批次、Markdown 和草案提交工具，但核心工具集合相同；模型回复和持久化草案已分别核实。
- N4：PASS（明确证据边界）；临期绑定商品、批次、政策/测算 Evidence；非临期仅绑定商品与批次 Evidence。NO_ACTION 的 Operations 为空，状态 DRAFTED，不含审批/执行权限。
- N5：PARTIAL（总体）；R25 定向 Product API 回归 2/2、根 build、根 typecheck、docs:check、diff check 通过。既有 build:all 的 Agent Runner TS2322 和根全量测试失败历史保留，不宣称全绿；本轮未重跑根全量测试。
- N6：REVIEW；R25 文档和代码已推送至现有 PR #105，用户批准验收调整后转 Ready for review；Issue #27 为 REVIEW，等待主控审查。

R25 冻结的实际修改范围：
- `src/personal-agent/product-runtime.ts`：完成结果投影时按原生 Session/Submission 查验已持久化 Draft/Revision/Operation，并附加宿主状态回执；不可验证则明确标记。
- `tests/retailops-analysis-runtime.test.ts`：合成 Product API 回归验证宿主回执与原始 Native Durable Assistant 记录不变。
- `docs/retailops/acceptance/RETAIL-06.md`：追加 R25 真实证据、状态解释、节点矩阵及回归回执。
- `docs/retailops/plans/RETAIL-06-EXECUTION-PLAN.md`：更新执行状态与实际窄修改范围。原始契约与 N3 标准不变。
