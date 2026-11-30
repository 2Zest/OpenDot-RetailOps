# RETAIL-00B-02V 节点验收回执（N0）

**当前判定：N0 PASS（范围与输入冻结）；N1 BLOCKED；N2–N4 NOT RUN。**
本回执只记录已核对事实。没有启动产品 Runtime、真实模型、MCP、Docker 容器或外部效果；不改写 GitHub Issue / Project 状态。

## N0：基线、依赖、环境与范围

- Issue / Plan：#16 RETAIL-00B-02V，Plan 版本 initial-plan-v0.2；用户已授权认领，Issue 当前 IN_PROGRESS。
- 总体计划：RETAILOPS-MASTER-PLAN-V0.2.md v0.2，APPROVED。
- 基线/分支/worktree：a3bfec05308f2e94e52324525de7f24156883a1a；feat/retail-00b-02v；/home/szz_user/projects/OpenDot-RetailOps-00B-02V。该 SHA 与 origin/develop/retailops 一致；初始工作区干净。
- 硬依赖：GitHub #7 当前 DONE/Closed，PR #96 merge SHA a3bfec05308f2e94e52324525de7f24156883a1a；#9 当前 DONE/Closed，PR #74 merge SHA 0ce19d390a99aa3e14307b84094aba4aeeb74a59。两者 merge commit 均为本基线祖先。#7 最终验收明确把真实模型分配给 #8、Durable checkpoint/恢复分配给 #16；合成 Provider 不能冒充 #16 实跑。
- 范围协调：#8 的一次性 Relay 由 #8 唯一负责；#16 不改 Relay、网络权限、共享源码、Runtime、锁文件或测试断言。唯一候选提交路径是 docs/retailops/acceptance/RETAIL-00B-02V.md，与 #8/#17 候选代码路径无重叠。
- WSL 环境：Node v24.22.3、npm 11.19.1；available memory 约 13 GiB；worktree 文件系统可用约 937 GiB。候选端口 43127 检查为空闲。worktree 下 data/ 与 node_modules/ 均不存在。
- 密钥与模型出口：没有经安全注入提供给此实例的可用模型凭据/配置。只检查了环境变量是否存在，没有读取或输出其值；没有访问原 Home、既有应用数据库或密钥文件。对话文本中出现的凭据样式内容未使用、未复制、未写日志。等待轮换后的密钥通过安全 UI 注入且 #8 Relay 可用；在此之前不发起模型请求、不尝试可能计费的直连 Provider。
- 隔离边界：src/config.ts 将 DATA_DIR 固定到 process.cwd()/data；Durable 文件目标为 data/db/durable-sessions/<sessionId>.sqlite，Session/IPC 也须位于本 worktree 自己的 data/。若后续解锁，HOME、XDG、Claude 配置和 npm cache/config 均指向 /tmp/retail-00b-02v-\*；Host 只绑定 loopback。没有接触或停止现有 Docker 容器。

### 冻结输入版本与 SHA-256

| 输入                  | SHA-256                                                          |
| --------------------- | ---------------------------------------------------------------- |
| 基线                  | a3bfec05308f2e94e52324525de7f24156883a1a                         |
| #16 执行 Plan         | 62bf1a3fe3d3c398537b0200fb70bb4fb78df98cde55b92be075c3b760a6d1c6 |
| #16 契约              | fa8a49396f16116d5c533befb2bc5f12e9baf1db5f596c5a282f1faec39ca82b |
| 总体计划              | 7b97b12141c4392a926925ae6a5673ea09d140d6b83da36e17c9db976146253e |
| dependency-graph.json | 11f25c9d22e7986bd21c137eeb1a72ba3a3d158cae0b7238ac41e0e29fdfab86 |
| #9 Durable 调查       | bc920f6ab7959cb57b17f5539c78a9161944dd8e5ba3f3e492783627f80c38b2 |
| #7 隔离验收           | d81d4e5eb4c60acb0ebf747cd3089da18dee9872ff8ab6ba4ca44659049f0dd0 |
| #7 只读运行手册       | 3922561a7753dc6e1067b6ed6faffc2c2d5442f11de9a46f1af1026ad67e401e |
| 节点回执模板          | 04e0fe3232d895c74b47b73f81b9f7e54a93ebd4ba365b312cbe744ce46bc19f |

## Node Durable 原生路径核验（静态，非运行证据）

1. 产品 Session 由 src/routes/agents.ts 选择 Runtime。src/personal-agent/product-model.ts 的 selectNewProductRuntime() 仅在 MINICLAW_DURABLE_RUNTIME=true 且 workspace、授权、模型配置满足条件时选择 pi-durable。
2. 产品模型从应用加密 Provider 配置读取 API key/token。当前隔离实例没有 provider 配置；无安全密钥注入，不能创建真实模型配置。#7 合成 Anthropic SSE 只验证 #7 的容器工具边界，不是 #16 真实模型。
3. src/personal-agent/product-runtime.ts 为每个 Session 选 data/db/durable-sessions/<sessionId>.sqlite；PiDurableRuntimeAdapter.open() 调用 openNodeSqliteStorage() 和 Harness.open()，数据库权限为 0600，并创建本地 SQLite 所有权协调文件。恢复前会核验 owner、Conversation 和产品 receipts，再 activate 并调用 Harness.resume()。
4. src/personal-agent/durable-runtime.ts 提供原生 Conversation submission 与 inspection 路径。预期关联为产品 request ID → 原生 Submission ID → 原生 Task ID / answer entry；本轮没有生成任何真实 ID。
5. Pi Durable SQLite Storage 才保存原生 Conversation、Submission、Task/checkpoint/memo。应用侧 product_session_inputs 和 product_input_task_sources 仅保存幂等回执/绑定投影，不能视为 Runtime checkpoint；本轮未读取或创建业务表。
6. package-lock.json 固定 @earendil-works/pi-durable、pi-ai、chord 均为 1.3.0。由于 node_modules 尚未安装，本轮没有读取 SDK 包内 SQLite DDL，也没有声称物理 schema 已实测。

### 候选运行命令与资源（尚未执行）

仅当轮换密钥已由安全 UI 注入、#8 Relay 实际可用且主控确认后，才考虑从本 worktree 运行：HOME=/tmp/retail-00b-02v-home XDG_CONFIG_HOME=/tmp/retail-00b-02v-xdg CLAUDE_CONFIG_DIR=/tmp/retail-00b-02v-claude MINICLAW_DURABLE_RUNTIME=true MINICLAW_WEB_BIND_LOOPBACK=true WEB_PORT=43127 npm run dev。之后只用此实例自己的账户、Host grant、Provider 配置、Session、SQLite 和 IPC；启动前重新核验端口、路径及 tool/MCP grants。
执行候选为真实 Node Durable Session、多步只读模型输入及稳定 request ID；只有确认原生 checkpoint 已提交、无 effect 在途后，才停止此实例 PID 并通过同一 DB/Conversation/Run ID 走原生恢复。候选 API 场景来自 #9 调查，执行前须按当前路由再核验。没有把普通 Session 历史重载当恢复。

## 节点三层语义判定

| 对齐层         | 实际事实                                                                         | 判定                                       |
| -------------- | -------------------------------------------------------------------------------- | ------------------------------------------ |
| PRD / 总体计划 | Durable 恢复仍是独立门槛；未开发业务、未扩权限                                   | PASS                                       |
| Issue / Plan   | 必须真实模型 run、checkpoint、进程中断/原生恢复，并覆盖幂等、取消/失败/uncertain | BLOCKED：缺经安全注入的凭据与可用 #8 Relay |
| N0 节点标准    | 基线、上游、输入 hash、候选文件/命令、隔离资源已固定                             | PASS                                       |

- N1：BLOCKED。没有提供给此实例的轮换密钥/模型配置，且受控 Relay 尚待 #8 可用；未启动服务或调用模型。
- N2：NOT RUN。没有创建真实 Product Durable Session/Run；无 conversation、request、submission、task ID。
- N3：NOT RUN。没有运行至安全 checkpoint、中断进程或恢复；无恢复通过证据。
- N4：NOT RUN。重复/冲突请求、幂等、副作用、取消/失败/uncertain 均无实测数据。
- N5：N0 回执提交后只运行锁定依赖 fixture 回归与文档检查；fixture 不解除真实运行阻塞。
- 未访问原 Home、未读写/输出密钥、未直连 Provider、未触发计费请求；未改源码、断言、依赖、锁文件或安全策略；未访问/修改 Docker 容器。
- 解阻条件：#8 Relay 可用；轮换后的真实模型密钥经安全 UI 注入专用配置；主控确认隔离 runtime 与 checkpoint 中断安全点后重新冻结 N1。此前保持 BLOCKED，不解锁下游。

## 后续回归命令

N0 提交后，仅在 /tmp/retail-00b-02v-\* HOME/config/cache 下使用锁文件、忽略 lifecycle scripts 安装依赖，并跑原 fixture suite 和文档检查。fixture 仅属隔离测试，不算真实 Node Durable 通过。

    npm ci --ignore-scripts --no-audit --no-fund
    npm run demo:durable-runtime
    npm run docs:check
    git diff --check

