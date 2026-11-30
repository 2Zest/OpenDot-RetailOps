# RETAIL-00B-04V：独立风控 Handoff 验收回执

当前结论：IN_PROGRESS；R13 双角色合成集成通过，真实 Provider 与 256 输出上限已在隔离 UI 核验，#18 预算已批准；两次产品入口发送均被服务端拒绝，未创建 Handoff、未发起模型请求，实际双角色 Handoff 仍未验收。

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
