<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="web/icons/fugue-dark.svg" />
    <img src="web/icons/fugue-light.svg" width="72" height="72" alt="Fugue Logo" />
  </picture>
</p>

<h1 align="center">Fugue</h1>

<p align="center">
  <strong>Local-first multi-agent orchestration workbench.</strong><br/>
  <em>Radical simplicity on the surface. Closed-loop verification underneath.</em>
</p>

<p align="center">
  <strong>English</strong> · <a href="README.zh-CN.md">简体中文</a>
</p>

<p align="center">
  <a href="https://github.com/CNZHM666/Fugue/releases"><img src="https://img.shields.io/github/v/release/CNZHM666/Fugue?label=Release&color=CE7654" alt="Release" /></a>
  <a href="https://github.com/CNZHM666/Fugue/actions/workflows/ci.yml"><img src="https://img.shields.io/github/actions/workflow/status/CNZHM666/Fugue/ci.yml?label=CI" alt="CI" /></a>
  <a href="LICENSE"><img src="https://img.shields.io/badge/License-MIT-blue.svg" alt="MIT License" /></a>
  <img src="https://img.shields.io/badge/Platform-Windows%20%7C%20macOS%20%7C%20Linux-lightgrey" alt="Platforms" />
</p>

---

## Not Another CLI Chat Wrapper

Most desktop AI wrappers stop at giving a single CLI a multi-tab chat shell.

**Fugue is a local multi-agent orchestration and verification workbench** for the AI CLIs you already pay for — **Codex, Claude Code, Antigravity, Grok Build, OpenCode, Pi, CodeBuddy**, and more. You state the goal and constraints; Fugue combines a three-layer conversation workspace, main-agent-first orchestration, isolated Git worktrees, adaptive + on-demand cross-model review, and white-box quota routing.

| Capability | Typical CLI GUI Wrapper | **Fugue** |
| :--- | :--- | :--- |
| **Workspace architecture** | Disconnected chat tabs | **3-layer conversations**: Overview Chat (`@project` cross-project Q&A & dispatch) + Project Chat + Independent Task Tabs (`Ctrl+T`) |
| **Orchestration** | Single-thread manual prompting | **Main-agent-first + parallel DAG**: high-coupling work stays in one strong agent; independent modules parallelize cleanly with targeted rework |
| **Workspace safety** | Agents edit your live branch directly | **Automatic Git worktrees** (or snapshot isolation for non-Git folders), selective per-file merge, undo & turn-level rollback |
| **Quality assurance** | Trust the model when it says "done" | **Adaptive + on-demand read-only review**: fast delivery when real tests pass, automatic review on high-risk work, plus 1-click **Request independent review** on any `review_ready` card |
| **Quota & resilience** | Manual switching on limits or hangs | **Live quota radar**, auto-relay across accounts, auto-resume on reset, plus **180s silent-hang watchdog** with automatic failover |
| **Memory & search** | Static prompt walls or black-box routing | **4-layer memory** (Personal + `FUGUE.md`/local-only + automatic episodic memory index + white-box model strengths) and `Ctrl+K` quick search |

---

## Philosophy: Radical Simplicity (大道至简)

1. **Unlock models instead of handcuffing them.** Strip away ceremony and over-defensive prompt loops. Give models lean contracts, live quota tools, and on-demand memory recall — then verify outcomes with real test runs and independent read-only review when needed.
2. **Three conversation layers, four memory layers.** Keep global habits in Personal Instructions, project conventions in `FUGUE.md` (or local-only storage), and let episodic delivery/decision memory index itself at zero permanent context cost.
3. **Faster and cheaper the more you use it.** Clear tasks skip remote planning; passing test suites skip redundant optional reviews; targeted rework only reruns flagged modules without cascading completed downstream work; real latency and uncached token outcomes continuously refine routing.

```mermaid
flowchart LR
  Goal["1. State Goal / Confirm Plan"] --> Route{"Main-Agent-First Orchestration"}
  Route -->|"High coupling / clear scope"| Fast["Single Strong Main Agent"]
  Route -->|"Independent packages"| DAG["Parallel DAG Waves"]
  Fast --> Work["Isolated Worktree + Real Tests"]
  DAG --> WorkA["Worktree A"]
  DAG --> WorkB["Worktree B"]
  WorkA --> Merge["Auto Merge + Full Suite"]
  WorkB --> Merge
  Work --> Gate{"Adaptive Review Gate"}
  Merge --> Gate
  Gate -->|"Tests green (standard risk)"| Ship["review_ready · Diff / On-Demand Review / Merge"]
  Gate -->|"High risk / quality / on-demand"| Review["Cross-Model Read-Only Review"]
  Review -->|"REWORK (targeted)"| Work
  Review -->|"PASS"| Ship
```

