# RETAIL-04 R13：真实业务工具验收

当前状态：原 RETAIL-04 零售只读工具接入契约已具备 PASS 证据，建议主控批准 PR #104 并在合并后将 #25 关闭。Issue #25 仍为 OPEN / IN_PROGRESS，等待审批与合并。256 Token 上限下最终业务分析文本仍失败；这不等同于工具层失败，也不证明 #27 经营分析 Agent 已通过。

本文件较早的日期小节记录其发生时的真实状态，保留作历史快照；以文末最新运行记录为当前验收结论。

## 基线与数据

- 分支 codex/retail-04-r13-real-acceptance；worktree /home/szz_user/projects/OpenDot-RetailOps-04-R13-REAL。
- 集成基线及 origin/develop/retailops：70c69861d781890fad3162ce25c7f95497bfd305（PR #98 实际合并 SHA）。
- N0 时 worktree 干净；WSL2 Ubuntu、Node v24.22.3、npm 11.19.1；根 npm ci 已完成。
- 固定数据：Dingdong-Inc/FreshRetailNet-50K revision c374e85975c82816c495acfa904cc55ab14a47d3，store 0；只读目录 /mnt/d/workSpace/codeAgent/OpenDot-RetailOps-02/data/retail-02/freshretailnet-c374e85975c82816c495acfa904cc55ab14a47d3-2026-11-27-01。train/eval Parquet SHA-256 分别为 6706832db892bbae4969c19d87e07975d2543d2ba7d7d4756360654785de5a3d、1b118840664280c6b88bffc84c80ee1f54c05d911e354b7599e5da10995e960e；train/eval store-0 JSONL 分别为 4b1f0c5922d54b991eca9cef3b7a5cb98f1878097cd320fbe6f2af44b6a5e005、0934c95835208fdd32938ba3e4b69b7c4389d6eca5f4560e0b648866c3bb47d2。四项在 N0 重算匹配。
- 来源是供应方归一化销售额，不能解释为实体销量或在线门店实况。

## 冻结范围与安全边界

- 本分支只更新本验收回执；不改 Runtime、工具目录、权限、测试断言、依赖、lockfile、迁移或 DAG。
- 隔离实例只监听 127.0.0.1:39481；HOME、DATA_DIR、SQLite、Session、Task、IPC、审计和 retail-04 累计预算均放在仓库外 /home/szz_user/.local/state/opendot-retailops-r13/retail-04/。N0 时端口空闲，不复用原 Home、#16 实例或账本。
- 使用 Product Runtime Node Durable 入口；精确工具仅 retailops_get_product、retailops_get_batch、retailops_estimate_demand、retailops_measure_markdown。禁用 MCP、Mem0、Shell、SQL、任意文件读写、采购、调价执行。
- 数据范围为 store 0 / SKU 4 与固定商品、批次、政策 fixture ID。临期测算使用服务端 SIMULATED 数据：价格 CNY 7.00、成本 CNY 5.00、库存 6、折扣 CNY 0.50、最低价 CNY 6.00、最低单位贡献 CNY 1.00；只返回候选方案。
- DeepSeek Anthropic 端点 https://api.deepseek.com/anthropic、模型 deepseek-flash；凭据仅由用户在独立 loopback UI 输入。不得读取、复制或输出 Key。

## 预算与验收

