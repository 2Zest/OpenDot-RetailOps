# RETAIL-13A 补货计算算法验收

状态：IN_PROGRESS；N0–N4 PASS，N5（交付/Review）进行中。真实采购写入未启用，候选结果不构成采购订单。

## N0：预检与范围冻结

- Issue：#35 `RETAIL-13A | 补货计算算法`；用户已授权独立推进。硬依赖 #19、#23 均已 CLOSED/DONE；本任务不依赖 #7。下游 #36 尚未启动。
- 基线：`develop/retailops` / `origin/develop/retailops` SHA `f0b2a1bf97c68f24a6828936d05ed84f554974b5`。上游合并记录：#19 已完成；#23 实际合并 SHA `a71185311a699db7da29dbf6b8374c7c5dadd3ae`。
- 输入版本：原 Plan `RETAIL-13A-PLAN.md` blob `a43973d4ea0c100e8fdd8659c95dc39b290a230d`；批准 PRD blob `8e6ad021ad6344461407cecea21da8d8b28fa28e`；`DECISIONS-PENDING.md` blob `68c134897483b1ed04ad1263b0c5f7fbc351b1de`。
- Worktree：`/home/szz_user/projects/OpenDot-RetailOps-13A`；分支 `feat/retail-13a`；基线时干净。
- 环境：Ubuntu 24.04.1 LTS / x86_64 / Node `v24.22.3` / npm `11.19.1`。
- 源码边界：#23 的预测结果 `valueMeaning=PROVIDER_NORMALIZED_SALE_AMOUNT`，不能当作件数或重量；#19 商品单位由 `baseUnitCode` 固定。实现必须拒绝未经单位映射的归一化预测。

### 冻结的文件范围

| 路径 | 操作 | 目的 |
|---|---|---|
| `apps/retailops/src/domain/replenishment/replenishment.ts` | 新增 | 纯补货输入/候选 schema 与确定性算法 |
| `apps/retailops/test/unit/domain/replenishment/replenishment.test.ts` | 新增 | 公式手算及 Issue T01 边界测试 |
| `docs/retailops/acceptance/RETAIL-13A.md` | 新增/更新 | 节点与验收回执 |

未列路径只读；不改依赖、lockfile、数据库、宿主 Runtime、路由、采购接口、PRD、DAG 或原 Plan。

### N1：公式冻结

采用无默认值的显式输入公式，结果仅为不可直接执行的建议候选：

- 输入需求必须是有来源标记、证据引用且单位与商品 `baseUnitCode` 一致的日需求量；当前公开数据归一化金额结果不符合此输入合同。
- 供应提前期 `L` 与安全库存覆盖天数 `S` 均由调用方显式提供，不设默认值。`L`、`S` 均为非负整数。
- 预计提前期需求 `D_L = 日需求量 × L`；安全库存 `SS = 日需求量 × S`；目标量 `T = D_L + SS`。
- 覆盖量 = 当前 `availableToSell` + 预计在 `L` 天内到达的已确认在途量；不可售量和已预占量不作为可用供给。
- 容量余量 = 最大物理库存容量 − 当前物理在手 − 全部已确认在途量。建议量 `Q = min(max(T − 覆盖量, 0), max(容量余量, 0))`，不做隐式单位换算或舍入。
- 缺少供应商/可靠需求/单位匹配/容量，或输入非法时，不返回候选；Q 为零时返回 `NO_ACTION`。容量截断须明确标为受限候选，不能伪装为已满足需求。

## 检查命令

- `npm --prefix apps/retailops run build`
- `npm --prefix apps/retailops run typecheck`
- `npm --prefix apps/retailops test`
- `npm run docs:check`
- `git diff --check`

本任务离线且纯函数；不启动服务、模型、Agent、MCP 或容器，不接真实采购端。


## N1–N3：公式、实现与候选输出

- N1 PASS：按本文“公式冻结”手算，样本日需求 2 个/日、提前期 3 天、安全库存 2 天，提前期需求 6、安全库存 4、目标 10；当前可售 3、提前期内到货 2，未限额建议 5。晚于提前期的已确认在途 5 不计入到货时可用量，但占用容量。
- N2 PASS：新增纯函数及严格输入/输出 schema；数量使用 BigInt 固定小数位计算，不做浮点近似或隐式舍入。负数、负提前期、单位错配及输入 schema 不符均返回 BLOCKED 且 candidate=null。
- N3 PASS：候选包含来源证据引用、提前期、安全库存、覆盖量、容量余量、限制因素和假设；零需求返回 NO_ACTION；库存容量截断明确标 CAPACITY_LIMITED。结果只是建议，不执行采购。
- #23 当前预测字段含义为归一化销售金额，不能满足物理单位日需求合同；本任务不集成或换算该预测。测试使用显式标记的合成物理量 fixture，不代表真实业务需求数据。

