# RETAIL-04 零售只读工具接入验收回执

**结论：PARTIAL；包级能力及合成 Product Runtime 集成通过，真实模型自主调用未验证。**  
**Issue #25：继续 IN_PROGRESS；PR #102 保持待审查。**

## 基线与范围

- 集成基线：e31ace16f0aa521e3230c504a04f52d3fb9860d4。
- 本轮起始 PR #102 HEAD：2956b0eceb9ab315d8f305ac23935c3d55bd0f03。
- Worktree/分支：/home/szz_user/projects/OpenDot-RetailOps-04 / feat/retail-04。
- RetailOps 工具限定为商品、批次、需求估算和临期候选测算只读能力；没有任意 SQL、Shell、MCP 写入、采购或价格执行工具。未增加数据库迁移或依赖版本。
- Product Runtime 注册要求当前用户为 active admin，并显式配置 MINICLAW_RETAILOPS_READ_STORE_IDS；缺失或非法配置不启用。现有 SQLite Repository 与 migration API 仅用于隔离的 DATA_DIR/retailops/retailops.sqlite。
- 临期测算只接受可信服务端 resolver 提供的完整快照。快照批次及政策内容、政策版本、Evidence 及 asOf 必须与当前已授权实体一致；输入来源均为模拟数据时结果显式标记 SIMULATED。当前 Product Runtime 未配置真实价格/成本 resolver，故测算工具在实际产品集成中保持 DATA_SOURCE_UNAVAILABLE。

## 实际运行验证

测试 tests/retailops-product-tools.test.ts 启动独立临时服务、独立 DATA_DIR 与 SQLite、loopback 合成 Provider，并通过产品初始化/设置/消息 API 创建原生 pi-durable 会话。合成 Provider 返回工具调用，Product Runtime 实际注册并执行 retailops_get_product，随后模型适配路径收到工具结果并完成响应。原生 Durable SQLite entries 中可检索到工具名、专用商品 ID 与 SIMULATED 结果，验证 Trace/事件留存。

此测试证明产品 API、Runtime 工具注册、服务端授权及原生 Durable 工具执行/Trace 路径可运行；Provider 是测试服务、工具调用序列由测试 Provider 提供，不证明真实模型自主选择工具。测试数据为非敏感合成 fixture，不访问真实商店、原 Home 或外部业务服务。

## 工具与负向测试

- npm --prefix apps/retailops test：20 个文件、202 项通过，退出码 0。包括四工具 schema/授权、非法参数、缺失数据、来源时效、历史数据范围、取消/超时、模拟临期测算正向场景，以及同 ID 批次内容不一致、同政策版本但 Evidence 不一致时的拒绝。
- 合成正向临期场景只使用可信 SIMULATED 商品价格、成本、库存、需求及政策快照；没有将其描述为真实经营数据，也没有保存业务写入。
- npm test -- --run tests/retailops-product-tools.test.ts：1 个文件、1/1 通过，退出码 0；检查可见工具集合不含 Shell、SQL、MCP、采购和写工具。
- npm test -- --run tests/retailops-product-tools.test.ts tests/product-runtime-http.test.ts：2 个文件、2/2 通过，退出码 0。既有 product-runtime-http 用例验证合成 HTTP Provider 下的产品服务 Durable Submission 恢复回归；不代表真实模型恢复。
- npm run typecheck：退出码 0。
- npm run build：退出码 0。
- npm run prestart：退出码 0；验证 npm start 所依赖的 RetailOps dist 前置构建可用。
- npm run docs:check：退出码 0（295 篇 Markdown）。
- git diff --check：退出码 0。
- 根 package.json 增加 RetailOps build/typecheck/test/dev/start 的前置构建生命周期，使全新工作区通过 npm start 时也先生成既有 Runtime 所需 dist；未改 lockfile 或依赖。

## 未完成及限制