- 使用用户已批准的独立 #25 预算：最多 12 次上游请求、输入 Token 估算 20,000、输出 Token 4,000；每请求输出上限 256、零自动重试。账本是本地保护，不是 Provider 强制限额。保留历史 UNKNOWN；usage 缺失/无效、调用结果不确定、账本写入失败均 fail-closed。
- 先验收 npm run build、npm run typecheck、npm --prefix apps/retailops test、npm test -- --run tests/retailops-product-tools.test.ts tests/retailops-tool-authorization.test.ts、npm run docs:check、git diff --check；再核对根全量测试历史失败。
- 最多发起一次真实经营分析任务，由真实模型自主调用全部四工具。保存脱敏 Native Trace、事件顺序、工具输入摘要/返回、Evidence 来源与时效、Session/Task、用量预算账本和 fixture 前后 SHA-256。归一化销售额与实体数量语义分开。任一必需工具未自主调用、审计/usage 不完整或账本不确定，标 PARTIAL/BLOCKED 并停止，不重试。
- 三层对齐：RETAIL-04 要求真实运行和最小只读授权；已合并实现提供精确工具、实体 allowlist、固定快照和 SIMULATED 测算；本轮只测试合成前置及一次已授权真实调用。真实调用未过前不得 DONE/解锁 #27。

## 隔离实例准备（真实调用前）

- 使用 public Repository / import use case 将固定只读快照导入仓库外专属 SQLite /home/szz_user/.local/state/opendot-retailops-r13/retail-04/app/data/retailops/retailops.sqlite。导入成功：train 6,660 行 / 74 SKU，2024-03-28..2024-06-25；eval 518 行 / 74 SKU，2024-06-26..2024-07-02；选定 SKU 4。数据库权限 0600，父数据目录 0700。
- 通过既有 Repository 写入专属合成 Evidence/Product/Batch/Policy；价格、成本、库存及政策 fixture 标记 SIMULATED。没有写入仓库或共享数据库。
- npm --prefix web ci --no-audit --no-fund：退出码 0（683 packages；锁定版本安装，有 npm install-script 提示）。npm run build:web：退出码 0。Web 构建生成并改写图标资产；已只恢复本 worktree 中构建前干净的生成资产，分支没有这些变更。
- 服务通过隔离 cwd、独立 HOME/DATA_DIR、仓库 web/container/node_modules 代码挂载启动，绑定 127.0.0.1:39481；GET /api/health=200、GET /=200、初始化状态为 false。初次缺少 web/dist 的启动尝试失败，构建 Web dist 后服务正常；当前进程仍运行，尚无模型请求。
- Provider 配置前，专属零售预算账本尚未创建。Windows 浏览器自动化截图两次超时，没有输入或读取凭据；应由用户在隔离设置页手工完成管理员/Provider 设置。

## N0 工程与服务检查结果

| 命令 / 检查                                                                                        | 结果                                            |
| -------------------------------------------------------------------------------------------------- | ----------------------------------------------- |
| npm run build                                                                                      | PASS，退出码 0                                  |
| npm run typecheck                                                                                  | PASS，退出码 0                                  |
| npm --prefix apps/retailops test                                                                   | PASS，20 个文件、202 项                         |
| npm test -- --run tests/retailops-product-tools.test.ts tests/retailops-tool-authorization.test.ts | PASS，2 个文件、3 项                            |
| npm run docs:check                                                                                 | PASS，298 个 Markdown 文件（本轮新增回执之前）  |
| npm --prefix web ci --no-audit --no-fund                                                           | PASS，退出码 0                                  |
| npm run build:web                                                                                  | PASS，退出码 0                                  |
| 隔离服务 GET /api/health、GET /                                                                    | PASS，健康、页面 HTTP 200；监听 127.0.0.1:39481 |
| 隔离服务 GET /api/auth/status                                                                      | 尚未初始化；当前值 initialized=false            |

截至本回执更新时，管理员与 Provider 尚未完成隔离配置；无 Provider ID、无专属预算账本、无模型请求、无真实工具调用或 Native Trace。真实验收状态为 BLOCKED（等待隔离 UI 初始化及 Provider 保存），不是模型失败，也没有消耗获批的 #25 预算。


## Provider 设置回读（2026-11-30）

