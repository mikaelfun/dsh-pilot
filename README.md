# DSH Pilot 插件（@mikaelfun/dsh-pilot-bridge）

鸿蒙 App「DSH Pilot」的电脑端插件（DeepSeek Harness Host Bundle）。装好后，手机扫码配对，就能通过 HTTPS/WSS 直接使用这台电脑上的 DSH：看会话、发消息、处理审批和提问、收发附件。Windows、macOS、Linux 和 NAS（Docker）上的 DSH 都可以用。

## 安装

最省事：在电脑 DSH 的任意会话里说一句

> 请用插件管理器安装并启用 npm 包 @mikaelfun/dsh-pilot-bridge

也可以用命令行（`<profile>` 换成你的 profile 名，桌面版通常是 `desktop`，网页版是 `web`）：

```
dsh plugin --profile <profile> add @mikaelfun/dsh-pilot-bridge
```

装好立即生效，不用重启 DSH。

## 让局域网里的手机连上

默认只监听 `127.0.0.1:3083`，只有本机能连。要让同一局域网的手机连接，在 profile 的 `cordis.patch.yml` 里覆盖这一行的配置：

```yaml
- id: dsh-pilot-bridge
  config:
    host: 0.0.0.0           # 监听所有网卡
    port: 3083
    advertise: [192.168.1.10]  # 可选：只把这些地址放进配对二维码（默认所有网卡）
    name: 我的电脑           # 可选：手机上显示的名字，默认主机名
```

然后在系统防火墙里放行 TCP 3083（建议只放行家庭网段）。Docker 里运行的 DSH 还要把 3083 端口映射出来。

不要把这个端口暴露到公网；外出使用请走 VPN（如 WireGuard、Tailscale）。

## 配对

1. 在电脑 DSH 的「设置 → DSH Pilot 手机端」点「配对新手机」，屏幕上出现二维码。
2. 在手机 DSH Pilot 里点「添加电脑 → 扫码配对」。扫不了码时，可以点「复制配对链接」，再粘贴到 App 里。

每台手机有独立凭证，可在同一个设置页随时撤销。

## 安全

- 连接使用自签证书，手机配对时核对证书指纹并固定信任这一张，不跳过校验。
- 配对票据一次性、短时有效；设备凭证只在电脑上保存哈希。
- 手机只能访问 App 需要的接口，不开放 DSH 管理接口。

## 推送通知（可选）

插件能在任务需要你处理或完成时经华为 Push Kit 通知手机，但需要 DSH Pilot 应用在 AppGallery Connect 的推送服务账号，配置 `push.serviceAccount`（服务账号 JSON 的路径）。没有这个账号时推送不可用，其它功能不受影响。

## 反馈问题和建议

- **推荐**：在手机 DSH Pilot 的「设置 → 关于 → 意见反馈」里选「通过电脑上的 DSH 整理反馈」。App 会在你选的电脑上新建一个会话，DSH 会问清问题、补齐版本信息、去掉隐私信息、查重，整理成 Issue 给你看，你确认后再提交。
- 直接提 Issue：<https://github.com/mikaelfun/dsh-pilot/issues/new/choose>
- 发邮件：604662091@qq.com

## 开发

源码仓库：<https://github.com/mikaelfun/dsh-pilot>。测试：

```
node --test *.test.mjs
```
