# Fugue

Fugue 是在浏览器里使用的本地开发工作台。每个 Git 项目用一份 `PLAN.md` 保存大纲，节点可以交给本机安装的 Codex、Claude Code 或 Antigravity CLI 执行。打开右侧抽屉即可查看任务上下文、终端和 Git 差异，确认后生成一个提交。

## 启动

需要 Node.js 22.13+、Git 2.38+ 和至少一个已在终端登录的 Agent CLI。仓库需要已有提交，Git 需要配置提交身份。

```sh
npm ci
npm start
```

打开 [本地工作台](http://127.0.0.1:4317)。在 Fugue 目录运行 `npm start -- "/path/to/repository"` 可打开其他仓库，也可以在页面按 Ctrl/Cmd + K 输入仓库根目录。端口可通过 `FUGUE_PORT` 调整。

## 从大纲到提交

1. 双击任务文字编辑，或用顶部 Markdown 编辑器改整篇文档。选中一行后按 Tab / Shift + Tab 调整层级。行首三角折叠子树，圆点聚焦分支。
2. 在任务开头填写 `@codex`、`@claude` 或 `@antigravity`，点击运行或按 Ctrl/Cmd + Enter。顶部快捷框会先把任务放进收件箱，再派发。
3. 默认在独立 Git worktree 执行。上下文来自祖先、约束、已合并兄弟节点摘要和显式的 `#节点标题`。抽屉支持日志、Diff、停止、纠正和继续执行。收到 session ID 后，后续轮次会交给对应 CLI 恢复。
4. 点击「确认合并」后，Fugue 先计算合并树，再将一个提交快进到任务启动时所在的分支，随后清理工作区并写回摘要。遇到冲突时保留现场，可点击「生成冲突修复方案」并再次审查。
5. 临时改动可勾选「直写模式」。它要求代码工作区干净，会把变更直接写入当前目录。归档会保留改动；提交前应检查整个差异。隔离任务可以重置本轮改动。

## 串行开发和只读审阅

将下面的大纲放入 `PLAN.md`，运行父节点。直属任务按文档顺序在同一个工作区接力执行。

```markdown
- 导出功能 <!-- pipeline:sequential max_retries:2 -->
  - 约束：保持现有导出接口兼容
  - @claude 增加 CSV 导出并补充测试 <!-- role:dev -->
  - @codex 检查导出行为和边界用例 <!-- role:review -->
```

审阅节点使用 Codex 的 `read-only` 沙箱。末行 `VERDICT: REJECT` 会带着审阅意见回到前一个开发节点，达到返工上限或缺少明确结论时等待人工处理。`VERDICT: PASS` 允许进入下一步，最终提交由人确认。Claude 和 Antigravity 可承担开发步骤。

## 运行数据和 CLI

- `PLAN.md` 保存树、运行锚点、状态和合并摘要。编辑采用版本校验，外部编辑过的旧版本会提示重新加载。
- `.agent-runs/runs/<id>/` 保存运行元数据、JSONL 事件流、终端日志和交付差异，`.agent-runs/worktrees/<id>/` 存放工作区。Fugue 将运行目录加入本地 Git 排除规则。
- 新工作区复用已有的 `node_modules` 和 `.venv` 目录链接。修改这些共享目录会影响原项目。未跟踪的本地配置和密钥文件由项目自行提供。
- `~/.fugue/projects.json` 保存项目列表。`~/.fugue/agents.json` 可覆盖命令和启动参数前缀。配置在服务启动时读取，`FUGUE_HOME` 可指定其他配置目录。
- 无头模式使用 CLI 的 JSON 输出。单任务在成功退出却缺少结构化事件时切换到交互终端，等待用户输入；也可在停止后手动打开终端。需要审批时，在终端按当前 CLI 提示操作。
- 服务绑定 IPv4 回环地址。浏览器通过同源请求和事件流与本地服务通信。

例如，在 Windows 上可为不在 PATH 中的 CLI 指定安装路径：

```json
{
  "codex": { "command": "C:/Tools/codex.exe", "args": [] },
  "claude": "claude",
  "antigravity": "agy"
}
```

## 验证

`npm test` 在临时 Git 仓库中运行。测试使用独立的模拟 CLI 进程，覆盖大纲写回、只读审阅接力、拒绝返工、隔离和直写提交、冲突修复等流程，无需模型账号。

本地 CLI 工作台的产品形态参考了 [T3 Code](https://github.com/pingdotgg/t3code)。Fugue 的大纲编辑、任务状态机和 Git 交付流程在此仓库中独立实现。
