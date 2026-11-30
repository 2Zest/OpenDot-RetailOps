# RETAIL-04 N0：执行范围冻结

**状态：IN_PROGRESS**  
**记录日期：2026-11-29**

## 基线与依赖

- 仓库：`2Zest/OpenDot-RetailOps`
- 本地任务分支：`feat/retail-04`
- 本地工作区：`/home/szz_user/projects/OpenDot-RetailOps-04`
- 集成基线及 origin/develop/retailops：`e31ace16f0aa521e3230c504a04f52d3fb9860d4`
- N0 检查时任务分支无未提交改动。
- PR #100 已合并；Issue #8 为 CLOSED/DONE。
- Issue #25 六项硬依赖均已 CLOSED/DONE 且对应 PR 已合并：#8/#100、#17/#99、#21/#90、#22/#91、#23/#92、#24/#101。依赖基线记录见任务 Issue 和 GitHub。
- #8 的混合验收边界及 #17 的 MCP 逐次审批结论继续有效。本任务新增业务查询工具不改变 MCP 授权策略。

## 现有接口与数据边界

- RetailOps 契约版本为 `0.3.0`；包 `@opendot/retailops@0.1.0`，锁定 Zod `4.4.3`，仓库锁定 Pi SDK `0.84.2`。不升级依赖。
- FreshRetailNet 固定数据修订为 `c374e85975c82816c495acfa904cc55ab14a47d3`；数据是供应方归一化销售额，不得解释为实体销售数量。
- 需求估算版本为 `retailops.demand-estimation/0.1.0`；来源窗口、缺失日期、覆盖率和固定快照摘要应在结果中保留。
- 临期测算版本为 `retailops.markdown-calculation/0.1.0-proposal`；输出是候选方案，不是调价执行指令。
- 已有 Product、Batch、Evidence、Policy、Public History SQLite Repository 与 Repository Ports 可复用。产品、批次和库存按服务器端 ID 查询；历史数据必须限定 store、SKU、split、revision 和日期窗口，并返回导入来源/快照信息。
- 测算输入必须由可信服务器端数据/快照组装并经既有严格 Schema 校验；不把模型自报的价格、库存、政策或来源当作权威数据。数据不存在时返回结构化缺失/不可计算结果。
- 现有 `src/personal-agent/product-runtime.ts` 尚无 RetailOps 工具绑定；MCP 工具仍按原逐次授权机制处理。

## 冻结的变更路径

业务工具与包内测试先在 RetailOps 包实现；Runtime 接入必须复用原 Product Runtime 和 Pi 工具注册路径。

本任务只允许修改：

1. `apps/retailops/src/agent-tools/retailops-read-tools.ts`（新增：参数 Schema、服务器端读取/估算/测算适配及结构化错误）。
2. `apps/retailops/test/unit/agent-tools/retailops-read-tools.test.ts`（新增：权限边界、参数拒绝、缺数据、来源时效、注入和超时测试）。
3. `apps/retailops/test/fixtures/agent-tools/`（新增：专用、非敏感测试记录）。
4. `src/personal-agent/product-runtime.ts`（后续唯一 Runtime 集成点；只注册本任务明确批准的只读工具及其精确目录/能力边界）。
5. `tests/retailops-product-tools.test.ts`（新增：原产品入口、可见工具清单、实际调用与 Trace/错误回流集成测试）。
6. `docs/retailops/acceptance/RETAIL-04-N0.md`（本回执）及 `docs/retailops/acceptance/RETAIL-04.md`（最终回执）。

PR #98 / Issue #16 的现行改动仍占用共享文件 `src/personal-agent/product-runtime.ts`。在 #16 交付 PR 不再改动该文件并同步到最新集成基线前，本任务只处理上述第 1–3 项和文档；不得在共享文件上并行编辑。若集成需要触及其他共享路径、数据库迁移、MCP 授权或依赖，先停止并提交最小方案审查。

## 验收命令及运行范围

包级定向阶段：

- `npm --prefix apps/retailops run build`
- `npm --prefix apps/retailops run typecheck`
- `npm --prefix apps/retailops test`

Runtime 集成完成后：

- `npm run typecheck`
- `npm test -- --run`
- `npm run docs:check`
- `git diff --check`

真实调用仅在专属 loopback 实例、独立 SQLite/Session/fixture 和有界预算中进行；不挂载或读取原 Home，不访问真实商店，不执行写操作。真实模型证据与合成 Provider、单元测试分别记录。若没有可验证的独立调用额度，则先完成合成端到端和全部安全负向测试，并把真实模型节点标记 BLOCKED，不能宣称完整通过。

## 禁止的扩展

不提供任意 SQL、Bash、MCP 通配符授权、采购/调价执行工具；不关闭通用 MCP 审批；不新增业务表、依赖或第二套 Runtime；不提前实现 #27。下游 #27 继续等待原 DAG。

## 包级工具实现与阶段验收（2026-11-29）

