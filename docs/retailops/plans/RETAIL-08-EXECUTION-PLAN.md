# RETAIL-08 N0 执行计划（R26）

日期：2026-12-03
Issue：[#28 RETAIL-08｜独立风控审查](https://github.com/2Zest/OpenDot-RetailOps/issues/28)
分支：feat/retail-08 → develop/retailops
状态：N0 预检完成；实施未开始，等待主控审查文件范围及持久化方案。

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

## 4. 建议冻结的实现文件（主控批准后才编辑）

### RetailOps 包内路径
- apps/retailops/src/domain/decision/risk-review.ts（新增）：严格结果/发现/绑定 Schema 与纯规则合同。
- apps/retailops/src/domain/decision/draft-revision.ts：增加只读审查事件类型，不改 Revision Canonical JSON。
- apps/retailops/src/application/ports/draft-revision-repository.ts：增加审查事件追加/查询端口。
- apps/retailops/src/application/use-cases/review-frozen-draft.ts（新增）：固定 Revision、摘要/实体/Evidence/时效验证、Markdown 结果复算、宿主判定与原子保存。
- apps/retailops/src/application/use-cases/freeze-draft-revision.ts：仅在需要时将可信 Reviewer 结果接入 Guard，不改审批/执行规则。
- apps/retailops/src/adapters/persistence/sqlite/draft-revision-repository.ts：事件回放、幂等与不可变检查。
- apps/retailops/src/adapters/persistence/sqlite/migrations/0004-risk-review-events.ts、apps/retailops/src/adapters/persistence/sqlite/migration-runner.ts：**需主控批准**。扩展既有事件种类并保留历史记录、FK、索引、触发器；不新建第二套 Draft 存储。
- apps/retailops/src/agent-tools/retailops-risk-review-tools.ts（新增）：精确授权的冻结草案读取/审查提交工具；不提供审批、执行、SQL 或任意写入。
- apps/retailops/src/application/agents/risk-review-agent-profile.ts 与 apps/retailops/skills/retail-08-risk-review/SKILL.md（新增）：独立身份、指令与工具边界。
- apps/retailops/src/adapters/harness/pi/risk-review-handoff.ts（新增）：仅接现有 Handoff，Pi 依赖不泄漏到领域层。
- 测试限于 apps/retailops/test/unit/domain/decision/risk-review.test.ts、unit/application/use-cases/review-frozen-draft.test.ts、unit/persistence/sqlite/draft-risk-review.test.ts、contract/draft-risk-review-contract.test.ts 及确有需要的同包现有测试。

### 请求批准的宿主集成路径
Profile 与 RetailOps 工具当前在 src/personal-agent/product-runtime.ts 装配；#18 产品 Handoff 集成测试是 tests/bot-handoff-two-role-http.test.ts。要走正式 Product API/Handoff，申请只在 src/personal-agent/product-runtime.ts 增加 Reviewer Profile 识别、精确工具注册/授权检查与结果投影，并新增 tests/retailops-risk-review-handoff.test.ts 合成 Provider 集成测试。

主控需逐路径批准上述两个根级路径后才能修改。**不申请**改动 src/bot-groups/**、其他 src/**、路由、web/**、apps/cloud-agent/**、container/**、根依赖/锁文件或根数据库 Schema。公开 seam 不足时停止并提出具体的新路径请求。

### NO_ACTION 回执事件裁定
建议在原 draft_revision_events 追加不可变 Risk Review 事件，并沿用 draftId/revision 外键和 append-only 机制。回执绑定 Draft/Revision/Digest、Reviewer Profile/Session、规则版本、宿主时间、硬规则发现、标为非权威的模型意见及结果。ACTION 的事件和适用状态变更须在同一事务提交。NO_ACTION 只记录 NOT_APPLICABLE，保持 DRAFTED、Operations 为空，绝不获得审批/执行资格。

v3 kind CHECK 当前不含该事件，需主控审阅并批准 v4 精确路径和兼容方案。若无法安全保留已有事件、关系约束和不可变性，则暂停；不得用外置 Map 或伪状态替代持久化。

## 5. 实施顺序与验收矩阵

| 节点 | 工作 | 通过证据 |
|---|---|---|
| N1 协议 | 固定身份、输入摘要、规则版本、可信时间、发现码、终态。 | 严格 Schema；模型异常意见不改变宿主结果。 |
| N2 确定性复核 | 校验产品、批次、库存、Expiry、Quality、Evidence 来源/时效、Policy ID/revision、计算结果与 Operation 候选价格。 | 合法 ACTION 可 PASS；折扣/最低贡献违规、过期、质量异常、Evidence 缺失/失效均阻断。 |
| N3 生命周期 | 原生 DraftRevision Repository 持久化回执，绑定原 Revision，幂等、原子提交。 | Digest 篡改或 Revision 变化拒绝；拒绝/失败/超时不进 AWAITING_MANAGER；NO_ACTION 不可执行；事务失败无半成品。 |
| N4 产品入口 | 独立 Analyst/Reviewer Profile、Session、Grant 和合成 Provider，经正式 Product API 与原 Handoff 验证。 | 工具 allowlist 与执行授权一致；跨任务引用、非 Reviewer、无/撤销 Grant、未知工具、超时及失败被拒。 |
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

## 7. N0 回执与待审问题

- 基线、依赖和工作区：PASS，基线 7bf5b99d41c4a67f24f0250465f37c6d3f785a41。
- 上游契约：PASS；历史限制见第 3 节。
- 状态回执：PARTIAL；当前服务与 SQLite 回放均以空 transition evidence 校验，不能安全保存风险结论。
- NO_ACTION 持久回执：需新增不可变事件；v3 kind CHECK 不允许，申请主控批准 v4 路径。
- Product API：现有 Handoff 可复用，但 Reviewer Profile/工具注册需改 src/personal-agent/product-runtime.ts，申请逐路径批准。
- N1/N2 和代码实施：NOT_RUN，待本计划及共享路径审查。
- 无新预算、无模型调用、无依赖变更。

**交付范围：**仅本 N0 计划；原始 Issue 契约与 docs/retailops/initial-plan-v0.2/plans/RETAIL-08-PLAN.md 不改。主控批准计划及文件范围后进入 N1。
