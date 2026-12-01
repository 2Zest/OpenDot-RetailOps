# RETAIL-00B-04V：独立风控 Handoff 验收回执

当前结论：R14 已在修复后的 Product Runtime 中完成真实 Analyst → Reviewer Handoff 普通路径，Reviewer 一次真实模型请求返回 PASS，子任务 completed。R13 旧 uncertain 子任务、费用 UNKNOWN 及失败历史均保留；异常控制的确定性产品测试通过，未以真实模型验证所有异常路径。Issue #18 尚未关闭，等待主控审查。

## N0 基线

- 分支 codex/retail-00b-04v-r13；worktree /home/szz_user/projects/OpenDot-RetailOps-00B-04V-R13。
- 基线与 origin/develop/retailops：70c69861d781890fad3162ce25c7f95497bfd305；工作区干净。
- #7、#11、#16 已完成；#16 merge SHA 同上。
- WSL2 Ubuntu，Node v24.22.3、npm 11.19.1；npm ci 退出码 0（803 packages，安装期间有 npm 审计/脚本告警）。
- 允许路径仅 Execution Plan、本回执和 tests/bot-handoff-two-role-http.test.ts；不改 Runtime/数据库/依赖/已有断言。
- 隔离测试采用临时 HOME、SQLite、Workspace、Session/Task 及 loopback 动态端口。N0 时 39481、39482 未被监听。

## 已有证据

- npm run build：退出码 0。
- npm test -- --run tests/bot-handoff-http.test.ts tests/bot-handoffs.test.ts tests/bot-handoff-security.test.ts tests/bot-handoff-recovery.test.ts tests/bot-handoff-controls.test.ts：退出码 0，5 文件、29/29 项通过。
- 上述使用合成 Provider，覆盖单角色 Handoff、原生进程恢复、授权、取消与 uncertain 投影。它未覆盖两个不同 profile/Workspace 的父子 Handoff，不能视为 R13 双角色通过。

## R13 确定性双角色验收

新增 tests/bot-handoff-two-role-http.test.ts，通过正式产品 HTTP API、原 Node Durable/Pi Harness、独立临时 HOME/SQLite/Workspace 和合成 HTTP Provider 完成：

- 默认 Chief 在本测试隔离数据库中标为 R13 Analyst；独立 quick-created R13 Independent Reviewer 使用不同 profile ID 和 Workspace。两者各有单独 Node Durable Runtime Grant，tool_capabilities 均为空。
- 正式 Group message API 以结构化父任务和 Analyst 身份启动父 Handoff；父任务 completed 后，Owner 使用原 Handoff delegation API 传递结构化审查任务。子 payload 持有父 digest 与结果（作为不可信任务数据），审查角色完成后结果以其独立身份回流 Group。
- 两个 Handoff 各有不同 session_id、Submission/Task 均有效；由于 Submission/Task 数值按会话分配，不能把不同 Handoff 的数字要求为全局不重复。数据库记录保存父子关系、两个 64 位 payload/result digest。
- 两个 Provider 请求的工具集合均为空；授权表显示两个角色的当前 capability 均为空。非成员目标返回拒绝，未创建第三个 Handoff 或请求。重复相同 delegation key 返回同一 message_id/replayed=true；全组仅两个 Handoff、模型调用恰为两次。
- 另一个 Group 中的随机 canary 未进入任一角色的 Provider 上下文。父、子请求分别含有各自角色身份提示；子请求含父结果和结构化审查输入。合成 Provider 仅模拟两次文本回复，未 mock Handoff、Runtime、授权或持久化。
- 分支实现保持文件冻结，仅新增本 R13 Execution Plan、此回执及一个定向集成测试；没有修改生产 Runtime/路由/数据库/依赖/断言。

## 回归与结果

- npm run build：退出码 0。
- npm run typecheck：退出码 0。
- npm test -- --run tests/bot-handoff-two-role-http.test.ts tests/bot-handoff-http.test.ts tests/bot-handoff-controls.test.ts tests/bot-handoff-security.test.ts tests/bot-handoff-recovery.test.ts tests/bot-handoffs.test.ts：退出码 0，6 文件 / 30 项通过。覆盖新双角色测试及单角色原生恢复、权限、取消与 uncertain 投影。
- 新测试单独命令 npm test -- --run tests/bot-handoff-two-role-http.test.ts：退出码 0，1/1 通过。
- npm run docs:check：退出码 0；本 worktree 扫描 299 篇 Markdown。
- git diff --check：退出码 0。
- 新测试开发期间曾发现两条实现契约：父 Handoff 目前只允许默认 Chief 发起下一层 delegation，故使用默认 profile 作为 Analyst；不同 Handoff 的 Submission/Task 数字不是全局唯一，改以独立 session、父子绑定和每个身份下有效 ID 证明。修正后最终定向套件全通过，没有改 Runtime 或原有断言。


