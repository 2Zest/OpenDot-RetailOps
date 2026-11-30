# RETAIL-00B-04V：独立风控 Handoff 验收回执

当前结论：IN_PROGRESS；R13 N0 完成，既有定向回归通过；新增双角色验收和真实模型验证尚未完成。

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

## 真实模型与未完成项

以上运行全部是合成 Provider 确定性证据，不等于真实模型自主决定 delegation。R13 没有给 #18 指定真实模型调用额度；不得借用 #25/#16 的额度或凭据。真实模型验收仍需单独批准预算并配置隔离 Provider，未完成前 #18 保持 OPEN/IN_PROGRESS，#28 不解锁。