真实 Durable 服务、真实模型、实际 Run/checkpoint/recovery 在本回执创建时均未运行。

## N0 后补充：锁定 SDK 源码与 fixture 回归

以下证据在 N0 回执先提交后取得；不改变节点判定和已冻结的产品运行边界。

### 安装与回归结果

- 首次 npm ci 环境检查命令 exit 1：user/global 配置都指向 /dev/null，npm 在配置解析阶段因 double-loading config 停止，尚未安装包。随后改为独立的 /tmp 配置文件路径重试。
- 安装命令：在本 worktree 运行 npm ci --ignore-scripts --no-audit --no-fund；HOME、npm user/global config、cache 均指向 /tmp/retail-00b-02v-\*。退出码 0，803 packages / 19s；lifecycle scripts 被明确忽略，没有运行依赖安装脚本。
- npm 提示旧版或弃用包：rimraf@2.6.3、prebuild-install@7.1.3、inflight@1.0.6、glob@7.2.3、node-domexception@1.0.0、boolean@3.2.0、@opentelemetry/sdk-trace-base@2.5.1；另有 npm 新版本提示。未运行 audit/fund；没有升级包。
- git diff --exit-code -- package.json package-lock.json：退出码 0，锁文件和 package.json 未变化。
- 在同一隔离 HOME/config/cache 下运行 npm run demo:durable-runtime：退出码 0，5 个测试文件、26 项通过。
- 文件结果：pi-durable-runtime 9、pi-durable-input-ledger 4、pi-durable-process-recovery 5、pi-durable-ownership 6、durable-model-smoke 2，全部通过。
- 故障测试使用隔离子进程和模拟服务回执，覆盖 before-effect、after-effect、after-checkpoint、模拟 provider 请求恢复与 request receipt；ownership 测试包括同数据库单实例获得 Harness、SIGKILL 后本地 SQLite owner 释放。durable-model-smoke.test.ts 明确使用 fauxProvider。它们确实通过原生 Pi Durable Harness / SQLite adapter，不是普通 Pi Session，但都属临时 SQLite、fixture provider、模拟 effects 和测试子进程；不是 Product Runtime/API/真实模型，不证明本 Issue 的真实 Run、checkpoint、中断/恢复或收费/副作用语义。

### 锁定 Pi Durable 1.3.0 的源码结构核验

安装后只读检查 node_modules 中由 package-lock 固定的 @earendil-works/pi-durable 1.3.0 文件；未创建本任务 Product Runtime 数据库。SQLite migration v1 定义 durable_schema、durable_metadata、record_ids、conversations、entries、tasks、submissions、documents、document_revisions 与关联索引；durable_metadata 持有 next_id / next_seq，record_ids 记录 conversation / entry / task / submission / document 类型，payload record 用 JSON 校验。

SubmissionId 与 TaskId 是 SDK 的数值型品牌 ID。Submission 记录含 conversationId、可选 requestId 和 queued / placed / done / unanswered 状态；SQLite 索引 requestId 的查找范围是 Conversation。SDK admitSubmission 对已见 requestId 返回同 type 的既有 submission ID，不比较 payload；MiniClaw 产品层的 requestId + payload digest ledger 才负责拦截同 ID 不同内容，不能把 SDK 去重称 exactly-once。

Task record 的 pending / running / waiting 状态保存完整 checkpoint；completing / terminal 状态保存 outcome，不再保存 checkpoint。Task 记录另有 kind/version/input、abortRequested、background 和活跃期 memos。Document revisions 以 base/delta 保存。Harness.open 调用 openTasks，将遗留 running Tasks 协调回 pending；在 MiniClaw 路径中还需先过 owner/receipt 校验，再由 adapter.activate 调 harness.resume。Node SQLite adapter 使用 WAL、synchronous=NORMAL、默认 1000 页 WAL autocheckpoint。以上是锁定 SDK 源码静态核验，不代表本任务实际 SQLite 文件或崩溃恢复实测。

### 当前状态仍然阻塞

npm fixture suite 退出码 0 只证明锁定 SDK adapter 的模拟路径正常。因无安全注入后的真实模型凭据，且 #8 Relay 尚未实际可用，本任务没有启动产品服务或模型，仍没有真实 Product Durable Run ID、Task checkpoint、状态轨迹、工具 receipt、幂等/取消/失败/uncertain 结果。N1 BLOCKED；N2–N4 NOT RUN；不能将 fixture 结果记作真实恢复 PASS。

### 文档与差异检查

- 使用隔离 HOME/config/cache 和 Node v24.22.3 执行 npm run docs:check：退出码 0，292 个仓库 Markdown 文件通过。
- git diff --check：退出码 0。
- git diff --exit-code -- package.json package-lock.json：退出码 0。
- N0 commit 之后，工作树唯一已跟踪改动仍为本验收回执；node_modules 属忽略的本地依赖安装。未运行全量测试、build 或 Product Runtime。
- N5 判定：fixture 回归和文档/差异检查通过；由于 N1 BLOCKED，真实模型/真实 Product Durable 节点不通过也未运行。N2–N4 保持 NOT RUN。

## 最终 Issue / PR / Project 状态回读（2026-11-28）

本节为当前状态的最新回读，覆盖本回执前文较早记录的 Project #2「尚未同步 / In Progress」信息。

- Issue #16：保持 Open，标签为 BLOCKED；Issue 正文保留 N0 PASS、N1 BLOCKED、N2–N4 NOT RUN 的阶段判定。
- PR #98：保持 Open、未合并，目标分支 develop/retailops，源分支 feat/retail-00b-02v。本次回读时 PR HEAD 为 64b26b958c5fdd5eb15b4f914c87a3b8799c67d6；本次文档补充提交将成为新的 PR HEAD，提交 SHA 由该提交记录及 PR 更新后的 head 回读确认。
- GitHub Project #2 的 #16 卡片：由 #17 owner 的认证 gh context 更新，并通过 project item-list 回读确认为 Blocked（label BLOCKED）。
- 三处状态目前均为未完成阻塞态；此更新只补充状态回执，不改变 N1–N4 判定，不代表真实 Durable Run 或恢复验收通过。

## 2026-11-29 宿主 Durable 路径增量核验

在现有 #98 worktree（PR head `e0fe67c0a7aad0fb428f4545d0fa7f0bb146a56c`）继续按需只读核验，没有创建新的调查文档或运行实例。

- #7 已 DONE；#9 已由 PR #74 合并并关闭，实际 merge SHA `0ce19d390a99aa3e14307b84094aba4aeeb74a59`。N0 的硬依赖已满足。
- `MINICLAW_DURABLE_RUNTIME=true` 是 Node Durable 的必要 gate；Product Runtime 选择 `pi-durable` 后通过 `PiDurableRuntimeAdapter.open` 创建/检查 Conversation，再以 `submitInput` → 原生 `conversation.submit` 执行。恢复路径重新打开原数据库、核验产品 request receipt 与 native submission/checkpoint 后再 activate；不是普通 Pi Session 的历史重放。
- Durable 的宿主 Provider 由已配置 provider 的 Base URL、model ID 与加密配置提供 API key。模型请求由 `productModelConfiguration` / `createProductModels` 提供的 Pi `Models` 执行；可以在隔离 Provider 配置中指定 loopback Relay URL，但固定 Base URL 本身不构成网络层出站限制。
- 现存 #8 Relay 固定 DeepSeek Anthropic Messages endpoint，并限定请求工具；Node Durable 使用不同的宿主 Runtime/工具装配，源码中没有要求复用该容器 Relay 的调用或生命周期依赖。宿主 Node 进程也没有从本轮静态证据可确认的 default-deny 网络命名空间/出口白名单。
- 因此 #16 可以独立进行 Provider/工具拓扑准备，无需等待 #8 整体关闭；但真实模型调用须先冻结并批准适用于宿主实例的受控出口方案。不得用 UI Provider Base URL、合成 Provider、源码参数或普通 Session 恢复冒充网络限制和 Durable 通过。
- 本次没有访问 Provider 密钥、启动 Node Durable 服务、创建真实 Run、调用模型或中断进程。N1 仍 BLOCKED；真实 Run、原生 Checkpoint、中断及同一 Run 恢复均 NOT_RUN。Issue #16 保持 OPEN/BLOCKED；PR #98 继续作为阶段性阻塞证据，不关闭 Issue。

源码依据：`src/personal-agent/product-model.ts`、`src/personal-agent/product-runtime.ts`、`src/personal-agent/durable-runtime.ts`、`src/personal-agent/durable-main.ts`。此次结论范围仅限代码路径；网络强制行为和真实恢复仍需运行时证据。

## 2026-11-29 并行执行调度复核

### N0 实际现场

