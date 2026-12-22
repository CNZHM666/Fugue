<p align="center">
  <img src="web/icons/fugue-light.svg" width="76" height="76" alt="Fugue Logo" />
</p>

<h1 align="center">Fugue</h1>

<p align="center">
  <strong>本地优先的多 Agent 任务编排工作台</strong><br/>
  从一条需求到一次可验证的 Git 交付，在一个桌面工作台里统一调度你的本地 AI CLI。
</p>

<p align="center">
  <a href="https://github.com/CNZHM666/Fugue/releases"><img src="https://img.shields.io/github/v/release/CNZHM666/Fugue?include_prereleases&label=Release" alt="Release" /></a>
  <a href="LICENSE"><img src="https://img.shields.io/badge/License-MIT-blue.svg" alt="MIT License" /></a>
  <img src="https://img.shields.io/badge/Platform-Windows%20%7C%20macOS%20%7C%20Linux-lightgrey" alt="Platforms" />
  <img src="https://img.shields.io/badge/Node-%3E%3D22.13-green" alt="Node >= 22.13" />
</p>

---

## 为什么做 Fugue？

当你同时使用 **Codex、Claude Code、Antigravity、Grok Build、OpenCode、Pi、CodeBuddy** 等多个本地 AI 编程 CLI 时，很容易遇到四个痛点：
- **频繁切窗口**：规划、开发、查日志、看 Diff、复核分散在多个终端和客户端里；
- **并行会互相踩文件**：同时跑两个任务，直接改同一个工作目录极易冲突；
- **黑盒调度与额度焦虑**：不知道哪个模型更擅长当前任务，某个账号额度耗尽就中断；
- **改完不敢直接信**：模型自称“已完成”，却没有隔离 Diff、独立只读复核与测试证据校验。

**Fugue** 是运行在你本机的 Electron 桌面工作台（同样支持纯浏览器入口）：人定目标与验收标准，Agent 在独立工作区并行推进与自检，关键变更先审阅差异再合入分支。

---

## 核心特性

### 1. 多 CLI 统一接入 & 智能任务编排
- 内置支持 **Codex、Claude Code、Antigravity、OpenCode、Pi、WorkBuddy / CodeBuddy、Grok Build（Cursor Agent）、DeepSeek Harness、ZCode、Qoder、TRAE**，自动探测本机 CLI 并沿用原生登录态。
- 简单任务**本地直配一步完成**（零额外规划耗时）；复杂跨模块任务自动拆解为依赖 DAG，互不重叠的模块在**独立隔离工作区并行开发**。
- 支持**独立只读复核与自动返工闭环**：复核发现缺陷自动退回对应步骤修复，并支持热会话增量复核。

### 2. 透明可控的偏好与模型擅长
- **个人说明 & 项目说明（`FUGUE.md`）**：纯文本直接写下你的工作习惯、团队规范和禁区，静态前置注入以保持 Prompt Cache 命中率。
- **白盒模型擅长**：直接查看每个模型在 `界面 / 后端 / 测试 / 文档 / 复核` 上的表现，随时一键开启或关闭擅长领域；手动改选模型与返工记录也会持续反馈调度排序。

### 3. Git 隔离工作区 & 一站式 GitHub 交付
- Git 仓库默认在独立 **Git worktree** 中执行（普通文件夹也可免 Git 使用隔离副本，或一键初始化本地 Git 仓库）。
- 支持逐文件查看 Diff、行级引用批注、部分文件合入与按轮次快照回退。
- 内置完整 Git / GitHub 工作流：**选择文件 / AI 生成提交说明 → 提交并推送 → 一键通过 `gh` 新建 GitHub 仓库并推送 → 创建正式/草稿 PR**，并自动拦截 `.env`、`*.pem`、`*.key` 等敏感文件。

### 4. 额度大盘、自动接力与历史对话续做
- 实时读取 Codex / Claude Code / Antigravity 套餐窗口余量，按预留线保护额度；额度耗尽时可自动切换授权账号接力，或等待额度重置后自动续跑。
- 支持近 7 天 Agent / 模型用量趋势统计与定时巡检任务。
- **跨工具接力**：扫描本机 Codex、Claude Code、Pi 历史会话（或导入 OpenCode / JSON / Markdown 对话），一键转为 Fugue 任务继续推进。

---

## 下载与安装

前往 [**GitHub Releases**](https://github.com/CNZHM666/Fugue/releases) 下载对应系统的安装包：

| 平台 | 推荐安装包 | 说明 |
| :--- | :--- | :--- |
| **Windows (x64)** | `Fugue-Setup.exe` / `*-portable.zip` | 安装版支持应用内检查更新与故障自动回滚 |
| **macOS (Apple Silicon)** | `Fugue-*-darwin-arm64.dmg` / `.zip` | M1 / M2 / M3 / M4 系列芯片 |
| **macOS (Intel)** | `Fugue-*-darwin-x64.dmg` / `.zip` | x86_64 Intel Mac |
| **Linux (x64)** | `fugue_*_amd64.deb` / `*-linux-x64.zip` | Ubuntu / Debian 可直接 `sudo apt install ./fugue_*.deb` |

> [!NOTE]
> **关于开源版首次打开系统拦截提示（未购买商业代码签名证书）**
> - **Windows**：若出现 Microsoft Defender SmartScreen 提示，点击「**更多信息**」→「**仍要运行**」。
> - **macOS**：将 `Fugue.app` 拖入「应用程序」后，若提示“已损坏”或“无法验证开发者”，在终端运行一次解除隔离属性即可：
>   ```bash
>   xattr -cr /Applications/Fugue.app
>   ```
> - 所有发行包均由 GitHub Actions 基于本仓库公开源码直接构建，可在 Release 页面核对 `SHA256SUMS.txt`。

---

## 从源码运行

需要 **Node.js 22.13+** 与 **Git 2.38+**（如需在软件内直接建仓 / 发 PR，建议安装并登录 [GitHub CLI `gh`](https://cli.github.com/)）：

```bash
git clone https://github.com/CNZHM666/Fugue.git
cd Fugue
npm ci

# 启动桌面版工作台
npm run desktop

# 或仅启动本地 Web 服务（默认 http://127.0.0.1:4317）
npm start -- "/path/to/your/project"
```

### 运行测试

测试完全使用本地模拟 CLI 在临时仓库中运行，**不消耗任何模型额度**：

```bash
npm test
```

### 本地打包

```bash
# Windows（生成安装版、便携版并执行桌面端到端验收）
npm run make

# macOS / Linux（通过 Electron Forge 生成对应平台包）
npx electron-forge make
```

---

## 本地优先与隐私说明

- Fugue 后端服务仅绑定本机回环地址 `127.0.0.1`，不向任何第三方中转服务器发送你的代码或对话。
- 全局配置与偏好保存在 `~/.fugue/`（可通过 `FUGUE_HOME` 自定义），任务运行记录与隔离工作区保存在各项目 `.agent-runs/` 下并自动加入本地 Git 排除规则。
- 账号登录态完全沿用各 CLI 自身的本地登录与系统凭据存储，Fugue 不复制、不上传账号凭证。

---

## 致谢与协议

- 本地 CLI 工作台的产品形态参考了 [T3 Code](https://github.com/pingdotgg/t3code)，任务编排引擎、多模型调度与 Git 交付流程在本仓库中独立实现。
- 更多架构与设计文档见 [PRODUCT.md](PRODUCT.md)、[DESIGN.md](DESIGN.md) 与 [RELEASE.md](RELEASE.md)。
- 本项目基于 [MIT License](LICENSE) 开源。
