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

| 维度 | 普通 CLI 聊天外壳 | **Fugue** |
| :--- | :--- | :--- |
| **对话架构** | 零散的单线程聊天标签 | **三层工作台**：总览持续对话（`@项目` 跨项目统筹）+ 项目持续对话 + 独立任务 Tab（`Ctrl+T` 一键开启） |
| **执行编排** | 手动切窗口拼结果 | **主 Agent 优先 + 按独立度并行 DAG**：高耦合任务单主模型直出，多模块任务自动并行、动态委派与靶向返工 |
| **工作区隔离** | 直接改动当前分支，易互相踩文件 | **自动 Git worktree 隔离**（无 Git 目录也支持本地快照隔离），支持逐文件选择性合入、撤销与按轮回退 |
| **质量闭环** | 模型口头说“完成了”就结束 | **自适应 + 按需独立只读复核**：实测全绿快速直达审阅，高风险自动跨模复核，交付卡随时一键**「请其他模型复核」** |
| **额度与容错** | 额度用完或卡死只能重来 | **实时额度雷达**、多账号自动接力、额度重置自动续跑、**180s 静默卡死熔断与自动故障转移** |
| **记忆与学习** | 堆砌冗长 Markdown 或黑盒路由 | **四层分层记忆**（个人说明 + `FUGUE.md`/仅本机说明 + 自动情景记忆检索 + 白盒模型偏好）与 `Ctrl+K` 全局搜索 |

---

## 产品理念：大道至简

1. **放权给模型，而不是用规则捆死模型**：拒绝冗长提示词枷锁与过度防御复核。只提供精简契约、实时额度池与按需工具，让模型原生发挥，用真实测试输出与按需跨模型只读复核守住底线。
2. **三层对话，记忆分层**：个人说明管全局习惯，`FUGUE.md`（或仅本机模式）管项目约定，历史交付与决策在后台自动沉淀为 0 常驻占用的情景记忆索引，按需召回。
3. **越用越快，越用越省钱**：范围清晰的任务跳过远程规划；实测全绿免冗余复核；返工只重跑问题模块不连坐已完成步骤；真实交付的耗时、未缓存 Token 与手动改选持续优化默认路由。

```mermaid
flowchart LR
  Goal["1. 表达目标 / 方案确认"] --> Route{"主 Agent 优先编排"}
  Route -->|"高耦合 / 范围清晰"| Fast["单主模型直出"]
  Route -->|"多包独立模块"| DAG["并行 DAG 波次"]
  Fast --> Work["隔离 Worktree + 实测验证"]
  DAG --> WorkA["隔离工位 A"]
  DAG --> WorkB["隔离工位 B"]
  WorkA --> Merge["无冲突整合 + 全量测试"]
  WorkB --> Merge
  Work --> Gate{"自适应复核门控"}
  Merge --> Gate
  Gate -->|"实测全绿（普通风险）"| Ship["review_ready · Diff / 一键跨模复核 / 合并"]
  Gate -->|"高风险 / 质量模式 / 按需点击"| Review["跨模型只读复核"]
  Review -->|"REWORK（靶向返工）"| Work
  Review -->|"PASS"| Ship
```

---

## 真实对比数据

以下全部数据来自冻结题面与外部独立评分器的真实端到端运行记录（计入全部执行、返工与复核消耗，无挑样本）：

### 1. v0.1.20 最新跨模型实测：LedgerHub 三包全栈并行 + 自适应复核重构

<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="docs/charts/cross-agent-benchmark-dark.svg" />
    <img src="docs/charts/cross-agent-benchmark-light.svg" alt="v0.1.20 跨 Agent 实测对比：LedgerHub 三包全栈耗时、Token 与交付效率" width="100%" />
  </picture>
</p>

在真实三包全栈仓库 **LedgerHub**（`packages/ledger`、`packages/analytics`、`packages/web`，含 11 项隐藏外部评分用例，跨模型池：`Codex gpt-6.2-sol` + `Antigravity Claude Sonnet 5.5`）上，连续 4 轮实测演进数据如下：

