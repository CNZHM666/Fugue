# 主 Agent 真实 CLI 对照测试

这些命令会调用当前项目主 Agent 所在的 Codex 账号，消耗真实额度。脚本不属于 npm test。每次运行只测一个场景。逐个运行，避免多次测试共享同一个额度窗口时难以解读。

```powershell
node benchmarks/main-agent/run-live.mjs --live inspect
node benchmarks/main-agent/run-live.mjs --live auto gpt-6.2-sol~low
node benchmarks/main-agent/run-live.mjs --live self gpt-6.2-sol~low
node benchmarks/main-agent/run-live.mjs --live team gpt-6.2-sol~low
node benchmarks/main-agent/run-live.mjs --live dynamic gpt-6.2-sol~low
```

- inspect 用选中的主模型做空历史问答，检查源码工具调用、行号和工作区状态。
- auto 允许主 Agent 为两份文档自行选择分工。看实际结果后，再选择 self 或 team 作对照。
- self 明确要求自己完成并关闭动态委派。team 要求两个不同模型协作。两个模型在初始方案中分工与执行中动态派发要分开统计。
- dynamic 要求主 Agent 在隔离任务中调用一次 `fugue_dispatch_subtask`，只有实际完成了动态子任务才通过。执行用例额外检查原对话的运行结果和相同请求的去重。
- 如果要同时测试等待确认后的执行，可以在 team 或 dynamic 命令末尾加 `--confirm-docs`。仅对标题匹配这两个目标文件的相应两步或一步方案模拟一次普通确认。报告用 autoStart 和 confirmed 区分触发方式。权限审批不会被脚本代签。

每次都从 Fugue 工作区复制应用源码、文档、脚本和测试到临时 Git 仓库，用空任务列表和独立的 Fugue 数据目录。脚本通过本地 MCP、项目对话、调度和任务引擎调用已配置的 CLI，不操作桌面界面，不将结果合入原项目。执行对照使用均衡模式、工作区写入及自动审批、自主执行、并发 2、单账号、至少 5% 额度保留。除 self 外执行期间最多允许追加 1 个子任务。

报告位于 `out/benchmarks/main-agent/`，可能含本机路径和模型原文。成功后清理临时项目，失败时保留供排查。计时从提交对话到收到回答或任务退出运行状态，排除复制、登录探测和最后的额度查询。Token 按 CLI 回传值累计，缓存命中已包含在输入内。未上报的用量记为缺失。账号剩余额度是窗口快照，存在取整、刷新延迟和其他活动影响，不能按 Token 直接折算。

## 对照与委派验收

每个调用的 `timing` 记录启动、首次响应、命令和修改耗时，动态子任务的 `setupMs` 从创建子任务计至启动 CLI，已计入该调用的启动耗时。工具记录的 `durationMs` 是本地 MCP 请求从进入调度桥到返回结果的时间。派发时长覆盖子任务和合入过程，可与父任务执行重叠。父子耗时、启动耗时和工具耗时不能直接相加。`runtimePermissions` 区分请求的沙箱和 CLI 回报的实际权限。`sourceStats.previewLines` 仅统计首轮项目资料提供的源码行数。

用 node benchmarks/main-agent/compare-live.mjs before.json after.json 比较同一任务的两份原始结果。脚本核对任务正文、主模型、强度、模式、权限设置和委派上限，并交叉校验逐轮计量、各次调用、任务反馈及全流程统计。结果中的变化量按本次减基线计算。子任务的实际模型和强度需结合调用记录核对。

动态测试分别报告 finalVerified 与 delegationVerified。前者检查两份最终文档，后者要求只有一次逻辑委派，子任务独立交付目标文件、成功合入，且最终正文与子任务版本一致。遇到父任务补写时，保留最终文件的验收结果，并将委派验收记为未通过。旧记录没有第二项时标为未知。

## 跨账号接力

以下三个场景要求项目已配置两个独立的 Codex 账号，备用账号已获接力授权，项目允许换号。默认沿用项目主模型和推理强度。仅在临时测试进程中标记原账号触发限额，实际请求通过真实 CLI 发送，不消耗完账号余额。

```powershell
node benchmarks/main-agent/run-live.mjs --live relay-chat
node benchmarks/main-agent/run-live.mjs --live relay-work
node benchmarks/main-agent/run-live.mjs --live relay-plan
```

- relay-chat 在 A 留下随机标记，让 B 通过历史回答并查询源码。
- relay-work 用 A 新建一行测试文件，B 按追问把上一轮答复中的编号写入第二行。检查文件范围、账号、模型和推理强度。
- relay-plan 在规划前模拟 A 耗尽，由 B 实际查阅项目并生成说明文档的方案。

记录中 A、B 仅用于区分测试发起账号和候补账号。测试副本开启工作区自动审批，禁用自动启动与动态委派。用户项目的授权和设置保持原样。