- PR #98 worktree/分支：`/home/szz_user/projects/OpenDot-RetailOps-00B-02V` / `feat/retail-00b-02v`；本轮起点 HEAD `394a4fa2f49b0f55be644ce752e94118c9cc88b5`。远端最新 `develop/retailops` 为 `49609d6f9c3a18b1c5ed023faccb76f6a2b9d987`，PR 当前仍 OPEN，Issue #16 为 OPEN/BLOCKED。PR 分支与最新 develop 的 merge-base 为 `a3bfec05308f2e94e52324525de7f24156883a1a`。
- 本轮没有启动 #16 服务或 Durable Run，没有 Provider 请求、Run ID、Checkpoint 或运行数据。PR #98 worktree 运行数据目录 `data/` 当前不存在；端口 `39477` 未监听。未复制 #8 Provider 配置、数据库、密钥或运行数据。
- 仅限专属实例的 Provider 目标冻结为 `https://api.deepseek.com/anthropic` / `deepseek-flash`。上限建议复用已批准的一次性额度：最多 12 个上游请求、输入估算 20,000 Token、输出 4,000 Token、峰值费用估算 $0.0108、无自动重试；这些是本地预算目标，不是 Provider 强制额度。现有 Durable 普通会话没有可确认的通用请求数/累计 Token 预算门，因此该额度尚不能被执行层强制。
- 预期只使用专属 Host 实例与合成 fixture；固定 Provider 连接为宿主 Pi SDK 到官方 DeepSeek HTTPS endpoint。该宿主进程没有 OS/network namespace 级的域名出站白名单，不能声称具备网络层强制隔离。不得配置普通 Host Agent、生产工作区、MCP、设备或外部写入接口。

### 发现的实际授权阻塞

源码核对确认，普通 Durable 产品会话尚无按本任务固定为只读 fixture 工具的现成授权模式：

- `src/personal-agent/product-runtime.ts` 注册 `read_workspace_file`、`create_approved_artifact`、`read_personal_memory`、设备命令及设备文件读取工具；`selectBaseTools()` 在没有 Member/Handoff 能力 grant 时拿到 `undefined`，于是不会过滤，所有基础工具定义都会交给 Durable Harness。外部 MCP 需另有 consent，但 artifact 工具仍可创建审批请求；不得用 Prompt 要求模型不调用来代替工具授权。
- 同文件普通模型请求路径调用 `chargeGoalGeneration` / `chargeBotHandoffGeneration`，没有普通 Durable Session 的通用累计请求/Token 预算门。现有 30 分钟执行时限不能代替 12 请求/20,000 输入/4,000 输出的调用预算。
- `MINICLAW_DURABLE_RUNTIME=true` 与 `MINICLAW_DURABLE_MAIN=true` 能将该专用进程的新 Host 主会话导向 Durable，但不会收窄工具集合或建立模型调用预算。因此现状不满足“仅使用无害 fixture”的冻结授权条件。

这是一个真实产品授权与预算边界缺口，不是 Provider 网络依赖问题。本轮按要求停止在 N0，不启动 UI/服务、不要求用户输入密钥、不发出模型请求，也不改 Durable Runtime、通用工具授权或网络配置。

### 最小解阻方案与当前节点

需要先由主控批准为**仅专用验证实例可启用**的最小扩展：由宿主可信配置限定单个 Durable Session 只注册并执行 `read_workspace_file`，拒绝 artifact、memory、device、MCP 等其它工具；在现有 `meteredModelApi` 请求入口对该 Session 强制累计请求/Token 上限并禁用重试。复用原 Pi Durable Harness、模型 Provider 与 checkpoint，不增加第二个 Relay、不重写 Runtime；建议修改范围涉及共享 `src/personal-agent/product-runtime.ts` 及模型请求预算适配，超出当前 PR #98 文档范围，尚未实施。

待安全边界获批并实现/验证后，才启动专属 loopback 实例 `127.0.0.1:39477`、安全 UI Provider 配置和 fixture workspace；用户须在该实例 UI 独立输入 DeepSeek 凭据。之后再执行真实 Run、在 checkpoint 已提交且无副作用在途时中断，并以同一 Run ID 原生恢复。不得从 #8 实例复制凭据。

当前节点结论：N0 预检完成；N1 BLOCKED；N2–N5 NOT_RUN。Issue #16 继续 OPEN/BLOCKED，PR #98 仅追加本轮阻塞证据，未标记完成，不解锁 #18。

## 2026-11-29 主控 R3：专属只读 Durable 验证模式与合成验收

### N0 冻结范围

- 基线：`49609d6f9c3a18b1c5ed023faccb76f6a2b9d987`，与最新 `origin/develop/retailops` 一致；执行分支 `feat/retail-00b-02v`，PR #98。
- 本轮代码范围仅为 `src/personal-agent/product-model.ts`、`src/personal-agent/product-runtime.ts`、新增 `durable-validation-policy.ts`、`durable-validation-budget.ts` 及三份对应测试。未改数据库迁移、依赖、锁文件、Pi Durable Harness 或 DAG。
- 权限由专属宿主配置 `MINICLAW_DURABLE_VALIDATION_MODE=readonly_fixture` 启用，并要求原生 Node Durable 开关及 Linux 隔离数据目录。fixture 根必须是进程拥有、权限为 0700 的实际目录；模式在启动时检查。
- 验证 Provider 固定为 DeepSeek Anthropic Messages endpoint 和 `deepseek-flash`；合成 Provider 仅允许测试环境 loopback。真实网络尚未启用。本模式仅允许工具 `read_workspace_file`，执行层限定为两份 fixture；拒绝 Goal/Group/Handoff、MCP、artifact、memory、device、Shell 及其他工具。普通模式维持原选择和授权逻辑。

### 合成产品入口证据

`tests/durable-validation-runtime.test.ts` 启动独立产品服务、独立临时 DATA_DIR/SQLite、loopback 合成 OpenAI-compatible SSE Provider、Durable Session 与原 Pi Durable Harness。不是 Mock 函数直调、真实模型调用或真实业务副作用。

- 模型可见工具集合与执行工具均限为 `read_workspace_file`；模型经正式产品消息 API 自主连续提出读取 fixture A、fixture B、越权路径 `../outside.txt`，并收到路径拒绝结果后完成后续模型响应。
- fixture A/B 运行前后内容摘要相同。测试实测 4 个合成 Provider 请求，模型标识为 `fixture-model`；Provider 返回每次 prompt 240 / completion 20 Token。产品账本保留请求、会话、模型、usage 与确认状态，目录/文件为 0700/0600。未记录提示词、fixture 内容或凭据。
- 预算账本按专属实例全局保存，跨 Session、以锁及原子落盘。限制为最多 4 请求、估算累计输入 4096、累计输出 1024、单次预留输出最多 256 Token、零自动重试。请求/Token 预算和未确认 usage 的状态在服务重启后保留；结果不确定时 fail-closed。合成测试完成 4 请求后终止进程并重启同一数据目录，账本仍为 4，后续请求被拒，合成 Provider 请求数没有增加。
- Token 输入使用本地上下文估算，输出/用量来自测试 Provider 回执；这是验证实例的本地保护，不是 Provider 强制限额，不提供硬美元上限。此模拟结果不代表 DeepSeek 实际价格、真实计费或 Durable checkpoint 恢复。

### 回归及真实运行状态

- `npm run typecheck`：退出码 0。
- `npm run build`：退出码 0；`npm run build:all`：退出码 0（backend、Web、Agent Runner）。
- 定向政策/预算测试：10/10 通过；合成产品入口 + 预算重启测试：1/1 通过；既有 `product-runtime-http` fixture 回归：1/1 通过。
- `npm run docs:check`：退出码 0，294 篇 Markdown；`git diff --check`：退出码 0。未修改 package manifest/lockfile。
- 全量 `npm test -- --run`：退出码 1，545/566 测试文件通过、8 个失败文件、13 个跳过；3864 项通过、4 项失败、44 项跳过。失败文件为五个 Hono 导入套件、browser-target-policy、brand-assets、pocket-features。
- 为区分基线与回归，使用独立 worktree 在本轮集成基线 `49609d6` 原样运行上述八个失败文件：退出码 1，8 个失败文件、5 项通过、4 项失败、9 项跳过，失败签名与 PR 工作树逐项一致。证据日志保存在 `/tmp/retail-00b-02v-baseline-failure-repro.log`。保留失败记录，没有更改/过滤断言。
- 完整全量日志：`/tmp/retail-00b-02v-full-test.log`。

### 仍未完成

未发出真实 DeepSeek 请求，没有读取或复制凭据，也未启动真实 Durable Run。真实模型工具循环、原生 Checkpoint、在 checkpoint 安全点中断进程、同一原生 Run 的 `Harness.resume`、真实 usage/费用、取消和失败状态均保持 BLOCKED / NOT RUN。合成服务重启只证明本地预算账本防重置；不等于 Durable Run 恢复。

#100 首次真实模型运行缺失 usage/费用记录，历史实际花费仍为 UNKNOWN；本 #16 合成运行不抵扣、不重置或覆盖该未知费用。为任何新真实模型验证使用单独的新预算授权。

## 最新判定

- N0 范围冻结：PASS。
- 受限模式实现与定向合成权限/预算回归：PASS。
- 全量回归：PARTIAL（已知失败在固定集成基线逐项复现）。
- 真实 Provider、真实 Durable Run/Checkpoint/同 Run 恢复：BLOCKED / NOT RUN。
- Issue #16 与 PR #98 保持 OPEN/BLOCKED；不得标记 DONE 或解锁 #18。