- 新增 `apps/retailops/src/agent-tools/retailops-read-tools.ts`，定义四个明确工具：`retailops_get_product`、`retailops_get_batch`、`retailops_estimate_demand`、`retailops_measure_markdown`。没有 SQL、Shell、MCP 写入、采购、调价执行能力。
- 商品、批次和政策访问都要求宿主提供显式授权回调；历史查询再由宿主 store allowlist 限定。日期由宿主提供可信 `asOf`；工具拒绝额外输入字段、超长 ID、跨店查询及越界窗口。
- FreshRetailNet 只固定到已批准 revision 的 train split，最大 366 日来源窗、目标窗默认最多 31 日；缺日期不补零，返回实际样本覆盖、缺失日期、固定快照摘要及所选记录子集数量。明确销售额是供应方归一化值，不代表实体数量。
- 临期测算仅接受宿主注入的可信快照解析器，模型不能传入价格、成本、库存、政策阈值或预测数量；结果强制标记需业务审批且没有执行权。当前现有 RetailOps 数据模型没有可信商品价格/成本来源，因此未配置解析器时返回 `DATA_SOURCE_UNAVAILABLE`，不造数。
- 新增 fixture 与 15 项工具边界测试，覆盖授权拒绝、schema/注入输入、固定训练来源、完整及缺失窗口、摘要语义、取消、超时和测算缺源。
- 验证：`npm --prefix apps/retailops run typecheck` 退出码 0；`npm --prefix apps/retailops run build` 退出码 0；`npm --prefix apps/retailops test` 退出码 0，20 个测试文件 / 200 项通过。仅按包内 lockfile 执行 `npm ci --prefix apps/retailops --no-audit --no-fund`；无依赖或 lockfile 变更。
- 当前仍未接入 `src/personal-agent/product-runtime.ts`，没有产品 API、模型自主工具调用或 Agent Trace 验收；PR #98 仍占用唯一共享 Runtime 集成路径。本阶段仅记为包级节点 PASS，不代表 Issue #25 完成。

- 后续修订提交 `638766d17951fa9a7dbfaca7e66678dc99ed6b44`：将批次、商品与精确政策授权回调/Repository 异常纳入结构化拒绝边界；修订后再次执行包级 typecheck、build、全量测试（20 文件 / 200 项通过）、docs:check（295 篇）与 diff check，均退出码 0。

## R9 N0 增量：Runtime 工具集成与唯一写入权

- R9 基线复核：origin/develop/retailops=e31ace16f0aa521e3230c504a04f52d3fb9860d4；#102 当前 HEAD=2956b0eceb9ab315d8f305ac23935c3d55bd0f03；#98 当前 HEAD=85c10f4e1a76d61a8a8d7eb16f8745f8c5d6c3ce。#16 保留用户遗留未跟踪项 ~/，本轮不触碰。
- 共享文件单一责任人：#98 的 src/personal-agent/product-runtime.ts 差异冻结在其当前 PR HEAD，不再修改；本轮该文件仅由 #102 修改。#102 不依赖未合并 #98。计划合并顺序为 #102 先合并，之后 #98 同步最新 develop 并做 RetailOps Product Runtime 与 Durable 定向双分支回归。
- 因原 RetailOps 包没有公开入口且根 build/typecheck/test/dev 不会构建它，为避免产品服务静态导入缺失产物，增量允许路径为：apps/retailops/src/index.ts（只导出现有只读工具、SQLite Repository 与既有数据库迁移 API）、根 package.json（仅增加 RetailOps 构建前置生命周期，包括 prestart，不加依赖/其它脚本功能）、原授权路径 src/personal-agent/product-runtime.ts、tests/retailops-product-tools.test.ts 和本回执。package-lock.json、数据库迁移、业务源码授权规则及 MCP 策略不变。
- Product Runtime 仅在当前用户仍为 active admin 且宿主明确设置非空 MINICLAW_RETAILOPS_READ_STORE_IDS 时注册工具；缺省不暴露工具，非法列表拒绝启用。数据固定在隔离的 DATA_DIR/retailops/retailops.sqlite，沿用已存在的迁移和只读 Repository 方法；工具执行不得调用 Repository save、SQL、MCP 或写接口。模型参数不提供权限或 store grant。
- Markdown 成本/价格解析器没有真实来源；包级正向只使用所有来源均明确标记 SIMULATED 的可信合成快照。产品入口仍对无可信 resolver fail closed，不将 SIMULATED 数据放入产品 DB。
- 验收命令冻结：npm --prefix apps/retailops run build、npm --prefix apps/retailops run typecheck、npm --prefix apps/retailops test、npm run typecheck、npm test -- --run tests/retailops-product-tools.test.ts、npm run docs:check、git diff --check；所有运行使用隔离临时 DATA_DIR、独立 loopback 端口、无害 RetailOps fixture 与合成 Provider，不发真实模型请求。

## R10 范围增量：专属验证 Session 权限冻结（2026-11-30）