- 管理员初始化已完成。通过该隔离实例的已登录 Chrome 设置页核验唯一 Provider：Base URL https://api.deepseek.com/anthropic，Model ID deepseek-flash；未读取或记录 API Key。
- 原 N0 记录“初始化 false / Provider 未完成”保留为历史快照；本节记录其后的设置完成状态。
- Provider 配置完成后尚未创建零售专属预算账本，也未提交消息或发起模型调用。#25 获批预算仍为 12 次、输入估算 20,000、输出 4,000、每请求上限 256、零自动重试；实际经营分析须在 #98 正式基线组合及账本门禁核实后再执行。


## R13 安全模式启动及正式入口阻塞（2026-11-30）

- 使用用户已配置的独立 Provider；UI 回读 Base URL 为 https://api.deepseek.com/anthropic、模型 deepseek-flash。没有读取、输出或复制密钥。
- 隔离 Node 服务只监听 127.0.0.1:39481，health 返回 HTTP 200。服务进程启动时显式固定 RetailOps validation mode、店铺 0、SKU 4、商品/批次/政策 fixture ID 与 revision，以及固定 Provider ID/API/model/base URL。MINICLAW_RETAILOPS_READ_STORE_IDS=0、MINICLAW_DURABLE_RUNTIME=true。进程环境不含密钥。
- Runtime 源码检查确认 validation mode 下仅允许四个工具：retailops_get_product、retailops_get_batch、retailops_estimate_demand、retailops_measure_markdown；每次执行仍检查 admin、store allowlist、fixture ID 和 scope 未变化，并禁用私有 Mem0 capture/recall。预算命名空间为 retail-04，策略上限 12 请求、输入 20,000、输出 4,000、单次最多 256、零自动重试。
- 在设置页将持久会话模型输出上限设为并回读确认 256。零售 fixture 数据库 SHA-256 运行前为 a7d16c1e336e5f51ea490e9c704170fecfad6528ce984bd2dbdb0094d16383c3。
- 开始前 Product Runtime 输入数和 runtime 数均为 0；累计预算账本不存在。此次未发送模型请求；retail-04 账本仍未创建，获批额度未消耗。
- 正式 UI 路径阻塞：隔离模式要求创建请求显式选择 node-durable。源码证据为 src/personal-agent/product-model.ts 的 selectNewProductRuntime：RetailOps validation mode 下 requested 不是 node-durable 即拒绝；src/routes/agents.ts 的 POST /:jid/sessions 支持 runtime 字段；但 web/src/components/chat/ChatView.tsx 的普通“新建会话”调用 createConversation(groupJid, '', undefined, runtime)，且 runtime 仅在云端按钮路径提供，普通按钮传 undefined。实际 UI 在 /chat/main 创建会话后返回错误 toast；数据库仍为 0 个 Product Session/Runtime、0 个 Product Input，故没有工具注册或模型执行验收。
- /chat/main 的既有 Miniclaw 会话不是目标 Product Runtime，界面显示执行进程异常退出；未向该 Host Runner 提交任务，也未将它当作 Product Runtime 成功。
- 最小解决建议：在隔离验证 UI 的会话创建操作显式传入既有 API 已支持的 node-durable runtime（普通工作区默认仍不变），并补 UI/路由回归；此项需主控批准为本任务的代码范围，当前未修改任何源码。备选使用 Bot Group Handoff 会改变 #25 的验收入口与调用拓扑，也需主控确认，不能冒充原直接 Product Runtime 会话。
- 本节真实工具调用、Native Trace、模型用量均为 NOT_RUN；#25 保持 OPEN / IN_PROGRESS，预算仍为 0 次已用。后续须在批准并解决入口后，仅做一次已授权多工具分析任务。


## 最小 Node Durable UI 入口授权与 N0 补充（2026-11-30）

