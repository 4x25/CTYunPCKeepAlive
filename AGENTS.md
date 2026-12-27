# AGENTS.md

## 项目概览

天翼云电脑续命工具，两个 npm 包共用一套核心业务：

- `UserScript/`：**全部业务逻辑**。React + Ant Design + vite-plugin-monkey，产物 `dist/user-script.user.js` 可安装到油猴，也由 Electron 客户端加载。
- `ElectronApp/`：Windows 桌面壳。主进程只负责创建窗口、加载 `https://pc.ctyun.cn/`；preload 负责注入用户脚本。**不要在 Electron 层增加业务逻辑、凭据存储或 IPC 数据通道。**
- `UserScript/src/main.tsx` 是脚本入口，`UserScript/src/App.tsx` 按 hash 路由渲染登录页/桌面列表；`ElectronApp/src/main/index.ts` 和 `src/preload/index.ts` 是桌面壳入口。
- 日志格式化与脱敏在 `UserScript/src/utils/logging.ts`，store 与 `logger` 在 `UserScript/src/utils/logger.ts`。

## 环境与启动

建议使用 Node.js 24。CI 使用 Node.js 22 的最新补丁版本，测试依赖 TypeScript 类型剥离和 `module.registerHooks`。每个子包独立 `npm install`，仓库不提交 lockfile（`.gitignore` 已忽略 `package-lock.json`）。

### UserScript

```bash
cd UserScript
npm install
npm run dev     # http://127.0.0.1:5173/__vite-plugin-monkey.install.user.js
npm run build   # tsc -b && vite build
npm test        # node --test tests/*.test.mjs
```

单跑一个测试文件：

```bash
node --test tests/assistant-session.test.mjs
```

### ElectronApp

```bash
cd ElectronApp
npm install     # 见下方 Electron 二进制下载坑
npm run dev
npm run build   # typecheck + electron-vite build
npm run build:win   # Windows 安装包/便携版，仅维护 Windows 产物
```

**Electron 二进制下载坑**：`postinstall` 会从 GitHub 下载 Electron，国内网络常失败。用镜像重装：

```bash
ELECTRON_MIRROR=https://npmmirror.com/mirrors/electron/ ELECTRON_CUSTOM_DIR='{{ version }}' npm install
```

`electron-builder.yml` 里的 `electronDownload.mirror` 只影响打包，不影响 `postinstall` 下载。

### 联调顺序（重要）

1. 先启动 `UserScript` 的 `npm run dev`（固定 5173）。
2. 再启动 `ElectronApp` 的 `npm run dev`。
3. Electron preload 优先加载 `http://127.0.0.1:5173/__vite-plugin-monkey.install.user.js`，失败才回退 GitHub 代理的 `dist` 分支远程脚本。**如果 5173 没启动，客户端会加载线上旧版脚本，本地修改看起来“没生效”。**

需要自动化操作客户端窗口时，以调试端口启动：

```bash
cd ElectronApp
npm run dev -- --remoteDebuggingPort 9222
```

然后用 agent-browser（全局 CLI）连接，不要把用户自己的浏览器当作目标：

```bash
agent-browser --session ctyun-client connect 9222
```

## 核心架构与约束

### 页面窗口与原生 API

- 用户脚本管理器沙箱里的 `window` 是包装代理对象，不是页面真实 `Window`；Electron 是把脚本注入页面主世界，此时 `unsafeWindow` 不存在。两者统一通过 `src/utils/page-window.ts` 的 `pageWindow` 拿到真实页面窗口，**全仓库只允许这一处写 `unsafeWindow || window`**，业务代码不要再重复。
- 普通 DOM、`localStorage`、`location`、事件监听以及 `window.setTimeout(...)` 这类方法调用直接用 `window` 即可；只有以下场景必须用 `pageWindow`：
  - 原生方法脱离原对象调用，例如从隐藏 iframe 取出的 `fetch` / `setTimeout` / `clearTimeout` 的 receiver；
  - 读写页面主世界全局，例如 `__APP__`、`CTYunPCKeepAliveAppVersion`、`hookWindow()`。
- 原生方法必须绑定真实 `Window`。绑定到沙箱 `window` 会抛 `Uncaught TypeError: Illegal invocation`，并连带破坏官方页面的定时器和 SDK 初始化。

