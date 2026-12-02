# RETAIL-06 N0 执行计划（R17）

日期：2026-12-02
状态：N0 PASS；N1/N2 已通过合成验证；N3 等待真实模型预算授权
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

## 7. 独立真实模型预算提案（尚未授权执行）

使用 DeepSeek Flash（`deepseek-flash`、Anthropic-compatible Base URL），仅用于上述两个隔离情景：

- 最多 12 次上游模型请求，累计输入估算不超过 20,000 tokens，累计输出不超过 4,096 tokens；
- 单次输出上限 2,048 tokens；无自动重试；第一笔 usage 缺失/账本不确定/取消后有在途请求时立即停止；
- 预算按本任务独立账本计量，不能重置、复用或扣减 #25、#16 的账本；真实模型凭据只留在隔离实例安全 Provider 配置；
- 按 DeepSeek 官方当前公开峰值价估算（输入 cache-miss $0.30/M、输出 $1.20/M），最大 token 费用约 `$0.010916`；这是本地预算与估算，不是服务商强制金额上限。真实收费以 Provider usage/账单为准，实际费率可能调整。
- 如为覆盖 8 次请求各自 2,048 输出 Token 的最坏预留而将独立累计输出上限提至 16,384，按同一官方峰值价估算 token 费用上限约为 `$0.025661`（其中累计输入估算 20,000，按 cache-miss 计）；该调整仅为提案，当前代码仍为 4,096，且此估算不构成供应商强制金额上限。
- 官方价格与 Anthropic API 能力参考：[DeepSeek Models & Pricing](https://api-docs.deepseek.com/quick_start/pricing/)。

**尚待用户批准：**上述 #27 单独模型预算。批准前只进行合成 Provider/本地 deterministic 测试，不产生真实模型请求。真实验收路径在合成阶段通过后再次核验隔离配置与账本。

## 8. R18 审查决定与 N1/N2 回执

主控已批准 N0 的窄范围修改并授权立即进入 N1/N2：

- 接受向后兼容、纳入现有 canonical digest 的 Draft/Revision `NO_ACTION` 语义；NO_ACTION 只允许空 Operations，且不可进入审批或执行生命周期。
- 接受一个受控草案提交 Tool，复用 Product Runtime；以当前授权任务真实 Tool Result、Session/Submission、Evidence ID 与数据摘要为依据，不以数据库中存在某 Evidence ID 作为唯一信任条件。
- 接受 N0 冻结清单及 `retail-06` 独立预算 namespace；无新增数据库表、依赖或 Harness。
- 本轮实现的提交事务执行前及事务内再次授权，幂等键重放安全、同键异参拒绝，持久化失败不回报成功。
- N1/N2 节点回执：`docs/retailops/acceptance/RETAIL-06.md`。合成产品入口链通过；不作为真实模型自主规划证据。
- 预算核验：4,096 累计输出可通过 8 轮各 200 输出 Token 的合成账本演练，但无法保证每轮都使用 2,048 输出上限。建议将独立 retail-06 累计输出上限调整至 16,384，以覆盖 8 轮最坏预留；本分支仍保留 4,096，待用户单独批准后才调整或发起真实模型调用。

当前节点：N0 PASS、N1 PASS、N2 PASS（合成产品入口）、N3 NOT_RUN、N4–N6 NOT_RUN。实现和验证以 acceptance 回执为准；N3 真实模型动态工具路径仍是必需验收，不因 N1/N2 通过而推定完成。
