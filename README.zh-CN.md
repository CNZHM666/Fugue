<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="web/icons/fugue-dark.svg" />
    <img src="web/icons/fugue-light.svg" width="72" height="72" alt="Fugue Logo" />
  </picture>
</p>

<h1 align="center">Fugue</h1>

<p align="center">
  <strong>本地优先的多 Agent 智能编排工作台</strong><br/>
  <em>大道至简：表面极简，底层闭环；充分释放大模型原生能力，越用越懂你、越用越省钱。</em>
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

## 为什么不是「又一个 T3 Code」？

市面上大多数桌面 AI 工具只是给命令行套了一层多标签聊天壳。

**Fugue 的核心是一套本地多 Agent 编排与验证闭环引擎**——统一调度你本机已有的 **Codex、Claude Code、Antigravity、Grok Build、OpenCode、Pi、CodeBuddy** 等 CLI。你只管给目标，Fugue 负责智能分工、独立工作区并行隔离、基于真实测试证据的只读复核，以及越用越省额度的白盒调度。

| 维度 | 普通 CLI 聊天外壳 | **Fugue** |
| :--- | :--- | :--- |
| **执行方式** | 单线程多标签对话 | **智能编排引擎**：清晰任务走零规划本地直配，跨模块任务自动拆解并行 DAG |
| **工作区隔离** | 直接改动当前分支，易互相踩文件 | **自动 Git worktree 隔离**（无 Git 目录也支持本地快照隔离），支持逐文件选择性合入与按轮回退 |
| **质量闭环** | 模型口头说“完成了”就结束 | **证据驱动的独立只读复核**（`PASS / REWORK / UNVERIFIED`），自动升档返工 + 热会话增量二审 |
| **额度与成本** | 额度用完手动切号、重传整段上下文 | **实时额度雷达**、静态前缀保缓存命中、**多账号自动接力**、额度重置后自动续跑 |
| **习惯与学习** | 堆砌冗长 Markdown 或黑盒路由 | **纯文本偏好说明**（个人说明 + `FUGUE.md`）+ **白盒可勾选模型擅长**，按真实交付持续调优 |

---

## 产品理念：大道至简

1. **释放模型能力，而不是用规则捆死模型**：拒绝层层叠叠的提示词枷锁。只给每一步最精简的契约、源码和边界，让模型原生发挥，用真实的测试执行记录与独立只读复核守住交付底线。
2. **交互极简，控制透明**：没有复杂的 YAML/配置文件迷宫。偏好直接用大白话写在一个文本框里，模型擅长（`界面 / 后端 / 测试 / 文档 / 复核`）一键开关，每一次选模和分工依据都清晰可见。
3. **越用越快，越用越省钱**：范围清晰的任务直接跳过远程规划（0 次规划消耗）；返工复核复用热会话只传增量差异；历史成功交付、耗时与你的手动改选会持续沉淀为更省钱的默认路由。

```mermaid
flowchart LR
  Goal["1. 输入目标"] --> Route{"智能编排路由"}
  Route -->|"范围清晰"| Fast["本地直配 (0 次规划调用)"]
  Route -->|"跨模块协作"| DAG["并行 DAG 规划"]
  Fast --> Work["独立隔离 Worktree"]
  DAG --> WorkA["隔离工位 A"]
  DAG --> WorkB["隔离工位 B"]
  WorkA --> Merge["自动无冲突合入"]
  WorkB --> Merge
  Work --> Review["独立只读复核"]
  Merge --> Review
  Review -->|"REWORK (热会话增量)"| Work
  Review -->|"PASS + 实测证据"| Ship["审阅 Diff · 提交 · 推送 · PR"]
```

---

## 真实对比数据

以下全部数据来自冻结题面与外部独立评分器的真实端到端运行记录（计入全部未缓存输入 + 输出 Token、返工与复核，无挑样本）：