## R13 真实模型预算与隔离环境

- 用户已单独批准 #18 DeepSeek Flash 预算：最多 4 次上游请求、输入 Token 估算 8,000、输出 Token 1,024、单次输出最多 256、零自动重试。预算为本地保护，不是 Provider 强制限额；不借用 #25/#16 预算。按 DeepSeek 官方峰值未缓存输入 $0.30/百万 Token、输出 $1.20/百万 Token估算，完全使用预算的上界约 $0.0036（价格来源：[DeepSeek Models & Pricing](https://api-docs.deepseek.com/quick_start/pricing/)）。
- 真实运行使用独立实例根目录 /home/szz_user/.local/state/opendot-retailops-r13/handoff-04v，端口仅绑定 127.0.0.1:39482；HOME、SQLite、Session、Workspace 均隔离。Node Durable、Bot Groups、Bot Handoffs 单实例开启，Plugin 自动扫描关闭，启动时无 Group。health=healthy、页面 HTTP 200、管理员已初始化。
- 已在隔离 UI 核验 Provider 显示 Base URL https://api.deepseek.com/anthropic 与模型 deepseek-flash。未读取密钥字段。
- Provider 详情页只读核验到完整 Base URL https://api.deepseek.com/anthropic、Model ID deepseek-flash。未读取、记录或输出密钥字段。重新打开 Provider 设置后确认“持久对话的模型输出上限”为 256，已保存值在 UI 中保留；配置审计只有 Provider 创建事件，没有密钥或正文记录。
- 用户批准的预算为最多 4 次上游请求、输入 Token 估算 8,000、输出 1,024、每请求最多 256 输出 Token、零自动重试；按实际代码 src/personal-agent/metered-model-api.ts 的 maxRetries: 0 核验。隔离群组 R13 Isolated Handoff 的 Node Durable 授权已回读：Miniclaw 3 次、Reviewer 1 次、各 60 分钟，两个 tool_capabilities 均为 []；不授予工作区读取或私有成果创建。总请求许可不超过 4。

- 两次通过群聊产品入口向 @Miniclaw 提交同一合成算术任务，均收到“服务端拒绝了操作”提示；刷新页面并再次核验权限/成员范围后仍拒绝。界面未提供错误码。只读 SQLite 回读确认该群 message_count=0、无用户消息、无 Handoff；请求尚未进入模型，调用数与 token 用量均未消耗。未启用“开启群聊讨论”，也未以普通群聊代替原生 Handoff。当前停止重复尝试，需先从服务端确定拒绝码/前置条件。

## R13 真实 DeepSeek 双角色收口（2026-11-30）

**结论：PARTIAL；Issue #18 保持 OPEN / IN_PROGRESS。** 本节追加后续证据，不覆盖上方较早的运行快照。预算授权与原执行契约不变；未重置账本、未重试 uncertain 子任务。