## 2026-11-29 R4：授权预算调整与专属宿主实例准备

- 按本轮明确授权，将专属 readonly_fixture Durable 验证实例的本地累计上限从历史的 4 请求 / 4,096 输入 Token / 1,024 输出 Token 调整为 12 请求 / 20,000 输入 Token / 4,000 输出 Token；单请求输出预留仍为 256 Token，零自动重试。此为本地预算账本的 fail-closed 保护，不是 DeepSeek 强制配额或美元账单上限。跨 Session、锁、原子落盘和进程重启持久性机制保留；没有删除或重置旧账本。历史 4/4,096/1,024 回归记录保留为旧配置证据。
- 修改文件仅限 durable-validation-policy.ts、durable-validation-budget.test.ts、durable-validation-runtime.test.ts。测试同步覆盖新实例的 12 次上限，跨 Session 累计、超出 20,000 输入 Token 拒绝、服务重启后原账本仍计数且第 13 次调用被阻止；未修改 Durable 恢复框架。
- 回归结果：npm run typecheck 退出码 0；npm run build 退出码 0；npm test -- --run tests/durable-validation-policy.test.ts tests/durable-validation-budget.test.ts tests/durable-validation-runtime.test.ts tests/product-runtime-http.test.ts 退出码 0，4 个测试文件、12/12 通过。最后一项是合成 HTTP Provider 下的产品入口回归，不是真实 DeepSeek 用量或本轮同 Task 原生 Checkpoint 恢复。
- 已在独立 worktree 的 data/ 下准备无害 fixture：fixture 目录 0700，fixture-a.txt 与 fixture-b.txt 0600；运行前 SHA-256 分别为 1b755966262bd32b98be8668b84ba2e6aeede9a18a2d3614f94ac04b86411ea6、b37948eb96da6e1cf9beb5fb2e64d78593981e1e35464de0ad784337d95278a7。独立服务以专属 Durable 开关及 readonly_fixture 配置启动于 127.0.0.1:39477，/api/health 返回 HTTP 200，仅 loopback 监听。该实例有独立 HOME、工作树、SQLite 与运行数据；未复制 #8 的 Provider 配置或密钥。
- 本轮已把服务引导到初始管理员设置页。由于这是全新隔离数据库，页面尚待用户创建管理员并在该实例 Provider UI 中录入 DeepSeek 凭据。凭据不得发送给本会话、命令行或 GitHub。直到 UI 配置完成，未发出任何真实模型请求，也未创建本轮真实 Durable Run。
- 因而 N0 配置/预算和 synthetic 回归 PASS；真实 Provider、Run ID、native checkpoint commit、安全中断、同一 Run/Harness.resume、重复副作用、取消/失败/uncertain 状态仍 NOT RUN。原生 Durable recovery 不由上一轮任何普通 Pi Session 或合成产品服务重启结果代替。
- PR #98 保持 OPEN，Issue #16 保持 OPEN/BLOCKED。历史 4 请求账本证据继续保留；#8 的历史未知费用仍单独为 UNKNOWN，不能用本轮新的 #16 预算抵扣。

## 2026-11-29 R4：授权预算更新与全量回归结果

- 按用户授权，将专属 readonly_fixture Durable 模式的实例累计上限更新为 12 次 Provider 请求、估算输入 20,000 Token、输出 4,000 Token、零自动重试。修改了预算策略及对应预算/运行测试；原先 4/4,096/1,024 的历史证据保留，未删账本、重置记录或创建本轮模型调用。
- 定向测试：npm test -- --run tests/durable-validation-policy.test.ts tests/durable-validation-budget.test.ts tests/durable-validation-runtime.test.ts tests/product-runtime-http.test.ts，4 个文件、12/12 通过，退出码 0。覆盖累计跨 Session 上限、超限拒绝及进程重启后账本不重置；Provider 为合成 HTTP fixture，不是 DeepSeek。
- npm run typecheck：退出码 0；npm run build：退出码 0；npm run docs:check：退出码 0（294 篇 Markdown）；Prettier 和 git diff --check：退出码 0。
- 全量命令 npm test -- --run：退出码 1。566 个测试文件：545 通过、8 失败、13 跳过；3,912 项：3,864 通过、4 失败、44 跳过。失败文件为五个 Hono 导入套件（cloud-goal-admission、device-nodes、routes-personal-goals、github-goals、routes-team-overview）、browser-target-policy 跨进程锁时序、pocket-features 通知文案，以及 brand-assets PNG/ICNS 摘要。与既有固定集成基线对照中记录的 8 个失败文件及失败签名一致；未改动断言或跳过测试。完整输出留存于 /tmp/retail-00b-02v-r4-full-test.log。
- 合成产品入口曾验证只读 Durable 模式的工具/预算边界与账本重启持久性，但不能证明真实模型调用、原生 Checkpoint 或同一 Run 恢复。专属实例当前仅监听 127.0.0.1:39477，管理员初始化及 Provider 配置仍待用户通过该实例安全 UI 完成；本轮没有创建真实 Durable Run、没有发出真实 Provider 请求，也没有中断服务或访问原 Home 数据。
- 因真实 DeepSeek Run、原生 checkpoint commit、专属进程安全中断、同一 Task/Run 原生恢复、重复副作用及取消/失败/uncertain 状态均未验证，#16 保持 OPEN/BLOCKED，PR #98 保持 OPEN（非 Draft）；不解锁 #18。

## 2026-11-29 R5：DeepSeek Durable 实跑与 checkpoint 恢复结果

### 隔离环境与 Provider

- 仅在本 worktree 的 loopback 产品实例运行：127.0.0.1:39477，重启后 /api/health 返回 healthy；服务进程的 HOME、XDG、Claude 配置路径均在 data/retailops/00b-02v/home，未读取原 Home。Node v24.22.3；模式为 MINICLAW_DURABLE_RUNTIME=true 与 MINICLAW_DURABLE_VALIDATION_MODE=readonly_fixture。
- 通过隔离实例安全 UI 配置的 Provider 为 DeepSeek Anthropic endpoint（https://api.deepseek.com/anthropic），Model ID deepseek-flash。未读取或记录 API Key。模型价格/协议参考 [DeepSeek 官方模型与价格页](https://api-docs.deepseek.com/quick_start/pricing/)，该页将 deepseek-flash 映射至 V4.1-Flash-1017，并列出 Anthropic endpoint 与工具调用支持。
- Product Runtime 元数据核实 Session 38eaa686-33d8-40d4-a709-8a9b499716fb 的 runtime_kind=pi-durable、workspace web:main、conversation 1。原生 Pi Durable SQLite 文件权限为 0600，路径 data/db/durable-sessions/38eaa686-33d8-40d4-a709-8a9b499716fb.sqlite。该数据库与专属预算账本均为本机隔离运行数据，未提交。

### 已完成的真实模型 Run

- 产品 UI 经同一 Durable Session 提交专用 fixture 读取任务。Native SQLite 记录链：Submission 9 → generation Task 10 → generation 产生的三个 read_workspace_file toolCall → tool Tasks 13/14/15 与对应 tool-result Entries 16/17/18 → generation Task 19 → Submission 9 状态 done。模型可见并实际调用的工具均为 read_workspace_file；这不是强制注入的工具调用序列。
- 模型实际读取 fixture-a.txt、fixture-b.txt，并请求一次 missing-fixture.txt；工具返回真实 ENOENT 错误，后续模型响应继续完成。无 Write/Edit/Shell 调用。Fixture 前后 SHA-256 未变：A 1b755966262bd32b98be8668b84ba2e6aeede9a18a2d3614f94ac04b86411ea6，B b37948eb96da6e1cf9beb5fb2e64d78593981e1e35464de0ad784337d95278a7。
- 首轮真实模型调用产生 2 个已确认 Provider 请求。随后第二个任务的首个 read_workspace_file 也完成并写入 Native Entry 27（tool Task 26）。因此真实模型自主工具调用和错误回流已通过；正式产品入口、Session 绑定、Native SQLite 持久化及只读 fixture 执行已获得真实运行证据。

### 持久化预算与费用

- 实例级账本路径为 data/db/retailops/00b-02v/model-budgets/instance.json，权限 0600；跨 Session、实例级累计。共创建 4 个预算调用项：3 个 confirmed，1 个 uncertain。已确认 usage 合计：未缓存输入 848、输出 437、缓存读 1,280、缓存写 0 Token；另一次保留输入估算 3,361、输出预留 256 Token，但没有有效 usage，不能伪造实际消耗。
- 按官方价格页在 2026-11-29（周日，页面列明周末为 off-peak）计算，3 个已确认调用的列表价估算为约 $0.00039324：848 × $0.15/1M 未缓存输入 + 1,280 × $0.003/1M 缓存命中 + 437 × $0.60/1M 输出。不是 Provider 发票或强制费用上限。第 4 个 uncertain 调用的实际用量与费用保持 UNKNOWN；历史 #8 未知费用仍单独保持 UNKNOWN。虽然授权额度为最多 12 次请求、估算输入 20,000、输出 4,000 Token，本地账本遇到 uncertain 后 fail-closed，未清账或重置。
- 通用 usage_records 与 usage_events 在本次查询时均为 0；本次 Durable 验收用量来自专属 durable-validation-budget 账本。没有将空的通用表解释为零费用，也没有重复计量。

