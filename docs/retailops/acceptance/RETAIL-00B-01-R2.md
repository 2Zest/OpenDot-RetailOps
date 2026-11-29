# RETAIL-00B-01-R2：受控模型 Relay 阶段验收回执

## 当前结论

**PARTIAL。** Relay 并发控制、usage 统计、Pi SDK 协议适配和 Docker 生命周期已完成定向修订；合成上游的自动化、构建、类型检查及隔离容器冒烟通过。全量测试仍有 8 个已记录的基线失败文件。尚未通过隔离产品入口向 DeepSeek 发起真实模型调用，因此 #8 的模型自主多步只读验收仍为 **BLOCKED / NOT_RUN**。

- PR：[#100](https://github.com/2Zest/OpenDot-RetailOps/pull/100)，目标 `develop/retailops`。
- 本轮修订起点：`f22c078c809c297202ea6043f361ff1a0e42e033`。
- 集成基线：`f0b2a1bf97c68f24a6828936d05ed84f554974b5`。
- Worktree：`/home/szz_user/projects/OpenDot-RetailOps-00B-01-R2-RELAY`。
- 修改范围：Relay 脚本、宿主 Relay 类型适配、Relay 定向测试及本回执；未改 Runtime 权限策略、Dockerfile、依赖、lockfile、全局网络配置、数据库或业务功能。

## PR #97 原始阻塞快照（历史证据）

PR [#97](https://github.com/2Zest/OpenDot-RetailOps/pull/97) 的历史 HEAD 为 `c72cb31d4166234d77d31f465a9e88c06be00fac`，唯一文件为本回执。其 N0 结论仍作为阶段证据保留，事实如下：

- 初始基线 `a3bfec05308f2e94e52324525de7f24156883a1a`；Issue #8 Plan blob `926fc3eea7ca7038bf0de9ea2ad93f6610da343d`。
- 已核对 #7 验收镜像：`retailops/miniclaw-agent:00f`，Image ID `sha256:3be6d22242492c2eb5d57be1774e6200e767c0b49a858680d0ff4abe09c311e5`，linux/amd64，OCI revision `a71185311a699db7da29dbf6b8374c7c5dadd3ae`。Live Source 为 `8e30401dd7936ecbd77714803e1fa7bcee9d861d`，Runner src/prompts 清单 SHA-256 为 `596fa16337380701efa0bef16a91aa644fd0acd59fad50ea6f6e8208917084f7`。
- 当时的三个 fixture 仅作静态哈希核对：`fixture-a.json` 为 `48fe0d820087ee0747cc8795f0d36355790b1f77224802e80319186172b97e6f`；`fixture-b.json` 为 `39e5809bb7f079327dde42c0df4fad5c4269eeaa44afef8450bbfd4b63cde900`；`evidence-example.md` 为 `3a575ed844941af41fe1f4a1bf20d646bf2b2f004a487c34abe18af07f2db6bd`。这不是模型读取或运行前后哈希验证。
- 当时没有受控 Provider Relay/Gateway；只读 Agent 连接 Docker `Internal=true` 网络，Relay/模型请求均未启动。没有读取或导出凭据、访问原 Home、创建 Agent Session 或调用 Provider API。因当时 Provider 主机和模型 ID 未确认，真实模型节点 BLOCKED。
- PR #97 的历史文档检查为 `npm run docs:check` 292 份通过、`git diff --cached --check` 通过（均退出码 0）。它提出的安全边界包括固定 Provider 目标、Internal Agent 网络、短期任务令牌、TLS/请求限制、无自动重试、脱敏审计和 fixture 专属验证。

本回执下文记录上述 N0 阻塞之后的实现与验证，因此与 PR #97 内容构成连续历史，不将原静态 fixture 核对改写成真实运行证据。覆盖完整后，关闭旧 PR #97，避免相同回执路径重复合并；Issue #8 继续保持未完成。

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

全量失败文件与 #7 N5 已在基线及 PR 定向复现的已知签名一致：`cloud-goal-admission`、`routes-personal-goals`、`device-nodes`、`github-goals`、`routes-team-overview` 五个 Hono 导入失败；`browser-target-policy` 跨进程锁 150ms 时序断言；`pocket-features` 通知文案断言；`brand-assets` PNG/ICNS 摘要断言。历史基线对照记录见 `docs/retailops/acceptance/RETAIL-00F-N2-N6.md`。本次不改这些源码/测试或图标，不把全量退出码 1 描述为通过，也不扩大已批准基线例外。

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
- 产品实例须使用专属 worktree 数据目录、loopback 端口、专属 internal 网络、独立 SQLite/Session/IPC 和 #7 专用 fixture；不得访问原 Home。用户安全录入凭据之后才可执行真实模型验收。当前报告不标记 #8 完成，Issue 保持 OPEN/IN_PROGRESS，#16 保持 BLOCKED，DAG 不变。

## 后续

1. 完成 docs:check、格式与 diff 检查并提交本报告及当前四个 Relay 文件到原 PR #100。
2. 确认 PR #100 已完整包含 PR #97 的上述 N0 阻塞历史后关闭 PR #97（不合并重复文件，不关闭 Issue #8）。
3. 待用户撤销/轮换此前暴露的凭据，并从隔离产品 UI 注入新凭据后，执行真实模型多步只读验收。只有真实运行证据通过，才能评估 #8 是否完成。

日志与截图：本轮真实 Docker 冒烟无截图；自动化测试由命令行 Vitest 输出保留在本地会话，没有提交包含敏感环境信息的日志。