| 轮次 | 规划拆分 | 端到端耗时 | 总 Token | 工具调用 | 轮次 | 并行重叠 | 外部评分 | 最终状态 | 交付文件 |
| :--- | :---: | :---: | :---: | :---: | :---: | :---: | :---: | :---: | :---: |
| **Round 1（优化前基线）** | 1 步 | 127.1s | 170.3k | 8 | 3 | 42.9s | 9/11 | `failed` | 0 |
| **Round 2（容错加固）** | 1 步 | 449.0s | 315.2k | 40 | 3 | 40.8s | 11/11 | `failed` | 0 |
| **Round 3（多包并行 · 去过度防御前）** | 3 步 | 603.2s | 652.2k | 49 | 7 | 41.9s | 11/11 | `interrupted` | 9 |
| **Round 4（v0.1.20 最新架构）** | **3 步** | **249.8s (-58.6%)** | **206.8k (-68.3%)** | **16 (-67.3%)** | **3** | **53.1s** | **10/11** | **`review_ready`** | **9** |

- **消除 57% 无效编排开销**：Round 3 中无效 `adjust`（`95.1k` / `55.6s`）、强制可选复核（`253.2k` / `80.0s`）与连坐返工占了大半成本；`v0.1.20` 改为**实测全绿默认直达 `review_ready` + 靶向返工 + 180s 卡死熔断**后，总耗时下降 **58.6%**，总 Token 下降 **68.3%**，工具调用减少 **67.3%**，自动沉淀情景记忆并一次性稳定交付 9 个文件。
- **诚实呈现速度与安全权衡**：Round 4 有 1 项隐藏 Web 用例（`GET /` 返回 `Buffer` 序列化）未被实现者自带单测捕获；这也印证了 Fugue 的设计取舍——**默认走极速实测交付，同时在每张 `review_ready` 卡片提供一键「请其他模型复核」**，复杂或关键改动可按需单点拉起异构只读模型把关。

### 2. 跨模块并行 DAG 加速 & 历史严格质量基线

<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="docs/charts/parallel-dag-dark.svg" />
    <img src="docs/charts/parallel-dag-light.svg" alt="MeshFlow 并行 DAG 提速与热会话增量复核降本" width="100%" />
  </picture>
</p>

<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="docs/charts/orchestration-benchmark-dark.svg" />
    <img src="docs/charts/orchestration-benchmark-light.svg" alt="ParcelFlow 实测对比：直出 CLI vs 手动三步 vs Fugue 智能编排" width="100%" />
  </picture>
</p>

- **MeshFlow 三模块并行实测**：`pricing` 与 `routing` 在独立 Worktree 并行执行，首波墙钟耗时从串行 **143.8s → 77.2s（净省 46.3%）**，自动合入 **0 冲突**，外部验收 **12/12 满分**；热会话增量复核将二审 Token 降低 **68.2%–84.0%**。
- **ParcelFlow 严格契约基线**：直出单轮 CLI 每次静默漏掉 **22 / 684** 项复杂边界验收；Fugue 智能编排首轮达成 **684/684 + 2/2 满分**，相比手动三步端到端耗时下降 **41.3%**（`360.1s → 211.5s`）、未缓存 Token 下降 **41.6%**（`71.7k → 41.9k`）。
- **四场景回归基准套件**：仓库内置 `benchmarks/multi-task/`（`quickfix` 单文件修复、`taskflow` 多文件 Node、`logpulse` Python CLI、`meshflow` 三包并行），支持 `npm run bench:dry` 零额度预检与 `npm run bench:compare` 横向对比。

---

## 开箱即用的核心能力

- **11 款主流本地 CLI 统一接入**：Codex、Claude Code、Antigravity、Grok Build（ACP）、OpenCode、Pi、WorkBuddy / CodeBuddy、DeepSeek Harness、ZCode、Qoder、TRAE，直接沿用原 CLI 登录态，不复制凭证。
- **三层对话与全局快速搜索**：总览对话支持 `@项目名` 跨项目查询、任务分发与一键建项；项目对话负责长期架构沟通与说明维护；独立任务 Tab 专注单次交付；按 `Ctrl+K` 随时检索项目、任务、历史对话、文件与情景记忆。
- **完整 Git & GitHub 交付流**：普通文件夹一键初始化 Git、独立 worktree 隔离、按文件选择性合入、AI 生成提交说明、**软件内一键通过 `gh` 新建 GitHub 仓库并推送**、创建草稿/正式 PR，并自动拦截 `.env` / 密钥文件。
- **上下文透明可控**：底部圆环实时展示上下文占用，点击可查看缓存复用构成、设置 `60% / 75% / 85%` 自动压缩阈值、一键压缩或切换平台继续；持续对话支持一键压缩并自动沉淀决策记忆。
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
