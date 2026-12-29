# Fugue 的 CLI 适配与本地 ACP 接入

## 如何选择

优先使用内置入口。它们知道各自的登录、沙箱、模型和命令行参数。已有其他支持 ACP 标准输入输出的本地工具时，可以通过 `agents.json` 添加自定义入口。

| 工具 | 运行方式 | Fugue 如何处理 |
| --- | --- | --- |
| Codex | app-server | 绑定线程和轮次，支持轮内追加、文件和命令审批、图片、用量和按轮中断 |
| Claude Code | stream-json 或 Claude Agent SDK | 双向审批、工具和子任务事件，SDK 可接收结构化结果 |
| Antigravity | ACP | 协商模型与思考强度，区分图片能力和只读规划模式 |
| OpenCode | ACP 或本机 Server | 协商模型与模式，支持工具审批、会话恢复和图片。Server 通过 SSE 接收事件 |
| Pi | RPC 和 Fugue 扩展 | 按会话开放工具，支持轮内追加，等待原生重试结束，避免重复提交提示词 |
| Grok Build | Grok 2.x 的 ACP | 复用已有账号标识，按握手选择鉴权方式，独立探测模型 |
| Grok Build 高级选项 | Cursor SDK | 独立密钥、本地会话、工具审批、图片、MCP、轮内追加和检查点分支 |
| 旧版 Cursor Agent | JSON | 按原命令和会话 ID 续接，独立处理凭据 |
| CodeBuddy | stream-json | 合并工具调用与返回，记录输出、错误和用量 |
| DeepSeek Harness | headless JSON | 识别工具拒绝、分步用量和最终嵌套错误，截断记录不能证明测试成功 |
| Qoder 国内版、国际版 | stream-json | 传附件、按 ID 恢复、记录工具和用量。自动模式使用 `accept_edits` |
| TRAE | exec JSONL | 用 `thread.started` 的 ID 恢复，传图片，审阅时显式设置 `read-only` |
| ZCode | stream-json | 显式指定 `build` 或 `edit`，传附件并恢复指定会话。Windows 标准 Node 启动器可传递长输入。独立原生程序仍受系统命令行长度限制 |
| 本地 ACP 命令 | ACP 标准输入输出 | 探测模型、图片、恢复、HTTP MCP 和当前模型的思考档位。只处理当前会话的实时事件 |

各 CLI 版本、账号和模型支持的功能有差异。模型清单支持某类输入时，发起请求前仍会核对已知限制。工具完成但没有可靠命令退出码时，新适配器会把命令结果标为未确认。只读能力需要具体驱动保证，通用 ACP 默认不参加只读审阅。

## 模型如何选择执行者

在项目对话或规划中用自己的话描述要求即可。例如“不要用 Claude，让 Codex 修复 OpenCode 的适配器”。主模型结合上下文解析分工、排除、偏好和独立复核。Fugue 只验证模型返回的结构化分工，包括项目授权、只读能力、图片支持、思考强度和账号限制。单独提及某个工具的名字不会自动切换账号。技能是否适用也交给模型判断。保留了明确的 `@账号:模型`、`$技能`、模型选择器和确认按钮。

主模型可能理解错用户的意图。涉及多个账号或禁止使用某个模型时，建议查看方案卡上的分工。需要强制限制可用范围时，使用项目分工授权、手动指定或锁定账号。主模型拿到的清单区分可自动选择的候选和需要确认的候选，无法满足指定分工时应先澄清。

## Grok Build 双后端

