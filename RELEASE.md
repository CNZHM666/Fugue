# Fugue 发布与更新说明

## Windows 本地打包

`npm run package` 和 `npm run make` 都只保留一份可运行的便携版，入口为 `out/Fugue/Fugue.exe`。构建脚本先校验源码与成品的构建 ID 并运行桌面验收，通过后再替换旧版、清理旧预览包、安装包及更新包。`out/benchmarks` 和其他无关目录原样保留。

桌面验收用临时项目和模拟账号启动刚打好的程序，覆盖主 Agent 与任务交互、阅读排版、窗口布局、额度切换、任务输入框、队列与图表。真实账号测试需另行选择授权账号，不会在打包时自动消耗模型额度。

需要演练安装和更新时，单独运行 `npm run make:release`，产物位于 `out-ci/local/`。GitHub Actions 的正式发版流程保持独立。

## 自动发版流程（Windows / macOS / Linux）

本项目使用公开仓库 `CNZHM666/Fugue` 统一托管源码与三端发行包，通过 [`.github/workflows/release.yml`](.github/workflows/release.yml) 自动构建并发布。

1. 更新 `package.json` 与 `package-lock.json` 的版本号（例如 `0.1.0`）。
2. 本地执行 `npm test`（Windows 可选执行 `npm run make:release` 与 `node scripts/check-update.mjs` 做安装与回滚演练）。
3. 提交代码并推送版本标签：
   ```bash
   git tag v0.1.0
   git push origin main --tags
   ```
4. GitHub Actions 将在 `ubuntu-latest` 跑完回归测试后，并行构建：
   - **Windows x64**：`Fugue-Setup.exe`、`Fugue-<ver>-full.nupkg`、`RELEASES`、`Fugue-<ver>-win32-x64-portable.zip`
   - **macOS Apple Silicon (arm64)**：`Fugue-<ver>-darwin-arm64.dmg`、`Fugue-<ver>-darwin-arm64.zip`
   - **macOS Intel (x64)**：`Fugue-<ver>-darwin-x64.dmg`、`Fugue-<ver>-darwin-x64.zip`
   - **Linux x64**：`fugue_<ver>_amd64.deb`、`Fugue-<ver>-linux-x64.zip`
   - 统一生成 `SHA256SUMS.txt` 并发布至 GitHub Releases。

## Windows 应用内自动更新与回滚机制

- 通过 `Fugue-Setup.exe` 安装后，可在「设置 → 常规」检查并安装高于当前版本的正式 Release（`vX.Y.Z`，不推送 prerelease / draft）。
- 客户端校验 `CNZHM666/Fugue` 的资产名称、字节大小与 GitHub 返回的 SHA-256 摘要，更新前备份配置、项目列表与草稿。
- 新进程启动并确认渲染健康后才完成切换；若提前退出或超时，独立更新助手 `FugueUpdate.exe` 自动恢复上一版本。
- macOS、Linux 与 Windows 便携版暂不支持应用内原地替换，请直接从 GitHub Releases 下载新版覆盖安装。