### 官方页面依赖

- `UserScript` 依赖天翼云页面结构和官方 `main.*` bundle：`src/layouts/ExternalLayout/useCTYunSDK.ts` 优先通过 `src/utils/ctyun-sdk.ts` 复用官方页面的 webpack 运行时，定位 Inversify 容器并解析 `desktop` / `clink` / `auth` 单例写入 `window.__APP__`；运行时入口不可用时才回退到下载官方脚本、定点替换 mount 逻辑的旧方案。官方页面改版后，容器/服务探测规则和兜底替换字符串可能需要同步调整。
- 云智助手使用双通道：浏览器由油猴在助手和统一登录 iframe 内安装 `postMessage` 接收端；Electron 由主站直接控制 `contentWindow`，依赖 `webSecurity: false`。两端共用 `src/utils/assistant-page.ts` 的页面操作和官方 HTTP 运行时。
- 客户端识别：preload 注入 `window.CTYunPCKeepAliveAppVersion`，脚本再结合 UA 的 `Electron/` 判断 `isElectronClient`（`src/utils/env.ts`）。

### 凭据与云智助手

- 凭据由 `UserScript/src/utils/credentials.ts` 管理：Web Crypto AES-GCM 加密，密文存 `pc.ctyun.cn` 的 localStorage（`CTYunPCKeepAlive_CREDENTIALS`），随机不可导出密钥存同源 IndexedDB（`CTYunPCKeepAlive`）。不要改回 Electron safeStorage/IPC 方案，也不要把明文写入磁盘或日志。
- 主站密码登录成功后由 `src/utils/credential-capture.ts` 保存；必须等进入 `#/desktop-list` 且 `authData` 更新后才写。验证码登录不会保存凭据。
- 助手使用常驻 iframe（id `CTYunPCKeepAlive-assistant`）。`src/utils/assistant.ts` 负责自动登录、会话绑定、失效重登、并发合并；`assistant-bridge.ts` 管理双通道、页面实例 ID、消息回执及官方密码登录候选的加密传输，继续使用官方 `login-success` 回跳消息；Electron 直接通道为当前 iframe 文档安装并释放接收端。`assistant-http.ts` / `assistant-response.ts` 负责在 iframe 内发 HTTP 对话并解析 SSE/JSON。
- 助手人工密码登录的候选凭据先在内存中准备密文，会话就绪后才写入主站 localStorage 的 `CTYunPCKeepAlive_ASSISTANT_CREDENTIALS`。自动登录优先读取助手凭据，缺失时使用主站凭据；主站密码凭据更新或退出时同时清理助手条目。
- **自动流程仅在需要人工介入时展开助手登录页**（自动登录失败、验证码/二次验证、缺少凭据），人工登录成功后必须自动收起并继续原任务。工具栏的「调试云智助手」由用户主动打开，使用独立的 `debugOpen` 状态。不要恢复“查看助手”入口或常驻状态展示。
- 助手 HTTP 对话必须收到有效回复和正常结束标记才算成功；HTTP 200 的业务失败、空回复、截断、异常断流、超时都要判失败。明确 401 且尚未生成时才能重登重试一次，结果未知时不能自动重发。

### 保活与自动任务

- `src/utils/keepalive-task.ts` 持有完整生命周期：删除旧连接、创建/连接桌面、等待 SDK 确认、保持、清理。SDK 只有一个共享 clink 实例，**不同桌面必须串行**；同一桌面并发会被跳过。
- 每个 SDK 请求 30 秒超时；超时后的迟到请求只能观察结算，不能恢复旧任务。不要绕过 `createKeepaliveRunner` 直接调用 `__APP__` 做保活。
- 普通手动和定时保活在同一桌面内并行执行只读预览（默认保持约 8 秒）和云智助手保活。等两路结束后统一报告一次结果，任意一路确认成功即算成功。登录和时长积分任务只执行只读预览。
- `src/hooks/useSettings.ts` 的 `autoTasks` 默认是空对象，只有显式设为 `true` 的任务才会自动执行。`src/hooks/useTaskAutomation.ts` 在开关开启时立即检查对应任务，桌面列表就绪后每 10 分钟扫描一次已开启的任务。
- 时长任务按剩余进度在多台云电脑之间分段轮转。页面可见且选中「积分任务」时每分钟复查进度，确认提前完成后通过 `stopSignal` 终止连接并清理。
- `src/utils/nativeFunctions.ts` 在主站从隐藏 iframe 获取计时器和 `fetch`，在助手和统一登录页使用当前窗口的原生方法，统一绑定到 `pageWindow`。`hookWindow()` 会把被宿主篡改的计时器恢复为原生版本。改这部分时不要破坏 `this` 绑定，否则浏览器会抛 `Illegal invocation`，调度和请求都会失效。