### Checkpoint、中断与恢复

- 真实任务 2 在 Entry 27 与 tool Task 26 已提交后，Native SQLite 中出现后续 generation Task 28（当时状态 running），Submission 23 为 placed。计划中的 watcher 观察到三个账本项已确认后发送了仅针对隔离 Node PID 155710 的 SIGTERM；随后实际账本出现第 4 项并转为 uncertain，无 usage。说明 watcher 的“读取账本→发信号”之间存在竞态，不能声称是在无模型请求在途时完成安全中断。
- 重新启动同一 worktree、端口、数据目录、Session 与 Native SQLite 后，服务健康检查恢复；原 Task 28 转为 terminal，Submission 23 为 unanswered，产品输入状态 failed。恢复后预算仍是 4 项（3 confirmed / 1 uncertain），没有新增调用项；tool-result 总数保持 4，Task 26 的已完成读取没有重复执行。此结果证明 Native 数据留存、恢复启动及未决预算 fail-closed，但不证明同一 Run 成功继续至 completed。
- 由于预算账本存在不可确认的第 4 请求，停止真实模型调用；不得重试、删除账本或将其计作未使用。独立服务在验证后恢复为 loopback 健康状态，未影响 39476 的 #8 实例或其他容器。

### 本节点结论与剩余验收

- 产品入口真实 DeepSeek 工具调用、双 fixture 读取、缺失文件错误回流、Session/Native Entry 留存与文件未变：PASS。
- 原生 checkpoint 已落盘：PASS；安全无请求在途的中断：FAIL（watcher 竞态）；同一 Run 原生恢复到成功终态：BLOCKED/FAIL；未重复执行已完成只读工具：PASS。
- 重复请求幂等、真实取消、独立模型失败终态及可判定的 provider usage 不确定场景：NOT RUN 或因本次中断出现的 uncertain 不能替代它们。预算不确定状态阻止后续真实请求；要继续需另行创建新隔离实例及新预算，并先修复/演练中断协调方式，不得重用或清除此账本。
- 真实 Durable 必需节点未全部通过，Issue #16、PR #98 保持 OPEN/BLOCKED，不标 DONE、不解锁 #18。R5 未修改业务源码、测试断言、依赖、锁文件、数据库结构或 Runtime。

## 2026-11-29 R6：确定性合成 Durable 中断与原生恢复

### 故障注入与中断点

- 为专属 readonly_fixture 产品运行增加仅测试环境可用的预约前屏障。必须同时满足 NODE_ENV=test、Durable Runtime、只读验证模式、专用 IPC 子进程和实例 STORE_DIR 内由当前用户拥有且权限为 0600 的配置文件；屏障不会更改预算、checkpoint 或产品结果。
- 新增 tests/durable-validation-process-recovery.test.ts，通过正式产品消息入口创建同一 Durable Session 与产品 request。Provider 是 loopback 的合成 SSE 服务，不是 DeepSeek。模型先自主读取 fixture A，产品 Entry 中已经持久化 SAFE_FIXTURE_A，Native SQLite 中已有同一 Submission、Task 和 running generation Task/checkpoint。
- 测试在下一次模型请求预算预约之前收到 IPC 屏障。此时实例预算账本仅有一笔 confirmed，无 reserved / dispatched / uncertain 项；合成上游活动请求数为 0。父测试进程只终止该专属产品子进程，不读取、修改或清除历史真实运行账本。
- 重启同一隔离产品实例，沿用同一个 SQLite、Conversation、Submission、产品 request ID 和 Task；由原产品恢复流程调用原生 Harness.resume。原生 Run 最终状态为 completed，模型收到此前工具结果并完成响应。工具结果只出现一次，Session/Submission/Task ID 均保持一致。

### 预算与运行证据

- 故障前实例账本为一笔 confirmed；恢复后原记录 ID 与状态未变，新增的合成模型请求经账本确认，最终为两笔 confirmed。请求预算未重置，未产生在途请求，不重复执行已提交的只读工具。
- 命令：npm test -- --run tests/durable-validation-process-recovery.test.ts tests/durable-validation-runtime.test.ts tests/durable-validation-budget.test.ts tests/pi-durable-process-recovery.test.ts；4 个文件、13/13 通过，退出码 0。
- npm run typecheck 退出码 0；npm run build 退出码 0；npm run docs:check 退出码 0（294 篇 Markdown）；git diff --check 退出码 0。此前 R6 首轮单测为 1/1 通过，当前组合回归包含该测试。
- 本轮没有使用真实 Provider、没有消耗新的真实调用预算，也没有改写或删除 R5 的 uncertain 记录。合成成功只证明故障注入点和原生恢复路径可重复，不证明真实 DeepSeek Run 恢复。

### R6 判定

- 确定性中断点、无在途预算调用、同一 Durable Run 原生恢复、已完成只读工具不重放、预算不重置：**合成验收 PASS**。
- 真实模型同一 Run 恢复、真实 usage/费用及取消/失败运行状态：仍 **NOT RUN / BLOCKED**。Issue #16、PR #98 保持 OPEN；历史 uncertain 账本保留，不据此关闭 Issue 或解锁 #18。

## 2026-11-29 R7 最终收口进展

### 已完成的确定性验收

- 接受 R6 的合成 Durable 原生恢复证据：同一 SQLite、Conversation、Submission、Task 与 request ID；checkpoint 后于下一次预算预约前同步暂停；账本无 reserved/dispatched/uncertain 且无合成上游请求在途；专属进程中断后由原生 Harness.resume 完成；已完成读取未重复，预算连续。该结论限于合成 Provider。
- 为真实专属验证进程增加开发模式同步屏障入口。启用仍要求可信环境变量 MINICLAW_DURABLE_RUNTIME=true、readonly_fixture、子进程 IPC，以及 storeDir 内当前用户拥有且权限不宽于 0600 的配置文件；生产 NODE_ENV 仍拒绝。没有使用 NODE_ENV=test 执行真实任务。
- 新增正向/负向边界测试：开发模式能够进入屏障；生产模式明确拒绝。一次在 development 下使用 loopback 合成 Provider 的产品集成尝试被开发环境 Provider URL 安全检查以 HTTP 409 拒绝，发生于模型请求之前；不视作真实模型运行，也没有 Provider 调用。
- Durable 专项命令 npm test -- --run tests/durable-validation-process-recovery.test.ts tests/durable-validation-runtime.test.ts tests/durable-validation-budget.test.ts tests/pi-durable-process-recovery.test.ts：4 个文件、14/14 通过，退出码 0。
- 产品控制专项命令 npm test -- --run tests/product-runtime-http.test.ts：1 个文件、1/1 通过，退出码 0。它由实际产品服务进程、Product API 和原生 Durable Harness 执行，Provider 为可控合成 HTTP 服务；覆盖重复 admission、取消后的 failed 状态、旧取消命令幂等/防重放及服务中断后原 Submission 恢复。该用例不是 readonly_fixture 专用真实 DeepSeek 测试，Provider 及模型响应使用测试服务。
- npm run typecheck、npm run build、npm run docs:check（294 篇）、npx prettier --check src/personal-agent/durable-validation-test-barrier.ts tests/durable-validation-process-recovery.test.ts、git diff --check 均退出码 0。

### 真实恢复仍未通过

- 原 R5 隔离实例账本完整保留：3 confirmed、1 uncertain；原 Task 28 终止失败、Submission 23 unanswered。未知用量与费用仍为 UNKNOWN。此账本 fail-closed，不能用于新的真实请求；没有删除、重置或绕过它。
- 本轮没有发出新的 DeepSeek 请求。R6 同步屏障与原生恢复当前通过的均为合成证据；真实模型的同一 Task/Run checkpoint 中断恢复至 completed、已完成工具不重复，以及真实用量连续性仍 BLOCKED / NOT RUN。
- 剩余真实验收需要独立空数据实例及独立授权预算账本；Provider 需由用户在该实例安全 UI 配置。真实调用仍限制为 DeepSeek https://api.deepseek.com/anthropic / deepseek-flash，最多 12 次上游请求、20,000 输入 Token 估算、4,000 输出 Token、零自动重试；该限额为本地保护而非供应商强制保证。旧 uncertain 记录不得计作未使用额度。
- Issue #16 保持 OPEN / BLOCKED；PR #98 仅更新阶段证据，不标 DONE，不解锁 #18。真实同一任务恢复、真实重复/取消/失败及不确定用量状态尚未通过。

### R7 独立真实恢复实例准备