- 未进行真实 Provider / 真实模型运行；没有独立批准的 #25 真实调用预算，本轮未使用任何凭据或调用外部模型。
- 未验证真实模型自主多步调用、真实模型 Trace 或真实经营数据。上述集成结果为合成 Provider 证据。
- Product Runtime 产品入口实际验证了 active admin + 显式门店 allowlist 的启用路径；包内测试验证宿主实体/门店授权拒绝。缺少 allowlist 或非 admin 时从 HTTP 产品入口观察工具不注册的单独负向场景，本轮未执行，不把该项描述为端到端负向通过。
- 临期价格/成本的真实可信来源未接入；Product Runtime 的测算入口 fail-closed。
- 未实现 #27 经营分析 Agent、审批写入、MCP 授权变更或任何调价/采购执行。

因此本回执为阶段性 PARTIAL。Issue #25 保持 OPEN/IN_PROGRESS；不得据此关闭 Issue 或解锁 #27。

## R10：专属验证 Session 安全边界与产品入口回归（2026-11-30）

**本节更新状态：安全目录合成验收通过；真实 Provider 自主调用仍未运行，RETAIL-04 继续 PARTIAL。**

- 专属验证模式由可信宿主 MINICLAW_RETAILOPS_VALIDATION_MODE=true 启用；缺少或不合法的 store allowlist、scope、Provider ID、API、Base URL、Model ID 时，Runtime 在创建模型任务前拒绝，不能退回普通全工具集合。Scope 固定一个 store/SKU、product ID、batch ID、policy ID/revision；门店 ID 必须与唯一 MINICLAW_RETAILOPS_READ_STORE_IDS 相符。
- 专属模式仅允许独立 Durable Session；Goal、Handoff、Group/Member 运行被拒绝。Product Runtime 实际只注册四个 RetailOps 工具；MCP bridge 不初始化，Artifact、Memory、Device、Workspace Read 及 peer tools 不进入 Pi Registry。对照测试核对 Provider 收到的完整工具清单等于精确 allowlist，不再用危险工具名称正则推导最小权限。
- 参数 JSON Schema 对单店单 SKU 及实体 ID 使用精确 literal；执行层再核对实体 ID、store/SKU、active-admin 和冻结配置，并在异步执行结束后再次验证。合成 Provider 主动尝试非授权商品 ID 和未注册 read_personal_memory，Pi 实际执行路径返回工具错误；二者没有读取数据。授权 helper 回归验证 active admin、member/disabled 拒绝，以及执行等待期间权限撤销后结果被拒绝。
- 产品入口缺少 MINICLAW_RETAILOPS_READ_STORE_IDS 的专用实例回归：请求进入后输入以失败终态结束，Provider 请求数无增加；未通过缺省权限继续模型调用。包级工具仍验证空/重复 store allowlist、非授权商品/批次/政策、非法和额外参数、取消、来源错误、超时等失败关闭行为。
- 产品入口合成顺序：retailops_get_product 成功，越权实体参数被拒，retailops_get_batch 成功，需求工具因独立验证实例未装载可信 FreshRetailNet 快照而返回 DATA_SOURCE_UNAVAILABLE，未填充或伪造需求数据，非授权 Memory 工具未注册且被拒。四个工具名称在每次 Provider 请求中都保持精确一致。持久 Durable entries 保留工具名、商品/批次 ID 和 SIMULATED 来源；未发现 fixture secret。
- Runtime 实体权限语义：Product、Batch、Policy 现有领域契约无门店归属字段；正常 active admin 对这三类实体是管理员级全局只读。历史需求数据才按 store allowlist 查询。专属验证 Session 通过宿主显式 ID allowlist 收窄，不声称实现了通用门店 ACL，也未改领域 Schema、数据库或迁移。
- 临期测算仍无产品级可信价格/成本解析器，产品入口 fail closed；包级 SIMULATED 快照正向测试不表示产品 Runtime 中存在价格成本数据。FreshRetailNet 快照在本轮隔离实例未准备，需求估算只测到正确的缺源拒绝。
- Provider 固定检查核对 Provider ID、API、Base URL、Model ID。当前仅使用 loopback 合成服务。真实模型调用仍 BLOCKED：没有 #25 自己的独立预算授权和持久预算机制，未借用未合并 #98 的 Durable 预算；不发出线上请求、不使用凭据。
- 普通 Session 分支未改变：只有专属环境模式成立时走精确 allowlist，否则仍按原 productTools、Member/Handoff capabilities 选择。既有 tests/product-runtime-http.test.ts 与全量回归负责继续验证普通路径。
- 新增 tests/retailops-tool-authorization.test.ts 对权限撤销进行确定性延迟测试；产品入口用例另验证无门店配置时无 Provider dispatch。合成证据不等于真实模型自主调用，也不证明通用 MCP 授权或 #98 Durable 恢复。