## N4：测试与回归

| 命令 | 退出码 | 结果 |
|---|---:|---|
| npm ci --prefix apps/retailops | 0 | 使用已有包锁；安装输出报告 3 项依赖审计警告（2 moderate、1 high），未执行修复或升级 |
| npm --prefix apps/retailops run build | 0 | 通过 |
| npm --prefix apps/retailops run typecheck | 0 | 通过 |
| npm --prefix apps/retailops test | 0 | 19 个文件，182/182 通过 |
| npm run docs:check | 0 | 293 份 Markdown 通过 |
| git diff --check | 0 | 通过 |

修订记录：首次类型检查发现测试中对窄类型 fixture 的不当直接赋值，改为构造变体输入后通过。首次完整测试的十进制样例容量余量预期算错；按 20 −（0.5 当前物理库存 + 0.7 确认在途）修正为 18.8，再次全量通过。未删除或弱化断言。

工具限制：Prettier 未能离线运行，当前 worktree 无根 node_modules，npm 缓存也无锁定的 Prettier 3.8.3；未新增/升级依赖。相关 TypeScript 使用仓库现有风格并通过 build/typecheck。

## 三层语义总检

| 对齐层 | 结论 |
|---|---|
| 已批准 PRD / 总体计划 | PASS：只做 V1 单店补货纯算法；不外推公开归一化数据、不连接采购写端、不改变 DAG |
| Issue #35 / 原 Plan | PASS：覆盖建议量、提前期、安全库存、在途、容量、零需求、负数、缺供应商与手算验证 |
| 节点验收 | PASS：N0–N4 有对应输入、手算、测试及退出码；N5 尚未创建 PR，整体保持 IN_PROGRESS |

## 尚未验证

- 没有验证真实商店、真实供应商或采购接口；没有将 FreshRetailNet 的归一化销售金额转换为件数/重量。
- 服务水平统计法、采购最小包装/数量步长、营业日提前期、容量业务定义均未由本 Issue 默认；未来如需引入须有明确政策/单位输入及独立审批。
- #13B（GitHub Issue #36）仍处于 BACKLOG；本 PR 不解锁或启动下游。
- 纯函数只校验必需的 evidenceIds、来源类型和单位结构，不查询证据库或认证证据内容；候选不等于可执行。后续适配器/用例必须独立核验数据快照与证据来源。

## N5：PR 与交付状态

- 实现提交：`4c3aeb2c92ac297784dc1f6e0793c75eef0b3c18`。
- PR：[#101](https://github.com/2Zest/OpenDot-RetailOps/pull/101)，目标 `develop/retailops`；创建时 head 为上述实现提交。
- PR 保持 Open，等待主控 Review；Issue #35 仍 Open，未标记 DONE。

## PR #101 R1 审查修订（2026-11-29）

- R1 代码与验收回执修订提交：60c22bec0990bdd566392a3aed85233f85bd8e37。

- 新增在途记录 ID 唯一性校验；重复 ID 返回 BLOCKED / DUPLICATE_IN_TRANSIT_ID，不生成候选。
- 补货输入数量沿用临期测算与仿真器资源界限：最多 128 位有效数字、小数最多 18 位。预检覆盖日需求、容量、库存分区及全部在途记录，并在输入 schema / 库存守恒校验之前拒绝超限值，避免无界输入进入 BigInt。
- 新增重复在途 ID、10,000 字符超长数量、指数格式非法数量和 19 位小数回归测试。
- 首轮回归发现新增预检读取了预测/容量对象而未取 value 字段，导致相关超限测试失败；修正字段提取后全量复测通过。未弱化或删除断言。

| 命令 | 退出码 | 结果 |
|---|---:|---|
| npm --prefix apps/retailops run build | 0 | 通过 |
| npm --prefix apps/retailops run typecheck | 0 | 通过 |
| npm --prefix apps/retailops test -- --reporter=dot | 0 | 19 个文件，185/185 通过 |
| npm run docs:check | 0 | 293 份 Markdown 通过 |
| git diff --check | 0 | 通过 |

本修订只改动原算法、对应测试及本验收回执，不改变公式、依赖、锁文件、数据库、路由或下游状态。