- 在独立 detached worktree /home/szz_user/projects/OpenDot-RetailOps-00B-02V-R7-REAL 以代码提交 5b69e262c42219ca81e595ad12b444d7a2945379 创建全新运行目录。与旧 39477 实例的 SQLite、Session、HOME、XDG、fixture、日志及预算账本分离；旧目录未复制。
- 专用服务以 NODE_ENV=development、MINICLAW_DURABLE_RUNTIME=true、readonly_fixture、独立 IPC 子进程运行，只绑定 127.0.0.1:39479；/ 与 /api/health 均 HTTP 200。前端按 web lockfile 安装后 build 成功，所有自动生成的受跟踪图标文件已恢复为该提交版本；依赖及 lockfile 未修改。
- 初始 fixture 仅为两个非敏感文本文件，SHA-256：A 256945cafc8220044a458ff163e3454d4e15a215bc29fc97c7dd8c62cf81374a，B 680cfa2217e39039fa146ef8cd759b2575369d1cee955774435e674d27fbf81c。
- 新实例尚未创建管理员、配置 Provider 或 Session；没有真实模型请求。等待用户通过 http://127.0.0.1:39479/setup 初始化专属账号，并在该实例设置页配置轮换后的 DeepSeek key。不得将 Key 发到聊天或写入环境变量；设置完成前不会启动模型任务。

### R8 真实模型同一 Durable 任务恢复尝试（2026-11-29）

运行于 R7 专属 loopback 实例 127.0.0.1:39479，代码目录提交 5b69e262c42219ca81e595ad12b444d7a2945379；与当前 PR HEAD 的差异仅有本验收文档，不影响运行代码。固定 Provider/model 为 DeepSeek / deepseek-flash。使用原来的空 Durable 会话 4d4b4754-1c59-48cd-9e5b-aa93c35d76dc；本次任务仅读取 fixture-a.txt 与 fixture-b.txt。

- 首个真实模型响应成功并自主发起两次 read_workspace_file。Native SQLite 写入 Conversation 1、Submission 9（request ID 36c8a6c4-7be5-439f-bfec-e129e5e99926），Tool Entries 15/16 分别包含 fixture A/B 结果；其后 Native Task 17 为 running，记录含 checkpoint。实例预算新增 1 条 confirmed：deepseek-flash，估算输入 1,032、预留输出 256；Provider usage 为输入 331、缓存读 128、输出 98、缓存写 0、reasoning 20。SDK cost 字段返回 0，但该值不能证明实际免费；因模型定价/账单未核实，费用记为 UNKNOWN。
- 预约前屏障 IPC 明确回报同一 Session、confirmedRequests=1、callStates=[confirmed]。当时无 reserved/dispatched/uncertain 账本调用；随后只对专属子进程执行 SIGKILL。A/B fixture 前置 SHA-256 分别为 256945cafc8220044a458ff163e3454d4e15a215bc29fc97c7dd8c62cf81374a 与 680cfa2217e39039fa146ef8cd759b2575369d1cee955774435e674d27fbf81c。
- 移除一次性屏障配置后重启相同实例，保留同一个 SQLite、Session、Conversation、Submission 和 Task。启动日志确认恢复流程找到该会话的 1 条 pending input 并触发恢复。Tool Entries 15/16 未重复；fixture 的 SHA-256 前后不变。
- 恢复请求终止于 MODEL_ACCOUNTING_UNCERTAIN。实例预算现为 2 条：1 confirmed、1 uncertain；第二条 model deepseek-flash，估算输入 1,681、预留输出 256、实际 usage 缺失。具体上游状态/响应未被当前运行证据记录；不能确认第二次响应成功或实际费用。不得把它当成零费用，也不得重置账本或重试。
- Native Task 17 最终 terminal/error，Submission 9 unanswered；同一原生身份得到恢复尝试，但没有达到 completed。没有工具副作用；两项只读结果各保留一次。

| 验收点                                                      | 结果                                                      |
| ----------------------------------------------------------- | --------------------------------------------------------- |
| 真实模型自主读取两份专用 fixture                            | PASS（首个响应与工具回流已提交）                          |
| Native checkpoint 提交与预约前同步屏障                      | PASS                                                      |
| 无预算调用在途后中断专属进程                                | PASS                                                      |
| 复用原 SQLite/Conversation/Submission/Task 并触发原恢复流程 | PASS（恢复被执行，但未成功完成）                          |
| 恢复至 completed                                            | FAIL：MODEL_ACCOUNTING_UNCERTAIN                          |
| 已提交读取未重复、fixture SHA 不变                          | PASS                                                      |
| 预算账本连续且不重置                                        | PASS；1 confirmed + 1 uncertain，后续请求 fail-closed     |
| 本次真实费用                                                | UNKNOWN；首个 SDK cost=0 不作为零费用证据，第二条无 usage |

结论：R8 取得真实 checkpoint 与同一 Task 恢复尝试证据，但真实成功恢复验收仍 BLOCKED。旧 R5 uncertain 账本完整保留；R8 新实例的 uncertain 条目亦保留。没有执行额外真实模型请求，没有修改业务源码或 checkpoint 内容。Issue #16 继续 OPEN/BLOCKED，不解锁 #18。

## 2026-11-30 R9：计量不确定原因诊断增量

### 对历史 R8 结果的判断

- R8 的第二次真实请求已有证据表明 Provider usage 缺失，实例账本因此写入 uncertain 并阻止后续请求。该账本保留，不删除、不重置；未知用量与费用继续记为 UNKNOWN。
- 旧运行没有保留原始脱敏事件类别、完整 usage 字段状态或可关联的上游诊断；因此无法再判断 usage 缺失究竟来自 Provider 错误响应、SSE 中断、超时或计量/账本异常。不能将本轮合成诊断反推为旧请求根因。
- 普通调用与恢复调用使用相同的 meteredModelApi 及 Durable 验证预算入口。恢复上下文会包含先前消息和已完成工具结果，故本地输入 Token 估算可能不同；现存 R8 数值未显示其触发输入预算上限，不能证明上下文差异导致本次不确定。

### 脱敏诊断与 fail-closed 验证

- Pi 锁定 Anthropic Messages 解析器会在 SSE event:error 时抛出 Provider 事件数据，而不会把它交给常规 Provider 事件回调。计量层现在只旁路识别 event:error 行，继续原样传递响应流；不持久化事件正文、请求正文、API Key 或 Token。
- 专属实例预算预算账本只保存请求状态、有限诊断码、时间、Session ID 和 Model ID；现有 Host Observability generation span 也接收经过格式白名单过滤的诊断码，以便账本写入失败时留存有限分类。增加 Provider 错误、网络/超时、调用方取消、流中断、usage 缺失/非法、预算超限、账本锁/读取/写入/完整性失败等分类。无法完成持久化时仍 fail-closed。
- 合成 Anthropic SSE 使用锁定 SDK 的真实解析器和独立临时账本，覆盖 message_start 输入/缓存与 message_delta 输出计量、HTTP 503、HTTP 200 的 SSE event:error、截断流、缺失及非法 usage；不触达外部 Provider，不产生真实费用。
- 定向测试命令：npm test -- --run tests/metered-model-api-anthropic-diagnostics.test.ts tests/durable-validation-budget.test.ts tests/product-model-metering.test.ts tests/host-observability.test.ts，4 个文件、36/36 通过，退出码 0。
- npm run typecheck、npm run docs:check（295 篇 Markdown）、git diff --check 均退出码 0。

### R9 判定与剩余阻塞

- 合成异常分类和预算拒绝：PASS。
- 历史 R8 第二次请求根因细分：UNKNOWN / 无法恢复；现有 R8 账本未保存足以区分 Provider 错误与传输中断的证据。
- 新真实模型请求、真实 Node Durable 同一 Task 恢复：NOT RUN / BLOCKED。没有重试真实请求，也未创建新实例或清空账本。
- Issue #16 继续 OPEN / BLOCKED；本增量不标 DONE，也不解锁 #18。

## 2026-11-30 R9：计量不确定原因诊断增量

### 对历史 R8 结果的判断

- R8 的第二次真实请求已有证据表明 Provider usage 缺失，实例账本因此写入 uncertain 并阻止后续请求。该账本保留，不删除、不重置；未知用量与费用继续记为 UNKNOWN。
- 旧运行没有保留原始脱敏事件类别、完整 usage 字段状态或可关联的上游诊断；因此无法再判断 usage 缺失究竟来自 Provider 错误响应、SSE 中断、超时或计量/账本异常。不能将本轮合成诊断反推为旧请求根因。
- 普通调用与恢复调用使用相同的 meteredModelApi 及 Durable 验证预算入口。恢复上下文会包含先前消息和已完成工具结果，故本地输入 Token 估算可能不同；现存 R8 数值未显示其触发输入预算上限，不能证明上下文差异导致本次不确定。

### 脱敏诊断与 fail-closed 验证

