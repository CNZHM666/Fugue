# Fugue 自托管

下面的命令仅为部署示例。使用 Node 22.13+、Git 和非特权专用账户。服务可以在该账户的权限范围内执行代理任务。只挂载允许操作的项目，按需安装并登录代理 CLI 和 GitHub CLI。默认启动仍只监听本机，无需登录。

## 本机与 Tailscale Serve

在项目目录中运行 `FUGUE_REMOTE=1 node /opt/fugue/server.mjs`，也可用 `node /opt/fugue/server.mjs --remote /srv/fugue/project`。桌面端可在常规设置的「远程与推送」先设口令再开启并重启。桌面端使用动态端口，反代应指向实际端口。无头实例默认使用 4317。

```sh
tailscale serve https / http://127.0.0.1:4317
```

使用自己的 HTTPS 地址。仅在确认代理覆盖客户端转发头且没有其他直连路径时启用 `FUGUE_TRUST_PROXY=1`，用于 Secure Cookie 和来源 IP。设置 `FUGUE_PUBLIC_URL=https://主机名` 让终端显示正确的配对链接。反代应截断 /mcp，服务端也拒绝非回环和带转发头的 MCP 请求。限制 tailnet 访问权限，避免记录含 code 的请求 URL 和启动日志。

## VPS、systemd 和 Caddy

1. 将应用放到 /opt/fugue，执行 `npm ci --omit=dev`。准备 fugue 用户和组、可写项目 /srv/fugue/project 和 /etc/fugue 目录。核对 Node 路径和服务账户的 PATH。
2. 创建仅管理员可读的 /etc/fugue/remote.env，替换域名并填入随机长口令。首次初始化后从环境文件移除口令并重启。已有哈希优先，更改口令使用设置页。
3. 复制 systemd/fugue.service 到 /etc/systemd/system，运行 `systemctl daemon-reload` 和 `systemctl enable --now fugue`。将 Caddyfile 中的域名换成已指向主机的域名，配置 Caddy 并重载。防火墙仅允许必要的 HTTPS 和证书验证流量，不公开应用端口。

```ini
FUGUE_ALLOWED_HOSTS=fugue.example.com
FUGUE_PUBLIC_URL=https://fugue.example.com
FUGUE_TRUST_PROXY=1
FUGUE_REMOTE_PASSWORD=首次启动前替换
```

## Docker

在 deploy 下准备 data 和 project 目录，允许 UID 1000 写入，project 指向目标项目。设置上例中的 FUGUE_ALLOWED_HOSTS 和一次性初始化口令，执行 `docker compose up -d --build`。首次启动后移除口令并重建容器。宿主机沿用 Caddy 模板。容器内监听全部接口，宿主机端口只映射到回环，不要让不受信任的容器加入此网络。镜像仅提供应用运行环境，另行添加所需 CLI。不要挂载 Docker socket。

## 手机和设备管理

- 扫描设置页二维码，或在手机登录页输入终端显示的六位码。每次生成使旧码失效，五分钟内可使用一次。首次无口令时先用配对码登录再设置口令。会话保留 14 天，重启、改密或注销全部设备后重新登录。
- HTTPS 下登录后通过 Safari 分享菜单或 Chrome 菜单添加到主屏幕。断网仅显示重试页。局域网可显式配置 FUGUE_HOST 和逗号分隔的 FUGUE_ALLOWED_HOSTS。明文 HTTP 无法保护口令与 Cookie，不启用离线功能，建议使用回环加 HTTPS 反代。
- 限制模式允许查看进度、单次审批和隔离派 PR。限制应用于全部远程会话。主机可用 FUGUE_REMOTE_READ_ONLY=0 临时恢复管理，或 FUGUE_REMOTE=0 恢复本机模式后修改设置。远程开关重启生效，显式环境变量优先。
- 通知默认关闭。填写手机访问地址及完整 HTTPS 端点，Bark 使用含设备密钥的推送地址，ntfy 使用主题地址，Telegram 使用 Bot 的 sendMessage 地址及 Chat ID，飞书、企业微信、钉钉使用文本机器人地址，通用 Webhook 接收 title、body、url。保存后点发送测试通知。静音按主机本地时间。端点可能含密钥，保存在 FUGUE_HOME/remote-auth.json，限制目录及备份权限，避免放入项目。切勿把该文件、环境文件或真实项目提交进镜像。
