# CTYunPCKeepAlive

天翼云电脑续命工具：定时为天翼云电脑保活，查看积分与云智助手 Token，并按需自动完成任务。

本项目由两部分组成，共用同一套核心逻辑：

| 模块 | 说明 | 详细文档 |
| --- | --- | --- |
| [`UserScript`](./UserScript) | 核心业务。运行在天翼云电脑网页中，可直接安装到 Tampermonkey / Violentmonkey 等用户脚本管理器 | [UserScript/README.md](./UserScript/README.md) |
| [`ElectronApp`](./ElectronApp) | Windows 桌面客户端。加载天翼云电脑网页并注入用户脚本，无需浏览器扩展 | [ElectronApp/README.md](./ElectronApp/README.md) |

## 功能

- **云电脑**：查看云电脑、云手机等桌面的运行状态，点击「续命」手动保活，或按设定间隔定时保活（默认 19 分钟）。将鼠标悬停在进度环上可查看预计下次保活时间。
- **积分任务**：查看积分余额与今日进度，完成登录云电脑、累计使用时长和 AI 对话任务。
- **云智助手 Token**：查看可用额度和用量，完成每日签到、领取连续 7 天签到奖励。
- **设置**：调整续命间隔、检查版本更新，查看和筛选当前页面最近 1000 条运行日志。

普通保活会同时发起只读预览和云智助手保活，任意一路确认成功即可。只读预览默认保持约 8 秒，时长积分任务按剩余进度分段连接。

## 界面截图

<p align="center">
  <img width="48%" alt="云电脑列表和手动续命按钮" src="./screenshots/云电脑.png" />
  <img width="48%" alt="积分余额和今日任务进度" src="./screenshots/积分任务.png" />
  <br />
  <img width="48%" alt="云智助手 Token 用量和签到奖励" src="./screenshots/云智助手.png" />
  <img width="48%" alt="续命间隔、版本更新和运行日志设置" src="./screenshots/设置.png" />
</p>

**积分和 Token 任务的「自动」开关默认关闭**，可在任务列表中逐项开启。截图展示了开启后的状态。定时保活独立运行。

## 安装

### 方式一：用户脚本（浏览器）

1. 安装 Tampermonkey、Violentmonkey 或其他兼容的用户脚本管理器。
2. 打开以下地址并确认安装：

   <https://4x25.github.io/CTYunPCKeepAlive/user-script.user.js>

3. 按脚本管理器提示确认[网站访问权限](./UserScript/README.md#网络访问)，访问 <https://pc.ctyun.cn/> 并完成登录。

### 方式二：Windows 桌面客户端（Electron）

在 [Windows 客户端下载页](https://github.com/4x25/CTYunPCKeepAlive/releases/latest) 的 Assets 中选择 `-setup.exe` 安装包或 `-portable.exe` 便携版，双击运行即可。

> 国内访问 GitHub 较慢时，可通过代理加速站下载，例如：
> <https://github.404.vin> · <https://gh.llkk.cc> · <https://gh-proxy.net> · <https://edgeone.gh-proxy.org> · <https://cdn.gh-proxy.org> · <https://hk.gh-proxy.org> · <https://gh-proxy.org>

### 登录与本地数据

主站和云智助手使用密码登录成功后，脚本会在本机分别加密保存登录凭据，供云智助手自动登录使用。主站验证码登录不保存密码。在工具中点击「退出登录」可清除已保存的凭据。详见[登录凭据说明](./UserScript/README.md#登录凭据)。

## 发布与更新

| 标签 | 发布内容 | 更新方式 |
| --- | --- | --- |
| `@YYYY.MM.DD` | [UserScript](./.github/workflows/release.yml)：更新 `dist` 分支的 `user-script.user.js`，创建脚本 Release | 浏览器用户在脚本管理器中检查更新，确认后刷新页面；桌面用户重新打开客户端即可加载正式脚本。 |
| `vX.Y.Z` | [ElectronApp](./.github/workflows/release-electron.yml)：发布 Windows x64 安装包和便携版 | 从 [GitHub Releases](https://github.com/4x25/CTYunPCKeepAlive/releases/latest) 下载对应文件。 |

「设置 → 检查版本更新」按运行环境查询 [GitHub Releases](https://github.com/4x25/CTYunPCKeepAlive/releases)：浏览器查询脚本版本，桌面客户端查询应用版本。客户端的设置页也会显示当前加载的脚本版本。

### ElectronApp 发布产物

| 文件后缀 | 类型说明 | 推荐场景 |
| --- | --- | --- |
| `-setup.exe` | 安装包版本 | 首次安装或长期使用 |
| `-portable.exe` | 单文件便携版 | 临时使用或免安装需求 |

> 💡 如无特殊需求，**建议使用 `-setup.exe` 后缀的安装包版本**。

## 开发与构建

建议使用 Node.js 24 和 npm。两个模块分别安装依赖，联调时先启动用户脚本开发服务，再在另一个终端启动客户端。

用户脚本：

```bash
cd UserScript
npm install
npm run dev      # 开发模式，vite-plugin-monkey 提供 http://127.0.0.1:5173/__vite-plugin-monkey.install.user.js
npm test         # 运行自动测试
npm run build    # 构建产物 dist/user-script.user.js
```

Electron 客户端：

```bash
cd ElectronApp
npm install
npm run dev
npm run build       # 检查类型并构建主进程和 preload
npm run build:win   # 生成 Windows 安装包和便携版
```

更详细的联调、构建与发布流程见各子模块 README。

## 目录结构

```text
CTYunPCKeepAlive/
├── UserScript/     # 核心业务：用户脚本（React + Ant Design + vite-plugin-monkey）
├── ElectronApp/    # Electron 桌面壳（主进程 + preload 注入）
├── screenshots/    # README 界面截图
└── LICENSE
```

## 问题反馈

如有问题或建议，欢迎在 [Issues](https://github.com/4x25/CTYunPCKeepAlive/issues) 中提交。

## 免责声明

本项目不是天翼云、天翼云电脑或中国电信的官方项目，与其无任何隶属关系。请仅在你有权使用的账号和资源上使用，并自行承担由使用本项目带来的兼容性、账号和服务风险。

## 许可证

[MIT](./LICENSE) © 4x25
