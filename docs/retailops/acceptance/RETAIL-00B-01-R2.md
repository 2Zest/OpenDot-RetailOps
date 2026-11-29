# RETAIL-00B-01-R2：受控模型 Relay 阶段验收回执

## 结论

**PARTIAL。** Relay 最小实现与定向自动化测试通过；真实 Provider/模型调用、产品入口多步工具验证、取消与重复请求的真实运行验收尚未执行。未启动 Docker 容器，也未读取或使用任何凭据。

## N0：基线、环境与范围

- 仓库：`2Zest/OpenDot-RetailOps`
- 分支：`feat/retail-00b-01-r2-relay`
- 基线与 `origin/develop/retailops`：`f0b2a1bf97c68f24a6828936d05ed84f554974b5`（2026-11-29 核验一致）。
- Worktree：`/home/szz_user/projects/OpenDot-RetailOps-00B-01-R2-RELAY`；初始干净，执行前未发现未提交用户改动。
- 本轮代码提交：`2a653f21bef4b883505d983190f2df01892e10c0`；验收回执随独立文档提交一并进入 PR。
- 环境：WSL2 Linux x86_64；Node.js `v24.22.3`；npm `11.19.1`；Git `2.43.0`；Docker Desktop daemon `29.9.3`（Linux/amd64）。GNU Make 未用于本轮定向检查。
- 已有验证镜像只读核对：`retailops/miniclaw-agent:00f`，Image ID `sha256:3be6d22242492c2eb5d57be1774e6200e767c0b49a858680d0ff4abe09c311e5`，linux/amd64。没有重新构建或拉取。
- 本轮允许路径：
  - `src/container-runner.ts`
  - `src/readonly-validation-model-relay.ts`
  - `scripts/retailops-readonly-model-relay.mjs`
  - `tests/readonly-validation-model-relay.test.ts`
  - `tests/retailops-readonly-model-relay.test.ts`
  - 本验收回执
- 未修改依赖、lockfile、Dockerfile、运行时权限策略、原有模型 Provider 配置、PR #97/#98、数据库或全局网络设置。

## Provider 协议、模型与价格核验

DeepSeek 官方 Anthropic-compatible Messages 配置为：

- Provider API：Anthropic Messages（Pi `anthropic-messages`）
- Base URL：`https://api.deepseek.com/anthropic`
- Model ID：`deepseek-flash`（当前映射 DeepSeek-V4.1-Flash-1017）
- 认证字段：API Key（上游请求使用 `x-api-key`）