### 日志

- 统一使用 `src/utils/logger.ts` 导出的 `logger`，调用 `logger.info(scope, event, message, context)`；scope 只能是 `logging.ts` 里 `LOG_SCOPES` 的键。不要新增 `useLog.getState().addLog` 或裸 `console.log` 业务日志。
- `logger` 会自动脱敏 password/token/secret/cert 等字段，但不要主动把凭据、证书、token、一次性 ticket 放进 context 或 message。
- 页面日志只保存在内存（最近 1000 条），刷新清空。

## 测试

- 只有 `UserScript` 有自动测试：Node 原生 `node:test` + `.mjs`，直接 import `.ts`（依赖 Node 的类型剥离）。
- **Node 严格 strip-only 限制**：测试会被 Node 直接执行 `.ts` 源文件，不能使用 TypeScript 参数属性（`constructor(public readonly x)`）、`enum` 等需要类型转换的语法，否则测试直接报 `ERR_UNSUPPORTED_TYPESCRIPT_SYNTAX`。改用显式类字段/普通常量。
- 测试通过 `module.registerHooks` stub 模块（`./env`、`./nativeFunctions`、`./credentials` 等），不要依赖真实网络、真实 Electron 或用户账号。凭据存储测试用 `fake-indexeddb`（devDependency），它只模拟 IndexedDB，不进产物。
- 改动助手/保活逻辑后至少跑对应测试文件；改公共模块（logger/credentials）后跑 `npm test` 全量。`ElectronApp` 没有自动测试，改 main/preload 后必须 `npm run build` 并实际启动客户端检查。
- 手动联调账号来自本地未跟踪 `.env` 的 `CTYUNPC_USERNAME` / `CTYUNPC_PASSWORD`，只用于本地登录验证，绝不能提交或写进测试/日志。

## 发布

- `@*` 只发布 UserScript。标签为 `@` 加 `UserScript/package.json` 的 `version`（如 `@2026.12.27`）。`.github/workflows/release.yml` 校验标签、运行 `npm test` 并构建脚本，更新 `dist` 分支的 `user-script.user.js`，再创建脚本 Release。GitHub Pages 和客户端共用这份正式脚本。
- `v*` 只发布 ElectronApp。标签为 `v` 加 `ElectronApp/package.json` 的 `version`（如 `1.3.0` 对应 `v1.3.0`）。`.github/workflows/release-electron.yml` 校验标签并构建 Windows x64 安装包和便携版，上传到客户端 Release。GitHub 的 Latest 标记留给客户端。
- 手动触发时填写对应模块的已有标签，工作流检出标签指向的源码。两个通道都需要公开的正式 Release；`src/utils/version-check.ts` 按运行环境和标签前缀筛选版本。
- 推送 `dev/**` 分支触发 `.github/workflows/dev-userscript.yml`，只更新 `dist` 分支的 `user-script.dev.user.js`。两个脚本工作流共用 `userscript-dist` 并发队列。
- 发布前本地至少跑两个包的 `npm run build` 和 `UserScript` 的 `npm test`。不要手动修改 `dist` 分支或提交 `UserScript/dist`。

## 本地文件与提交

- `screenshots/` 保存根 README 引用的产品截图，提交前确认账号、桌面 ID 等信息已脱敏。临时验证截图和运行记录放在 `docs/verification/`，仅供本地使用，不要提交。
- `.env`、`node_modules/`、`out/`、`dist/`、`package-lock.json` 均已忽略。
- 提交信息沿用仓库风格：`type(scope): summary`（如 `feat(userscript): ...`、`fix(electron): ...`、`docs: ...`）。
- 代码中的 UI 文案、日志、注释使用简体中文；标识符使用英文。
