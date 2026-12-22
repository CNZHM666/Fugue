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

Most desktop AI wrappers (like multi-tab GUI shells over a single CLI) stop at giving your terminal a prettier chat box.

**Fugue is an orchestration and verification engine** for the local AI CLIs you already pay for — **Codex, Claude Code, Antigravity, Grok Build, OpenCode, Pi, CodeBuddy**, and more. You state the goal; Fugue routes the work, isolates every edit in its own Git worktree, runs independent read-only review against real test evidence, and learns how to spend less quota over time.

| Capability | Typical CLI GUI Wrapper | **Fugue** |
| :--- | :--- | :--- |
| **Execution model** | Single-thread chat tabs | **Smart orchestration**: zero-LLM local fast-path for clear tasks, automatic parallel DAG for multi-module work |
| **Workspace safety** | Agents edit your live branch directly | **Automatic Git worktrees** (or snapshot isolation for non-Git folders), selective per-file merge & turn-level rollback |
| **Quality assurance** | Trust the model when it says "done" | **Evidence-backed read-only review** (`PASS / REWORK / UNVERIFIED`) with automatic escalation & warm-session re-review |
| **Quota & cost control** | Manual switching when a limit hits | **Live quota radar**, prompt-cache-safe prefixes, **auto-relay across accounts**, auto-resume on window reset |
| **Learning & preferences** | Static markdown walls or black-box routing | **Plain-text instructions** (`Personal` + `FUGUE.md`) + **white-box editable model strengths** that improve with real outcomes |

---

## Philosophy: Radical Simplicity (大道至简)

We built Fugue around three convictions:

1. **Unlock models instead of handcuffing them.** Bloated prompt frameworks slow models down and burn tokens on ceremony. Fugue gives each step only the contract, files, and constraints it truly needs — then verifies results through real test output and independent read-only review.
2. **Simple to operate, transparent to steer.** No YAML jungles or opaque auto-routing. Write preferences in plain text, toggle any model's strengths (`UI / Backend / Test / Docs / Review`) with one click, and inspect every routing decision.
3. **Faster and cheaper the more you use it.** Clear single-module tasks skip remote planning entirely (0 planning turns). Re-reviews reuse the warm review session instead of resending full context. Real delivery outcomes and manual overrides continuously refine model selection toward your highest-efficiency choices.

```mermaid
flowchart LR
  Goal["1. State Goal"] --> Route{"Smart Router"}
  Route -->|"Clear scope"| Fast["Local Fast-Path (0 LLM plan turns)"]
  Route -->|"Cross-module"| DAG["Parallel DAG Planner"]
  Fast --> Work["Isolated Git Worktree"]
  DAG --> WorkA["Worktree A"]
  DAG --> WorkB["Worktree B"]
  WorkA --> Merge["Auto Merge-Tree"]
  WorkB --> Merge
  Work --> Review["Read-Only Independent Review"]
  Merge --> Review
  Review -->|"REWORK (warm session)"| Work
  Review -->|"PASS + Test Evidence"| Ship["Diff Review · Commit · Push · PR"]
```

---

## Real Benchmark Results

All numbers below come from frozen, reproducible end-to-end runs with external graders (counting **all** uncached input + output tokens, retries, and reviews — zero cherry-picking).

### 1. Quality vs. Cost: Direct CLI vs. Manual vs. Fugue Smart Orchestration

<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="docs/charts/orchestration-benchmark-dark.svg" />
    <img src="docs/charts/orchestration-benchmark-light.svg" alt="ParcelFlow Benchmark: Quality, Latency, and Token Efficiency" width="100%" />
  </picture>
</p>

- **Direct 1-shot CLI** finishes fast but silently misses **22 / 684** tricky edge-case contract checks and **2 / 2** iterator tests on every run (`0%` strict pass).
- **Fugue Smart Orchestration (`v0.0.93`)** achieves **684/684 + 2/2 first-pass strict quality** while cutting end-to-end time by **41.3%** (`360.1s → 211.5s`) and uncached + output tokens by **41.6%** (`71.7k → 41.9k`) compared to a manual 3-step pipeline — with **0 remote planning turns** and **0 out-of-scope edits**.

### 2. Parallel DAG Speedup & Warm-Session Re-Review Savings

<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="docs/charts/parallel-dag-dark.svg" />
    <img src="docs/charts/parallel-dag-light.svg" alt="Parallel DAG Speedup and Warm Review Savings" width="100%" />
  </picture>
</p>

- **MeshFlow (3-module monorepo, `v0.0.94`)**: Independent modules (`pricing` + `routing`) run simultaneously in isolated worktrees, cutting Wave 0 wall-clock time from **143.8s → 77.2s (-46.3%)** with **0 merge conflicts** and **12/12** external checks passing.
- **Warm incremental review (`v0.0.91`)**: Reusing the live review thread cuts rework review tokens by **68.2%** (`12.3k → 3.9k`) and zero-edit rebuttal reviews by **84.0%** (`13.2k → 2.1k`).
- **Cross-language verified**: **ParcelFlow** (Node `684/684 + 2/2`), **MeshFlow** (Node `12/12`), **TaskFlow** (Node `11/11`), **LogPulse** (Python `6/6`) — all reaching automatic `review_ready`.

---

## Built-In Highlights

- **11 Local CLIs, Native Auth**: Codex, Claude Code, Antigravity, Grok Build (ACP), OpenCode, Pi, WorkBuddy / CodeBuddy, DeepSeek Harness, ZCode, Qoder, TRAE. Zero credential copying — reuses your existing CLI logins.
- **Git & GitHub End-to-End**: One-click local Git init, isolated worktrees, per-file diff review & selective merge, AI commit messages, **1-click GitHub repo creation & push (`gh`)**, and Draft/Ready PR creation — with automatic `.env` / key protection.
- **Quota Radar & Unattended Continuity**: Track 5-hour & 7-day quota windows across accounts, auto-relay when one account hits its reserve floor, or pause and auto-resume once quota resets.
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

# Run full zero-quota regression suite (mock CLIs, 450+ tests)
npm test
```

---

## Privacy & Credits

- **100% Local-First**: Backend binds strictly to `127.0.0.1`. Configs live in `~/.fugue/`; run logs and worktrees live in `<project>/.agent-runs/` (excluded from Git locally).
- **Credits**: Inspired by the local CLI workbench aesthetic of [T3 Code](https://github.com/pingdotgg/t3code); the multi-agent orchestration engine, parallel DAG scheduler, verification loop, and Git delivery flow are independently designed and built here.
- **Community**: Special thanks to the [LINUX DO](https://linux.do) community for feedback and support.
- **More Docs**: [中文文档](README.zh-CN.md) · [Product Principles](PRODUCT.md) · [Architecture & Design](DESIGN.md) · [Release Guide](RELEASE.md)
- **License**: [MIT](LICENSE)