基于 PR #102 HEAD c239a9b6f833aa78a1e8dc69c700820969a95991，本轮继续由 #102 独占 src/personal-agent/product-runtime.ts。PR #98 不修改该文件。新增允许路径：

- src/personal-agent/product-model.ts：专属验证模式的会话运行时选择守卫；R10 产品入口实测发现非管理员创建会话可静默降级到 local-pi，必须在模型选择入口禁止降级。仅验证模式生效，普通 Session 兼容。
- src/personal-agent/retailops-tool-authorization.ts：工具执行前后重新校验宿主授权。
- tests/retailops-tool-authorization.test.ts：管理员资格及在途权限撤销测试。
- tests/retailops-product-tools.test.ts：专属验证模式、精确工具目录、实体范围、Provider 固定及缺少门店 allowlist 集成回归。
- 本文件与 docs/retailops/acceptance/RETAIL-04.md：记录本轮冻结与结果。

专属验证模式仅由宿主环境变量 MINICLAW_RETAILOPS_VALIDATION_MODE=true 开启。该模式拒绝缺失、非法或互相矛盾的配置，不回退到普通工具集合。启动 Runtime 前必须同时固定 Provider ID、API、HTTPS Base URL（本地合成 Provider 仅允许 loopback HTTP）、Model ID；并用 MINICLAW_RETAILOPS_VALIDATION_SCOPE 固定单个 store、SKU、product、batch、policy ID 和 revision。该 store 必须与唯一的 MINICLAW_RETAILOPS_READ_STORE_IDS 一致。只接受独立普通 Durable Session；Goal、Handoff、Group/Member Session 被拒绝。

专属模式的模型可见工具和执行目录均严格为 retailops_get_product、retailops_get_batch、retailops_estimate_demand、retailops_measure_markdown。参数 Schema 与服务端执行层均绑定同一组实体 ID；每次执行前后复核 active-admin 与范围配置。Artifact、Memory、Device、MCP、Subagent/Group 工具不会安装到该 Session；普通 Session 不启用该模式，继续原有工具选择逻辑。

数据权限边界：现有 Product、Batch、Policy 契约没有 store ownership 字段。因此普通 active admin 对这些实体执行的是管理员级全局读取授权；MINICLAW_RETAILOPS_READ_STORE_IDS 仅限制历史需求数据的 store 查询，不能解释为商品/批次/政策的门店级权限。V0 专属验证进一步通过可信宿主的单实体 ID allowlist 限制为一个商品、一个批次、一项政策及一个 store/SKU，不新增表或迁移。产品与批次关系仍由既有业务契约校验。

成本边界：专属验证集成使用固定的 loopback 合成 Provider；不使用真实凭据。该模式没有独立于 #98 的真实模型预算账本，因此不得发起真实模型请求。待全部合成安全测试和组合兼容通过后，再提交明确的 #25 独立请求/Token/费用预算与固定线上 Provider 方案审批。

R10 最终工程验证：build:all、typecheck、RetailOps 包测试 202/202、文档与 diff 检查通过。根全量测试退出码 1（548 文件通过、9 失败、13 跳过；3908 测试通过、5 失败、44 跳过）；8 个失败文件签名与既有记录相同，另有 Group Discussion 容器 Workspace 用例未分类失败。详见 RETAIL-04.md。

## R10 清洁工作区及日常启动实测补记（2026-11-30）

在独立 detached worktree /tmp/opendot-r10-clean-aedf41f（HEAD aedf41f）按 CI 顺序完成根、Web、Agent Runner、Cloud Agent 的四条 npm ci --no-audit --no-fund，均退出码 0；没有安装 RetailOps 子包 node_modules，也没有改 lockfile。随后 npm run build:all 退出码 0。使用临时 HOME/数据目录与 loopback 端口运行 npm start，GET /api/health 返回 200；停止服务后 worktree 干净。详细限制及命令见 RETAIL-04.md 的“R10 清洁工作区安装与启动兼容性复核”。


## R11 范围与验收增补（2026-11-30）

本轮继续独占 PR #102 的 src/personal-agent/product-runtime.ts；PR #98 没有修改该共享文件。新增/修改路径限于：

- apps/retailops/src/agent-tools/retailops-validation-markdown-fixture.ts、apps/retailops/src/index.ts：只提供专属验证模式的确定性 SIMULATED 快照 resolver。
- src/personal-agent/product-runtime.ts：专属模式 Mem0 recall/capture/dispatch/recovery 隔离、合成快照接入，以及按 validationScope 懒执行 Provider 固定校验以恢复普通 Group 容器兼容。
- tests/retailops-product-tools.test.ts、tests/helpers/mem0-private-isolation-fetch-hook.mjs：通过产品 API、固定数据快照和合成 Provider 验收需求估算、临期正向结果与 Mem0 隔离；不改原断言。
- 本回执及 RETAIL-04.md。

未改数据库 Schema/migration、依赖/lockfile、共享授权框架、测试断言或真实 Provider 配置；固定公开快照只从外部批准目录读取，不复制或提交数据文件。真实模型请求仍不在本轮范围。
