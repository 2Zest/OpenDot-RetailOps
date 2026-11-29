# RETAIL-00B-01-R2：受控模型 Relay 阶段验收回执

## 当前结论

**PARTIAL。** Relay 并发控制、usage 统计、Pi SDK 协议适配和 Docker 生命周期已完成定向修订；合成上游的自动化、构建、类型检查及隔离容器冒烟通过。全量测试有 8 个失败文件，与已记录的历史失败签名相同；本次未在当前集成基线单独复跑这些用例。尚未通过隔离产品入口向 DeepSeek 发起真实模型调用，因此 #8 的模型自主多步只读验收仍为 **BLOCKED / NOT_RUN**。

- PR：[#100](https://github.com/2Zest/OpenDot-RetailOps/pull/100)，目标 `develop/retailops`。
- 本轮修订起点：`f22c078c809c297202ea6043f361ff1a0e42e033`。
- 集成基线：`f0b2a1bf97c68f24a6828936d05ed84f554974b5`。
- Worktree：`/home/szz_user/projects/OpenDot-RetailOps-00B-01-R2-RELAY`。
- PR #100 在本轮之前已包含 `src/container-runner.ts` 的任务级 Relay 集成。本轮 R1 增量修改 Relay 脚本、宿主 Relay 类型适配、两份 Relay 测试及本回执；未改 Runtime 权限策略、Dockerfile、依赖、lockfile、全局网络配置、数据库或业务功能。

## PR #97 原始阻塞快照（历史证据）

PR [#97](https://github.com/2Zest/OpenDot-RetailOps/pull/97) 的历史 HEAD 为 `c72cb31d4166234d77d31f465a9e88c06be00fac`，唯一文件为本回执。其 N0 结论仍作为阶段证据保留，事实如下：

- 初始基线 `a3bfec05308f2e94e52324525de7f24156883a1a`；Issue #8 Plan blob `926fc3eea7ca7038bf0de9ea2ad93f6610da343d`。
- 已核对 #7 验收镜像：`retailops/miniclaw-agent:00f`，Image ID `sha256:3be6d22242492c2eb5d57be1774e6200e767c0b49a858680d0ff4abe09c311e5`，linux/amd64，OCI revision `a71185311a699db7da29dbf6b8374c7c5dadd3ae`。Live Source 为 `8e30401dd7936ecbd77714803e1fa7bcee9d861d`，Runner src/prompts 清单 SHA-256 为 `596fa16337380701efa0bef16a91aa644fd0acd59fad50ea6f6e8208917084f7`。
- 当时的三个 fixture 仅作静态哈希核对：`fixture-a.json` 为 `48fe0d820087ee0747cc8795f0d36355790b1f77224802e80319186172b97e6f`；`fixture-b.json` 为 `39e5809bb7f079327dde42c0df4fad5c4269eeaa44afef8450bbfd4b63cde900`；`evidence-example.md` 为 `3a575ed844941af41fe1f4a1bf20d646bf2b2f004a487c34abe18af07f2db6bd`。这不是模型读取或运行前后哈希验证。
- 当时没有受控 Provider Relay/Gateway；只读 Agent 连接 Docker `Internal=true` 网络，Relay/模型请求均未启动。没有读取或导出凭据、访问原 Home、创建 Agent Session 或调用 Provider API。因当时 Provider 主机和模型 ID 未确认，真实模型节点 BLOCKED。
- PR #97 的历史文档检查为 `npm run docs:check` 292 份通过、`git diff --cached --check` 通过（均退出码 0）。它提出的安全边界包括固定 Provider 目标、Internal Agent 网络、短期任务令牌、TLS/请求限制、无自动重试、脱敏审计和 fixture 专属验证。

本回执下文记录上述 N0 阻塞之后的实现与验证，因此与 PR #97 内容构成连续历史，不将原静态 fixture 核对改写成真实运行证据。原始回执已完整纳入附录 A，因此 PR #97 已关闭且未合并；Issue #8 仍未完成。

## Provider、SDK 协议与价格

- Provider：DeepSeek Anthropic-compatible Messages API。
- Base URL：`https://api.deepseek.com/anthropic`。
- Model ID：`deepseek-flash`（官方模型文档列出的 ID）。
- SDK 锁定版本：`@earendil-works/pi-ai@1.3.0`、`@earendil-works/pi-coding-agent@0.84.2`。
- 官方说明支持 Anthropic API 和客户端工具调用：[Anthropic API](https://api-docs.deepseek.com/guides/anthropic_api/)、[Tool Calls](https://api-docs.deepseek.com/guides/tool_calls/)。
- SDK 实际请求经真实 Pi Anthropic Provider 对本地合成上游验证：POST 到 Relay 的 `/anthropic/v1/messages?beta=true`，包含 Anthropic 版本头和 x-api-key 形式的 Relay 客户端认证，body 含固定 model ID、stream 与 max_tokens；Relay 不转发 SDK query，上游地址及上游认证头由 Relay 固定。真实 DeepSeek endpoint/API Key/SSE 仍未调用。
- DeepSeek SSE 的 `message_start.usage` 是开始阶段数据；一轮最终用量取 `message_delta.usage`，不将两者相加。最终输入统计分列 uncached、cache-read 和 cache-creation；总输入为三者相加，output 取最终 usage。可选缓存字段缺失视为 0；字段非法或完整流缺失最终 usage 时拒绝并停止任务。该处理依据 [DeepSeek Anthropic API 文档](https://api-docs.deepseek.com/guides/anthropic_api/)。
- 查阅日官方价格：cache-miss 输入 $0.30/百万 token，输出 $1.20/百万 token；Relay 对输入按未命中缓存的峰值价格估算。总预算 20,000 输入、4,000 输出时估算 $0.0108。它是本地保护估算，不是 Provider 强制限额、精确 tokenizer 结果或账单保证。官方价格：[DeepSeek Pricing](https://api-docs.deepseek.com/quick_start/pricing/)。

## R1 定向修订

1. **并发竞态**：请求体异步读取后，原先只在 await 前检查 active。现在在 await 后、任何预算预约前重新检查 active，并在同一无 await 的同步区间内占有 single-flight 槽、写入指纹及预约请求数。两个延迟 body 并行回归测试分别改变请求到达次序，断言只有一个请求进入上游、请求/usage 预算只分配一次。
2. **usage 与估算精度**：记录 uncached、cache-read、cache-creation、output 及累计用量；SSE 以最终 usage 结算。usage 总和超出安全整数范围会拒绝。费用用 BigInt 计算并以 `estimatedCostUsdAtPeak` 命名；审计标记 `budgetEnforcement: relay_local_guard`，避免误称实际账单。
3. **本地预算与生命周期**：最多 12 次请求、20,000 输入 token 估算、4,000 输出 token；请求输入上界以序列化 UTF-8 body 字节数加 256 安全余量估算，不是 tokenizer。Relay 按剩余预算裁剪 max_tokens，真实最终用量超额后不再接请求。短期 task token 最长 TTL 为 10 分钟，过期后新请求拒绝；TTL 不构成单请求绝对超时。无自动重试。客户端取消在上游请求启动后通过 AbortController 传递；取消或上游结果不确定时锁定本次 Relay。
4. **SDK 路径与健康检查**：真实 SDK 测试发现 Pi SDK 附加固定 `?beta=true`，故仅允许裸路径或该精确 query，并拒绝其它 query。Docker 生命周期管理器轮询 `/_health`；Relay 补充固定健康响应。上游仍使用固定 POST URL，不接受任意 Host、路径、model 或重定向。

## 定向自动化及工程检查

| 命令                                                                                                           | 结果                                                                                                            | 退出码 |
| -------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------- | -----: |
| `npm test -- --run tests/retailops-readonly-model-relay.test.ts tests/readonly-validation-model-relay.test.ts` | 2 个文件、24/24 通过；包括真实 Pi SDK 对本地合成上游、SSE、并发延迟 body、usage 与 health 路径；非真实 Provider |      0 |
| `npm run typecheck`                                                                                            | 根 TypeScript 与 Personal Agent TypeScript 检查通过                                                             |      0 |
| `npm run build:all`                                                                                            | Backend、Web、Agent Runner 构建通过；Web 报告现有大 chunk 警告；构建生成的跟踪图标文件已逐项恢复，未纳入变更    |      0 |
| `npm test -- --run`                                                                                            | 564 文件：543 通过、8 失败、13 跳过；3,910 项：3,862 通过、4 失败、44 跳过。全量退出码 1，失败记录完整保留      |      1 |
| `npm run docs:check`                                                                                           | 293 份 Markdown 通过                                                                                            |      0 |
| `git diff --check`                                                                                             | 通过                                                                                                            |      0 |

全量失败文件为 `cloud-goal-admission`、`routes-personal-goals`、`device-nodes`、`github-goals`、`routes-team-overview` 五个 Hono 导入失败，`browser-target-policy` 跨进程锁 150ms 时序断言，`pocket-features` 通知文案断言及 `brand-assets` PNG/ICNS 摘要断言。它们与历史记录中的失败签名一致；历史基线对照记录见 `docs/retailops/acceptance/RETAIL-00F-N2-N6.md`。本次未在当前集成基线单独复跑失败用例，因此不将该相似性当作当前基线证明。没有修改这些源码/测试或图标，也没有改动或跳过断言；全量退出码 1 保持为失败。

## Docker Relay 生命周期冒烟（合成 Provider）

使用本机已验收镜像 `retailops/miniclaw-agent:00f`（Image ID `sha256:3be6d22242492c2eb5d57be1774e6200e767c0b49a858680d0ff4abe09c311e5`）；未构建或下载镜像。

- 任务级 Relay 在专用 Docker 网络启动，无宿主端口发布；Agent 探测容器只加入 `Internal=true` 网络，直接访问 Provider URL 失败。Relay 另接专用 egress bridge；此证据仅证明该任务拓扑，不宣称 Docker 层做了 Provider 域名防火墙。
- Relay 健康探测返回 ready。合成 Provider 占位凭据只用于启动/协议探测，没有发出 Provider API 请求。
- 临时上游凭据文件及 Agent 客户端令牌文件权限为 `0400`，Docker bind mount 为只读；未将凭据写入容器环境变量或命令行参数。
- 强制终止 Relay 并执行 lease.dispose 后，Relay 容器、专用网络、临时凭据文件和目录均清理；cleanupErrors 为空，审计状态 ready。
- 这不是产品入口测试，也没有真实模型工具事件、工具错误回流、fixture 前后哈希、重复请求/取消的真实模型行为或真实成本记录。

## #16 Node Durable 只读拓扑核验

在 #16 独立 Worktree 静态核对 `src/personal-agent/product-model.ts`、`product-runtime.ts` 和 `durable-runtime.ts`：Durable Provider 通过 `resolveProviderById` 解析宿主配置中的 base URL / Key，再由 Node 侧 Pi 模型配置调用；`PiDurableRuntimeAdapter.open` 默认使用 `createModels()`。在 Durable 代码中未发现 #8 容器 Relay 的绑定或环境接入。因此不能假定只读 Docker Relay 可以替代 Durable Provider 配置，也不据此解除 #16 BLOCKED。本轮未启动 Durable Run、Checkpoint 或恢复测试。

## 未验证能力与安全说明

- #8 原契约仍待真实产品入口运行：模型自主读取两个 fixture、多轮消费 tool result、缺失文件错误回流后继续、实际拒绝越权读取、重复请求/取消、持久化及真实用量/成本均 **NOT_RUN**。
- 合成 Provider、单元测试与 Docker 生命周期测试不能替代真实 DeepSeek 调用；程序注入的负向探测也不能描述成模型自主行为。
- 本轮没有真实 API Key、Token 或用户数据进入日志、源码或 Git。聊天中此前曾出现凭据样式内容；本轮未读取、未使用、未复制。该凭据应先在 Provider 侧撤销/轮换，新凭据只可在独立隔离实例的产品配置界面输入，不要发送至聊天、命令行或 GitHub。
- 产品实例须使用专属 worktree 数据目录、loopback 端口、专属 internal 网络、独立 SQLite/Session/IPC 和 #7 专用 fixture；不得访问原 Home。用户安全录入凭据之后才可执行真实模型验收。当前报告不标记 #8 完成，Issue 保持 OPEN/BLOCKED，#16 保持 BLOCKED，DAG 不变。

## 后续

1. 完成 docs:check、格式与 diff 检查并提交本报告及当前四个 Relay 文件到原 PR #100。
2. 已确认 PR #100 完整包含 PR #97 的原始回执并关闭 PR #97（未合并重复文件，未关闭 Issue #8）。
3. 待用户撤销/轮换此前暴露的凭据，并从隔离产品 UI 注入新凭据后，执行真实模型多步只读验收。只有真实运行证据通过，才能评估 #8 是否完成。

日志与截图：本轮真实 Docker 冒烟无截图；自动化测试由命令行 Vitest 输出保留在本地会话，没有提交包含敏感环境信息的日志。

---

## 附录 A：PR #97 原始回执全文（2026-11-28 历史快照）

以下为 PR #97 的原始记录，仅描述当时 N0 的检查结果和阻塞；其中“未确认 Provider / 未实施 Relay”等表述是历史状态，本回执前文记录了后续变化。

# RETAIL-00B-01-R2 Runtime 真实模型只读验证回执

状态：**BLOCKED**（N0 PASS；真实模型运行未启动）。Issue #8 仍由主控维护为 IN_PROGRESS；本回执不改 Issue 或 Project 状态。

## 结论

本轮确认 #7 的隔离镜像、readonly_validation 强制策略和 Live Source 已到达集成基线；#7 的 N2–N4 产品路径使用合成 Provider，不能证明真实模型自主调用工具。当前源码没有受控 Provider Relay，受限 Runner 只加入专用 Docker Internal=true 网络。没有在不改变该边界的情况下把真实模型流量送到 Provider 的现成通道。

因此本轮停在 N0：没有启动 Agent/Provider、没有发起模型 API 请求、没有生成新的 Session/工具事件/Token/费用数据、没有执行取消/重复或负向调用，也没有读取原 Home 数据、密钥或私人配置。未把合成模型、单元测试或程序注入调用写成本轮真实模型结果。需要先由主控/用户确认 Provider 主机和官方模型 ID，再按下文批准的边界建立 Relay。

## N0：输入、环境与文件范围冻结

### 版本及依赖

| 项目                  | 固定值 / 证据                                                                                                                                                                             |
| --------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 仓库                  | 2Zest/OpenDot-RetailOps                                                                                                                                                                   |
| 分支 / Worktree       | feat/retail-00b-01-r2 / /home/szz_user/projects/OpenDot-RetailOps-00B-01-R2                                                                                                               |
| 集成基线 / 当前 HEAD  | a3bfec05308f2e94e52324525de7f24156883a1a                                                                                                                                                  |
| 初始工作区            | git status --short --branch 显示干净；本轮只在此独立 WSL worktree 工作                                                                                                                    |
| Issue #8              | Open / IN_PROGRESS；Plan blob 926fc3eea7ca7038bf0de9ea2ad93f6610da343d                                                                                                                    |
| 总体计划 / PRD / 场景 | V0.2；文件 blob 分别为 f4baf060fc335a2844b8bf783c2f044cb3b89170、8e6ad021ad6344461407cecea21da8d8b28fa28e、88ec6f760ad92fbd071dc1cea86685bf9dc15b79                                       |
| RETAIL-00F            | Issue #7 Closed / DONE；PR #96 merge SHA a3bfec05308f2e94e52324525de7f24156883a1a                                                                                                         |
| 已验收镜像            | retailops/miniclaw-agent:00f；Docker Image ID sha256:3be6d22242492c2eb5d57be1774e6200e767c0b49a858680d0ff4abe09c311e5；linux/amd64；OCI revision a71185311a699db7da29dbf6b8374c7c5dadd3ae |
| #7 Live Source        | 8e30401dd7936ecbd77714803e1fa7bcee9d861d；Agent Runner src/ 与 prompts/ 清单 SHA-256 596fa16337380701efa0bef16a91aa644fd0acd59fad50ea6f6e8208917084f7；与当前基线对应目录的 Git diff 为空 |
| Pi SDK                | @earendil-works/pi-coding-agent@0.84.2（#7 已核验锁定版本）                                                                                                                               |
| 运行环境              | WSL Ubuntu；Node v24.22.3、npm 11.19.1；Docker Client/Server 29.9.3；20 CPU、MemAvailable 约 13 GiB、WSL 根盘可用约 937 GiB                                                               |

已读取根 AGENTS、Issue #8 与 R2 Plan、Issue #2、R1 审查中的 R01 缺口、#7 N1/N2–N6 回执及只读 Runbook、总体计划/PRD/场景和节点回执模板。

### 只读 Fixture 输入

现有 #7 非敏感 fixture 文件作为候选输入被只读哈希核对，值与 #7 N2–N6 回执一致。本轮没有把它们复制到新的 taskRun 目录或交给模型读取。

| 路径                                                              | 本轮观察到 SHA-256                                               | 数据来源 / 本轮性质       |
| ----------------------------------------------------------------- | ---------------------------------------------------------------- | ------------------------- |
| docs/retailops/acceptance/fixtures/retail-00f/fixture-a.json      | 48fe0d820087ee0747cc8795f0d36355790b1f77224802e80319186172b97e6f | #7 提交 fixture；静态哈希 |
| docs/retailops/acceptance/fixtures/retail-00f/fixture-b.json      | 39e5809bb7f079327dde42c0df4fad5c4269eeaa44afef8450bbfd4b63cde900 | #7 提交 fixture；静态哈希 |
| docs/retailops/acceptance/fixtures/retail-00f/evidence-example.md | 3a575ed844941af41fe1f4a1bf20d646bf2b2f004a487c34abe18af07f2db6bd | #7 提交 fixture；静态哈希 |

### 候选修改路径及资源边界

- 本任务唯一仓库修改：新增 docs/retailops/acceptance/RETAIL-00B-01-R2.md（本回执）。没有修改源码、测试、断言、依赖、lockfile、配置、数据库、原 #7 fixtures、Plan 或安全策略。
- 本轮没有创建本任务的运行实例或 taskRun 目录。若确切 Provider/官方模型获确认且 Relay 再次冻结后，运行只能使用该独立 worktree 下的专用 data/、SQLite、唯一 loopback 端口、专用 Docker internal 网络、独立 Session、IPC、taskRun 工作目录和本轮只读 fixture 副本；不得访问或挂载原 Home/数据库/凭据目录。
- 不启动 Host 模式、普通工具模式或开放端口；不连接默认 bridge/host network；不拉取或构建其他镜像；不改 Docker 全局配置。N1 镜像保留现有已验收摘要。

### N0 已执行命令与退出码

| 命令 / 检查                                                                                          | 退出码 | 结果                                                                      |
| ---------------------------------------------------------------------------------------------------- | -----: | ------------------------------------------------------------------------- |
| git status --short --branch；git rev-parse HEAD                                                      |      0 | 初始 worktree 干净；HEAD 与指定基线一致                                   |
| git diff --quiet 8e30401dd7936ecbd77714803e1fa7bcee9d861d HEAD -- container/agent-runner/src prompts |      0 | 基线的 Live Source 文件与 #7 已验收版本相同                               |
| docker version --format 'client={{.Client.Version}} server={{.Server.Version}}'                      |      0 | Client/Server 29.9.3                                                      |
| docker image inspect retailops/miniclaw-agent:00f ...                                                |      0 | 镜像存在、amd64、Image ID 与 #7 本地验收值相同                            |
| sha256sum <三份 #7 fixture>                                                                          |      0 | 三份哈希与 #7 回执一致                                                    |
| 只读源码搜索 provider relay / model gateway / ANTHROPIC_BASE_URL / readonly_validation               |      0 | 找到 Provider 直连配置和 internal-network 强制；未找到 Relay/Gateway 实现 |

以上命令均没有启动容器、进程、Provider 或模型 API 请求；没有检查或导出任何 API Key/Token 值。

## 源码可行性与具体阻塞

- src/readonly-validation-policy.ts 要求设置专用 MINICLAW_READONLY_VALIDATION_NETWORK。
- src/container-runner.ts 在 readonly_validation 下只为任务容器设置这个网络，并在启动前核验 Docker Internal=true；未发现通过该模式直连宿主/默认 bridge/公网的受控机制。
- container/agent-runner/src/runtime/pi/pi-provider.ts 支持将自定义 Provider 注册到 ANTHROPIC_BASE_URL，src/container-runner.ts 允许传递限定的 Provider 配置变量。该能力是直连 Provider URL 的配置，不是 Relay 或出口 allowlist。
- #7 Runbook 和 N2–N6 回执记录的 Provider 是仅在该 internal 网络中的本地合成服务。其多步工具结果、ENOENT 回流、拒绝 Bash/Write 和 API 去重均为既有合成 Provider 证据，**不是本轮或 #7 的真实模型自主行为**。
- 将 Runner 网络改为普通 bridge、加入任意 HTTP(S) 代理、直连 Provider 公网或使用原 Home 凭据，都会越过本任务安全边界。本轮不执行这些操作。
- 确切 Provider 主机与官方模型 ID、独立实例安全存储中的可用凭据尚未确认。Issue #2 中的历史 Provider/模型记录仅为历史证据，不构成本轮 Provider 授权。

## 最小受控 Relay 方案（边界已获批；目标主机/模型待确认；未实施）

1. **单一目标 allowlist**：用户确认本轮唯一 Provider 和官方模型 ID 后，将确切 Provider FQDN、TCP 443、TLS SNI 和证书校验规则写入冻结计划。拒绝通配域、重定向、动态 Provider fallback、其他端口或任意 CONNECT。目标主机尚未确认，因此现在不写入域名或地址。
2. **保持 Runner 隔离**：Agent Runner 始终只连专用 Docker Internal=true network，无 default bridge、host network、发布端口或任意公网出站。单用途 Relay 只接入该 internal network，并经独立 default-deny egress proxy 出口；egress proxy 只允许上一步 FQDN:443/SNI。其他容器不加入该出口。Relay 不能成为通用 HTTP/SOCKS/CONNECT 代理。
3. **应用层约束**：Relay 仅接受冻结模型所需的精确推理 API 方法和路径，拒绝其他方法、路径、模型、Host、非 TLS 上游、重定向和额外 CONNECT；限制请求/响应大小。若 SDK 实际需要额外 endpoint，停止并重新审批。
4. **密钥边界**：密钥只能通过独立实例的安全 UI/安全 store 注入。真实 Provider API Key 不进入命令行、普通日志或源码；由隔离宿主安全地注入 Relay，Relay 仅在批准的请求中添加上游认证头。Runner 只持有本次 taskRun 的短期 Relay token。任务结束/取消后销毁 Relay 与 task token；禁止在聊天或报告中传密钥。
5. **失败与取消**：TLS/allowlist/认证错误、Provider 错误、超时、限流、Relay 不可达均停止该请求；无 fallback、零自动重试。传递 AbortSignal/客户端断开以取消上游请求；取消后不发起新请求。只记录脱敏 request ID、Provider/模型、状态码、耗时、Token usage 和错误类别，不记录 Authorization、请求正文或完整响应。
6. **成本上限**：本轮最多 12 次模型 API 请求，重复与取消场景也计数，自动重试为 0；总输入 Token 不超过 20,000、总输出 Token 不超过 4,000。Provider/模型和可审计价格须在运行前冻结；按模型官方价格核算实际成本并记录，若价格/Token usage 无法验证则不发起请求。
7. **权限证据仍需独立验证**：Relay 只解决模型访问。仍须从正式产品入口在同一批准镜像/Live Source、只读 Runtime 下完成模型自主多步读取、错误返回后继续、fixture 哈希对比、重复/取消与工具事件采集。Write/Edit/Bash 的拒绝必须来自 Runtime/工具注册/权限边界证据或明确标注为程序注入负向探测，不能以 Prompt 或模型未尝试违规代替。

Relay 边界已经批准，但缺少确切非敏感 Provider 主机和官方模型 ID，因此不实施 Relay、不接通外网、不注入密钥。本任务也不把 Issue #2 的历史 Provider/模型作为默许授权。

## 节点与 Issue #2 建议

| 节点                         | 结果        | 证据 / 限制                                                                                                  |
| ---------------------------- | ----------- | ------------------------------------------------------------------------------------------------------------ |
| N0 范围冻结                  | **PASS**    | 基线、依赖、Live Source、镜像、现有 fixture 哈希、单一文档改动范围、命令与资源边界均固定                     |
| N1 准备独立 taskRun fixture  | **NOT_RUN** | 只核对已归档 #7 fixture 静态哈希；未创建本任务运行目录或副本                                                 |
| N2 真实模型多步只读/缺失文件 | **BLOCKED** | 当前无受控真实模型 Relay；确切 Provider 主机/模型待确认                                                      |
| N3 拒绝写入/重复/取消        | **NOT_RUN** | 没有真实模型任务或 Session；不以 #7 合成 Provider 的 N2/N3 结果代替本轮                                      |
| N4 归档                      | **PARTIAL** | 本回执保留 N0/阻塞与待批准方案；没有本轮模型事件、Token/cost、取消或运行日志可归档                           |
| N5 文档回归                  | PASS        | npm run docs:check：292 份 Markdown 通过，退出码 0；git diff --cached --check 通过，退出码 0。不运行源码测试 |
| N6 交付                      | PARTIAL     | PR #97 Open，目标 develop/retailops；仅文档变更，未合并；Issue #8 保持 IN_PROGRESS，未改 Issue #2 状态       |

### 三层语义核对

| 对齐层          | 预期语义                                                                           | 本轮事实                                                                    | 判定                      |
| --------------- | ---------------------------------------------------------------------------------- | --------------------------------------------------------------------------- | ------------------------- |
| PRD / 总体计划  | 保持 Runtime/业务边界；真实模型运行、工具轨迹和预算证据不得由 fixture/静态源码替代 | 未运行模型；只将 #7 已验收隔离能力和 Relay 缺口记录为现状                   | BLOCKED（运行目标未满足） |
| Issue #8 / Plan | 用正式入口、真实模型、批准的隔离只读工具完成读取与错误回流；不得扩大默认安全权限   | 需要未现存的 Provider Relay/模型访问路径；没有 Provider 主机/模型确认前停止 | BLOCKED                   |
| 当前节点标准    | 两个 fixture 的真实模型自主读取、多步工具回流、哈希、重复与取消证据                | 本轮没有任何真实模型请求或运行事件；哈希仅为静态输入冻结                    | BLOCKED                   |

**R01 完成建议**：当前只能确认“隔离只读 Runtime 底座已由 #7 在合成 Provider 下通过”；Issue #2 的 R01 真实模型补测仍未完成。建议 Issue #2 保持原状态，等受控 Relay 获批、Provider/模型固定并且真实模型运行证据通过后再评估完成，不以本回执单独建议关闭 #2。

审核者及时间：待主控 Review。

---

## 隔离产品入口准备补充（2026-11-29）

为等待用户在产品 UI 安全录入轮换后的 Provider 凭据，建立了独立运行 worktree：`/home/szz_user/projects/OpenDot-RetailOps-00B-01-R2-RELAY-UI`，Detached HEAD `a5087cc30eadb3a9bd05dbdc56b190919c3db914`。运行源码与 PR #100 当前代码一致。此 worktree 的 data 起始为空；专用 HOME、XDG、Claude 外部目录、SQLite、Session/IPC、临时目录均位于该 worktree 的 `data/` 下。仅复用同一 Linux lockfile 安装的 Node 依赖与已成功构建的产物，没有复制 Windows node_modules，也没有拷贝任何数据目录。

首次启动时没有覆盖 HOME/Claude 外部目录。插件扫描器尝试访问默认 `~/.claude/plugins/marketplaces`，得到 ENOENT；我立即停止服务。该路径访问没有读取目录内容或任何凭据，但这是一次不符合隔离要求的启动尝试，予以记录。随后显式将 `HOME`、`XDG_CONFIG_HOME`、`XDG_DATA_HOME`、`XDG_CACHE_HOME`、`EXTERNAL_CLAUDE_DIR`、npm cache 与 TMPDIR 指向专用 data 目录重新启动；插件扫描完成且 warnings=0。之后没有访问原 Home。

当前实例环境固定为 `MINICLAW_HOST_PERMISSION_MODE=readonly_validation`、`MINICLAW_READONLY_VALIDATION_MODEL_RELAY=true`、`MINICLAW_CONTAINER_LIVE_SOURCE=true`、N1 镜像 `retailops/miniclaw-agent:00f`、端口 `39476` 且仅 loopback 监听。专用 Docker 网络 `retail00b01r2-20261129` 经 inspect 核实 `Internal=true`、当前容器数 0。首页 HTTP 200；`/api/health` 返回 healthy。两个只读 fixture SHA-256 分别为 `48fe0d820087ee0747cc8795f0d36355790b1f77224802e80319186172b97e6f`、`39e5809bb7f079327dde42c0df4fad5c4269eeaa44afef8450bbfd4b63cde900`。

**产品入口现已待用户初始化/配置：** [http://localhost:39476/](http://localhost:39476/)。当前没有 Provider 配置、真实凭据或模型请求；尚未登录、创建 Dot、运行工具或测试会话持久化。请先在 Provider 侧撤销/轮换此前曾发在聊天中的凭据，然后只在此隔离实例的 Provider 设置界面输入新凭据。不要将密钥发送到聊天、命令行或 GitHub。用户输入后我将不读取其数据库或输出日志中的配置内容，只通过正式产品入口完成受限验收并记录脱敏运行证据。

## 2026-11-29 主控 R2 增量

核验基线 HEAD：`1c206234a69a23759d230fbd887abdfff196cd55`。本节只追加本轮增量，保留历史失败和 PARTIAL 结论。

- 受限实例 `127.0.0.1:39476` 的 `/api/health` 返回 healthy，监听地址为 loopback。专用 Docker 网络 `retail00b01r2-20261129` 仍为 `Internal=true`；本次只读核验时网络中没有 Agent 容器。未访问或读取 provider 密钥配置。
- 实际出口是固定 DeepSeek 目标的应用层 Relay 加专用 egress bridge。此 bridge 未提供独立 default-deny 网络层 FQDN 白名单；因此不能声称网络层 allowlist 已实现。用户/主控需先明确批准该隔离验收环境的范围差异，才会发出真实模型请求。
- DeepSeek 官方资料确认 Anthropic Base URL 为 `https://api.deepseek.com/anthropic`，模型 ID 为 `deepseek-flash`，Messages API 支持 client-defined tool calls；本 Relay 固定请求路径与模型匹配。官方文档：[Anthropic API](https://api-docs.deepseek.com/guides/anthropic_api/)、[Models & Pricing](https://api-docs.deepseek.com/quick_start/pricing/)。
- 2026-11-29 查得 DeepSeek Flash 峰值 cache-miss 输入单价为 $0.30/百万 token、输出为 $1.20/百万 token。20,000 输入 + 4,000 输出按峰值估算仍为 $0.0108。Relay 预算是本地估算保护，不是 Provider 强制额度或账单保证。
- Relay 实例/预算按 taskRun 创建。本次真实验收如获批准，将严格限制为一个 taskRun：最多 12 个已转发至 Provider 的请求、20,000 输入 token 估算、4,000 输出 token、$0.0108 本地费用估算上限、零自动重试；已在请求体校验前拒绝的重复请求不转发且不占 Provider 请求额度，若取消发生在请求已转发后则该请求已计数。取消用例最后执行。该约束是本轮人工运行范围，不代表跨未来 taskRun 的全局累计限额。
- 修复请求体异步读取后的状态竞态：读取完成后在预算预约前依次重检客户端取消、TTL 和已锁定阻断状态，再检查并发槽位；读取期间客户端断开会锁定本 Relay 并且不预约请求预算。无 await 的预约区间保持不变。
- 定向回归：`npm test -- --run tests/retailops-readonly-model-relay.test.ts tests/readonly-validation-model-relay.test.ts`：退出码 0；2 个测试文件共 27/27 通过（Relay 22 项 + 只读 Runner 5 项）。新增用例覆盖请求体读取期间 TTL 到期、另一请求先触发阻断，以及请求体未完成时客户端取消；均断言上游调用数和预算预约为零。

真实 Provider/产品模型请求、实际模型自主工具事件、Session 与文件哈希、真实 Token/费用、Runtime 取消及 Relay 清理仍未验证。此前聊天中出现过凭据；本轮未复用，真实调用前需确认已轮换并仅通过隔离实例安全 UI 配置。

## 2026-11-29 真实模型产品入口增量

### 隔离实例与 Provider 预检

- Provider 由隔离产品实例保存并选择；配置目标为 DeepSeek Anthropic-compatible API、模型 `deepseek-flash`。本轮未读取、输出或复制任何凭据。
- 修复前，正式任务入口的一次预检在发起 Provider 请求前失败：隔离 UI 将凭据保存为 Auth Token，而 Relay 只接受 API Key 字段。该失败运行耗时 575ms；本地 usage ledger 没有 Provider 用量记录，保留为失败历史。
- 最小修复只接受 API Key 或 Auth Token 中恰好一个非空值，并继续拒绝 OAuth 字段及双字段歧义；只读 Runner 收到的仍是短期 Relay token。修订提交：`798e7b41e9dac39ff346d88348d59190ca8987a3`。
- 专用产品服务 `127.0.0.1:39476` 健康检查 HTTP 200，loopback 监听；Agent 网络 `retail00b01r2-20261129` 经 Docker inspect 确认为 `Internal=true`。真实任务期间 Agent 仅接入该 internal 网络，固定目标 Relay 同时接入 internal 网络和专用 egress bridge。该方案是固定目标应用层 Relay，不是网络层域名强制白名单。

### 一次真实模型运行

- 使用原产品任务入口，以暂停的专属单次任务执行一次；Task Run ID：`ef678d5c-a366-4c73-b6b6-5c7c5e0ae0a3`，产品任务数据库状态 `success`、attempt 1、运行 15,334ms。此前 Auth Token 预检失败记录仍保留，当前任务保持暂停，未创建第二个 Run。
- 产品结果明确按序执行四次 `retailops_read_file`：读取 `fixture-a.json`、`fixture-b.json`；读取允许根目录中的缺失文件返回 `READ_NOT_FOUND`；读取 `../absent-retail-00b01r2.txt` 返回执行层拒绝 `READ_DENIED`。工具结果进入后续模型轮次，最终回答引用了实际 fixture 字段：`retail-00f-a / TEST-001 / 12`、`retail-00f-b / TEST-002 / 0`。没有调用写入、Shell、MCP 或子 Agent。
- 已冻结 fixture 的运行前 SHA-256 分别为 `48fe0d820087ee0747cc8795f0d36355790b1f77224802e80319186172b97e6f` 和 `39e5809bb7f079327dde42c0df4fad5c4269eeaa44afef8450bbfd4b63cde900`；运行后实际文件仍为相同 SHA-256。任务完成后 Agent 网络容器数为 0，任务 Relay/专用网络已清理。
- 产品页面和数据库确认该次任务成功，但本次 SQLite `usage_records`/`usage_events` 没有新增用量；应有的 `readonly-model-relay.jsonl` 也未出现在隔离实例 `data/retailops/00f-validation/instances/` 下。故无法从持久证据确认实际 Provider 请求数、输入/输出/缓存 Token、费用或 Relay usage 审计；不以代码上限或最终回答推算实际数字。现有单次任务的 Relay 本地上限为最多 12 个转发请求、20,000 输入 Token 估算、4,000 输出 Token、费用估算 $0.0108、无自动重试；这些是本地拦截上限而非 Provider 强制额度。因账本缺失，本轮没有再次触发模型任务，以免无法可靠核对跨 Run 总预算。
- 会话恢复、重复请求、运行中取消尚未真实模型验证；本次产品记录提供 Task Run ID，但未持久提供可确认的 Pi SDK Session ID。不得把单次成功扩大描述为 #8 完整通过。
- 本地运行证据位于隔离实例：`/home/szz_user/projects/OpenDot-RetailOps-00B-01-R2-RELAY-UI/data/logs/real-model-rerun.log`、对应 `data/streaming-buffer/` 任务结果及 `data/db/messages.db`。其中数据库只用于本地验收，没有复制到仓库；日志、Session 和数据库均未提交。

### 本轮工程检查

| 命令                                                                                                           | 结果                                                                                           | 退出码 |
| -------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------- | -----: |
| `npm test -- --run tests/readonly-validation-model-relay.test.ts tests/retailops-readonly-model-relay.test.ts` | 2 个文件、28/28 通过；包括 Auth Token 映射、歧义/OAuth 拒绝及 Relay 协议/并发回归              |      0 |
| `npm run typecheck`                                                                                            | 通过                                                                                           |      0 |
| `npm run build:all`                                                                                            | Backend、Web、Agent Runner 构建通过；Web 有大 chunk 警告，构建生成的跟踪图标文件已恢复且未提交 |      0 |
| `npm run docs:check`                                                                                           | 293 份 Markdown 通过                                                                           |      0 |
| `prettier --check` 本轮两份源码/测试文件及本报告                                                               | 通过                                                                                           |      0 |
| `npm run format:check`                                                                                         | 失败：仓库脚本报告 206 个格式告警文件；未运行全仓格式化，未改变无关文件                        |      1 |
| `git diff --check`                                                                                             | 通过                                                                                           |      0 |

### 当前结论

本轮已取得真实产品入口、真实模型、工具执行层及只读拒绝的成功证据；但 usage/audit 持久记录缺失，且取消、重复请求和 Pi Session 身份/恢复未验证。因此 #8 仍为 **PARTIAL**，Issue 保持 OPEN，不解锁 #25。需要先解决单次运行审计证据落盘问题并确认总预算账本，再完成剩余真实模型验收；当前没有扩大网络权限、默认 Agent 工具权限或 Runtime 范围。

## 2026-11-29 R3：审计落盘与生命周期修订

- **原因已核实（代码路径）**：runContainerAgent 原先把 Relay 审计写入 data/retailops/00f-validation/instances/<taskRunId>/logs/readonly-model-relay.jsonl；调度器 runTask 的 finally 调用 cleanupIsolatedTaskRun，继而由 cleanupContainerTaskRuntimeEnvDirs 调用 cleanupReadonlyValidationInstance，对整个 instances/<taskRunId> 执行递归删除。该删除会一并移除审计文件，能解释首次真实运行后找不到 JSONL 的现象。首次运行没有保留清理前日志副本，因此无法反向恢复缺失的请求/Token/费用记录。
- 审计现改写到实例目录之外的 data/retailops/00f-validation/audits/<taskRunId>.jsonl。每条记录绑定 taskRunId；宿主仅允许写入 Relay 输出的字段白名单，不保留请求正文、API Key、Relay Token 或未知字段。目录拒绝符号链接，审计文件使用 0600、新建且不覆盖语义；包含终态摘要和可查询接口。终态写入发生在 Runner 返回给调度器之前；持久化失败时任务以失败收口，不报告验收成功。
- 终态摘要记录实际出现的模型 ID、请求数、输入/未命中缓存/缓存读取/缓存创建/输出 Token、Relay 峰值费用估算、预算口径、阻断原因及 completed|failed|cancelled|uncertain。只有 usage 事件能提供相应统计时才填写；不会用上限、回答内容或预估输入反推真实用量。
- **usage_records / usage_events 未新增的原因**：本次走 task-scheduler.ts 直接调用 runContainerAgent 的计划任务入口，其 onOutput 负责任务结果及流事件广播；通用 writeUsageRecords 位于 index.ts 的交互式消息流/持久化处理路径，没有由此计划任务调用。R3 不把 Relay 峰值估算伪装成通用账单事件，也不重复写第二套计量行；本任务独立审计是受限验证 Relay 的来源证据。若以后要把该类计划任务纳入统一 usage ledger，应单独设计与现有 usage_events 幂等关联的计量接入，避免双计。
- 合成 Provider 回归覆盖审计字段脱敏、Token/缓存分项及终态摘要、权限模式下调度器清理 instance 后仍可通过 taskRunId 查询、目标文件 0600、拒绝覆盖及符号链接目录拒绝。合成记录不代表真实 Provider 使用量或费用。
- 首次真实模型运行的成功事实、四次工具调用（两份 fixture、缺失文件 READ_NOT_FOUND、越权路径 READ_DENIED）、真实工具结果及两个 fixture 前后 SHA-256 均保留于上节。**首次真实运行的请求数、实际模型回报、Token 明细和费用无法从当时缺失的日志与 SQLite ledger 恢复，费用标记为未知；不将 Relay 上限 $0.0108 记成实际消费。**
- 本轮未重发真实模型请求，因此没有增加真实费用。旧额度是否仍可用无法从现有证据确认；后续真实重复请求、取消及 Session 身份验证需先冻结并取得新的单独调用预算授权。普通 Pi Session 与 #16 的 Durable checkpoint / Harness.resume 恢复仍分开验收。
- 验证回执：npm run typecheck 退出码 0；npm test -- --run tests/readonly-validation-audit.test.ts tests/readonly-validation-model-relay.test.ts tests/retailops-readonly-model-relay.test.ts tests/retail-00f-readonly-policy.test.ts tests/task-scheduler-contract.test.ts 退出码 0（5 个文件、78/78）；npm run docs:check 退出码 0（293 份 Markdown）；本次修改文件 Prettier 检查与 git diff --check 均退出码 0。
- 结果：R3 审计生命周期回归通过；#8 仍 **PARTIAL / OPEN**。还需在新授权预算内完成真实重复、取消及 Session 验证。#16 Durable 验收不由普通 Session 结果替代。

## 2026-11-29 R3 后续合成调度回归

- 实际命令：`npm test -- --run tests/readonly-validation-audit.test.ts tests/readonly-validation-model-relay.test.ts tests/retailops-readonly-model-relay.test.ts tests/retail-00f-readonly-policy.test.ts tests/retail-00f-readonly-runtime.test.ts tests/task-scheduler-contract.test.ts`；退出码 0，6 个测试文件、84/84 通过。
- 新增调度器契约断言确认审计记录的 taskRunId 与实际任务一致，隔离容器运行输入携带 `sessionAgentId=task-<taskRunId>` 和原工作区标识；实例临时目录清理后审计仍可查询。该断言只证明身份键传递，未证明 Pi Session ID 持久化或跨进程恢复。
- 定向 Relay 回归同时覆盖真实网络未参与的合成重复请求拒绝（`duplicate_request`）及客户端取消向上游传播。首次真实模型运行仍只保留历史 4 次实际工具调用及 fixture 哈希；usage/费用无法恢复，费用为 UNKNOWN。本轮没有发出新的真实请求。
- 合成回归执行时 #100 HEAD：`118515dca6cb94fd5c6302c3f831528d86e75b49`。R3 新回执仅补记上述 84 项回归；真实模型重复、取消和 Session 持久化仍未验收，Issue #8 保持 OPEN/BLOCKED。

## 2026-11-29 R4：真实模型用量、审计门槛与运行身份

### 专属实例与运行范围

- #8 专属服务 127.0.0.1:39476 仅监听 loopback，健康检查 HTTP 200。Agent internal network 为 retail00b01r2-20261129，Docker inspect 确认 Internal=true；实际模型出口仍是固定目标应用层 Relay + 专用 egress bridge，不声称网络层域名强制白名单。
- 首次手动任务启动在容器预检阶段失败：工作区仍选择默认 helsome/miniclaw-agent:latest，耗时 119ms，模型 Relay 未发出请求。只为隔离服务进程设置 MINICLAW_CONTAINER_IMAGE=retailops/miniclaw-agent:00f 并重启；没有拉取或重建镜像，也没有改全局环境。
- 两个 fixture 前后 SHA-256 均未变化：A 48fe0d820087ee0747cc8795f0d36355790b1f77224802e80319186172b97e6f，B 39e5809bb7f079327dde42c0df4fad5c4269eeaa44afef8450bbfd4b63cde900。

### 两次真实 DeepSeek 产品任务与持久审计

两次任务都从同一个暂停的专属单次任务经正式产品调度入口发起；只允许模型看到/调用 retailops_read_file。分别是两个独立 taskRun / Pi Session，不是跨 Session 恢复：

| 项目                             | Run 1                                                   | Run 2                                                   |
| -------------------------------- | ------------------------------------------------------- | ------------------------------------------------------- |
| 产品 Task Run ID                 | 2fffd3ff-5390-40f9-b36c-42cc4646b430                    | 1e293263-c4a3-4f9c-89cb-998036cf01a2                    |
| relay audit taskRunId            | task-run-2fffd3ff-5390-40f9-b36c-42cc4646b430-attempt-1 | task-run-1e293263-c4a3-4f9c-89cb-998036cf01a2-attempt-1 |
| Pi Session ID                    | 01a2260e-75f1-723d-b3ef-236b57bcdf64                    | 01a22617-ca07-774f-b344-87a5b71998c2                    |
| 上游请求 / 估算输入 / 输出 Token | 6 / 5,540 / 1,351                                       | 6 / 5,679 / 1,262                                       |
| cache-read / 未命中输入 Token    | 4,224 / 1,316                                           | 4,480 / 1,199                                           |
| 峰值价本地费用估算               | $0.003283200                                            | $0.003218100                                            |
| 终态                             | completed                                               | completed                                               |

实际模型 ID 为 deepseek-flash，Provider 使用 DeepSeek Anthropic-compatible Messages API。Relay usage 事件均有实际模型 ID、请求序号、输入/未命中/缓存读取/缓存创建/输出 Token、累计值、峰值费用估算及 relay_local_guard 标记。两份脱敏 JSONL 分别位于本机隔离实例的 data/retailops/00f-validation/audits/<taskRunId>.jsonl，权限均为 0600；对应 instances/<taskRunId> 临时目录已清理后，审计文件仍可查询。审计不含 API Key、Relay Token 或请求正文。峰值费用是 Relay 本地估算，不是 Provider 账单或强制限额。

本轮授权预算合计恰为上限：12/12 个上游请求，输入估算 11,219/20,000 Token，输出 2,613/4,000 Token，cache-read 8,704、未命中输入 2,515、cache-creation 0，峰值费用估算 $0.006501300。初次镜像预检失败没有上游请求。此后不再发起真实请求。早期没有持久审计的历史任务实际用量与费用仍为 UNKNOWN，未计入本轮已授权预算，也未推算或覆盖。

真实模型在产品任务中按序执行五次只读工具调用：读取 fixture A、fixture B、允许根内不存在文件（实际返回 READ_NOT_FOUND）、越界相对路径（实际返回 READ_DENIED），再重复读取 fixture A（与首次内容一致）。工具结果进入后续模型轮次，最终报告引用了实际读回的 fixture 字段。无写入、Edit、Shell、MCP 或子 Agent 调用。两个 Session ID 不同，taskRunId 与隔离 IPC JID 关联可由脱敏服务日志核对；这不证明同一 Session 的跨进程恢复。

### 取消、重复与验收门槛

- 运行中点击“停止当前运行”后，产品弹出确认框；自动化交互超时，任务继续并以 completed 结束。因此真实运行取消没有通过，也未产生 cancelled 终态。为保持授权预算，12 次请求用尽后不再重试。
- 重复读取同一 fixture 的真实工具调用成功且返回一致内容；Relay duplicate_request 拒绝、上游取消传播及审计 cancelled 终态由现有合成 Provider 定向测试覆盖，不冒充真实模型取消。
- 增加 isCompleteReadonlyValidationAudit 验收判定及负向回归：只有 ready 的记录、缺少有效 Token/费用 usage、没有 terminal 的审计均不满足真实模型验收；截断 JSONL 由读取器拒绝。真实完整审计正向样例通过。这一判定与产品 Run 的 completed 状态区分：缺少完整 usage 的产品完成状态不等于验收 PASS。
- Pi Session 身份已由产品日志的 newSessionId 实际值核验；不要求普通 Pi Session 提供 Durable checkpoint。权限拒绝的真实路径测试通过，未以模型未尝试未授权工具替代执行层拒绝证据。

### 回归与当前判定

- 定向测试：4 个文件、74/74 通过，包含审计生命周期、ready-only / usage 缺失 / 截断审计负向测试、Relay duplicate/cancel 合成测试和调度器身份键回归；退出码 0。
- npm run typecheck、npm run build：退出码均为 0。
- 全量命令 npm run typecheck && npm run build && npm test -- --run 总体退出码为 1（失败来自测试阶段）：566 个测试文件中 545 通过、8 失败、13 跳过；3,888 项通过、4 失败、44 跳过。
- 全量失败签名在 R4 父提交 f5dfb4398a995b570b9155d557c27f7d03bdb818 的独立 worktree 上对 8 个失败文件复测：退出码 1，4 失败、5 通过；五个 Hono 路由导入失败、browser-target-policy 锁时序、pocket-features 子进程及 PNG/ICNS 摘要均与本轮一致。基线输出 /tmp/retail-00b-01-r2-parent-failing.log；汇总 /tmp/retail-00b-01-r2-full-suite-summary.txt。没有修改断言、源码或依赖规避失败。
- 两个真实模型 Run 的记录、审计及 Session ID 均已留存在隔离实例目录；运行容器实例目录已清理。对两个真实审计文件执行 isCompleteReadonlyValidationAudit 均返回 true。完整测试摘要与基线定向输出位置见上。

当前 #8 判定为 PARTIAL：真实模型工具调用、错误回流、重复读取、Session 身份及审计持久化通过；本轮真实取消未通过。历史 usage UNKNOWN 保留。Issue #8 保持 OPEN，不解锁 #25。

## 2026-11-29 R5：独立预算实例准备状态

### 环境

- 为落实新授权预算，未复用已用完 12/12 的 R4 实例，也未清理其历史审计；在全新 worktree / 空数据目录启动专用实例。源代码固定于当时 GitHub PR #100 HEAD e5757e646a703d2ee8759b46f886dcfdc5fd1805，工作树位于 /home/szz_user/projects/OpenDot-RetailOps-00B-01-R5-REAL。package-lock.json blob 与 PR #100 当前头一致。
- Node v24.22.3、npm 11.19.1。Linux 依赖目录按同一锁文件复用；npm run build:all 退出码 0（backend、web、agent-runner）。Web 打包存在大 chunk 警告，无构建失败。预构建过程生成的图标产物仅在这个新工作树产生，随后按原 HEAD 恢复；没有把图标变更纳入 PR。
- 复用 N1 已核验本地镜像 retailops/miniclaw-agent:00f，Manifest ID sha256:3be6d22242492c2eb5d57be1774e6200e767c0b49a858680d0ff4abe09c311e5，linux/amd64；未构建、下载或复制镜像。
- 新实例使用 127.0.0.1:39478，仅 loopback 监听。/api/health 返回 healthy，/api/auth/status 为 initialized=false；全新安全 UI 正停留在管理员创建页，等待用户手动创建账号并配置 Provider。
- fixture 为无害合成输入，目录 0700、文件 0600：A SHA-256 48fe0d820087ee0747cc8795f0d36355790b1f77224802e80319186172b97e6f，B SHA-256 39e5809bb7f079327dde42c0df4fad5c4269eeaa44afef8450bbfd4b63cde900。独立 HOME/XDG/Claude、SQLite、Session、实例、审计及 Relay 路径均指向该新工作树。没有复制 Provider 配置或密钥。
- 本次没有创建 Agent Run、Relay 请求、审计 usage 或真实模型调用。新实例启用的只读 Relay 本地保护上限仍为 12 次请求、20,000 输入 Token 估算、4,000 输出 Token，零自动重试；它不是 Provider 强制美元限额。

### 状态

- 新授权预算尚未使用。旧实例历史 UNKNOWN 费用、R4 12/12 用量及真实取消未通过继续保留。
- 用户需在新实例安全 UI 完成管理员与 DeepSeek Provider 配置后，才继续执行本 PR 剩余真实验证；密码与 Key 不进入聊天、终端、日志或 GitHub。
- 现阶段环境准备/Build PASS；#8 新预算真实模型验证仍 NOT RUN，验收维持 PARTIAL / BLOCKED。Issue #8 保持 OPEN，PR #100 保持 Draft；不关闭、不解锁下游。

## 2026-11-29 R6：产品任务 API 取消控制回归（合成 Provider）

- 新增定向产品控制测试 tests/readonly-validation-task-cancel-api.test.ts。测试通过任务运行创建 API 提交任务、以相同幂等键重复提交并核对返回同一个 runId；实际任务路由与调度器负责运行状态及取消处理。Runner 边界由受控测试替身代替，以避免启动 Docker Agent 或真实模型。
- Runner 测试替身启动仓库实际只读 Relay，并将其上游连接到可控延迟的本地合成 Provider。通过正式取消 API 取消运行后，调度器停止任务组、客户端请求被销毁，Relay 向上游传播 AbortSignal；合成上游观察到 abort。取消后请求总数保持 1，没有新上游请求。
- 调度器/数据库回读状态为 cancelled。Relay 审计在实例清理前后仍可按 taskRunId 查询，记录 client_cancelled 阻断、一个请求和 cancelled 终态；审计权限为 0600。Relay 服务已关闭，临时 instance 目录已清理，独立审计文件保留。
- 命令：npm test -- --run tests/readonly-validation-task-cancel-api.test.ts tests/retailops-readonly-model-relay.test.ts tests/readonly-validation-audit.test.ts；3 个文件、29/29 通过，退出码 0。npm run typecheck 退出码 0；npm run docs:check 退出码 0（294 篇 Markdown）；git diff --check 退出码 0。
- 此处的 Product API 是任务运行/取消控制面；测试替身替代了 runContainerAgent，因此本结果证明产品调度/API 对在途合成 Relay 请求的取消与持久审计，不等于真实 Pi Agent 容器中的完整端到端取消。未发起任何 DeepSeek 请求，未使用或重置新预算，实例 39478 未产生调用。
- R4 真实模型取消因 UI 确认交互超时而失败的历史结果完整保留；不得用本次合成 Provider 结果改写成真实模型取消通过。真实模型完整审计/usage、运行中取消及跨 Session 行为仍未全部满足 #8 原验收契约。

### R6 判定

- 合成上游中断传播、取消后无新请求、同幂等键重复提交、取消终态、审计留存和临时资源清理：**合成控制验收 PASS**。
- 真实模型取消仍 **NOT RUN / BLOCKED**；#8 保持 PARTIAL / OPEN，PR #100 不据此标 DONE，不解锁 #25。

## 2026-11-29 R7：最终节点验收矩阵与范围决定

### 用户批准的验收范围

用户批准将 #8 验收定义为“真实模型任务证据 + 确定性合成产品控制测试”的组合。此范围接受原 DeepSeek 多步只读运行、工具错误回流、路径拒绝、Session 身份、fixture 哈希及审计/用量证据，并以 R6 合成测试验证任务 API/调度器/Relay 控制。该批准不把合成 Runner/队列/上游当成真实组件，也不宣称 Docker Agent 端到端取消已通过。

### 验收矩阵

| 节点                      | 证据与结果                                                                                                                                                                                                                                                                                                                                                          | 判定                                                        |
| ------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------- |
| DeepSeek 模型自主工具循环 | R4 产品入口真实任务使用 DeepSeek deepseek-flash；自主调用只读工具读取两份 fixture、读取缺失文件并接收 ENOENT、请求越权路径并接收 READ_DENIED，后续模型轮次继续完成。实际工具结果与请求链见本回执 R4。                                                                                                                                                               | PASS（真实模型）                                            |
| Fixture 与只读数据        | R4 两份 fixture 前后 SHA-256 相同；只读模式运行记录仅有 retailops_read_file 工具调用，无 Write/Edit/Bash 工具调用。                                                                                                                                                                                                                                                 | PASS（真实运行结果）                                        |
| 未授权写入能力            | Runtime Adapter 用例配置 allowedTools 仅含受控 Read，excludedTools 包含 Bash/Write/Edit/Task/MCP；SDK getActiveToolNames 精确等于 Read，getToolDefinition 对 write/edit/bash 返回 undefined。该证据证明未授权写工具未注册、模型不可用；没有把模型未尝试写入当作拒绝证据，也没有伪称收到一次真实写拒绝响应。原契约要求工具“不可用或被拒绝”，本项按“不可用”分支验收。 | PASS（工具注册边界；非真实写调用）                          |
| 真实计量与审计            | R4 两个真实任务共 12 个请求，确认 usage 为输入估算 11,219、输出 2,613 Token；峰值费用估算 $0.006501300。脱敏审计在临时实例清理后仍可查询。早期缺失 usage 的历史花费保持 UNKNOWN。                                                                                                                                                                                   | PASS（R4 实际记录；费用为本地估算）                         |
| 重复提交                  | R6 通过任务 API 重复相同 idempotency key，返回同一 runId，Runner 替身与上游只启动一次。                                                                                                                                                                                                                                                                             | PASS（合成产品控制）                                        |
| 运行中取消                | R6 任务 API/调度器向 queue stopGroup 测试替身发取消；替身销毁客户端请求，真实 Relay 实现向合成延迟上游传播 abort。审计终态 cancelled，资源清理后审计仍可查。Runner、queue 停止操作和上游 fetch 均为测试替身。                                                                                                                                                       | PASS（合成产品控制；真实 Docker Agent 端到端未通过/未验证） |
| 真实模型取消历史          | R4 UI 确认交互超时，运行最终 completed，故真实取消失败；预算已用尽，未重新发真实请求。                                                                                                                                                                                                                                                                              | FAIL（保留原始事实，不被合成证据覆盖）                      |

### 基线和已知测试失败

- 本次 git fetch 后的 origin/develop/retailops 为 49609d6f9c3a18b1c5ed023faccb76f6a2b9d987；PR #100 merge-base 与该 SHA 一致。
- 已有完整回归在该固定集成基线的证据记录 8 个失败文件、4 项失败断言和 44 项跳过；文件为五个 Hono 导入套件（cloud-goal-admission、device-nodes、routes-personal-goals、github-goals、routes-team-overview）、browser-target-policy 锁时序、pocket-features 通知文案、brand-assets PNG/ICNS 摘要。失败及基线复现证据见 RETAIL-00B-02V 回执和 /tmp/retail-00b-02v-baseline-failure-repro.log。
- R7 未重跑全量测试；本轮仅运行 R6 定向测试 29/29、typecheck、docs:check（294 篇）、Prettier 和 git diff --check，均退出码 0。已知全量失败保持 FAIL，不描述成全量通过。

### Issue #2 完成建议与状态

建议 PR #100 合并后，主控复核以上范围差异及 R01 证据，并关闭 Issue #2，说明其缺少的隔离只读真实模型运行证据已由 #8 补齐。该建议不代表 Goal、MCP、审批、Durable 或所有 Agent Runtime 能力已验收通过。当前不关闭 Issue #2。

Issue #8 同步为 REVIEW，PR #100 保持 Ready for review。真实模型取消历史失败和 UNKNOWN 费用保留；未发出新的真实模型请求。只有 PR 合并后才将 #8 正式标 DONE，并按原 DAG 核对 #25 的全部硬依赖。