- 用户批准增加最小 UI 支持：仅当 `GET /api/groups/:jid/session-runtimes` 明确返回 `node-durable` 时，侧栏才显示专用创建入口；普通“新建会话”继续不传 Runtime，默认行为保持不变。
- 冻结新增修改路径：`web/src/components/chat/ChatView.tsx`、`web/src/components/chat/SessionSidebar.tsx`、`web/src/stores/chat.ts`、`web/src/components/chat/SessionSidebar.test.tsx`，以及本验收回执。只复用现有运行时发现 API 与会话创建 API；不修改后端、Runtime、权限、工具、预算、Provider、数据结构或依赖。
- 验收范围：Web 类型检查/构建；在独立 39481 实例中确认专用按钮仅由 API 能力响应启用，点击后创建记录的 Runtime 为 `pi-durable`，默认新建入口没有改变；创建空会话不产生模型调用。完成该验证后才允许提交已授权的一次真实多工具任务。
- 此 UI 增补不改变原 RETAIL-04 任务验收标准，也不代表真实模型验收已通过。


## Node Durable UI 入口验收结果（2026-11-30）

- Web 前端从 `web/` 构建后，在隔离实例 `127.0.0.1:39481` 重新加载页面，产品 UI 无障碍树显示专用“新建 Node Durable 会话”按钮，同时保留普通“新建会话”按钮。接口驱动的能力判断与普通默认路径均已由代码及组件回归覆盖。
- 定向回归：`./node_modules/.bin/vitest run web/src/components/chat/SessionSidebar.test.tsx`，1 个文件、2/2 项通过；`web/node_modules/.bin/tsc --noEmit` 退出码 0；在 `web/` 执行 `./node_modules/.bin/vite build` 退出码 0（Vite 报现有大 chunk 提示）。
- `npm run docs:check` 通过（298 个 Markdown 文件）；`git diff --check` 通过。
- 因桌面自动化检测到浏览器正有用户输入，且无障碍点击没有可用窗口坐标，我没有继续操控该页面。只读数据库回读显示 `product_session_runtimes=0`、`product_session_inputs=0`、`task_runs=0`；尚未证明点击后创建的记录为 `pi-durable`。实例 health 仍为 HTTP 200。
- 没有发送模型请求；本轮模型请求数、fixture 任务工具调用数和账本使用量均为 0。不得将此 UI 入口验证写成真实模型验收。#25 保持 OPEN / IN_PROGRESS。

## 真实 DeepSeek 多工具调用验收（2026-12-01）

- **结论：PARTIAL。** 用户在隔离 UI 中创建的 `pi-durable` 会话通过 Product Runtime 正式入口调用固定 DeepSeek Provider。一个完整调用链中，模型自主顺序调用四项工具并取得四个非错误结果；但最终摘要请求因 `stopReason=length` / `max_tokens` 耗尽 256 Token，没有产生可见最终分析。保留失败记录，不将空白回复记作成功。
- **初次会话失败记录：** Session `21399c22-d6bd-44a3-92d3-bd66fd360abd` 的第一条真实请求使用 256 输出上限，返回 3 个模型 `toolCall` 块后以 `length` 结束；无 `pi.tool-result`，UI 显示执行异常。该会话没有执行工具，不能计入工具验收。原生记录保存在 `/home/szz_user/.local/state/opendot-retailops-r13/retail-04/app/data/db/durable-sessions/21399c22-d6bd-44a3-92d3-bd66fd360abd.sqlite`。
- **成功完成工具链的会话：** Session `8c2c90bb-9bfc-41e9-b0a4-7fab29882aee` 是独立 Node Durable 会话。模型在连续真实 Provider 请求中，每轮自主发起一个工具调用；每个调用均以 `toolUse` 结束并紧接一个 `pi.tool-result`，四项 `isError=false`，事件顺序如下：

  | 顺序 | 模型自主调用 | 实际返回摘要 | 结果 |
  | --- | --- | --- | --- |
  | 1 | `retailops_get_product` | `FOUND`；单位 `EACH`；Evidence 为 `SIMULATED`，观测时间 `2026-11-30`，状态 `CURRENT` | 成功 |
  | 2 | `retailops_get_batch` | `FOUND`；质量 `PASS`，到期日 `2026-12-31`；实物 8、不可售 1、预留 1、可售 6 `EACH`；同一模拟 Evidence | 成功 |
  | 3 | `retailops_estimate_demand` | `HISTORICAL_MEAN=2.701111`，语义为 `PROVIDER_NORMALIZED_SALE_AMOUNT`；固定 FreshRetailNet train 快照 90/90 天覆盖、无缺失，数据历史末端距 `2026-11-30` 为 888 天 | 成功 |
  | 4 | `retailops_measure_markdown` | 仅 `SIMULATED` 候选：折扣 CNY 0.50、建议价 CNY 6.50、直接成本 CNY 5.00、贡献 CNY 1.50；需业务审批，`executionAuthority=NONE` | 成功 |