工程构建审查：根 prebuild、pretypecheck、pretest、predev、prestart 的目的均是保证 RetailOps dist 已生成后，现有宿主构建、测试和启动可安全静态导入公共包。build:all 经根 npm run build 自动触发 prebuild；CI 先根 npm ci，锁定的 TypeScript/Zod 可由子包脚本沿父级 node_modules/.bin 解析，不要求改 CI、升级依赖或添加锁文件。该判断还需以干净 worktree 下根/子包安装与 build/start 实测回执确认。

### R10 入口降级修正补记

首次产品级非管理员负向试验把隔离用户降为 member 后，POST /api/groups/:jid/sessions 返回了 runtime_kind=pi-coding-agent，发现专属验证可能绕过 Product Runtime 的拒绝边界并静默降级。新增 src/personal-agent/product-model.ts 会话选择守卫：验证模式只接受显式 node-durable，非法验证模式配置及 local-pi/未指定运行时均在会话创建入口拒绝；不影响未启用验证模式的普通 Session。N0 修改范围据此增加该单一路径。

产品入口负向回归现已覆盖：active admin 的隔离 Durable Session 正常执行；缺少唯一 store allowlist 时任务失败且 Provider 请求数不增加；撤销 owner admin 角色后，已有 Durable Session 的新输入失败且无 Provider 请求；验证模式下请求 local-pi 的新 Session 返回 409；工具执行中权限撤销由授权 helper 的确定性延迟测试拒绝。Provider 可见工具为四个精确 RetailOps 名称；未注册 Memory 工具与越权实体参数均未执行。当前这些均为合成 Provider 证据。

### R10 工程回归结果（2026-11-30）

- npm run build:all：退出码 0（Backend、Web、Agent Runner 均构建成功）。构建重写的 icon/ICNS/manifest 资源在确认构建前为干净状态后已逐项恢复，未纳入本次变更。
- npm run typecheck：退出码 0；npm --prefix apps/retailops test：20 个文件 / 202 项通过；npm test -- --run tests/retailops-tool-authorization.test.ts tests/retailops-product-tools.test.ts：2 个文件 / 3 项通过；npm run docs:check：296 篇通过；Prettier 定向检查与 git diff --check：退出码 0。
- 根全量 npm test -- --run：退出码 1；570 个测试文件中 548 通过、9 失败、13 跳过；3,957 项中 3,908 通过、5 失败、44 跳过。已知 8 个失败文件签名仍为 5 个 Hono 路由导入错误、brand PNG/ICNS 摘要、browser-target-policy 跨进程时序和 Pocket 子进程错误。另有 tests/group-discussion-http.test.ts 的一个默认容器 Workspace 用例超时，运行状态为 model_attempts=0 / 无 Provider 请求。该用例在 detached 基线 c239a9b worktree 曾单独通过 1/1，但本轮当前分支单独执行失败；故将其列为未分类、可能受环境/时序影响，不能据单次基线通过认定为历史失败，也不能认定是本次代码引入。没有改动该测试或相关 Group 代码。
- 根 package.json 既有 prebuild/pretypecheck/pretest/predev/prestart 生命周期未修改。CI 工作流是手动触发并先安装根/Web/Agent Runner 锁文件；build:all 经 npm run build 触发 prebuild，start 经 prestart 构建 RetailOps 公共 dist。本轮当前工作树 build:all 通过；独立 clean worktree 的安装和 npm start 健康检查仍待回执。
- 全量根测试的不通过项原样保留。本回执不把历史签名或单次测试表现用作 PASS 依据。

### R10 清洁工作区安装与启动兼容性复核（2026-11-30）

使用独立 detached worktree /tmp/opendot-r10-clean-aedf41f，固定 HEAD aedf41f；没有复用业务数据、原 Home 或其他运行实例。按仓库 CI 的锁文件安装顺序执行：

