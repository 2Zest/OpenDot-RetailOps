# RETAIL-08 N0 执行计划（R26）

日期：2026-12-03
Issue：[#28 RETAIL-08｜独立风控审查](https://github.com/2Zest/OpenDot-RetailOps/issues/28)
分支：feat/retail-08 → develop/retailops
状态：R28 确定性终态与重放补测通过；重启后读取已完成来源 Tool Result 仍因 inactive Owner 被拒；根 typecheck 和 RetailOps 25 文件/234 项测试通过；全量根测试已完成但 12 文件失败、9 项失败，build:all 因 Agent Runner TS2322 失败；真实 Reviewer 因累计 Token 预算不可强制而未运行；N6 更新现有 PR #106，保持 PARTIAL/BLOCKED 等待主控审查。

## 1. 目标与边界

由独立 Reviewer 经现有 Handoff 审查指定的冻结经营决策草案，校验 Draft ID、Revision、Canonical Digest、Evidence、商品/批次、政策及候选价格。确定性规则决定阻断与状态；模型仅提供风险解释和非权威审查意见。将结构化、不可变回执关联至原 Draft/Revision。

不实现审批、调价执行、采购写入、#29、通用 Agent Runtime、第二套 Handoff、第二套持久化或依赖升级；不改 #27 历史草案、Session、预算账本；本轮不运行真实模型。

安全不变量：
- 每次审查绑定 draftId + revision + canonicalDigest。摘要不符、Revision 改变、实体或 Evidence 失效时 fail closed。
- Analysis Agent 与 Reviewer 使用不同 Profile、Session 和 Handoff 身份；Reviewer 只获得精确授权。
- 模型意见不能覆盖宿主硬规则。拒绝、失败、超时均不得进入人工审批。
- 仅 ACTION_PROPOSED 可经风险审查后进入后续人工审批等待；Reviewer 不批准、不执行。
- NO_ACTION 保持无 Operation、无执行资格。#27 的 NO_ACTION Revision 仅绑定商品和批次 Evidence；不能声称未绑定的政策 Evidence 已被复核。

## 2. N0 基线与依赖

- WSL2 Ubuntu 24.04；Node v24.22.3；npm 11.19.1；Git 2.43.0。
- Worktree：/home/szz_user/projects/OpenDot-RetailOps-RETAIL-08-R26；分支 feat/retail-08。
- 起始 HEAD：7bf5b99d41c4a67f24f0250465f37c6d3f785a41，与 origin/develop/retailops 一致；预检工作树干净，未重置、清理或覆盖其他 Worktree。
- PR #105 已合并；审查 HEAD 8a56da329146c1843e9ac0a500aae7e67ec3f0ee；merge SHA 和当前 develop 均为 7bf5b99d41c4a67f24f0250465f37c6d3f785a41。
- 硬依赖：#18 CLOSED/DONE（PR #103 merge SHA 44f37580ff03b70d91a425f6dd024a06ee30e44a）；#24 CLOSED/DONE（PR #88 merge SHA f3d1a7fc847f75cd0b4064aead0404ab4e23d67b）；#27 CLOSED/DONE（PR #105 merge SHA 7bf5b99d41c4a67f24f0250465f37c6d3f785a41）。
- #27 原始结论仍为 PARTIAL：工具路径差异已由用户批准交由 #39 后续量化；NO_ACTION 未绑定政策 Evidence；R24 费用 UNKNOWN、旧 uncertain 账本保留。本计划不改写这些事实。
- apps/retailops 为 Node >=24 <25 独立包；TypeScript 5.9.3、Zod 4.4.3、Vitest 4.1.8。N0 未变更或升级依赖。

## 3. 源码核验与约束

| 输入 | 事实 | #28 约束 |
|---|---|---|
| #18 | docs/retailops/acceptance/RETAIL-00B-04V.md 记录独立 Profile/Session、授权、原生 Handoff，以及真实正常路径和合成异常路径的不同证据边界。 | 复用现有 Handoff；不复制调度/恢复。 |
| #24 | apps/retailops/src/domain/decision/markdown-calculation.ts 的输入/结果 Schema 与 calculateMarkdownCandidates 可确定性校验候选数学、规则原因及可售边界；domain/expiry/expiry.ts 的 assessSellability 校验 expiry/quality。 | Reviewer 用可信冻结输入复算；模型不能自报价格合法或覆盖规则。 |
| #27 | docs/retailops/acceptance/RETAIL-06.md 保存 ACTION_PROPOSED / NO_ACTION、Operation、Evidence、Trace、Digest 和 R24 历史结果；draft-revision.ts 使用 retail-draft-canonical-json-v1。 | 保持 canonical 规则不变，不碰历史数据与账本。 |
| 生命周期 | domain/decision/draft.ts 已有 RISK_REVIEW、AWAITING_MANAGER、RISK_REJECTED、RISK_FAILED、RISK_TIMEOUT；freeze-draft-revision.ts 当前以空 transition evidence 校验状态变化，并阻止 NO_ACTION 离开 DRAFTED。 | 可信回执必须参与 Guard 与持久化重放；失败/拒绝不进入审批。 |
| SQLite | v3 draft_revision_events 使用 JSON payload 和不可变触发器，但 kind CHECK 只允许 Revision Created / Status Transitioned；无完整结构化审查回执。 | ACTION 可扩展状态事件；NO_ACTION 若需留存 NOT_APPLICABLE，须有真实审查事件，不伪造状态迁移。 |

## 4. 已批准文件范围与实际修改

### RetailOps 包

- 新增 apps/retailops/src/domain/decision/risk-review.ts、application/use-cases/review-frozen-draft.ts、agent-tools/retailops-risk-review-tools.ts、application/agents/risk-review-agent-profile.ts 和 skills/retail-08-risk-review/SKILL.md。
- 扩展 domain/decision/draft-revision.ts、application/ports/draft-revision-repository.ts、adapters/persistence/sqlite/draft-revision-repository.ts、adapters/persistence/sqlite/migration-runner.ts 与公共导出；新增 v4 0004-risk-review-events.ts。未修改 freeze-draft 生命周期实现；既有状态 Guard 仍为权威。
- 扩展和补测现有 test/unit/submit-analysis-draft.test.ts、test/unit/freeze-draft-revision.test.ts、test/unit/persistence/sqlite/database.test.ts、test/unit/persistence/sqlite/draft-revision-repository.test.ts、test/unit/persistence/sqlite/migration-runner.test.ts；新增风险领域与工具测试。
- 未新增第二套 Harness/Pi adapter；产品组装继续复用宿主 Product Runtime 和既有 Handoff。

### 已批准的宿主集成路径

Profile 与 RetailOps 工具在 src/personal-agent/product-runtime.ts 装配；R27 批准 Reviewer Profile 识别、精确工具注册/授权检查，并新增 tests/retailops-risk-review-handoff.test.ts 合成 Provider Product API/Handoff 测试。

R27 另批准最小只读 seam：src/personal-agent/durable-runtime.ts 只按已完成 Submission 读取指定的原生 Tool Result；src/bot-groups/handoff-store.ts 只增加两个精确 Grant capability（retailops_read_risk_review_draft、retailops_submit_risk_review）及对应校验测试。

未修改 Handoff 调度/服务、路由、web/**、apps/cloud-agent/**、container/**、根依赖/锁文件或根数据库 Schema。

### NO_ACTION 回执事件裁定

已在原 draft_revision_events 追加不可变 Risk Review 事件，并沿用 Draft/Revision 外键和 append-only 机制。回执绑定 Draft/Revision/Digest、Reviewer Profile/Session、规则版本、宿主时间、硬规则发现、非权威模型意见及结果。ACTION 回执和状态迁移在同一事务提交。NO_ACTION 只记录 NOT_APPLICABLE，保持 DRAFTED、Operations 为空，不具备审批/执行资格。

R27 批准并实施 v4 migration；原 v3 migration 与历史事件保持不变。新增迁移契约检查、唯一索引、触发器及旧库升级/回滚测试通过。

## 5. 实施顺序与验收矩阵

| 节点 | 工作 | 通过证据 |
|---|---|---|
| N1 协议 | 固定身份、输入摘要、规则版本、可信时间、发现码、终态。 | 严格 Schema；模型异常意见不改变宿主结果。 |
| N2 确定性复核 | 校验产品、批次、库存、Expiry、Quality、Evidence 来源/时效、Policy ID/revision、计算结果与 Operation 候选价格。 | 合法 ACTION 可 PASS；折扣/最低贡献违规、过期、质量异常、Evidence 缺失/失效均阻断。 |
| N3 生命周期 | 原生 DraftRevision Repository 持久化回执，绑定原 Revision，幂等、原子提交。 | Digest 篡改或 Revision 变化拒绝；拒绝/失败/超时不进 AWAITING_MANAGER；NO_ACTION 不可执行；事务失败无半成品。 |
| N4 产品入口 | 独立 Analyst/Reviewer Profile、Session、Grant 经正式 Product API 与原 Handoff 验证。 | 合成 Provider PASS；新增来源状态为 blocked 的持久结果读取回归 PASS。首次真实 Reviewer Handoff 曾被来源 Session 门禁阻断；修复后未重复真实请求，真实审查仍 BLOCKED/PARTIAL。 |
| N5 回归 | 包级 build/typecheck/test、产品 Handoff 定向测试、docs 与 diff 检查，核对基线失败。 | 不改旧断言；真实与合成证据分开记录。 |
| N6 Review | 验收矩阵与独立 PR #28。 | 未合并前 Issue 保持 OPEN/REVIEW；真实模型需另行申请预算。 |

必测：合法 ACTION_PROPOSED；折扣超限；低于最低贡献；过期；质量 FAIL/UNKNOWN；Digest 篡改；Revision 变化；Evidence 缺失、摘要不符、过期；商品/批次/政策不一致；Reviewer 超时、失败、重复请求；跨 Session/Task/Submission；非 Reviewer、无 Grant、撤销 Grant、未授权工具；NO_ACTION 不得生成价格 Operation。所有失败或拒绝不得进入人工审批。

## 6. 命令和资源边界

N0 文档阶段仅运行 npm run docs:check、git diff --check。获批实施后：
- npm --prefix apps/retailops run build
- npm --prefix apps/retailops run typecheck
- npm --prefix apps/retailops test
- npm run build
- npm run typecheck
- npm test -- --run tests/retailops-risk-review-handoff.test.ts tests/bot-handoff-two-role-http.test.ts
- npm run docs:check
- git diff --check

N0 未启动服务、未访问 Provider、未触碰运行数据库、未调用真实模型。后续合成验收只用专用 fixture/临时 SQLite/loopback；真实模型另行报预算并获批。

## 7. N0 基线与审批回执

- N0 基线：7bf5b99d41c4a67f24f0250465f37c6d3f785a41；工作区干净，分支 feat/retail-08。
- 上游依赖：#18、#24、#27 均 CLOSED/DONE；历史 #27 PARTIAL 及 UNKNOWN 费用仍按原记录保留。
- R27 批准：RetailOps 包内 N0 文件清单、SQLite v4 migration、src/personal-agent/product-runtime.ts、tests/retailops-risk-review-handoff.test.ts。
- 后续单独批准：src/personal-agent/durable-runtime.ts 的 completed Submission 原生只读结果 seam；src/bot-groups/handoff-store.ts 的两个且仅两个 Reviewer Grant 能力。
- 未授权改动范围：Handoff 调度/服务、路由、通用授权 UI、Agent Runner、Cloud Agent、全局配置、根依赖/锁文件、根数据库 Schema。例外：2026-12-03 用户批准仅增加 Node Durable 专用 RetailOps Reviewer 授权选项；后端能力固定为 `retailops_read_risk_review_draft` 与 `retailops_submit_risk_review`，互斥于通用文件/成果权限，不改变默认授权。
- 未调用真实模型，未使用真实零售数据；产品入口使用临时 SQLite、SIMULATED fixture 和合成 Anthropic SSE Provider。

## 8. N1–N6 执行回执（2026-12-03）

| 节点 | 结果 | 证据 |
|---|---|---|
| N1 审查协议 | PASS | 严格 Risk Review 回执绑定 Draft/Revision/Digest、Reviewer Profile/Session/Handoff/Submission/Task、规则版本、可信时间、硬规则、非权威模型意见及 Tool Call Trace。 |
| N2 确定性复核 | PASS（合成） | 复核商品、批次、Evidence 当前性、expiry/quality、Policy、Markdown 计算重算及 Operation 候选 ordinal。PASS 不能覆盖硬规则拒绝；DATE_ONLY expiry 使用宿主 Instant 在批次时区内比较。 |
| N3 持久化生命周期 | PASS | v4 追加不可变事件；ACTION 的 PASS/REJECTED/FAILED/TIMEOUT 回执与状态迁移原子提交；NO_ACTION 只记录 NOT_APPLICABLE 并保留 DRAFTED/空 Operations。Handoff 失败/超时不伪造模型意见；若底座未提供 Task ID，则显式保存 null 与 Product Input ID。migration、事件回放、重复提交与持久化失败回滚测试通过。 |
| N4 Product API/Handoff | PASS（合成 Provider） | 正式入口先由 Analysis 经 Product/Batch/Markdown 工具提交 ACTION_PROPOSED，再由独立 Node Durable Reviewer Handoff 读取并 PASS（5+3 次合成请求）；另一独立 Draft 经 Product API 遇到受控 400 Provider 失败后记录 FAILED 并阻断（Analysis 5 次，Reviewer 1 次）。Reviewer 可见工具和 Grant 严格为两项，Session 分离；PASS 才进入 AWAITING_MANAGER，所有 Operation 保持 PROPOSED。NO_ACTION、超时状态由包级确定性测试覆盖。无真实 Provider、人工审批或调价副作用。 |
| N5 工程回归 | PARTIAL | apps/retailops build/typecheck/test：PASS，25 文件/233 测试；npm run build、npm run typecheck：PASS；定向根测试 5 文件/7 测试：PASS；最终 docs:check（305 份 Markdown）及 git diff --check：PASS。根全量 npm test -- --run 含 548 个测试文件，之前运行近 6 分钟后手动停止；停止前约 32 个套件通过、日志无失败，最终改动后仍未完成全量运行，不得报告全量通过。 |
| N6 Review | PENDING | 更新既有 PR #106，目标 develop/retailops；未创建重复 PR、未合并、未关闭 Issue。 |

### 关键排查和修正

- 独立 Reviewer Handoff 曾错误继承隔离实例的 RETAILOPS_ANALYSIS_CONFIG，触发“Durable currently requires an authorized Host workspace”。受信任 Reviewer Handoff 不再继承 Analyst scope/profile/budget；普通 Durable/Analysis Session 行为不变。
- Handoff 原生结果摘要校验拒绝了 Reviewer 回复，因为通用 Analyst Draft receipt 投影会改写持久消息。Reviewer Handoff 保留原生答案正文，摘要仍绑定原生完成结果。
- 补齐宿主观察到的 Reviewer 终态失败/超时收口：仅写入 UNAVAILABLE 规则/模型意见和阻断状态；FAILED/TIMEOUT 不进入经理审批；无原生 Task ID 时不伪造 Task，回执保留 Product Input 身份。合成 Product API 对 400 Provider failure 的集成回归通过。
- 风控首次确定性判断将 INSTANT 与 DATE_ONLY expiry 视为基础不匹配。现由宿主把 trusted Instant 转换为批次有效时区的日期后再复核；转换失败仍 fail closed。新增回归覆盖。
- 原始真实模型需求未执行：本节点仅合成 Provider 验收。后续真实 Reviewer 验收仍须另行申请预算并获批。


## 9. 首次真实 Reviewer Handoff 准备与拒绝历史（2026-12-03）

本节记录首次真实验收准备与第一次 POST 拒绝；当时没有模型请求。后续经用户授权的纠正尝试见第 10 节。

当时合成 Provider 验收已通过；以下记录首次真实验收准备与该次拒绝结果。随后真实调用预算经用户批准并执行一次纠正尝试，结果见第 10 节。

- 目标：对一个 ACTION_PROPOSED 冻结修订执行一次真实 Reviewer Handoff；上游 Analysis 输入使用相同正式产品入口和 SIMULATED fixture，由合成 Provider 生成并持久化原生工具结果，不额外消耗真实模型调用。
- 隔离：独立 Reviewer Profile、Node Durable Session、Conversation、Submission 和 Task；仅授予 retailops_read_risk_review_draft 与 retailops_submit_risk_review 两项能力；禁止其他工具、审批、执行与真实商户数据。
- 当时提交并获批准的预算：最多 3 次上游请求、累计输入估算 12,000 Token、累计输出 1,536 Token、每次输出最多 512 Token、零自动重试。原预期为读取冻结草案、提交结构化意见、返回最终答复；实际结果见第 10 节。
- 价格参考：按 DeepSeek 官方 deepseek-flash 未缓存输入 $0.30/百万 Token 与输出 $1.20/百万 Token 粗算，令牌上限约 $0.00545；实际费用以 Provider usage/账单为准，本地预算不是美元硬上限。
- 用户已批准该独立真实验收预算（3 请求、输入估算 12,000、累计输出 1,536、单次 512、零自动重试），并已在 39485 隔离实例的安全 UI 配置 DeepSeek。
- 用户亦批准 60 分钟、最多 3 次的 Node Durable 一次性授权。首次经产品 UI 创建并回读的 R08 Reviewer Grant 有效至 2026-12-03 11:34 UTC；后续纠正 Grant 及其最终期限见第 10 节。
- 首次产品入口 POST 被服务端以 4xx 拒绝，UI 仅返回通用提示“服务端拒绝了操作，请刷新并核对权限、成员范围或群聊版本”。只读 DB 回读：群聊仍为 4 条 system_event、message_count=0；没有 user message、Handoff、Member Input、Product Input、Submission 或 Task。没有模型请求发出，真实调用账本未消费。错误码和服务端具体拒绝原因无法从当前脱敏日志/界面确定。已清空仅由本次操作填写的未发送输入；未重试。以上为该次状态快照，后续 Grant 状态见第 10 节。
- 该次 POST 4xx 没有产生 Handoff 或模型请求，不能视为真实验收。后续纠正尝试已实际运行，状态与阻塞原因见第 10 节。历史合成验收仍独立有效。


## 10. 纠正 Handoff 真实验收回执（2026-12-03）

- 一次 UI mention 解析拒绝未产生消息或 Handoff。随后目标标记被写在同一行的旧 Handoff 恢复失败并保持 `uncertain`，模型请求数为 0；未重放、未改写。用户批准后创建了新的纠正 Handoff 和同范围的一次性 Grant：Node Durable、R08 Reviewer、最多 3 次请求、有效 60 分钟，仅含 `retailops_read_risk_review_draft` 与 `retailops_submit_risk_review`。未授予文件、MCP、审批或调价执行能力。
- 纠正 Handoff 的 Product Input、原生 Submission 与 Task 均到达 `completed`，模型请求计数为 3/3。原生模型 usage 合计记录为 uncached input 1,428、cache-read input 1,920、output 709 Token；费用未计价，仍为 UNKNOWN。预算已耗尽，不再发起请求。
- 原生 Pi 记录显示 Reviewer 两次调用 `retailops_read_risk_review_draft`，两次 Tool Result 均为宿主错误 `Durable Session is blocked`；`retailops_submit_risk_review` 调用次数为 0。模型最终明确拒绝在未读到证据时提交意见。Handoff 的 `completed` 仅表示模型任务返回了答复，不表示风险审查通过。
- 只读核验确认来源 Analyst Session 的 Product Input 和原生 Submission 已完成，所需原生 Tool Result 已持久化，但来源 Product Runtime 当前为 `blocked`。当前 `product-runtime.ts` 的 Reviewer `loadTrustedResults` 在读取已完成结果前调用 `this.authorize(sourceSessionId)`；`authorize()` 对 `blocked` 来源 Session 直接拒绝。因此 Reviewer 在恢复可信结果前被阻断，尚未进入确定性复核或模型意见持久化。
- RetailOps DraftRevision 未新增 Risk Review Event，状态仍为 `DRAFTED`；唯一 Operation 仍为 `PROPOSED`。没有经理审批、价格执行或其他业务副作用。旧失败记录、Session、原生结果与预算记录均保留。
- 真实 Reviewer N4 结论：**BLOCKED/PARTIAL**；不能标记 Issue DONE。最小后续修复需要在不恢复/重启来源 Agent 的前提下，为**同一所有者、固定 Draft/Revision/Digest、已完成 Submission、精确 Tool Call ID 集合**提供受限的只读来源校验；仍需逐项校验持久结果和摘要，不能简单移除来源权限校验。该变化影响执行授权边界；本节后续记录用户批准后的最小修复及合成验证，真实 Provider 尚未复测。
- 一次性 Grant 的 3 次请求上限已用尽；记录显示其时间上限为 2026-12-03 12:11:53 UTC，且当前实现未提供单独撤销该 Grant 的用户操作入口。未直接修改数据库、未创建替代 Grant；Grant 到期后失效。

- 用户批准后，最小修复已加入现有 PR：`completedProductToolResults` 接收宿主提供的 task-scoped 只读授权检查，并在原生读取前后复核；Reviewer 侧只允许同一 owner 的独立 Product Session、相同会话、已完成 Product Input/Submission、冻结 Draft/Revision/Digest 与精确 Tool Call ID。来源检查复用原 `authorize()` 的 Host 权限、活跃所有者、Workspace 与 Provider 指纹校验；唯一例外是来源状态 `blocked` 可用于读取已完成结果，不恢复或重启 Agent。普通 Session 的 `authorize()` 与 Reviewer Grant/模型工具集合均未放宽。
- 合成产品入口现在先将 Analyst 来源 Runtime 标为 `blocked`，再完成独立 Reviewer Handoff；风险回执仍只能由当前 Reviewer 的受限工具产生，测试同时确认来源保持 `blocked`。Pi Durable 单元测试核对只读授权在读取前后执行；读取期间授权撤销时结果不返回。
- 最终工程验证：`npm run build` PASS；`npm run typecheck` PASS；`npm test -- --run tests/pi-durable-tool-source.test.ts tests/retailops-risk-review-handoff.test.ts tests/product-runtime-http.test.ts tests/bot-handoff-two-role-http.test.ts tests/bot-handoffs.test.ts` 5 个文件、30/30 PASS。`npm run docs:check` 与 `git diff --check` 在本次文档更新后复核。全量根测试仍未运行完成，沿用 N5 PARTIAL，不宣称全绿。
- 首轮新增 adapter 回归曾对 `steer` 多输入 Submission 触发既有“一次精确 Submission 仅含一个 UserEntry”的范围拒绝；未放宽该边界。只读授权断言限定在单输入 `followUp` Submission，原 `steer` source-binding 两项仍通过，最终相关套件 30/30。
- 不再使用 39485 或其他真实 Provider。真实失败、3/3 已用请求、Token usage 与 UNKNOWN 费用维持原记录；未修改隔离服务数据库。真实 N4 仍待后续独立授权预算与复验，当前一次性 Grant 到期前的请求上限已耗尽。\n\n## 11. R28 最终验收准备增量（2026-12-03）

- 本轮 HEAD 起点：`c8424cde18a05c2e20d3d9f278fd47bc02d127b0`；集成基线仍为 `7bf5b99d41c4a67f24f0250465f37c6d3f785a41`。
- 新增产品终态回归：正常 Handoff 文本结束但没有有效 Risk Review Event 时，宿主持久化 FAILED/REVIEW_RESPONSE_WITHOUT_RECEIPT，Draft 进入 RISK_FAILED、Operation 仍 PROPOSED；模型原文保留，宿主说明不将 Handoff completed 混为审查成功。
- 新增后续自然语言生成失败回归：已提交 PASS 的 Risk Review Event 与 AWAITING_MANAGER 保持；失败 Handoff 不冒充 completed，已完成的业务审查回执不回滚。
- 风控审查成功重放复用既有 Event ID，不重复事件/迁移；不同意见、Reviewer、Revision 拒绝。ACTION 与 NO_ACTION 均有确定性重放覆盖。
- 新增 Pi Durable 适配器关闭后以相同 SQLite 重新打开的测试：不 activate/resume Analyst 时，历史结果读取仍因 active Owner 要求被拒；未发送新请求、未重跑旧任务。该限制保留为 BLOCKED，最小只读 Storage seam 方案见验收报告第 3 节。
- 预算审计：Reviewer Handoff 仅有请求数计数和 Provider 单次输出设置；没有 R08 累计输入/输出 Token 账本。因此 R28 的 5/24,000/5,120/1,024 配额当前不能由代码完整强制，未启动真实模型。需要单独审查最小预算接入后重新申请。
- 本轮验证：RetailOps build/typecheck PASS；RetailOps 包全套 25 文件/234 项 PASS；定向 Pi/产品 Handoff 2 文件/3 项 PASS；根 typecheck PASS；`npm run build:all` 退出 1（Agent Runner TS2322）；`npm test -- --run` 退出 1（585 文件：560 PASS、12 FAIL、13 SKIP；4,038 项：3,985 PASS、9 FAIL、44 SKIP），日志为 `/tmp/retail08-r28-full-test.log`。
- `retailops-product-tools.test.ts` 的日期窗口失败在固定集成基线 7bf5b99 上原样复现；其他全量失败未逐项做固定基线复跑，继续保留为未分类，不扩大基线例外。
- 不运行真实模型；此前 uncertain/UNKNOWN 费用及旧请求账本保持原样；#28 未 DONE，#29 未解锁。
- 本轮结论：PARTIAL/BLOCKED；PR #106 仍 OPEN，等待主控审查。
