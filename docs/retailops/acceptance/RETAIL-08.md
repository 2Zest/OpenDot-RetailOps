# RETAIL-08 独立风控 Agent 验收报告

日期：2026-12-03
分支：`feat/retail-08`
本轮起始 HEAD：`c8424cde18a05c2e20d3d9f278fd47bc02d127b0`
集成基线：`7bf5b99d41c4a67f24f0250465f37c6d3f785a41`
PR：[2Zest/OpenDot-RetailOps#106](https://github.com/2Zest/OpenDot-RetailOps/pull/106)（OPEN，未批准合并）

## 1. 范围与改动

本轮只补充产品终态收口、成功回执重放检查及对应确定性测试。没有发起真实模型请求，没有改旧 uncertain Handoff、既有账本、凭据或业务数据库。

本轮代码文件：

- `src/personal-agent/product-runtime.ts`
- `apps/retailops/src/application/use-cases/review-frozen-draft.ts`
- `apps/retailops/test/unit/submit-analysis-draft.test.ts`
- `tests/retailops-risk-review-handoff.test.ts`
- `tests/pi-durable-tool-source.test.ts`

文档文件：

- 本验收报告。
- `docs/retailops/plans/RETAIL-08-EXECUTION-PLAN.md`

没有新增依赖、数据库迁移、Runtime、Harness 或 Trace 存储。

## 2. 终态与回执重放

| 场景 | 结果 |
|---|---|
| Reviewer Handoff 正常返回文本，但没有合法结构化 Risk Review 回执 | 合成正式 Product API/Handoff 测试确认：Handoff 执行可到 `completed`，但宿主写入 `FAILED / REVIEW_RESPONSE_WITHOUT_RECEIPT`，Draft 进入 `RISK_FAILED`；Operation 保持 `PROPOSED`。最终群聊回复保留模型原文并追加宿主状态说明，明确这不是成功风控审查。 |
| 合法 PASS 已原子提交，之后最终自然语言模型请求失败 | 合成产品测试确认：Risk Review Event 与 `AWAITING_MANAGER` 保留；Product Input 失败、Handoff 不标为已完成。后续答复失败不撤销已持久化的审查回执；模型未生成的最终文本不会被伪造。 |
| 相同 ACTION 审查命令重放 | 返回同一 Event ID，事件及状态迁移计数不增加。意见、Reviewer 或 Revision 改变时拒绝。 |
| 相同 NO_ACTION 审查命令重放 | 返回原 `NOT_APPLICABLE` 回执；仍为 `DRAFTED`、空 Operations，不具备审批或执行资格。 |

以上是本地合成 Provider 测试，不代表真实模型审查。

## 3. 原生证据重启读取

新增测试关闭并重新打开同一 Pi Durable SQLite，保留旧 Conversation/Submission 身份，不调用 `activate()`，不恢复或重跑 Analyst。当前 `completedProductToolResults()` 在读取前因没有活跃 Owner 返回：

`Completed Product result reads require an active owner`

合成 Provider 请求数没有增加。故重启后读取已完成原生 Tool Result 当前仍 **BLOCKED**，本轮没有移除安全门禁。

最小后续方案：在 Pi Durable 原生 Storage 上增加由宿主调用的只读历史结果查询，不启动 Harness、不调用 `resume`、不接受模型请求；严格绑定同一所有者、Conversation、已完成 Submission、终态 Task、指定 Tool Call ID 及结果摘要，并与仍运行的 Owner 做安全协调。继续复用原生存储，不建立第二套 Trace 数据库。该方案需单独审查及批准后实施。

## 4. 真实模型预算门禁

Reviewer Handoff 当前有持久化的 `max_model_attempts` 请求数限制；Provider 配置可以设单次 `maxTokens`。Reviewer 路径使用 `chargeBotHandoffGeneration()`，没有接入 `reserveDurableValidationModelRequest()` 的累计 Token 账本；现有 Durable Validation 命名空间也没有 RETAIL-08。

因此 5 次请求、24,000 输入 Token、5,120 累计输出 Token、每次 1,024 输出 Token和零自动重试，目前不能由代码完整强制。Grant 请求数上限不能替代累计输入/输出 Token 保护。本轮未发送真实请求，未消耗此前预算。

在真实 Reviewer Handoff 前，需单独审查并批准最小累计预算接入方案及隔离实例配置。此前真实纠正 Handoff 的 3 次请求、旧 uncertain 和 UNKNOWN 费用记录保留于[执行计划第 10 节](../plans/RETAIL-08-EXECUTION-PLAN.md#10-纠正-handoff-真实验收回执)。

## 5. 工程验证记录

| 命令 | 退出码 | 结果 |
|---|---:|---|
| `npm --prefix apps/retailops run build` | 0 | PASS |
| `npm --prefix apps/retailops run typecheck` | 0 | PASS |
| `npm --prefix apps/retailops test -- test/unit/submit-analysis-draft.test.ts` | 0 | 1 文件、21/21 通过 |
| `npm test -- --run tests/pi-durable-tool-source.test.ts tests/retailops-risk-review-handoff.test.ts` | 0 | 2 文件、3/3 通过；仅本地合成 Provider |
| `npm --prefix apps/retailops test` | 0 | 25 文件、234/234 通过 |
| `npm run typecheck` | 0 | PASS |
| `npm run build:all` | 1 | 后端及 Web 构建成功；Agent Runner 在 `container/agent-runner/src/runtime/pi/pi-runtime.ts:209` 报 TS2322，根目录与 `pi-coding-agent` 内嵌的 Pi AI 类型定义不一致。该源文件和锁文件未由本任务修改；没有升级依赖或绕过类型检查。 |
| `npm test -- --run` | 1 | 585 个文件：560 通过、12 失败、13 跳过；4,038 项：3,985 通过、9 失败、44 跳过。日志：`/tmp/retail08-r28-full-test.log`。 |

Web 子包最初缺依赖，第一次 `build:all` 因 React 等模块未安装失败。随后按既有 `web/package-lock.json` 执行 `npm --prefix web ci`（退出码 0），没有修改 lockfile；Web 构建通过。安装输出报告 32 项现有审计告警，本轮没有运行 audit fix。构建生成的图标已恢复为运行前版本。

全量根测试实际失败签名：

- 5 个 Hono 路由测试导入阶段异常：`Cannot read properties of undefined (reading 'routes')`，涉及 cloud-goal-admission、routes-personal-goals、device-nodes、github-goals、routes-team-overview。
- 6 个隔离 Bot Handoff/IPC 测试超时，涉及 coding-observability、mem0-coding、runner-openai 两项及 mem0-coding-ipc 两项。
- `browser-target-policy` 跨进程锁时序断言失败。
- `pocket-features` Node 子进程测试失败。
- `retailops-product-tools` 无批准历史快照时收到 `INVALID_ARGUMENTS`（source/target 窗口越界），原测试预期 `DATA_SOURCE_UNAVAILABLE`。此失败在当前 HEAD 和固定基线 `7bf5b99` 的独立 worktree 都以相同断言及结果复现，确认为既有基线失败；未改测试断言或 fixture。
- 除上述 RetailOps 工具失败外，其余全量失败本轮没有逐项对固定基线复跑，均保留为未分类实际失败，没有扩大基线失败例外。

## 6. N0–N6 矩阵与结论

- **N0：PASS。** 起始分支、HEAD、集成基线和批准范围按本报告记录；未改 main、DAG、依赖或业务数据。
- **N1–N3：PASS（确定性/合成）。** 既有独立 Reviewer、硬规则复算、v4 回执及原子生命周期保持；成功回执精确重放不增加事件/迁移，冲突输入拒绝。
- **N4：PARTIAL。** 正式 Product API/Handoff 合成终态验证通过；重启后读取已完成 Analyst 原生证据仍 BLOCKED。
- **N5：PARTIAL。** RetailOps 包完整测试和根 typecheck 通过；根完整测试及 build:all 均以退出码 1 结束，细节见第 5 节。
- **N6：PENDING REVIEW。** PR #106 仍 OPEN，未合并；Issue #28 未标 DONE，#29 未解锁。

**最终结论：PARTIAL / BLOCKED。** 本轮没有真实 Reviewer 请求。继续阻塞项为：非活跃 Owner 的已完成原生证据只读读取能力，以及可强制执行的 RETAIL-08 累计 Token 预算机制。旧 uncertain、UNKNOWN 费用和历史真实请求记录均保持不变。