- npm ci --no-audit --no-fund：退出码 0。
- npm --prefix web ci --no-audit --no-fund：退出码 0。
- npm --prefix container/agent-runner ci --no-audit --no-fund：退出码 0。
- npm --prefix apps/cloud-agent ci --no-audit --no-fund：退出码 0。
- 安装过程有可选依赖安装脚本未获准的 npm 提示；以上命令均成功，随后 build 和启动实测通过。未安装 apps/retailops/node_modules，也未改依赖或 lockfile。
- npm run build:all：退出码 0。
- 从该清洁 worktree 运行 npm start，使用临时 HOME、独立临时数据目录、loopback 动态端口 127.0.0.1:37929 和 PLUGIN_AUTO_SCAN=false；GET /api/health 返回 HTTP 200。服务停止后，worktree 状态干净，RetailOps 子包没有生成本地 node_modules。

这证明当前锁文件安装序列、根 build:all 和 npm start 在清洁 worktree 可用；没有证明真实模型调用、真实商店数据、价格/成本来源或完整根测试套件通过。临时工作目录与服务数据已独立于任务工作区。

### R10 与 RETAIL-00B-02V 临时组合兼容回归（2026-11-30）

为验证 #102 与 #98 现有改动组合，建立仅用于测试的临时合并工作树 /tmp/opendot-r10-combined-aedf41f-b03d00b，没有更新或提交到任一正式分支。两个 PR 都修改 src/personal-agent/product-runtime.ts，组合合并需要人工解决共享文件冲突；临时结果保留两种模式互斥、各自工具 allowlist、预算/权限门禁，并在 RetailOps 专属验证模式下关闭历史 Mem0 上下文注入。

- npm run typecheck：退出码 0。
- 9 个定向测试文件：35/35 通过，退出码 0。涵盖 RetailOps 授权/产品入口、Durable 预算/策略/运行时/同步中断恢复、Anthropic usage 诊断、模型计量及产品 Runtime HTTP 恢复。测试 Provider 为合成实现。
- 组合验证没有触发真实模型或更改正式 PR；由于共享文件存在冲突，本结果只说明所记录临时组合可编译并通过定向测试，正式合并顺序仍应先合入 #102，再由 #98 同步新基线并复跑。


## R11 增量：Mem0 隔离、固定快照产品验证与 Group 超时修正（2026-11-30）

本轮从 PR #102 HEAD dff978ba33c072c09e10fcb4a2c9fca1e5eff885 继续；Issue #25 仍为 OPEN / IN_PROGRESS，验收仍为 PARTIAL。没有真实模型调用，也没有关闭 Issue。

### 专属验证 Session 的 Mem0 隔离

MINICLAW_RETAILOPS_VALIDATION_MODE=true 时，Product Runtime 不调用 Mem0 私有 recall/capture 路径：

- generation hook 不读取 frozen Mem0 context，也不把 recall 附加到模型消息；
- submit / adoptStoredMessage 不创建 capture intent；
- submitExisting 不冻结或等待私有 recall；
- 终态处理不 finalize / dispatch capture；
- reconcile/recovery 不读取、补齐或派发 capture intent；
- 精确 RetailOps 工具目录不包含 personal memory 工具。

产品入口回归通过临时 Mem0 HTTP 拦截器提供合成 sentinel，且在 Recall/Capture policy 均开启的配置下运行。观察结果：Mem0 端点调用 0 次；messages.db 中 recall snapshot 与 capture intent 均为 0；Provider 请求、Durable Trace 均无 sentinel，未创建测试审计文件。随后向隔离数据库植入一个合成 dispatching capture 状态并重启专属实例；reconcile 将其保持原状态，未访问 Mem0，也未将其派发。该恢复探针只在临时测试数据库，未接触原用户数据或长期服务。

### 固定 FreshRetailNet 需求估算产品入口

设置 RETAILOPS_APPROVED_SNAPSHOT_DIR 指向已批准的只读快照目录；测试通过现有 importPublicHistory 正式用例，将固定 train/eval 文件导入独立临时 RetailOps SQLite，再从实际 Product Runtime 工具入口调用，不把数据快照提交进仓库：