### 1. 质量 × 耗时 × 消耗：直出 CLI vs 手动三步 vs Fugue 智能编排

<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="docs/charts/orchestration-benchmark-dark.svg" />
    <img src="docs/charts/orchestration-benchmark-light.svg" alt="ParcelFlow 实测对比：质量、耗时与 Token 效率" width="100%" />
  </picture>
</p>

- **直出单轮 CLI**：表面最快且回报“已完成”，但每次都会静默漏掉 **22 / 684** 项复杂边界验收和 **2 / 2** 项迭代器诊断（严格合格率 `0%`）。
- **Fugue 智能编排（`v0.0.93`）**：首轮即达成 **684/684 + 2/2 满分交付**，相比手动三步流程端到端耗时下降 **41.3%**（`360.1s → 211.5s`），未缓存输入 + 输出 Token 下降 **41.6%**（`71.7k → 41.9k`）——且 **0 次远程规划、0 越界修改**。

### 2. 跨模块并行 DAG 加速 & 热会话增量复核降本

<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="docs/charts/parallel-dag-dark.svg" />
    <img src="docs/charts/parallel-dag-light.svg" alt="并行 DAG 提速与热复核降本" width="100%" />
  </picture>
</p>

- **MeshFlow 三模块并行实测（`v0.0.94`）**：`pricing` 与 `routing` 在独立工作区真正并行执行，首波墙钟耗时从串行 **143.8s → 77.2s（净省 46.3%）**，自动合入 **0 冲突**，外部验收 **12/12 满分**。
- **热会话增量复核（`v0.0.91`）**：复核二审复用同一会话仅传差异，返工复核 Token 下降 **68.2%**（`12.3k → 3.9k`），零改动复议下降 **84.0%**（`13.2k → 2.1k`）。
- **跨语言多任务验证**：**ParcelFlow**（Node `684/684 + 2/2`）、**MeshFlow**（Node `12/12`）、**TaskFlow**（Node `11/11`）、**LogPulse**（Python `6/6`）均自动到达 `review_ready`。

---

## 开箱即用的核心能力

- **11 款主流本地 CLI 统一接入**：Codex、Claude Code、Antigravity、Grok Build（ACP）、OpenCode、Pi、WorkBuddy / CodeBuddy、DeepSeek Harness、ZCode、Qoder、TRAE，直接沿用原 CLI 登录态，不复制凭证。
- **完整 Git & GitHub 交付流**：普通文件夹一键初始化 Git、独立 worktree 隔离、按文件选择性合入、AI 生成提交说明、**软件内一键通过 `gh` 新建 GitHub 仓库并推送**、创建草稿/正式 PR，并自动拦截 `.env` / 密钥文件。
- **额度雷达与无人值守续跑**：实时读取 5 小时 / 7 天窗口余量，额度逼近预留线自动切换授权账号接力，或等待额度重置后自动继续。
- **外部会话无缝接力**：直接扫描导入本机 Codex、Claude Code、Pi、OpenCode 历史对话，转为 Fugue 任务继续推进。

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

# 运行全量零额度回归测试（本地模拟 CLI，450+ 用例）
npm test
```

---

## 本地优先与致谢

- **100% 本地优先**：后端仅监听 `127.0.0.1`，配置存放在 `~/.fugue/`，运行记录与隔离工作区存于项目 `.agent-runs/`（自动本地排除，不污染远端仓库）。
- **致谢**：工作台交互形态参考了 [T3 Code](https://github.com/pingdotgg/t3code)，多 Agent 编排引擎、并行 DAG 调度、验证闭环与 Git 交付系统在本仓库中独立实现。
- **社区致谢**：特别感谢 [LINUX DO](https://linux.do) 社区的支持与反馈。
- **更多文档**：[English README](README.md) · [产品原则](PRODUCT.md) · [设计文档](DESIGN.md) · [发布说明](RELEASE.md)
- **开源协议**：[MIT](LICENSE)
