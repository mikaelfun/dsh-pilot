# dsh-pilot 开发约定

DSH Pilot 电脑端插件（npm 包 `@mikaelfun/dsh-pilot-bridge`）的源码仓库，公开、MIT。鸿蒙 App 在另一个私有仓库 DshConsole（`C:\Users\mikae\DevEcoStudioProjects\DshConsole`）。

- 这是公开仓库：不能提交真实密钥、内网地址、AGC 项目号、推送服务账号；示例地址用 192.168.1.10。
- `dsh-mobile-bridge` 存储作用域和 `/api/mobile-bridge/*` 路由是旧名，已配对设备的凭证存在里面，**不要改名**。
- 测试：`node --test *.test.mjs`。
- 台式机 DSH 的 desktop profile 用 `link:` 指向本目录，改完文件后要在 `cordis.patch.yml` 里切一次 disabled 开关重载插件。重载会影响正在用手机的会话，先告知用户。
- 发布：改 `package.json` 的 version，再执行 `npm publish`。令牌的位置见记忆「npm 发布」，不要写进仓库。NAS 用的是 npm 版，要手动升级。
- 多个会话并行开发时，每个会话用独立的 worktree 和分支，做法和 DshConsole 一样。