- 数据源 Dingdong-Inc/FreshRetailNet-50K，revision c374e85975c82816c495acfa904cc55ab14a47d3，store 0。
- train：6,660 行、74 SKU、2024-03-28 至 2024-06-25，JSONL SHA-256 4b1f0c5922d54b991eca9cef3b7a5cb98f1878097cd320fbe6f2af44b6a5e005。
- eval：518 行，JSONL SHA-256 0934c95835208fdd32938ba3e4b69b7c4389d6eca5f4560e0b648866c3bb47d2。
- 产品工具选中 SKU 4；来源窗口 2024-06-22 至 2024-06-25，目标窗口为隔离测试日期之后两天。结果 ESTIMATED，4/4 日期有效、覆盖率 1、无缺失日期，输出估计值为数值；快照 revision 随来源证据返回。原始字段是供应方归一化销售额，不能解释为实体件数，也不是在线商店实况。
- Provider 由测试驱动给出调用序列；证据证明产品 Runtime 数据读取及结果回流，不证明模型自主调用。

### 临期方案产品入口正向场景

为固定 fixture 引入只在专属验证模式使用的宿主快照 resolver。模型只能传 batch/policy 身份；resolver 从隔离 RetailOps Repository 读取并核对注册实体/版本，再由固定 helper 构造不可由模型参数修改的合成快照：模拟基价 CNY 7.00、单位成本 CNY 5.00、可售库存 6、候选折扣 CNY 0.50、政策最低价 CNY 6.00、最低单位贡献 CNY 1.00，所有来源分类均为 SIMULATED。Product Runtime 实际返回 PROPOSAL / CALCULATED；业务审批 REQUIRED、执行权 NONE。不是实际商店价格或成本，不新增领域表、数据库迁移，也不产生价格写入。

### group-discussion-http 超时的重复对照与修复

使用同一 WSL2 Ubuntu、Node/npm、依赖、构建方式和精确用例 tests/group-discussion-http.test.ts -t "a Group discussion runs on the default container Workspace without Host authority" 对照：

- 固定基线 e31ace16f0aa521e3230c504a04f52d3fb9860d4：重复 2 次，均 PASS，1 项通过、11 项跳过。
- 修订前 PR #102 HEAD dff978ba33c072c09e10fcb4a2c9fca1e5eff885：重复失败；隔离初始提交复现相同错误。失败时 model_attempts=0 且无 Provider 请求。
- 临时日志定位到新增 Provider 固定校验的参数求值：即使验证模式关闭，JavaScript 仍会先执行 productModelConfiguration；它没有 Group 的 container workspace 授权参数，故抛出 Durable currently requires an authorized Host workspace，随后被 Group 调度器归一为 GROUP_DISCUSSION_EXECUTION_INTERRUPTED。
- 修复为仅当可信 validationScope 存在时执行 Provider 固定校验和构造配置；普通 Group 路径完全不触及验证专用配置。没有修改测试或断言。修复后当前分支同一用例重复 2 次 PASS，均为 1 项通过、11 项跳过，单项约 2.1 秒。

该问题是 #102 当前分支引入的代码回归，不是基线故障或随机超时。

### R11 验证结果与结论

- npm run typecheck：退出码 0。
- npm --prefix apps/retailops test：20 文件 / 202 项通过，退出码 0。
- RETAILOPS_APPROVED_SNAPSHOT_DIR=<固定快照目录> npm test -- --run tests/retailops-tool-authorization.test.ts tests/retailops-product-tools.test.ts：2 文件 / 3 项通过，退出码 0，包含 FreshRetailNet 及 SIMULATED 临期 Product Runtime 正向验证与 Mem0 隔离检查。
- 上述 Group Discussion 专用回归修复后重复 2 次通过；基线重复 2 次通过。
- 本轮未将 R10 全量根测试历史结果改写成全量 PASS；真实模型自主调用、多工具 Trace 和真实零售数据仍未验证。

建议主控可审查并阶段性合并 #102 的代码，保留 Issue #25 OPEN / IN_PROGRESS 与 PARTIAL，继续将真实模型自主调用作为必需节点；不得据此解锁 #27。


补充构建记录：修复 Group 配置求值后，npm run build 退出码 0。该结果与上述 typecheck、202 项包级测试、3 项产品授权/入口测试和 Group 同用例重复通过共同构成本轮回归证据；根全量 npm test 本轮未重跑。
