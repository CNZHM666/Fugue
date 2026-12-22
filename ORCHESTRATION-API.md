# Fugue 目标与执行接口

供前端接入。沿用现有 api()、root、revision、授权账号和项目切换检查。下列字段都是新增返回值或可选参数，历史记录可能缺少。缺失值显示为“未知”或隐藏。

## 草稿

POST /workflow 传 op 为 outline-goal。返回的 steps 仍为标题数组，hints 与其顺序一一对应。

| 字段 | 用途 |
| --- | --- |
| hints[i].taskId | 执行单元 UUID，拖动、改名、切换模型时保留 |
| hints[i].needs | 前置执行单元 UUID 数组，空数组表示无前置任务 |
| hints[i].dependsOn | 兼容旧客户端的下标数组，存在 needs 时以后者为准 |
| hints[i].items / workItems | 展示要点与完整要点。编辑时同步更新，提交优先使用 workItems |
| hints[i].area | 建议修改范围。新智能目标缺少范围时按顺序执行 |
| hints[i].locations | 规划工具明确上报的文件路径和内容哈希。提交时原样传回 |
| hints[i].history | 同领域历史样本，可能缺失。expected 为每次成功的预计非缓存 Token |
| preview | executionUnits、workItems、assignments、review、estimatedUncached。只描述本次响应。局部重写时请在合并后重算 |
| local | true 表示本次没有调用规划模型，不应记录新的 planId |

手动新增执行单元请用 crypto.randomUUID()，依赖只引用叶子任务。提交前将编辑后的依赖写回 hint.needs，不要独立维护两套下标。跳过或删除前置项需显式处理所有后继。局部替换时保留原任务身份和外部依赖，新增节点使用新 ID，重新连接后继。遇到缺失、重复或循环依赖，后端拒绝提交并保留原计划。

## 本地重新分配

POST /workflow 传 op 为 route-goal。沿用原 outline-goal 请求的 root、revision、title、assignment、pool、mode、files、readOnly、review、acceptance，设置 smart 为 true，另传完整 steps 数组。每项形如

```json
{
  "title": "实现接口",
  "depth": 0,
  "assignment": "",
  "hint": {
    "taskId": "258189f7-cdb1-45a8-9736-95b8620195e3",
    "needs": [],
    "level": "medium",
    "domain": "backend",
    "items": ["保留已有返回字段"],
    "area": "lib/api"
  }
}
```

assignment 非空且 dynamic 不为 true 表示手动固定。使用返回的 hints 更新分工，保留原始标题、工作项、验收条件、固定配置及历史 planIds。不要把自动推荐模型写成手动固定。旧客户端的重新分配请求也走本地路径。

首次规划可传 routingPolicy 为 local，让规划模型只做语义拆解。节省模式未指定规划模型、没有锁定任务时默认使用该策略。明确的单文件微调可直接返回本地草稿。Plan、Goal、附件、历史引用和局部重写保留各自流程。

## 保存与执行

POST /workflow 传 op 为 goal。沿用原步骤对象、hint、assignment、dynamic，保留 planIds。新客户端明确传 smart 布尔值，手动模式也可传 schema 为 2。验收条件通过 acceptance 数组保存，前端无需再创建“约束”行。POST /state 的 goals 返回 id、title、acceptance。旧计划仍从原有条目读取。

parallel 为 false 时保留依赖并串行执行。普通文件夹需显式传 parallel 为 true，提供明确的依赖关系和互不重叠的 area 路径，才可在独立副本中并行。并行上限为 1、直写或普通文件夹开启完全访问时保持串行。

总控模型按需开启，显式传 conductor 为 true，或在目标中明确请求动态委派。普通执行单元无需开启。POST /planning-policy 支持 maxSubtasks（0 至 8）和 subtaskTokens（0 至 10000000，0 表示不设 Token 阈值）。阈值按已经上报的消耗判断是否接受下一次派发，无法中止单次调用内的超额。缺少计量时，启用阈值后暂停后续派发。

## 运行详情

POST /detail 传 id。沿用原有 stages、turns 和 verification。

- stages 增加 taskId、needs、waitingFor、workIds、state、current、outcome、elapsed、rework、handoff、contextMetrics。state 为 pending、waiting、finished 或运行实例的当前状态。finished 仅代表该步骤结束，验收结论看 verification。
- handoff 包含 taskId、tree、files、inspected、checks、contracts、outputs、decisions、remaining、workIds、claimedComplete。claimedComplete 是模型声明，不能标为独立验收通过。checks 记录原轮版本，旧版本不可直接作为当前通过证据。
- contextMetrics 包含 estimatedTokens、tokenBudget、over、saved、sharedSaved、handoffTokens、locations、direct、inherited、reused。saved 和 sharedSaved 是字符估计，不能当成节省金额。locations[].current 表示派发时版本是否一致。
- rework 包含 targets 和 issues。dynamicSubtasks 通过 parentId、index 关联父任务，提供实际调用记录、交接与可用的 meter。
- report 汇总 planningCalls、executionUnits、executionCalls、reviewCalls、subtaskCalls、meteredSubtasks、missingPlans、retries、failovers、reusedSessions、budgetOverruns、currentChecks、audit 和 usage。调用数按 CLI 轮次统计，单个 CLI 内部可能发起多次模型请求。
- planningMs、executionMs、reviewMs 为各阶段调用时间区间的并集。activeMs 为运行实例活跃时间，不含生成草稿和用户确认时间。otherActiveMs 还包括启动、准备、合入等开销，不应单独标为排队时间。
- report.usage.total 为已上报的 Token 合计，missing 大于零或 missingPlans 大于零时标为部分数据。uncached 仅在关联调用的缓存计量完整时显示。不同提供商的输入和缓存统计口径可能不同。不要据此推算人民币费用或节省比例。
- POST /statistics 的小时聚合新增 subtasks、reviews。POST /project-usage 的调用明细增加“子任务”阶段。不要把 report 和原 usage 数字再相加。