- 锁定 Pi SDK 的 Anthropic Messages 解析器会在 SSE event:error 时抛出 Provider 事件数据，而不会把它交给常规 Provider 事件回调。计量层现在只旁路识别 event:error 行并继续原样传递响应流；不持久化事件正文、请求正文、API Key 或 Token。
- 专属实例预算预算账本只保存请求状态、有限诊断码、时间、Session ID 和 Model ID；现有 Host Observability generation span 也接收经过格式白名单过滤的诊断码，以便账本写入失败时留存有限分类。分类涵盖 Provider 错误、网络错误、超时、调用方取消、流中断、usage 缺失/非法、预算超限、账本锁/读取/写入/完整性失败；读写模拟故障确认诊断不泄露文件路径。异常仍保持 fail-closed。
- 合成 Anthropic SSE 使用锁定 SDK 的真实解析器和独立临时账本，覆盖 message_start 输入/缓存与 message_delta 输出计量、HTTP 503、HTTP 200 的 SSE event:error、截断流、缺失及非法 usage；不触达外部 Provider，不产生真实费用。预算测试覆盖输出预约超限、请求额度、锁冲突及账本完整性拒绝。
- 定向测试命令：npm test -- --run tests/metered-model-api-anthropic-diagnostics.test.ts tests/durable-validation-budget.test.ts tests/product-model-metering.test.ts tests/host-observability.test.ts，4 个文件、36/36 通过，退出码 0。
- npm run typecheck、npm run docs:check（295 篇 Markdown）、git diff --check 均退出码 0。

### R9 判定与剩余阻塞

- 合成异常分类和预算拒绝：PASS。
- 历史 R8 第二次请求根因细分：UNKNOWN / 无法恢复；现有 R8 账本未保存足以区分 Provider 错误与传输中断的证据。
- 新真实模型请求、真实 Node Durable 同一 Task 恢复：NOT RUN / BLOCKED。没有重试真实请求，也未创建新实例或清空账本。
- Issue #16 继续 OPEN / BLOCKED；本增量不标 DONE，也不解锁 #18。

## R10 计量兼容性审查（2026-11-30）

本轮未改动 metered-model-api、Durable 账本或 checkpoint。基于 PR #98 HEAD 52ceaeab0e97adba3890fdc26272b65027c43ce5，执行 3 个相关测试文件，14/14 通过；其中锁定 Pi Anthropic SSE 测试覆盖 message_start 的输入/缓存 Token、message_delta 的输出 Token、HTTP/SSE 错误、截断流、缺失/非法 usage。此前 R9 的 36/36 诊断与预算测试结果及历史 uncertain 账本保持不变。

额外以临时 loopback 合成 SSE 探针验证共享计量包装器在无 Durable 预算 admission 下的兼容性：完整 message_start/message_delta usage 返回 stop，Token 为 input=10、cacheRead=2、cacheWrite=1、output=4；当 message_delta 缺失 output_tokens 时，即使响应正文已有文本，包装器仍返回 error / MODEL_USAGE_MISSING。两次都未访问真实 Provider。由此确认 usage 完整的普通 Anthropic 调用可工作；缺失 usage 的拒绝策略目前作用于所有使用该共享 Anthropic 计量包装器的 Product Runtime，不只 readonly_fixture Durable 验证模式。该 fail-closed 行为不应被解读为 Durable 专属约束；普通 Provider 可能省略 usage 时，调用兼容性尚未验证且会被拒绝。

此次保留 fail-closed，不放宽 usage 校验、不删除 uncertain 记录，也不修改 Runtime。R8 历史 UNKNOWN usage/费用完整保留；没有创建实例或新增真实模型请求。要将 usage 缺失策略限制到 Durable 验证范围，须另行审查后实施有作用域的兼容性修订。真实 Durable 同一 Task 成功恢复仍 BLOCKED，Issue #16 保持 OPEN / BLOCKED，不解锁 #18。

## R10 与 RETAIL-04 临时组合兼容回归（2026-11-30）

在不改变正式分支的前提下，使用临时工作树将 #98 代码提交 b03d00bd94dc22e3011a9293ee4d57e0c9a1311e 与 #102 代码提交 aedf41f（其后仅有文档提交 dff978ba33c072c09e10fcb4a2c9fca1e5eff885）组合验证。两个分支都修改 src/personal-agent/product-runtime.ts，合并时存在冲突；仅在临时目录解决冲突，正式分支没有合并或改写。组合结果保留 Durable readonly_fixture 的 read allowlist、预算预约/恢复逻辑，以及 RetailOps 四工具精确 allowlist、实体/管理员授权与互斥模式。RetailOps 专属模式不会注入历史 Mem0 上下文。

- npm run typecheck：退出码 0。
- 9 个定向测试文件：35/35 通过，退出码 0。包括 RetailOps 产品授权与产品入口、Durable 预算/策略/运行时/进程恢复、Anthropic usage 诊断、Product model 计量和 Product Runtime HTTP 恢复。Provider 均为合成实现，没有真实模型请求。
- 该临时合并需要显式处理共享 Runtime 冲突；测试只证明这份临时组合可编译且所列定向用例通过，不会替代正式合并后的回归。建议先合入 #102，再由 #98 同步最新 develop/retailops 并重跑组合回归。
- R8 uncertain 账本、UNKNOWN usage/费用不变；真实 Durable 同一 Task/Submission 成功恢复仍未通过。Issue #16 继续 OPEN/BLOCKED，#18 不解锁。


## R11 普通计量兼容性修订（2026-11-30）

本轮只修改独立计量模块与合成 SSE 定向测试，未触及 product-runtime.ts，不与 #102 的共享文件工作冲突。起始 PR #98 HEAD 为 f30e024d3da7b3d2a3d2206643cd3ba78f875d55；未读取或清除此前的真实 UNKNOWN / uncertain 账本，也没有新建实例或发起真实模型请求。

### 用量严格校验作用域

meteredModelApi 以模型请求 charge 阶段是否返回原生 admission permit，区分显式严格预算与普通调用：

- #16 的 Durable Validation ledger 会预约并返回 admission，SSE 缺失或非法 usage 仍 fail-closed，记录 uncertain 与诊断，不用 SDK 默认零值抵作真实用量。
- 普通无专属 usage admission 的 Anthropic 调用不因缺失/非法 usage 被新的规则整体拒绝；结果继续正常完成，但观测结果注明 usageEvidence=missing/invalid、相应诊断码，并省略未知 usage 字段，不能读成零 Token。
- 完整 usage 的普通调用保留输入、输出及 cache read/write 统计；Goal/Handoff 原有请求/执行计数门及 Member 原生 admission 代码没有修改。

Durable Validation ledger 对 usageEvidence=invalid 不再同时归类为 usage_missing；仍单独写入 usage_invalid 并 fail-closed。不会放宽预算、重置历史账本或降低 Goal/Handoff 限制。

### 合成协议测试与结果

新增普通无预算分支的完整、缺失及非法 usage SSE 用例；原有严格预算分支仍验证完整计量、缺失/非法 usage 的 uncertain、错误和账本门禁。使用锁定 Pi Anthropic SSE 解析器及本地合成响应，没有访问真实 Provider。

- npm test -- --run tests/metered-model-api-anthropic-diagnostics.test.ts：1 文件 / 8 项通过，退出码 0。
- 普通完整用量：input 10、output 4、cacheRead 2、cacheWrite 1，返回成功。
- 普通缺失 usage：返回成功并标记 missing；没有 usage 数字。
- 普通非法 usage：返回成功并标记 invalid；没有 usage 数字。
- 严格预算缺失/非法 usage：保留 fail-closed 和 uncertain 行为。
- R8 的历史 uncertain / UNKNOWN usage 与费用不变；本轮没有真实模型恢复结果。Issue #16 保持 OPEN / BLOCKED，不解锁 #18。

待 #102 阶段合并后，本 PR 仍需按主控要求同步最新 develop、处理共享 Product Runtime 冲突并运行正式组合回归。


## R11 定向组合回归补记

- npm run typecheck：退出码 0。
- npm test -- --run tests/metered-model-api-anthropic-diagnostics.test.ts tests/durable-validation-budget.test.ts tests/product-model-metering.test.ts tests/host-observability.test.ts：4 文件 / 39 项通过，退出码 0。
- npm run docs:check：295 篇 Markdown 通过；git diff --check：退出码 0。
- 测试 Provider 均为本地合成 SSE；没有产生新的真实模型请求、费用、实例或预算账本。历史 R8 uncertain 与 UNKNOWN 费用未更动。


## R12：与 RETAIL-04 阶段基线组合及全量回归（2026-11-30）

### 集成及预算边界

