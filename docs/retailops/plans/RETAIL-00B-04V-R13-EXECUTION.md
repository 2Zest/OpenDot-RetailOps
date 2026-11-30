# RETAIL-00B-04V R13：执行范围冻结

状态：N0 完成；R13 已授权确定性产品集成测试。真实模型调用须另行冻结预算并取得确认。

## 基线与依赖

- 分支 codex/retail-00b-04v-r13；worktree /home/szz_user/projects/OpenDot-RetailOps-00B-04V-R13。
- 集成基线及 origin/develop/retailops：70c69861d781890fad3162ce25c7f95497bfd305（PR #98 merge SHA）；worktree 干净。
- Node v24.22.3、npm 11.19.1，根 npm ci 退出码 0。
- #7、#11、#16 均已 DONE/合并；#16 merge SHA 同上。仅处理 #18，不启动/解锁 #28。
- Issue 要求独立双角色、冻结输入 digest、正常 Handoff、越权写拒绝、错误/取消/uncertain 不误报完成。R13 明确授权补确定性产品测试。

## 文件与运行冻结

仅允许：本 Execution Plan、docs/retailops/acceptance/RETAIL-00B-04V.md、tests/bot-handoff-two-role-http.test.ts。禁止改 Runtime、路由、数据库、共享 helper、依赖、lockfile、既有断言、DAG 和生产权限。

测试复用正式 Product API/Node Durable/Pi Harness 与现有合成 HTTP fixture。临时 HOME、SQLite、Workspace、Session/Task、IPC、非敏感 fixture 均独立，loopback 动态端口，测试后只清理自身目录。不访问原 Home 或现有运行实例。

## 验收

1. 建立 profile ID、identity、Workspace、Runtime Grant 不同的分析角色与独立审查角色。
2. 通过正式 Group/Handoff API 运行父 Handoff，冻结结构化输入及 digest，再通过原 delegation API 向审查角色传递结构化任务。
3. 记录两角色各自的 Native Session/Submission/Task、权限和 Trace，验证结果回流、上下文隔离、幂等重放及非成员目标拒绝。
4. 两角色均无写能力；审查角色不能从父任务获得额外工具权限。错误/超时/取消/uncertain 的不误完成证据可复用原契约定向套件，不修改其断言。
5. 定向命令：npm run build；npm run typecheck；npm test -- --run tests/bot-handoff-two-role-http.test.ts；npm test -- --run tests/bot-handoff-http.test.ts tests/bot-handoff-controls.test.ts tests/bot-handoff-security.test.ts tests/bot-handoff-recovery.test.ts tests/bot-handoffs.test.ts；npm run docs:check；git diff --check。记录退出码和实际通过数；不自动豁免新失败。

合成 Provider 仅控制模型响应，不能 mock Handoff、权限、SQLite 或 Runtime。真实模型不用于证明权限边界；合成通过后另行冻结 #18 独立预算和隔离 UI 配置，未批准前不发真实请求，不借用 #25/#16 预算。

三层对齐：总体计划要求复用原 Durable/Handoff/Trace；Issue 要求角色隔离与失败安全；N0 将改动限制为一个测试文件及文档。未通过全部验收节点不得报告 PASS/DONE。


## R13 预算及运行状态补充（2026-11-30）

- 用户已另行批准独立 #18 DeepSeek Flash 预算：最多 4 次上游请求、8,000 输入 Token 估算、1,024 输出 Token、单次上限 256、零自动重试；不借用其他 Issue 预算。
- 隔离 Provider UI 核验 URL https://api.deepseek.com/anthropic、模型 deepseek-flash 和已保存的输出上限 256；密钥未读取。
- 群组角色授权最小化为 Miniclaw 3 次 + Reviewer 1 次，两者仅有空工具能力列表，工作区读取与私有成果创建均未授权。
- 本轮产品入口的两次发送均在 Handoff 建立前被服务端拒绝；回读数据库为 0 用户消息、0 Handoff、0 模型请求。此为产品入口阻塞，不修改原验收条件；先诊断具体拒绝原因，不作第三次重复提交。
