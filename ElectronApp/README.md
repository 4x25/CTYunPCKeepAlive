# CTYunPCKeepAlive Electron

这是 CTYunPCKeepAlive 的 Windows 桌面客户端。它负责打开 `https://pc.ctyun.cn/` 并注入用户脚本。保活、积分任务、云智助手和设置由 [UserScript](../UserScript/README.md) 负责。

## 工作方式

1. 主进程创建固定宽度的窗口，加载天翼云电脑页面。页面加载后，preload 显示加载提示。
2. preload 优先请求本机开发地址 `http://127.0.0.1:5173/__vite-plugin-monkey.install.user.js`。如果本地脚本不可用，则通过预设的 GitHub 代理获取 [`dist` 分支的正式脚本](https://github.com/4x25/CTYunPCKeepAlive/raw/refs/heads/dist/user-script.user.js)。
3. preload 检查 HTTP 状态和脚本开头的 `// ==UserScript==` 标记，注入应用版本号和脚本。界面挂载后加载提示消失；所有来源均失败时，窗口显示错误信息。

重新打开客户端即可加载新发布的正式脚本。「设置 → 版本更新」分别显示客户端版本和脚本版本，「检查版本更新」查询客户端版本。

## 开发

联调时，在仓库根目录打开两个终端。先启动用户脚本开发服务，确认它监听 `5173` 端口：

```bash
cd UserScript
npm install
npm run dev
```

随后在另一个终端启动 Electron：

```bash
cd ElectronApp
npm install
npm run dev
```

如需通过 CDP 联调，在 `ElectronApp/` 下使用调试参数启动，再从另一个终端连接客户端窗口：

```bash
npm run dev -- --remoteDebuggingPort 9222
agent-browser --session ctyun-client connect 9222
```

## 构建

本项目仅维护 Windows 发布产物。

```bash
npm run build
npm run build:win
```

- `npm run build`：执行 TypeScript 检查并生成 Electron 主进程与 preload 产物。
- `npm run build:win`：调用 electron-builder 生成 Windows 安装包和便携版。发布工作流使用 `-- --x64 --publish never` 指定架构，并由独立步骤上传产物。
- `npm run build:unpack`：生成未打包目录，适合本地检查构建内容。

构建产物默认输出到 `dist/`，中间产物输出到 `out/`。这些目录不应提交到仓库。

## 目录说明

```text
ElectronApp/
├── src/main/       # Electron 主进程
├── src/preload/    # 页面注入逻辑
├── resources/      # Windows 图标资源
├── package.json
├── electron-builder.yml
├── electron.vite.config.ts
└── tsconfig.node.json
```

## 发布与维护

1. 更新 `ElectronApp/package.json` 中的 `version`（例如 `1.3.1`），确认发布提交已包含版本变更。
2. 在该提交上创建并推送对应的 `vX.Y.Z` 标签，例如：

   ```bash
   git tag v1.3.1
   git push origin v1.3.1
   ```

3. [Release ElectronApp](../.github/workflows/release-electron.yml) 响应 `v*` 标签，校验版本后仅构建 Windows x64 客户端，将 `-setup.exe` 和 `-portable.exe` 上传到对应的 GitHub Release，并标记为 Latest。手动重跑时填写已有的客户端标签，构建源码取自该标签。

用户脚本通过 [`@YYYY.MM.DD` 标签独立发布](../UserScript/README.md#userscript-正式版)。

- Windows 图标由 `resources/icon.ico` 提供，并在 `electron-builder.yml` 中显式配置。
- 如果远程脚本地址、仓库名或发布分支变化，需要同步修改 `src/preload/index.ts`。

## 免责声明

本应用不是天翼云、天翼云电脑或中国电信的官方客户端。请仅在你有权使用的账号和资源上使用，并自行承担由使用本项目带来的兼容性、账号和服务风险。