- 用户批准的独立上限为 4 次请求、输入估算 8,000 Token、输出 1,024 Token、每次最多 256 Token、零自动重试。实际仅有两个父/主角色上游请求；Reviewer 授权 1 次、有效 60 分钟、tool_capabilities=[]，未发出模型请求。预算不是 Provider 强制金额上限。
- 隔离实例 127.0.0.1:39482，Provider UI 回读为 DeepSeek Anthropic https://api.deepseek.com/anthropic / deepseek-flash。密钥未读取、输出或写入报告。调用使用真实 Provider 与原 Node Durable/Handoff 产品入口，不是合成 Provider。
- 第一个主角色 Handoff ebdd79f4-459f-4b9f-9234-3b530b74ec20 completed；session b29ccf22-65c7-412d-8319-a5d96fe15112，Submission 9 / Task 10，model_attempts=1。Pi 记录用量 input 432、output 256、cache read/write 0、reasoning 256、total 688；stopReason=length / 原始 max_tokens，未形成可用文本答案，故不计为业务成功。
- 第二个主角色 Handoff b4f6a197-3e98-4e1e-a55b-dd8023a0fa45 completed；session 867ffb1f-883f-4ebc-a66d-fda5a8e26349，Submission 9 / Task 10，model_attempts=1。真实模型返回结构化内容 {"coverageDays":4,"source":"SIMULATED"}；Pi 记录 input 364、output 98、cache read/write 0、reasoning 84、total 462，stopReason=stop。该步骤无工具调用，因此只能证明主角色真实模型调用与结构化结果生成，不能证明跨角色审查。
- 两次合计实际记录 input 796、output 354（其中 reasoning 340），缓存 Token 为 0。Pi usage 的 cost 字段为 0，且隔离主数据库没有匹配的 usage_records / usage_events；这不是供应商账单确认，实际费用记为 UNKNOWN。历史/未知费用保持 UNKNOWN。
- 子 Handoff 70b2a513-ea57-4fb2-947b-1b4b33846271，parent=b4f6a197-3e98-4e1e-a55b-dd8023a0fa45，target 为独立 Reviewer profile/session 642f5bf6-37fa-42bc-857d-35f2a933787b，当前状态 uncertain，model_attempts=0；无 product_session_inputs、Submission、Task 或 Durable conversation。Product Runtime 为 blocked；专属服务重启日志只报告 Durable Session recovery 因 ownership/configuration 被阻断，未持久化更细异常。Reviewer UI 回读为“结果待核对”，模型请求 0/1。没有 Reviewer 模型调用或角色结果回流证据。
- 已完成主角色的实际调用未重复；子任务没有被重试、清除或重置。用户批准的一次 Reviewer 授权保持原额度，不因重启重新计数。两个角色 Runtime grants 的工具能力均为空；无工作区读取或成果写入授权。
- 证据位置：隔离消息库 /home/szz_user/.local/state/opendot-retailops-r13/handoff-04v/data/db/messages.db；两个主角色原生记录分别位于 data/db/durable-sessions/b29ccf22-65c7-412d-8319-a5d96fe15112.sqlite 与 data/db/durable-sessions/867ffb1f-883f-4ebc-a66d-fda5a8e26349.sqlite。只读取状态、ID、用量与终态字段；未导出请求正文或密钥。
- 原确定性双角色合成测试仍为 1/1；相关六文件定向套件历史为 30/30，build、typecheck、docs:check 与 diff check 在前次提交通过。本次只读核验没有改 Runtime 或测试。真实调用未证明 Reviewer 自主运行、真实角色调用/结果回流、错误/超时/取消/重复 Handoff 的真实 Provider 行为；#18 不得标 DONE。

## R14 Reviewer Container Workspace 故障修复及真实验收准备快照（2026-12-01）

**结论：合成产品入口回归通过；真实双角色 Handoff 仍未通过，Issue #18 保持 OPEN / IN_PROGRESS。** 本节保留原 Reviewer 子任务 uncertain 状态及 R13 真实调用记录，不重试、不清除旧账本。