DeepSeek 官方文档确认 `deepseek-flash` 支持 Anthropic API 与客户端工具调用；多轮工具调用须带回完整历史和匹配的 `tool_use`/`tool_result`。流式请求的最终用量来自 `message_delta.usage`，不能把 `message_start.usage` 再相加。[Anthropic API](https://api-docs.deepseek.com/guides/anthropic_api/)、[Tool Calls](https://api-docs.deepseek.com/guides/tool_calls/)

按 2026-11-29 官方峰值价格，未命中缓存输入为 `$0.30 / 1M tokens`，输出为 `$1.20 / 1M tokens`。本轮受控上限为 12 个上游请求、累计输入 20,000 tokens、累计输出 4,000 tokens；按峰值单价计算的费用上限为 `$0.0108`。该值是保守预算上界，不是实际账单。[官方价目表](https://api-docs.deepseek.com/quick_start/pricing/)

## Relay 实现边界

- 只有可信宿主在 `readonly_validation` 任务中显式启用 `MINICLAW_READONLY_VALIDATION_MODEL_RELAY=true` 才启动任务级 Relay；DeepSeek 在该模式下未启用 Relay 时拒绝直接访问。
- Agent Runner 仍只连接已验证的 Docker `Internal=true` 网络。单次 Relay 容器额外连接一个专用 egress bridge；不发布宿主端口，不登录 Registry，不修改全局网络。Relay 镜像仍固定 N1 已核验 Image ID。
- 上游固定为 `https://api.deepseek.com/anthropic/v1/messages` 与 `deepseek-flash`。仅允许 HTTP `POST` Messages；TLS 默认校验开启；容器代理变量清空、禁用 Node 环境代理；手动拒绝重定向、任意 `CONNECT`、`Upgrade`、未知路径/模型/工具及 DeepSeek 服务端工具。
- 只允许 `retailops_read_file` 客户端工具；拒绝 MCP/服务端工具声明，校验历史工具调用与结果 ID，拒绝未授权工具及重复请求。Pi SDK 的 API Key 认证头已从锁定 Anthropic SDK 源码核实为 `x-api-key`，Relay 只接受该 API Key 头，不接受并存的 Bearer 头。Relay 不向上游自动重试；网络结果不确定或 usage 缺失时锁定本次 Relay，不继续发起请求。
- 密钥仅从隔离 Provider 配置读取，经宿主写入任务专属 `0400` 临时文件，再只读挂载到 Relay；密钥不进入 Docker 参数、环境变量或日志。Runner 仅获得短时任务令牌。结束时移除 Relay、专用 egress 网络及临时密钥文件，清理/审计失败则任务失败。
- Relay 审计只保留请求编号、token 用量、峰值费用估算、模型 ID 和阻断原因，不记录 Prompt、Provider 响应内容或凭据。

## 自动化验证

| 命令                                                                                                                                                                                                                        |                                                                             结果 | 退出码 |
| --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------: | -----: |
| `npm test -- --run tests/retailops-readonly-model-relay.test.ts tests/readonly-validation-model-relay.test.ts`                                                                                                              | 2 个文件，18/18 通过；使用合成响应与 Docker 命令替身，不是真实 Provider/容器测试 |      0 |
| `npm run typecheck`                                                                                                                                                                                                         |                              根 TypeScript 与 Personal Agent TypeScript 检查通过 |      0 |
| `node --check scripts/retailops-readonly-model-relay.mjs`                                                                                                                                                                   |                                                                     语法检查通过 |      0 |
| `npx prettier --check src/container-runner.ts src/readonly-validation-model-relay.ts scripts/retailops-readonly-model-relay.mjs tests/readonly-validation-model-relay.test.ts tests/retailops-readonly-model-relay.test.ts` |                                                                     格式检查通过 |      0 |
| `git diff --check`                                                                                                                                                                                                          |                                                                             通过 |      0 |

定向测试覆盖固定上游和模型、密钥不进入 Docker 参数/审计、路径与网络边界、未授权/服务端工具拒绝、获准工具往返及后续请求、重放/并发/请求预算、token/峰值费用限制、重定向拒绝、SSE 最终 usage、取消、usage 缺失与网络不确定时锁定。没有运行全量测试或完整产品构建。

## 产品运行与 #16 网络拓扑

- 本轮未创建 Relay/Agent 容器、未启动独立产品服务、未调用真实模型；因此真实模型自主多步读取、缺失文件错误回流、非授权调用、实际用量/成本、取消和会话持久化均为 **NOT_RUN**。
- 本机未发现本轮新启动的 Relay 容器。固定镜像仅被只读 inspect。
- #16 Node Product Durable 代码路径使用宿主 Node/Pi Provider base URL，未发现其代码要求 Docker `readonly_validation` Relay，也没有 Relay 绑定；因此 #8 Relay 不是 #16 的代码级或 DAG 硬依赖。宿主真实网络出口未验证。本轮未通过宿主直连绕过安全边界，#16 的真实 Run/checkpoint/restart 仍为 **NOT_RUN/BLOCKED**，等待其隔离模型访问策略与凭据条件。

## 阻塞、敏感信息与后续

- 当前真实模型阻塞：尚未在本隔离实例的 Provider 安全配置界面写入轮换后的凭据。此前聊天中曾出现一段密钥样式字符串；本次未读取、未使用、未写入文件或日志。请在 DeepSeek 控制台撤销/轮换该凭据，并只在隔离实例配置页面的 API Key 字段输入新密钥，不要再发送到聊天。
- 隔离 Provider 页面应填写上面的 Base URL、`deepseek-flash` 和 API Key 字段。注入后才可继续产品入口的真实模型验证；如 Relay 网络或 Provider 返回异常，保留真实失败并停止，不自动重试。
- 原始 #8 验收尚缺真实模型多步工具运行，不能把本回执标为 PASS 或完成。PR #97 继续保留原阻塞证据，未改动。
- PR #98 继续保留原阻塞证据，未改动；#16 不认领，不修改 DAG。
- #17 已由 PR #99 合并，Issue 为 CLOSED/DONE，merge SHA `f0b2a1bf97c68f24a6828936d05ed84f554974b5`。Project #2 状态最后成功回读仍为 Review；Project 写入因当前 GitHub 授权不含 Projects scope 失败，未声称同步完成。
- #35 本轮未认领；当前优先推进 #8 真实模型验收。