- #102 的 HEAD 1708df8179cdfd73eb6c3084e7067053dc39608c 已合并；实际集成基线为 8ab2ef6bd6aeff1d6b411a980fba78617960ddfa。本分支从该基线同步后，处理了 product-runtime.ts 与 product-model.ts 的共享文件冲突，保留双方能力；未修改 PR #102 已合并内容。
- MINICLAW_DURABLE_VALIDATION_MODE=readonly_fixture 与 MINICLAW_RETAILOPS_VALIDATION_MODE=true 互斥；模式选择、模型配置与 Runtime 打开阶段均拒绝同时启用。Node Durable 仍只提供其只读 fixture 工具；RetailOps 模式只提供四个 RetailOps 读取工具，禁用 MCP 和 Mem0 recall/capture/recovery。Provider ID、API、Base URL、Model ID 与专属 scope/store allowlist 均受宿主配置固定，并进入 Session 配置身份校验。
- RetailOps 模式复用 durable-validation-budget.ts 的既有预约、派发、结算和 fail-closed 逻辑，新增固定白名单命名空间 retail-04。Node Durable 原 00b-02v 文件位置及历史 uncertain 记录保持不变；两个 namespace 使用相同账本格式与限额，但各自累计、互不读取。RetailOps 账本路径为实例 DATA_DIR/db/retailops/retail-04/model-budgets/instance.json。
- 两种专属模式都采用现有本地预算限制：累计最多 12 个请求、20,000 输入 Token 估算、4,000 输出 Token，单次输出预约不超过 256 Token；该机制是本地保护，不是 Provider 强制配额或费用保证。没有删除、重置或改写 #16 uncertain 账本。
- productModelConfiguration 将 RetailOps 验证模式的模型单次输出上限固定到既有 256 Token 预约上限。固定合成 Provider 的产品入口用例完成 8 次请求，零售专属账本记录 8 条且均为 confirmed、Model ID 一致。此为合成 Provider，不是 DeepSeek 真实模型验收。
- 普通无严格预算的 Anthropic 调用在 usage 缺失或非法时仍可完成；计量观察结果分别标记 missing / invalid 并省略 usage 数字，不把未知用量解释成 0。带严格预算的专属调用继续 fail-closed。

### 验证结果

- npm run build:all：退出码 0；Web 构建有大于 500 KB chunk 提示，不影响构建成功。
- npm run typecheck：退出码 0。
- npm run docs:check：297 篇 Markdown 通过，退出码 0；git diff --check origin/develop/retailops...HEAD：退出码 0。
- npm test -- --run tests/metered-model-api-anthropic-diagnostics.test.ts tests/durable-validation-budget.test.ts tests/product-model-metering.test.ts tests/host-observability.test.ts tests/retailops-tool-authorization.test.ts tests/retailops-product-tools.test.ts：6 文件、43/43 通过，退出码 0；包含产品入口 8 次合成 Provider 请求及零售预算账本断言。
- npm --prefix apps/retailops test：20 文件、202/202 通过，退出码 0。
- npm test -- --run：退出码 1；575 文件中 554 通过、8 失败、13 skipped；3984 项中 3936 通过、4 失败、44 skipped。失败文件：
  - Hono 导入/路由初始化：cloud-goal-admission.test.ts、routes-personal-goals.test.ts、device-nodes.test.ts、github-goals.test.ts、routes-team-overview.test.ts；均为 src/web.ts 挂载路由时 Cannot read properties of undefined (reading 'routes')，测试未收集。
  - brand-assets.test.ts：PNG 与 ICNS 像素摘要不匹配，预期前缀 ec44b2da…，实际 45974f2f…。
  - browser-target-policy.test.ts：跨进程锁用例在 150 ms 观察期内意外调用 backend observe，存在时序失败。
  - pocket-features.test.ts：通知文案实际为“有新的会话结果，打开查看。”，断言预期“有新的会话结果，打开 Miniclaw 查看。”。
- 为逐项确认失败是否由组合分支引入，使用 detached worktree /home/szz_user/projects/OpenDot-RetailOps-R12-baseline，基线为已合并 #102 的 8ab2ef6bd6aeff1d6b411a980fba78617960ddfa，执行相同 8 文件命令，退出码 1：8 文件失败（5 个 Hono 导入套件及上述 3 个文件），4 项失败、5 项通过。Hono 错误、PNG/ICNS 摘要、browser observe 断言均与组合分支相同。
- 进一步在基线与组合分支分别运行 node --experimental-vm-modules --test tests/pocket-features.node.mjs，两边均退出码 1、40 通过 / 1 失败；失败断言的实际/预期通知文案完全一致。故当前 8 个失败文件均已在合并后的 #102 基线复现，未见由本次 #98 组合修订新增的失败签名；全量测试仍记录为失败，不宣称通过。
- 基线 worktree 的 npm ci 退出码 0。全量组合测试日志：/tmp/opendot-r12-pr98-full-current-20261130-131013.log；基线 8 文件复测日志：/tmp/opendot-r12-pr98-baseline-failures-8ab2ef6.log。

### 当前结论与未验证项

- 代码组合、专属预算隔离、固定 Provider 身份、模式互斥、Mem0 隔离、普通 usage 兼容及 RetailOps 产品入口合成调用：工程回归 PASS。
- 全量根测试：退出码 1；8 个失败文件已在集成基线复现，历史失败保留。
- 没有发起新的真实模型请求。#25 的真实零售多工具调用和 #16 的真实 Durable 同一 Task 恢复均未验证；#16 历史 uncertain / UNKNOWN 费用继续保留。
- #16 继续 OPEN / BLOCKED；#25 继续 OPEN / IN_PROGRESS。没有关闭 Issue、解锁 #18/#27 或更改 DAG。


## R12：真实 Node Durable 同一任务恢复验收（2026-11-30）

本补记更新前文“真实恢复仍 BLOCKED / NOT RUN”的状态，但保留历史记载、R5/R8 uncertain 账本、UNKNOWN 费用及既往取消失败。本轮未读取、删除或重置旧实例 39479 数据，也未发起额外正常模型任务。

### 隔离实例与原生恢复

- 独立实例仅监听 `127.0.0.1:39480`，使用新的 SQLite、数据目录和只读 fixture；未访问原 Home。通过专用产品 UI 配置 DeepSeek Anthropic Messages：`https://api.deepseek.com/anthropic`，模型 `deepseek-flash`。凭据未进入报告或命令行。
- Product Runtime Session `0e0bed6e-47c4-4b48-a286-f77978a6381d`；Runtime `pi-durable`；Conversation `1`、Submission `9`、Task `15`；产品输入 ID `b2d94b0f-ff63-41c0-80a6-b884f94751d8`。
- 用户只提交一次读取 `fixture-a.txt` 的提示。真实模型自主发起 `read_workspace_file`，不是程序注入工具调用。
- 专属开发同步屏障在第一条真实请求结算后、下一次预算预约前暂停；确认无 reserved/dispatched 请求或其他在途调用。中断前事件为：用户 entry 8 → assistant tool call entry 12（Task 10）→ 工具 Task 13 terminal → tool result entry 14 → generation Task 15 running。Task 15 原生 checkpoint 已提交，cutoff 为 entry 14；结果含专用 fixture 标记 `SAFE_FIXTURE_A`。SQLite integrity check 为 `ok`。
- 终止专属进程后移除屏障并重启同一实例，复用原 SQLite、Conversation、Submission、Task。原生 Durable 恢复继续唯一活跃任务；未创建新 Task 或重发输入。Task 15 于 `2026-11-30T06:56:20.713Z` 到达 completed，assistant entry 16 返回读取结果。恢复前后只有一个工具 Task 13 和一条 tool result entry 14，读取没有重复执行；预算账本连续。
- fixture A/B 前后 SHA-256 一致：A `3c1d88aea2ad40c4cbda27fb45193d41903be4e7af0eac9b99a90e47aeb47d6d`；B `cfb933347839c92a09be83d0bceb10e4c3dbf10187e618455afc84a594a6e126`。同步屏障已移除。

### 真实 usage 与预算

独立本地预算上限仍为 12 次请求、20,000 输入 Token 估算、4,000 输出 Token、每次最多 256 输出 Token、零自动重试；本次只发出两次请求。预算是本地保护，不是 Provider 强制费用上限。

| 阶段 | 输入估算 | Provider input | cache read | output | 总 Token |
|---|---:|---:|---:|---:|---:|
| 首次真实调用 | 950 | 299 | 128 | 52 | 479 |
| 原生恢复后继续 | 1,425 | 242 | 256 | 26 | 524 |
| 合计 | 2,375 | 541 | 384 | 78 | 1,003 |

两次 usage 完整，无自动重试，恢复诊断为空。账本 `cost.total=0` 不代表免费；实际账单仍为 **UNKNOWN**。按当日公开价格估算约 **US$0.00026**，非账单凭证。Key、请求正文均未持久化到本报告。

### 测试与结论

- `npm test -- --run tests/durable-validation-budget.test.ts tests/durable-validation-policy.test.ts tests/durable-validation-runtime.test.ts tests/durable-validation-process-recovery.test.ts`：4 文件 / 19 项通过，退出码 0。
- `npm run demo:durable-runtime`：5 文件 / 26 项通过，退出码 0；Harness 恢复、幂等、失败及取消是合成控制测试，不冒充真实模型证据。
- 根仓库全量测试此前退出码 1 的 8 个已知基线失败仍保留，未改断言，不宣称全量通过。
- **真实 DeepSeek Node Durable 同一原生 Task 经 checkpoint 中断后恢复至 completed：PASS。** 历史 uncertain、UNKNOWN 费用及真实取消失败记录保留。重复请求、取消、失败等其他控制场景仍以合成测试为证。
- npm run docs:check：297 篇 Markdown 通过，退出码 0；git diff --check：退出码 0。PR #98 / Issue #16 提交本补记后进入 **REVIEW**；此补记不关闭 Issue、不解锁 #18。#25 仍遵循原 DAG，PR #98 未合并前不改变其依赖门槛。