- **失败证据与根因：** 只读隔离数据库显示 Reviewer 使用独立 Profile/Workspace、有效 `node-durable` Runtime Grant，Owner、Member/Profile/Workspace 绑定、Provider ID 与配置指纹一致；Grant `tool_capabilities=[]`。其 Workspace 执行模式为 `container`。子 Handoff `70b2a513-ea57-4fb2-947b-1b4b33846271` 在任何 Product Input、Submission、Task 或 Provider 请求前进入 `uncertain`；`model_attempts=0`，Product Runtime 为 `blocked`。这是宿主权限/配置入口拒绝，不是 DeepSeek 错误、超时或预算消耗。
- **代码路径证据：** `ProductRuntimeService.authorize()` 原先只将 `bot_group_dot_sessions` 的 Group Dot 来源标记视作可信 container Workspace 上下文；Bot Handoff 的不可变来源标记另存于 `bot_handoff_session_origins`，因此有效 Reviewer 被错误地落入普通会话 Host 权限分支。另一个独立拒绝点在 `createProductModels()`：`allowContainerWorkspace` 只检查 Group Dot 来源，导致 Handoff 产品 Session 的 container Provider 配置无法解析。
- **最小修复：** Runtime 现在在允许 Handoff 使用 container Workspace 前，通过 `assertBotHandoffAuthority()` 重新验证服务端来源、Owner、目标成员、Profile、Workspace、Grant、Provider/config fingerprint 与授权状态；模型配置仅在 Group Dot 或真实 Handoff 来源存在时接受 container Workspace。Handoff Service 与 Durable 恢复日志使用脱敏 allowlist reason code，区分来源/权限、Workspace 和配置身份错误，不记录密钥或请求正文。没有放宽 Grant、增加工具权限、修改数据库结构或绕过 Owner/Member 检查。
- **确定性复现与回归：** 更新 `tests/bot-handoff-two-role-http.test.ts`，在隔离测试数据库将独立 Reviewer Workspace 固定为 `container`，通过正式 Group/Handoff API、原 Node Durable/Pi Harness 和合成 HTTP Provider 验证 Analyst 与 Reviewer 各自完成一次 Handoff；Reviewer 仍只有空工具 Grant，身份/Session 分离、payload digest、重复 delegation 幂等和上下文隔离断言均保留。没有 mock 掉授权、Handoff 或 Runtime。`npm run build`、`npm run typecheck`：退出码 0；六文件定向套件（`tests/bot-handoff-two-role-http.test.ts`、`tests/bot-handoff-http.test.ts`、`tests/bot-handoff-controls.test.ts`、`tests/bot-handoff-security.test.ts`、`tests/bot-handoff-recovery.test.ts`、`tests/bot-handoffs.test.ts`）：退出码 0，6 文件 / 30 项通过。`npm run docs:check`：退出码 0，299 个 Markdown 文件；修正报告末尾空行后 `git diff --check` 退出码 0。全仓 `npm run format:check` 退出码 1，Prettier 报告 218 个文件；本次修改的 Handoff Service 与集成测试定向 Prettier 检查通过。`product-runtime.ts` 定向格式检查也失败，且在 R14 基线 `be2c71c` 上同样失败；未对该大文件做全量格式重写。
- **真实验收边界（准备阶段快照）：** 写入本节时尚未发出真实 Provider 请求。R13 Reviewer uncertain 子任务及原数据库记录完整保留；此前真实预算记录不重置、不重放。合成测试当时只证明产品入口可在有效 Handoff Grant 下建立 container Workspace Runtime；后续真实调用结果见下节。
- **预算与授权回读（准备阶段快照，2026-12-01）：** 用户批准独立新预算：最多 1 次上游请求、输入估算不超过 8,000 Token、输出最多 256 Token、零自动重试；固定 DeepSeek Provider，空工具 Grant。此为本地预算，不是供应商强制费用上限。首次 UI 授权回读为一条有效 Reviewer Grant：Node Durable、max attempts=1、`tool_capabilities=[]`、有效至 2026-12-01T14:44:46Z；之后由本次验收创建的新 Handoff 使用该 Grant。此前三个授权记录已撤销且没有模型调用。旧 `uncertain` 子任务仍为 `model_attempts=0`、无 Submission/Task，未清除、重试或重置。

## R14 真实 Reviewer Handoff 收口（2026-12-01）

**真实双角色普通路径：PASS；Issue #18 保持 OPEN，提交主控 Review。** 本节仅记录新建子任务的一次真实调用，原 R13 uncertain 子任务不重试、不清除。

