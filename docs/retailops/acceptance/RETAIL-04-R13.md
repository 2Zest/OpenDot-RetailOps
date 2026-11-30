# RETAIL-04 R13：真实业务工具验收

状态：N0 冻结；真实模型验收尚未运行。Issue #25 保持 OPEN / IN_PROGRESS。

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