- 默认在本机使用 [Grok Build CLI](https://docs.grok.com/build/cli/headless-scripting)，通过 `grok agent stdio` 建立 ACP 会话。支持 CLI 自身的登录，绑定密钥目录时读取 `XAI_API_KEY`。保留已有的 `cursoragent` 账号标识和显式配置的旧版 Cursor CLI。
- 在“添加账号 → Grok Build → 高级设置”选中“Cursor SDK”，选择含 `.env` 的独立配置目录，文件中设置 `CURSOR_API_KEY`。绑定只验证本机凭据是否存在。请在模型列表中刷新，确认此密钥实际可用的模型和权限。SDK 选项不要求先安装 Grok CLI。参见 [TypeScript SDK 文档](https://docs.grok.com/build/agents-window/sdk/typescript)。
- 账号、工作目录、密钥和会话共同限定 SDK 本地存储。后端切换需要手动选择，旧会话 ID 不跨后端复用。SDK 回退从完成轮次的检查点分支，不会自动撤销磁盘上的文件修改。Windows 下 SDK 没有文件系统隔离。普通权限请单独交互运行，Grok 两个后端都不用于严格只读审阅。
- [Claude Agent SDK](https://platform.claude.com/docs/en/agent-sdk/typescript) 和 [OpenCode Server](https://opencode.ai/docs/build/api) 也可在相应工具的高级设置中选用。两者都需要已安装的对应 CLI。Server 只监听本机回环地址，每次运行使用独立的临时密码。旧账号继续使用原有协议。

## 添加本地 ACP 命令

已在本机安装并登录 [GitHub Copilot CLI](https://docs.github.com/en/copilot/reference/copilot-cli-reference/acp-server) 或 [Kiro CLI](https://kiro.dev/docs/cli/reference/cli-commands/) 时，可以在添加账号页面直接选择对应的 ACP 预设。预设只连接本机命令，不自动下载或启用接力。其他工具按以下步骤添加。

1. 安装并登录可信的本地 CLI。先确认它提供基于标准输入输出的 ACP 服务。Fugue 不会下载第三方命令。
2. 在 `%USERPROFILE%\.fugue\agents.json` 中添加一个独立成员。设置了 `FUGUE_HOME` 时，使用该目录下的 `agents.json`。保留原有成员。以下示例用已安装的 OpenCode 演示协议参数，日常使用 OpenCode 时直接选内置入口即可。

```json
{
  "my-acp": {
    "protocol": "acp",
    "command": "opencode",
    "args": ["acp"]
  }
}
```

3. 用实际可执行文件名或绝对路径替换 `command`，每个参数单独放入 `args` 数组。进程本身就运行 ACP 服务时可用空数组。不要放入 `{prompt}`、令牌、管道或整条 Shell 命令。工具会继承适配器允许的本机环境，在任务工作目录运行。
4. 重启 Fugue，在模型列表中刷新该入口，或在任务开头写 `@my-acp`。模型探测会初始化客户端并创建一个空会话，不发送任务内容。有些工具会在本机历史中保留这个会话。
5. 对没有模型清单的工具可使用 CLI 默认模型，或在该成员上配置 `"models": ["model-id"]`。启用图片、恢复会话或设置思考强度前，实际握手仍需支持这些能力。

自定义 ACP 工具能直接运行本机代码。Fugue 只能审批它主动提交的请求，不能为任意命令提供操作系统级隔离。遇到仅支持永久放行的请求会拒绝，避免改写本机长期授权。按 ID 续接优先使用 `session/load`，仅声明 `session/resume` 的工具会改用后者。两种方式都缺失时不会擅自恢复最近会话。

## 兼容旧版本和脚本

原有 Qoder、TRAE、ZCode 的自定义文本脚本可显式配置 `"transport": "text"`。非标准可执行文件带参数前缀且未指定传输方式时，这三类旧脚本默认继续走纯文本。支持结构化输出的封装脚本可以显式指定 `"transport": "stream-json"`（Qoder、ZCode）或 `"transport": "json"`（TRAE）。ZCode 启动仍会明确传入权限模式。CLI 拒绝参数时请升级对应工具，Fugue 不会为了切换格式而重新派发同一任务。

## 设计对照与验证

本轮对照 [T3 Code 的内置驱动注册](https://github.com/pingdotgg/t3code/blob/2b1e60ddb0a3cbe750b2c99d14174761da03516b/apps/server/src/provider/builtInDrivers.ts)、[统一适配器接口](https://github.com/pingdotgg/t3code/blob/2b1e60ddb0a3cbe750b2c99d14174761da03516b/packages/provider-core/src/server/ProviderAdapter.ts)、[ACP 会话实现](https://github.com/pingdotgg/t3code/blob/2b1e60ddb0a3cbe750b2c99d14174761da03516b/packages/provider-acp/src/server/AcpSessionRuntime.ts)和 [Pi 驱动](https://github.com/pingdotgg/t3code/blob/2b1e60ddb0a3cbe750b2c99d14174761da03516b/packages/provider-pi/src/server/adapter.ts)。Fugue 复用本机已有 CLI，沿用自己的任务调度、测试证据与审批范围。T3 Code 的 [Grok Build](https://github.com/pingdotgg/t3code/blob/2b1e60ddb0a3cbe750b2c99d14174761da03516b/docs/user/providers-grok.md) 使用 Cursor SDK，Fugue 可选相同 SDK，同时保留默认的 Grok ACP 和旧版 Cursor CLI 兼容路径。

命令及事件格式可查阅 [Qoder 参数](https://docs.qoder.com/cli/cli-reference)、[TRAE 自动化](https://docs.trae.cn/cli_non-interactive-execution?lang=zh)、[DeepSeek Harness 事件](https://github.com/deepseek-ai/deepseek-harness/blob/a27af8b2726eccfcbdbffc1c79b5100248bb81bc/packages/bundle/headless/README.md)、[ZCode 权限](https://github.com/zai-org/ZCode/blob/82a618d43999f50b22115cfba5d602ec2c6b9e8b/apps/zcode-cli/docs/usage/05-permissions.md)和 [CodeBuddy 无头模式](https://www.codebuddy.ai/docs/cli/headless)。

协议回归测试使用本地子进程与模拟消息，不需要真实模型账号。

```powershell
node --test test/provider-drivers.test.mjs test/cli-parity.test.mjs test/native-backends.test.mjs test/model-switch.test.mjs
```
