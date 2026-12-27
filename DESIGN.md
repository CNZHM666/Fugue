# Fugue 界面规范

Fugue 围绕**「总览持续对话 + 项目持续对话 + 独立任务 Tab」**三层结构组织界面，保持高度一致的视觉语言与阅读体验。一条主阅读路径，重要状态留在视线内，辅助工具与分工详情按需展开。

## 统一输入区与核心组件

总览对话、项目对话、新建独立任务 Tab 与任务追问区采用统一底部工具栏顺序：**`+` · `额度环` · `模型 ⌄` ··· `规则` · `上下文环` · `权限 ⌄` · `↑`**，共用一套 `anchorPopover()` 浮层定位与 `+` 菜单。

共享组件在 [web/ui.js](web/ui.js)，双卡片交互组件在 [web/cards.js](web/cards.js) / [web/cards.css](web/cards.css)，全局快速搜索在 [web/quick-search.js](web/quick-search.js)，基础变量在 [web/style.css](web/style.css)，通用控件与对话渲染规格在 [web/ui.css](web/ui.css) 与 [web/discussion.css](web/discussion.css)。

| 场景 | 接口 / 文件 | 约定 |
| --- | --- | --- |
| 线性图标 | `icon(name, size)` | 默认 16px，辅助 14px，主要操作 18px，继承文字颜色，不混用 Emoji |
| 文件类型图标 | `fileIcon(path)` (`web/file-icons.js`) | 对话内文件引用使用 14px 彩色扩展名图标 + 行内基线对齐蓝色文件名链接，仅匹配真实文件扩展名 |
| 全局快速搜索 | `web/quick-search.js` (`Ctrl+K`) | 居中命令面板，同时检索项目、任务、持续对话、文件与自动情景记忆 |
| 结构化问题卡 | `renderQuestionCard` / `renderAnsweredBubble` | Codex 风格单/多题卡片，支持 `1–9` 快捷键与自定义输入，回答后折叠为紧凑蓝底气泡 |
| 方案与操作确认卡 | `renderPlanConfirmCard` / `renderScheduleConfirmCard` / `renderLocalConfirmCard` | Antigravity 文档卡片风格，主按钮采用 Antigravity 蓝（附 `Ctrl+↵`），展开支持 0-token 行内换模 |
| 交接胶囊 | `buildCapsule` / `renderCapsuleInspector` | 跨对话交接为非破坏性临时引用，点击可预览并逐项勾选带入字段 |
| 交付审阅条 | `.changeSummaryBar` (`web/app.js`) | `review_ready` 交付卡汇总改动文件与增删行数，提供「撤销」「在侧栏审阅」「请其他模型复核」（右键/Shift 可指定模型）与「合并/应用」 |
| 权限菜单 | `web/settings.js` | 统一单列弹出菜单，按风险单调递增：`只读 → 请求审查 → 自动 → 完全访问`，附工作区隔离切换与真实 CLI 能力边界说明 |

## 排版、上下文可视化与安全边界

- **高对比度行内代码**：浅色与深色模式均具备清晰底色、1px 描边与独立文字色调，避免在正文中隐身。
- **代码块与表格**：多行代码统一采用独立横向滚动 + 顶部语言/复制/自动换行 `.codeBar` 工具条，支持完整 `hljs-*` 语法高亮与 GitHub 风格 Callout（`NOTE / TIP / IMPORTANT / WARNING / CAUTION`）。
- **流式增量渲染**：持续对话与任务对话统一通过 `reconcileProse` 增量更新已稳定段落，避免整块闪烁与选区丢失。
- **上下文环与自动压缩**：输入区底栏以颜色编码圆环呈现上下文占用；任务 Tab 弹出面板提供四段真实构成条（缓存复用 / 新输入 / 缓存写入 / 输出）、≥75% 告警、`60% / 75% / 85%` 自动压缩阈值及一键「压缩 / 压缩并换平台」；持续对话弹出面板提供一键「压缩上下文（保留决策）」与「开始新话题」，时间线以分隔条清晰标记压缩与重置边界。
- **验收与安全边界**：变更卡、复核意见与测试命令证据清晰分列，无变更时隐藏审阅卡，人工合并与直写确认不可绕过。
- **一体化无框顶栏**：桌面端隐藏原生系统标题栏，将拖拽区融入 `.sidebarBrand` / `.workHeader`，Windows 右上角窗口控制按钮通过透明 `titleBarOverlay` 无缝叠加并随浅/深主题自动同步前景色，顶部右侧按钮自动避让窗口控制区。
- **统一细短右侧滚动条规范**：全产品所有滚动条默认贴合所在界面/分栏**最右侧边缘**（主内容栏通过全宽滚动容器或 `.chatScrollRail` 固定在最右边，避免浮在中间内容栏旁）；隐藏 Windows 原生上下箭头，统一采用细短圆角胶囊滑块（宽 4px、高 22–44px、默认静默半透明并在滚动或悬停时显现）。
