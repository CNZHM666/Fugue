<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="web/icons/fugue-dark.svg" />
    <img src="web/icons/fugue-light.svg" width="72" height="72" alt="Fugue Logo" />
  </picture>
</p>

<h1 align="center">Fugue</h1>

<p align="center">
  <strong>本地优先的多 Agent 智能编排工作台</strong><br/>
  <em>大道至简：表面极简，底层闭环；释放大模型原生能力，越用越懂你、越用越省钱。</em>
</p>

<p align="center">
  <a href="README.md">English</a> · <strong>简体中文</strong>
</p>

<p align="center">
  <a href="https://github.com/CNZHM666/Fugue/releases"><img src="https://img.shields.io/github/v/release/CNZHM666/Fugue?label=Release&color=CE7654" alt="Release" /></a>
  <a href="https://github.com/CNZHM666/Fugue/actions/workflows/ci.yml"><img src="https://img.shields.io/github/actions/workflow/status/CNZHM666/Fugue/ci.yml?label=CI" alt="CI" /></a>
  <a href="LICENSE"><img src="https://img.shields.io/badge/License-MIT-blue.svg" alt="MIT License" /></a>
  <img src="https://img.shields.io/badge/Platform-Windows%20%7C%20macOS%20%7C%20Linux-lightgrey" alt="Platforms" />
</p>

---

## 为什么不是「又一个 CLI 聊天壳」？

市面上大多数桌面 AI 工具只是给命令行套了一层多标签聊天外壳。

**Fugue 的核心是一套本地多 Agent 编排与验证闭环引擎**——统一调度你本机已有的 **Codex、Claude Code、Antigravity、Grok Build、OpenCode、Pi、CodeBuddy** 等 CLI。你只管表达目标与约束，Fugue 负责三层持续工作流、主 Agent 优先编排、隔离工作区并行执行、自适应与按需跨模型复核，以及越用越省额度的白盒调度。

在项目中选择**主 Agent** 后，可以直接问当前实现。它能查阅源码和本地差异，也能在获得授权后为自己或其他模型安排任务。长文本架构图可点 **全图** 预览。[主 Agent 的权限、额度与验证说明](docs/main-agent.md)

| 维度 | 普通 CLI 聊天外壳 | **Fugue** |
| :--- | :--- | :--- |
| **对话架构** | 零散的单线程聊天标签 | **三层工作台**：总览持续对话（`@项目` 跨项目统筹）+ 项目持续对话 + 独立任务 Tab（`Ctrl+T` 一键开启） |
| **执行编排** | 手动切窗口拼结果 | **主 Agent 优先 + 按独立度并行 DAG**：同一执行清单可覆盖多个模块，按授权委派和并行，主 Agent 统一验收 |
| **工作区隔离** | 直接改动当前分支，易互相踩文件 | **自动 Git worktree 隔离**（无 Git 目录也支持本地快照隔离），支持逐文件选择性合入、撤销与按轮回退 |
| **质量闭环** | 模型自述完成 | 对照实际差异和检查记录审阅。已要求的独立复核必须在当前版本通过。 |
| **额度与容错** | 额度用完或卡死只能重来 | 查看额度、授权账号接力、超时后从检查点继续 |
| **记忆与学习** | 堆砌冗长 Markdown 或黑盒路由 | 个人与项目说明、对话记忆、已确认决策和有效交付，支持 `Ctrl+K` 全局搜索 |

---

## 产品理念：大道至简

1. **放权给模型，而不是用规则捆死模型**：拒绝冗长提示词枷锁与过度防御复核。只提供精简契约、实时额度池与按需工具，让模型原生发挥，用真实测试输出与按需跨模型只读复核守住底线。
2. **三层对话，记忆分层** 个人说明用于全局习惯，项目说明可保存到 `FUGUE.md` 或仅保存在本机。明确确认的决策和有效交付可按需检索。临时要求、问题卡答复与历史摘要留在当前对话。
3. **控制调用成本。** 普通独立任务直接使用所选 CLI。主 Agent 可以一次提交完整的多步方案。可选复核可以复用与最终文件匹配的完整测试记录。

```mermaid
flowchart LR
  Goal["1. 表达目标 / 方案确认"] --> Route{"主 Agent 优先编排"}
  Route -->|"高耦合 / 范围清晰"| Fast["单主模型直出"]
  Route -->|"多包独立模块"| DAG["并行 DAG 波次"]
  Fast --> Work["隔离 Worktree + 实测验证"]
  DAG --> WorkA["隔离工位 A"]
  DAG --> WorkB["隔离工位 B"]
  WorkA --> Merge["整合改动并核对证据"]
  WorkB --> Merge
  Work --> Gate{"自适应复核门控"}
  Merge --> Gate
  Gate -->|"无待执行的复核"| Ship["review_ready · Diff / 一键跨模复核 / 合并"]
  Gate -->|"已安排或按需追加"| Review["独立只读复核"]
  Review -->|"REWORK（靶向返工）"| Work
  Review -->|"PASS"| Ship
  Ship --> Verify{"核对实际提交版本"}
  Verify -->|"测试失败"| Fix["普通合并前需修复或复验"]
  Verify -->|"满足验收要求"| Confirm["用户确认交付"]
```

