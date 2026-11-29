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
