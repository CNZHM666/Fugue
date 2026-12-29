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

Choose a **Main agent** to inspect project files, answer questions, and assign authorized work to itself or other models. Select **Full view** on a text diagram to see the entire drawing, zoom in, or pan. [Permissions and validation guide in Chinese](docs/main-agent.md)

| Capability | Typical CLI GUI Wrapper | **Fugue** |
| :--- | :--- | :--- |
| **Workspace architecture** | Disconnected chat tabs | **3-layer conversations**: Overview Chat (`@project` cross-project Q&A & dispatch) + Project Chat + Independent Task Tabs (`Ctrl+T`) |
| **Orchestration** | Single-thread manual prompting | **Main-agent-first + parallel DAG**: high-coupling work stays in one strong agent; independent modules parallelize cleanly with targeted rework |
| **Workspace safety** | Agents edit your live branch directly | **Automatic Git worktrees** (or snapshot isolation for non-Git folders), selective per-file merge, undo & turn-level rollback |
| **Quality assurance** | Trust the model when it says "done" | Review the diff alongside recorded checks. Required read-only reviews must pass on the current revision. |
| **Quota & resilience** | Manual switching on limits or hangs | Quota monitoring, authorized account relay and resumable checkpoints after timeouts |
| **Memory & search** | Static prompt walls or black-box routing | Personal and project instructions, conversation memory, confirmed decisions and verified deliveries with `Ctrl+K` quick search |

---

## Philosophy: Radical Simplicity (大道至简)

1. **Unlock models instead of handcuffing them.** Strip away ceremony and over-defensive prompt loops. Give models lean contracts, live quota tools, and on-demand memory recall — then verify outcomes with real test runs and independent read-only review when needed.
2. **Conversation memory.** Personal Instructions apply globally. Project rules live in `FUGUE.md` or local storage. Search confirmed decisions and verified deliveries on demand. Temporary requirements, question responses and summaries stay in their conversation.
3. **Control execution costs.** A standalone task uses the selected CLI directly. The main agent can submit a complete multi-step plan in one response. A passing suite can satisfy an optional review when the evidence matches the final files.

```mermaid
flowchart LR
  Goal["1. State Goal / Confirm Plan"] --> Route{"Main-Agent-First Orchestration"}
  Route -->|"High coupling / clear scope"| Fast["Single Strong Main Agent"]
  Route -->|"Independent packages"| DAG["Parallel DAG Waves"]
  Fast --> Work["Isolated Worktree + Real Tests"]
  DAG --> WorkA["Worktree A"]
  DAG --> WorkB["Worktree B"]
  WorkA --> Merge["Integrate Changes and Check Evidence"]
  WorkB --> Merge
  Work --> Gate{"Adaptive Review Gate"}
  Merge --> Gate
  Gate -->|"No outstanding review"| Ship["review_ready · Diff / On-Demand Review / Merge"]
  Gate -->|"Planned or requested review"| Review["Independent Read-Only Review"]
  Review -->|"REWORK (targeted)"| Work
  Review -->|"PASS"| Ship
  Ship --> Verify{"Check the exact revision"}
  Verify -->|"Failed checks"| Fix["Rerun or repair before normal merge"]
  Verify -->|"Requirements met"| Confirm["User confirms delivery"]
```

---

## Built-In Highlights

- **11 Local CLIs, Native Auth**: Codex, Claude Code, Antigravity, Grok Build (ACP), OpenCode, Pi, WorkBuddy / CodeBuddy, DeepSeek Harness, ZCode, Qoder, TRAE. Zero credential copying — reuses your existing CLI logins.
- **3-Layer Conversations & `Ctrl+K` Quick Search**: Use Overview Chat for `@project` cross-project analysis, batch dispatch, and creating new projects; Project Chat for ongoing architecture decisions; Independent Task Tabs for isolated delivery. Press `Ctrl+K` to jump across projects, tasks, chats, files, and episodic memory.
- **Git & GitHub End-to-End**: One-click local Git init, isolated worktrees, per-file diff review & selective merge, AI commit messages, **1-click GitHub repo creation & push (`gh`)**, and Draft/Ready PR creation — with automatic `.env` / key protection.
- **Context and memory** Open the context ring to see the last measured input, estimated text sent by Fugue and recalled sources, or to edit temporary requirements. Task summaries can be previewed before native compaction or a fresh session with a handoff.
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