- 需求估算的来源为固定 `Dingdong-Inc/FreshRetailNet-50K` train 快照，revision `c374e85975c82816c495acfa904cc55ab14a47d3`，窗口 `2024-03-28` 至 `2024-06-25`。这是供应方归一化销售额，不是实体销量；完整覆盖不代表数据新鲜，也不代表线上门店实况。临期测算没有真实价格/成本输入，不执行调价。
- 四项调用及结果均在同一 Node Durable 原生 SQLite 中留存，包含 11 条 durable entry、9 条 task 记录及一个 submission；模型事件中的模型 ID 为 `deepseek-flash`，工具结果按上述顺序回流。Native Trace 路径：`/home/szz_user/.local/state/opendot-retailops-r13/retail-04/app/data/db/durable-sessions/8c2c90bb-9bfc-41e9-b0a4-7fab29882aee.sqlite`。产品数据库有 3 条已完成 Product Input、3 条结果与来源记录；`usage_records` / `usage_events` 仍为 0，实际用量由独立零售预算账本留存。没有访问或记录凭据。
- **最终摘要失败：** 工具链后的模型总结请求同样返回 `stopReason=length`、`output=256`，只有 `thinking` 块，没有可见最终文本。随后独立、只使用上述实际结果的短摘要 Session `ddf0ec88-7dc5-4124-a40c-652b02723d55` 也达到相同上限，未产生可见文本；其 Durable SQLite 位于 `/home/szz_user/.local/state/opendot-retailops-r13/retail-04/app/data/db/durable-sessions/ddf0ec88-7dc5-4124-a40c-652b02723d55.sqlite`。该补充请求不调用业务工具；其真实用量计入同一实例账本。不得用人工整理的本回执冒充模型最终回复。
- **预算与计量：** 隔离实例的单一持久账本 `/home/szz_user/.local/state/opendot-retailops-r13/retail-04/app/data/db/retailops/retail-04/model-budgets/instance.json` 共记录 7 次真实 Provider 请求，均为 `confirmed`，无 `reserved/dispatched/uncertain` 项、无诊断记录；含第一次失败请求、四轮工具调用链及两轮最终文本尝试。按策略口径 `input + cacheRead + cacheWrite` 计量输入为 12,993 / 20,000，输出为 1,154 / 4,000，请求为 7 / 12；没有自动重试。SDK 每次给出的 `usage.cost` 为 0，不能据此认定供应商未计费，实际金额记为 **UNKNOWN**。
- fixture 数据库 SHA-256 前后均为 `a7d16c1e336e5f51ea490e9c704170fecfad6528ce984bd2dbdb0094d16383c3`，数据未变。本轮真实运行未修改 Runtime、工具权限、依赖、数据库结构或原测试。
- 剩余必需项：取得真实模型的可见最终分析文本，并核对完整的产品入口终态与审计回执。由于 256 Token 上限下连续两次最终文本尝试均耗尽额度，本轮停止调用，保留 PARTIAL；不重置预算，不将真实工具调用证据扩大成完整经营分析 PASS。


## R14 原始工具契约验收矩阵（2026-12-01）

本矩阵按 docs/retailops/initial-plan-v0.2/issues/RETAIL-04.md、plans/RETAIL-04-PLAN.md 的工具层范围复核。它不把 #27 的经营分析 Agent 能力合并到 #25 的验收里。