---

## Real Benchmark Results

All numbers below come from frozen, reproducible end-to-end runs with external graders (counting **all** execution, retry, and review turns — zero cherry-picking).

### 1. Latest v0.1.20 Cross-Agent Benchmark: LedgerHub 3-Package Parallel + Adaptive Review

<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="docs/charts/cross-agent-benchmark-dark.svg" />
    <img src="docs/charts/cross-agent-benchmark-light.svg" alt="v0.1.20 Cross-Agent Benchmark: LedgerHub 3-Package Monorepo" width="100%" />
  </picture>
</p>

Measured across 4 consecutive live rounds on the frozen 3-package full-stack monorepo **LedgerHub** (`packages/ledger`, `packages/analytics`, `packages/web` with 11 hidden external assertions, orchestrated across `Codex gpt-6.2-sol` + `Antigravity Claude Sonnet 5.5`):

| Round | Plan Steps | Exec Time | Total Tokens | Tools | Turns | Parallel Overlap | External Grade | Final Status | Files |
| :--- | :---: | :---: | :---: | :---: | :---: | :---: | :---: | :---: | :---: |
| **Round 1 (Baseline)** | 1 | 127.1s | 170.3k | 8 | 3 | 42.9s | 9/11 | `failed` | 0 |
| **Round 2 (Hardened)** | 1 | 449.0s | 315.2k | 40 | 3 | 40.8s | 11/11 | `failed` | 0 |
| **Round 3 (Pre-v0.1.20)** | 3 | 603.2s | 652.2k | 49 | 7 | 41.9s | 11/11 | `interrupted` | 9 |
| **Round 4 (v0.1.20)** | **3** | **249.8s (-58.6%)** | **206.8k (-68.3%)** | **16 (-67.3%)** | **3** | **53.1s** | **10/11** | **`review_ready`** | **9** |