- **创建与恢复：** 群主从已完成的真实 Analyst Handoff `b4f6a197-3e98-4e1e-a55b-dd8023a0fa45` 创建新的 Reviewer 子任务 `fd38ae39-45a0-42c5-b620-a2ac2b5f31d8`，目标为独立 Reviewer，父子关系和 payload/result digest 持久化。新子任务起初为 `pending`，同一 Node Durable Session `ef083ba8-2e99-4dbe-b415-d825529056f6` 持久化为 `provisioning`；当时 `model_attempts=0`、无 Product Input/Submission/Task。只读检查确认隔离服务进程加载的是修复前的 dist 构建。确认没有请求在途后，仅重启专属 39482 loopback 服务；健康检查 HTTP 200，原子任务随后在原 Session 中恢复并完成，没有重发委派、重置账本或建立第二 Session。
- **真实结果：** Handoff 状态 `completed`，`model_attempts=1`；Product Input 为 completed，Native Submission `9`、Task `10`，Product Runtime 回到 `ready`。Reviewer 实际回复：`PASS。12÷3=4，且结果保留 source=SIMULATED。` 该结果只核验给定合成输入，未新增业务事实，也未访问真实门店数据。
- **Provider 与用量：** 隔离 UI 已核验 DeepSeek Anthropic 兼容 Base URL 与 `deepseek-flash`；Native Pi 记录 `api=anthropic-messages`、model `deepseek-flash`、stopReason `stop` / `end_turn`。本轮一条真实模型请求：input 649、output 102、cache read/write 0、reasoning 81（包含在 output 中）、total 751。SDK cost 字段为 0，不代表实际未计费；实际费用仍为 **UNKNOWN**。主 SQLite 的 `usage_records` / `usage_events` 没有此 Session 的计量行，Pi Durable 原生记录是本轮 Token 用量证据。未读取或记录 API Key。
- **权限与重试：** 新 Reviewer Grant 为 Node Durable、`max_model_attempts=1`、`tool_capabilities=[]`；Handoff progress 和原生记录均无工具调用，Native Trace `tool_calls=[]`。Runtime 固定输出上限为 256，实际 output 102；SDK 自动重试为 0。R14 授权上限为单次真实请求、输入估算 8,000、输出 256，本次观测值在授权预算内。注意 Grant 的 `max_model_attempts` 是单个 Handoff 上限，不是跨 Handoff 累计计数；本轮只提交了这一个新子任务，后续不继续真实调用。授权自动到期时间为 2026-12-01T14:44:46Z。
- **旧 uncertain 保留：** R13 子任务 `70b2a513-ea57-4fb2-947b-1b4b33846271` 仍为 `uncertain`、`model_attempts=0`，Submission/Task/result 均为空；其 Runtime 仍 `blocked`。R14 新 Grant、新 Session 和新成功结果未修改该旧 Handoff 记录，也未将旧失败改写为成功。
- **剩余边界：** 真实 Analyst 与独立 Reviewer 的成功结果回流已得到证据；双角色隔离、无工具授权、重复委派幂等、取消/暂停/不确定状态等其余控制由合成产品集成套件验证，不宣称这些异常情景均经过真实模型验证。全量测试历史和 R13 UNKNOWN 费用仍按原回执保留。

## R15 container Workspace 授权负向回归（2026-12-01）

**结论：四项新增授权路径负向用例通过；PR #103 提交最终 Review。** 本轮只修改测试和验收文档，不改 Runtime、权限策略、数据库结构或原有断言，不发送模型请求。

- **N0 与范围：** 基线为 PR #103 审查 HEAD `a167d5b134d475efbda596d68455fcc861e54eb5`。新增授权回归仅修改 `tests/bot-handoffs.test.ts`；使用临时 SQLite、测试用户、合成 Provider 配置和容器/Host Workspace，不访问外部 Provider，也不创建活动模型调用。
- **Grant 撤销：** 通过正式 Grant 轮换撤销已绑定 Handoff 的旧 Grant，再经 `ProductRuntimeService.submit()` 验证执行拒绝；没有新增 Product Input，模型尝试数保持 0。
- **Handoff 来源不合法：** 删除专属 Session 的 Handoff 来源标记，经 `ProductRuntimeService.authorize()` 验证容器 Workspace 不会退回普通 Host/Container 会话权限；无 Product Input。
- **Provider/config fingerprint 不一致：** 创建 Session 后变更固定测试 Provider 的模型身份，再执行 Product Runtime 授权，验证与冻结 fingerprint 不匹配时拒绝；用例结束恢复测试 Provider 配置。
- **Host Workspace 缺少 Host 权限：** 在服务端执行期间将测试 owner 降为 member，使用容器锚点避免依赖 Host 权限的 Group 查找，验证目标 Host Workspace 的 Durable 授权仍拒绝；结束后恢复隔离测试用户角色。
- **既有覆盖：** 原有 store 测试已覆盖来源/成员/Grant 绑定和撤销，产品模型测试已覆盖容器与 Host 模式配置差异；本节新增覆盖专门针对 R14 `ProductRuntimeService.authorize()` 的 Handoff-container 分支。
- **验证：** `npm run build` 退出码 0；`npm run typecheck` 退出码 0；六文件 Handoff 定向组合（`bot-handoffs`、`bot-handoff-two-role-http`、`bot-handoff-http`、`bot-handoff-controls`、`bot-handoff-security`、`bot-handoff-recovery`）6 文件 / 34 项通过，退出码 0；`npm run docs:check` 299 篇通过；新增测试文件 Prettier 检查通过；`git diff --check` 通过。
- **边界：** 四项均为隔离 SQLite 的确定性授权测试，不是新的真实模型或 Docker 运行证据。真实 Analyst → Reviewer 证据和 R13 uncertain/UNKNOWN 历史按 R14 原样保留；Issue #18 保持 OPEN / REVIEW。