| 原始契约节点 | 结果 | 可复核证据与边界 |
|---|---|---|
| N1 参数、结果、来源与时效 | PASS | 四个工具有明确 schema；商品/批次返回 Evidence 与来源时间；需求估算绑定固定 FreshRetailNet revision、窗口和覆盖数，并标为 PROVIDER_NORMALIZED_SALE_AMOUNT；SIMULATED 临期测算注明模拟来源与无执行权。数据快照距运行日 888 天，已明示为陈旧历史数据，不冒充在线库存或实体销量。 |
| N2 原授权路径及实际工具目录 | PASS | Product Runtime 以精确四工具 allowlist 注册。已验收 Product 入口的管理员、门店/实体 allowlist 与撤权边界；实际工具集合不含 Shell、任意 SQL、MCP、采购或调价执行能力。专属模式禁用 Mem0 上下文读写。 |
| N3 真实运行与 Trace | PASS | 固定 DeepSeek deepseek-flash 通过正式 Node Durable Product Runtime 自主依次调用 retailops_get_product、retailops_get_batch、retailops_estimate_demand、retailops_measure_markdown。四个 Native Tool Result 均 isError=false，调用顺序、工具结果、Evidence 与原生会话记录已保存；7 次真实请求均为 confirmed。 |
| N4 拒绝测试及无写能力 | PASS | 包级 schema/授权与 Product Runtime 定向测试覆盖正常读取、非法参数、未知/越权实体、无门店 allowlist、管理员撤权、执行中的撤权、缺失/时效错误、取消/超时及 SIMULATED 快照绑定。模型可见能力无写工具；markdown 返回候选方案且 executionAuthority=NONE。Fixture SHA-256 前后相同。合成负向测试与真实模型正向调用分开记录。 |
| N5 定向工程回归 | PASS（范围限定） | npm --prefix apps/retailops test：20 文件 / 202 项通过；RetailOps Product Runtime 与授权入口定向测试历史为 2 文件 / 3 项通过；相关 build/typecheck/docs 检查在既有回执中记录通过。根全量测试没有在 R14 重跑；既有全量失败与未分类项仍按 RETAIL-04.md 原记录保留，不称为全量通过。 |
| N6 独立 Review 与合并 | PENDING | PR #104 当前仍为 Draft、未合并；Issue #25 保持 OPEN / IN_PROGRESS。待主控及用户批准本矩阵后才可转 Ready；合并后再同步 DONE/CLOSED 并核对 #27 依赖。 |

### 工具层与 #27 边界

- **#25 工具层结论：** 原始 Issue 要求真实工具可调用、最小服务端授权、写能力不可用、故障有结构化结果并保留验收证据。上述矩阵覆盖这些要求；原契约没有要求模型必须生成完整经营决策摘要。因此建议以工具层范围收口 #25，等待审查及合并。
- **最终摘要失败仍保留：** R13 真实调用链后续摘要及独立短摘要均以 stopReason=length 达到每请求 256 Token 上限，没有可见最终文本。此失败不从历史中删除，也不由人工编写的验收报告替代模型回复。预算用量保持 7/12 次、输入 12,993/20,000、输出 1,154/4,000；费用仍为 UNKNOWN，没有重置预算或再次调用。
- **#27 尚未验收：** 临期/非临期业务推理、模型自主选择不同工具路径、结构化经营决策、跨结果 Evidence 引用、缺数据拒绝和代码层决策约束均属于 #27 的经营分析 Agent 范围。R14 未启动 #27，也不把上面的工具调用解释为经营决策成功。
- **批准后操作：** 当前不改变 PR Draft 状态、Issue 标签/状态或 Project 列；等待主控与用户批准收口建议。获批后才把 PR #104 标为 Ready；合并后执行 #25 DONE/CLOSED 和依赖回读。