- **Eliminating 57% orchestration overhead**: In Round 3, spurious `adjust` turns (`95.1k` / `55.6s`), mandatory optional review (`253.2k` / `80.0s`), and cascading reworks dominated runtime and spend. With `v0.1.20`'s **adaptive review gate + targeted rework + 180s idle-hang watchdog**, wall-clock execution dropped **-58.6%**, total tokens dropped **-68.3%**, tool calls dropped **-67.3%**, and all 9 files reached `review_ready` with automatic episodic memory recorded.
- **Honest speed vs. safety trade-off**: Round 4 missed 1 hidden web check (`GET /` serialized a `Buffer` as JSON, which the model's own test did not assert). That is why `v0.1.20` pairs the fast test-backed default with a 1-click **Request independent review** button on every `review_ready` card whenever you want a cross-model second opinion.

### 2. Parallel DAG Speedup & Strict Contract Baselines

<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="docs/charts/parallel-dag-dark.svg" />
    <img src="docs/charts/parallel-dag-light.svg" alt="MeshFlow Parallel DAG Speedup and Warm Review Savings" width="100%" />
  </picture>
</p>

<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="docs/charts/orchestration-benchmark-dark.svg" />
    <img src="docs/charts/orchestration-benchmark-light.svg" alt="ParcelFlow Benchmark: Quality, Latency, and Token Efficiency" width="100%" />
  </picture>
</p>

- **MeshFlow (3-module monorepo)**: Independent modules (`pricing` + `routing`) run simultaneously in isolated worktrees, cutting Wave 0 wall-clock time from **143.8s → 77.2s (-46.3%)** with **0 merge conflicts** and **12/12** external checks passing; warm-session incremental re-review cuts re-review tokens by **68.2%–84.0%**.
- **ParcelFlow strict contract baseline**: Direct 1-shot CLI silently misses **22 / 684** edge-case contract checks every run; Fugue Smart Orchestration achieves **684/684 + 2/2 first-pass quality** while cutting latency by **41.3%** (`360.1s → 211.5s`) and uncached + output tokens by **41.6%** (`71.7k → 41.9k`) vs. a manual 3-step workflow.
- **4-Scenario Regression Suite**: `benchmarks/multi-task/` covers `quickfix` (single-file Node bugfix), `taskflow` (multi-file Node), `logpulse` (Python CLI), and `meshflow` (3-package parallel monorepo), wired into `npm run bench:dry` and `npm run bench:compare`.

---

## Built-In Highlights

- **11 Local CLIs, Native Auth**: Codex, Claude Code, Antigravity, Grok Build (ACP), OpenCode, Pi, WorkBuddy / CodeBuddy, DeepSeek Harness, ZCode, Qoder, TRAE. Zero credential copying — reuses your existing CLI logins.
- **3-Layer Conversations & `Ctrl+K` Quick Search**: Use Overview Chat for `@project` cross-project analysis, batch dispatch, and creating new projects; Project Chat for ongoing architecture decisions; Independent Task Tabs for isolated delivery. Press `Ctrl+K` to jump across projects, tasks, chats, files, and episodic memory.
- **Git & GitHub End-to-End**: One-click local Git init, isolated worktrees, per-file diff review & selective merge, AI commit messages, **1-click GitHub repo creation & push (`gh`)**, and Draft/Ready PR creation — with automatic `.env` / key protection.
- **Transparent Context & Compaction**: Live context rings show real cache-read/input/output breakdowns, configurable `60% / 75% / 85%` auto-compact thresholds, and one-click compaction or cross-platform switch without losing key decisions.
- **Cross-Tool Session Import**: Pick up existing local Codex, Claude Code, Pi, or OpenCode conversations directly as structured Fugue tasks.

---

## Download & Install

Grab the latest build from [**GitHub Releases**](https://github.com/CNZHM666/Fugue/releases):

| Platform | Package | Notes |
| :--- | :--- | :--- |
| **Windows (x64)** | `Fugue-Setup.exe` / `*-portable.zip` | Installer supports in-app updates with automatic startup rollback |
| **macOS (Apple Silicon)** | `Fugue-*-darwin-arm64.dmg` / `.zip` | M1 / M2 / M3 / M4 |
| **macOS (Intel)** | `Fugue-*-darwin-x64.dmg` / `.zip` | x86_64 |
| **Linux (x64)** | `fugue_*_amd64.deb` / `*-linux-x64.zip` | Debian / Ubuntu: `sudo apt install ./fugue_*.deb` |

> [!NOTE]
> **First-launch notice (open-source builds are currently unsigned)**
> - **Windows**: On Microsoft Defender SmartScreen, click **More info → Run anyway**.
> - **macOS**: After dragging `Fugue.app` to Applications, run once in Terminal to clear quarantine:
>   ```bash
>   xattr -cr /Applications/Fugue.app
>   ```
> - All binaries are built publicly by GitHub Actions from this repository. Verify checksums with `SHA256SUMS.txt`.

---

## Run from Source

Requires **Node.js 22.13+** and **Git 2.38+** (optional: [GitHub CLI `gh`](https://cli.github.com/) for in-app repo creation & PRs):

```bash
git clone https://github.com/CNZHM666/Fugue.git
cd Fugue
npm ci

# Launch Electron desktop workbench
npm run desktop

# Or run local web UI (http://127.0.0.1:4317)
npm start -- "/path/to/your/project"

# Run full zero-quota regression suite (mock CLIs, 580+ tests)
npm test

# Run zero-quota multi-scenario benchmark preflight / compare reports
npm run bench:dry
npm run bench:compare -- report-a.json report-b.json
```

---

## Privacy & Credits

- **100% Local-First**: Backend binds strictly to `127.0.0.1`. Configs live in `~/.fugue/`; run logs and worktrees live in `<project>/.agent-runs/` (excluded from Git locally).
- **Credits**: Inspired by the local CLI workbench aesthetic of [T3 Code](https://github.com/pingdotgg/t3code); the multi-agent orchestration engine, parallel DAG scheduler, verification loop, and Git delivery flow are independently designed and built here.
- **Community**: Special thanks to the [LINUX DO](https://linux.do) community for feedback and support.
- **More Docs**: [中文文档](README.zh-CN.md) · [Product Principles](PRODUCT.md) · [Architecture & Design](DESIGN.md) · [Roadmap](ROADMAP.md) · [Release Guide](RELEASE.md)
- **License**: [MIT](LICENSE)