---

## 开箱即用的核心能力

- **11 款主流本地 CLI 统一接入**：Codex、Claude Code、Antigravity、Grok Build（ACP）、OpenCode、Pi、WorkBuddy / CodeBuddy、DeepSeek Harness、ZCode、Qoder、TRAE，直接沿用原 CLI 登录态，不复制凭证。
- **三层对话与全局快速搜索**：总览对话支持 `@项目名` 跨项目查询、任务分发与一键建项；项目对话负责长期架构沟通与说明维护；独立任务 Tab 专注单次交付；按 `Ctrl+K` 随时检索项目、任务、历史对话、文件与情景记忆。
- **完整 Git & GitHub 交付流**：普通文件夹一键初始化 Git、独立 worktree 隔离、按文件选择性合入、AI 生成提交说明、**软件内一键通过 `gh` 新建 GitHub 仓库并推送**、创建草稿/正式 PR，并自动拦截 `.env` / 密钥文件。
- **上下文与记忆** 点击底部圆环，查看上次模型输入、Fugue 发送量估算和召回来源，或编辑临时要求。缺少模型计量时显示「待计量」。任务可单独预览摘要，确认压缩后使用原生压缩或在下一轮用摘要重建会话。
- **页面预览与元素批注**：在任务内预览本地页面并勾选元素发送批注与局部截图（单次最多 6 条），发送批注不会授予 Agent 额外页面操作权限。

---

## 任务权限与工作区隔离

所有对话区采用统一入口管理权限，按风险单调递增：**只读 → 请求审查 → 自动 → 完全访问**，与工作区隔离（隔离副本 / 直写目录）解耦控制：

| 作用范围 | 入口 | 说明 |
| :--- | :--- | :--- |
| **全局默认值** | 设置 → 常规 → 默认审批 | 作为未单独配置的项目与本机操作的默认基准 |
| **单个项目** | 项目设置 → 执行权限 | 覆盖全局默认值，选择「跟随全局」恢复继承 |
| **单次任务** | 任务输入区底栏 → 权限菜单 | 临时切换只读、请求审查、自动或完全访问；完全访问需显式确认且不自动继承到下一任务 |

支持审批的 CLI 会按请求提供单次、会话或项目级授权；所有外部修改与 Git 合并始终由人工确认。

---

## 下载与安装

前往 [**GitHub Releases**](https://github.com/CNZHM666/Fugue/releases) 下载对应平台安装包：

| 平台 | 安装包 | 说明 |
| :--- | :--- | :--- |
| **Windows (x64)** | `Fugue-Setup.exe` / `*-portable.zip` | 安装版支持应用内自动更新与启动故障自动回滚 |
| **macOS (Apple Silicon)** | `Fugue-*-darwin-arm64.dmg` / `.zip` | M1 / M2 / M3 / M4 |
| **macOS (Intel)** | `Fugue-*-darwin-x64.dmg` / `.zip` | x86_64 |
| **Linux (x64)** | `fugue_*_amd64.deb` / `*-linux-x64.zip` | Ubuntu / Debian：`sudo apt install ./fugue_*.deb` |

> [!NOTE]
> **首次打开提示（当前开源版未购买商业代码签名证书）**
> - **Windows**：若弹出 SmartScreen 提示，点击「**更多信息 → 仍要运行**」。
> - **macOS**：拖入「应用程序」后，在终端执行一次解除隔离即可打开：
>   ```bash
>   xattr -cr /Applications/Fugue.app
>   ```
> - 所有安装包均由 GitHub Actions 基于本仓库源码公开构建，可在 Release 页面核对 `SHA256SUMS.txt`。

---

## 从源码运行

需要 **Node.js 22.13+** 与 **Git 2.38+**（可选安装 [GitHub CLI `gh`](https://cli.github.com/) 以启用软件内直接建仓与发 PR）：

```bash
git clone https://github.com/CNZHM666/Fugue.git
cd Fugue
npm ci

# 启动桌面端
npm run desktop

# 或启动本地浏览器工作台（http://127.0.0.1:4317）
npm start -- "/path/to/your/project"

# 运行全量零额度回归测试（本地模拟 CLI，580+ 用例）
npm test

# 运行多场景基准零额度预检 / 横向对比两份基准报告
npm run bench:dry
npm run bench:compare -- report-a.json report-b.json
```

---

## 本地优先与致谢

- **100% 本地优先**：后端仅监听 `127.0.0.1`，配置存放在 `~/.fugue/`，运行记录与隔离工作区存于项目 `.agent-runs/`（自动本地排除，不污染远端仓库）。
- **致谢**：工作台交互形态参考了 [T3 Code](https://github.com/pingdotgg/t3code)，多 Agent 编排引擎、并行 DAG 调度、验证闭环与 Git 交付系统在本仓库中独立实现。
- **社区致谢**：特别感谢 [LINUX DO](https://linux.do) 社区的支持与反馈。
- **更多文档**：[English README](README.md) · [产品原则](PRODUCT.md) · [界面规范](DESIGN.md) · [演进路线](ROADMAP.md) · [发布说明](RELEASE.md)
- **开源协议**：[MIT](LICENSE)
