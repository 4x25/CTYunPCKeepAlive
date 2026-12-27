# UserScript

CTYunPCKeepAlive 的核心业务模块。脚本运行在天翼云电脑网页中，复用官方页面 SDK 获取桌面列表，通过只读预览连接和云智助手并行保活，并提供积分和 Token 任务自动化。

同一份构建产物既可以安装到 Tampermonkey、Violentmonkey 等用户脚本管理器，也会被 Windows Electron 客户端加载。

## 安装

1. 安装 Tampermonkey、Violentmonkey 或其他兼容的用户脚本管理器。
2. 打开以下地址并确认安装：

   <https://4x25.github.io/CTYunPCKeepAlive/user-script.user.js>

3. 按脚本管理器提示确认[网站访问权限](#网络访问)，访问 <https://pc.ctyun.cn/> 并完成登录。

脚本根据 `pc.ctyun.cn` 的 hash 路由展示登录页或桌面列表。在浏览器中，脚本还会在工具嵌入的云智助手和统一登录 iframe 中接收主站消息。

## 功能

- 支持账号密码和手机验证码登录。
- 读取当前账户可用的云电脑、云手机等桌面列表。
- 点击「续命」立即保活，或按设定间隔自动保活（默认 19 分钟）。将鼠标悬停在「云电脑」旁的进度环上，可查看预计下次保活时间。
- 在内存中保留最近 1000 条运行日志。
- 在「积分任务」和「云智助手 Token」中查看余额、奖励与进度。点击「去完成」执行单项任务，或按需打开「自动」开关。**所有任务的「自动」开关默认关闭。**
  - 「登录AI云电脑」：只读预览任意一台运行中的云电脑约 8 秒；
  - 「使用1小时」等时长任务：按剩余时长分摊到所有运行中的云电脑，轮转建立只读预览连接，每台累计达到分摊时长（额外保留 1 分钟容错）；
  - 「与AI对话1次」：在云智助手登录完成后发起一次 chat/completions 调用；
  - 「每日签到」「连续7天签到」：分别控制每日签到和连续签到奖励的领取。
- 检查当前运行环境对应的 GitHub Release 是否存在新版本：浏览器脚本检查 `@YYYY.MM.DD`，Electron 客户端检查 `vX.Y.Z`。

## 开发环境

建议使用 Node.js 24 和 npm。使用 Node.js 22 时请升级到最新补丁版本，以支持测试使用的 TypeScript 类型剥离和 `module.registerHooks`。

安装依赖：

    npm install

启动开发服务：

    npm run dev

vite-plugin-monkey 会提供开发版用户脚本：

    http://127.0.0.1:5173/__vite-plugin-monkey.install.user.js

浏览器开发时，可以把这个地址安装到用户脚本管理器；Electron 联调时，Electron preload 会自动尝试读取该地址。

预览构建结果：

    npm run preview

## 构建

    npm run build

构建包含 TypeScript 检查和 Vite 打包。产物位于 dist 目录，主要文件为：

    dist/user-script.user.js

`package.json` 中的 `version` 会写入用户脚本的 `@version`；`pageUrl` 用于生成 `@updateURL` 和 `@downloadURL`。

运行全部自动测试：

    npm test

## SDK 注入机制

1. 脚本在 document-body 阶段启动，进入云电脑列表页（`#/desktop-list`）后加载 SDK。
2. 优先复用官方页面的 webpack 运行时，解析 `desktop`、`clink` 和可选的 `auth` 服务，写入 `window.__APP__`。运行时不可用时，回退到下载并修改官方 main 脚本的兼容流程。
3. 桌面页订阅 SDK 的 `onLogin`、`onLogout`，同时核对当前主站账号，兼容首次登录事件早于 SDK 就绪和直接刷新桌面页的情况。路由变化、跨标签页存储更新和页面重新获得焦点时也会核对状态。

相关实现：

- src/layouts/ExternalLayout/useCTYunSDK.ts：获取官方 SDK。
- src/utils/main-auth.ts：监听主站登录、退出和账号切换。
- src/utils/token-dashboard.ts：协调助手登录和 Token 数据刷新。
- src/utils/index.ts：页面钩子和保活 SDK 适配。
- src/utils/keepalive-task.ts：桌面队列、只读预览、连接清理和双路结果汇总。
- src/utils/assistant-keepalive.ts：助手保活参数、账号绑定与总超时。
- src/utils/assistant-request.ts：助手保活和 Token 请求共用的会话检查和鉴权重试。
- src/utils/assistant.ts：云智助手登录与 AI 任务。
- src/pages/DesktopList/index.tsx：桌面列表、倒计时和任务设置。
- src/components/DesktopListItem/index.tsx：单个桌面的状态和手动执行入口。

这套实现依赖天翼云网页内部 bundle 和 DOM 结构。官方页面改版后，字符串匹配、接口名称或页面选择器可能需要同步调整。

## 保活流程

手动和定时保活对每台运行中的云电脑同时执行两项操作：

- **只读预览**：整理旧连接记录，调用官方 SDK 创建连接，等待 `clink` 确认，保持约 8 秒，再断开并删除连接记录。确认、保持和清理均成功才算本路成功。SDK 缺少状态事件时，日志会记录连接未确认。
- **云智助手**：在助手 iframe 内请求 `GET /api/v3/openclaw-hub/desktops/prevent-power-strategy`。`desktopUuid` 取自桌面列表的 `foreignDesktopId`（官方 SDK 映射为 `uuid`），桌面名称按 UTF-8 编码后转为 Base64，`sourceType` 为 `0`。HTTP 200 且响应顶层 `code` 为 `0` 才算成功。会话检查、请求和 HTTP 401 后的一次静默重登重试共用 30 秒。需要人工验证时，可在「云智助手 Token」中完成登录。

任意一路确认成功即算本次保活成功。两路都结束后，「续命」按钮停止加载，页面显示一次最终结果。两路均未确认成功时，错误通知会列出各自原因。例如，SDK 未确认连接且助手请求失败时，本次保活判为失败。

「登录AI云电脑」和累计时长积分任务仅执行只读预览。时长任务按进度轮转连接，轮询发现任务已完成时会提前断开并清理。

同一桌面执行期间跳过重复触发，不同桌面排队使用 SDK 的共享连接实例。两路结束后才释放桌面，整批结束后重新开始间隔计时。SDK 准备请求、连接确认和清理请求各有 30 秒期限。请求超时的桌面暂缓重试，收到迟到结果后恢复后续调度。检测到外部连接接管时，记录冲突并保留其连接及记录。

## 运行日志

在「设置」里点击「查看日志」查看当前页面内存中最近 1000 条记录。日志按启动、配置变化、调度、桌面状态变化、连接事件和任务结果产生；刷新页面后清空。

- 默认记录 `INFO`、`WARN`、`ERROR`；开启「调试日志」后，同时记录后续的 SDK 内部阶段和助手登录检查详情。
- 支持按级别、模块筛选和搜索；展开记录可查看错误原因、堆栈、清理异常和事件名称，也可复制筛选结果。
- 任务记录包含桌面、手动/自动触发来源、任务 ID、批次 ID 和耗时。通过任务 ID 可关联一次执行的全部阶段。
- 双路保活按任务 ID 分别记录两路结果并汇总一次。AI 任务记录实际观察到的发送结果，积分领取状态以官方积分中心为准。
- 项目控制台输出统一带有 `[CTYunPCKeepAlive]` 前缀，和面板使用相同的结构化记录及敏感字段脱敏规则。

日志格式、错误序列化与脱敏位于 `src/utils/logging.ts`，页面存储和接口位于 `src/utils/logger.ts`，查看界面位于 `src/components/LogDrawer`。

## 设置和本地数据

设置通过 Zustand persist 保存在页面 localStorage 中，键名为：

    CTYunPCKeepAlive_SETTINGS

当前设置包括：

| 设置 | 默认值 | 说明 |
| --- | --- | --- |
| `interval` | 19 分钟 | 定时保活间隔，可设置为 1 至 59 分钟。 |
| `autoTasks` | 全部关闭 | 按任务保存「自动」开关，只有值为 `true` 的任务才会自动执行。 |

从旧版升级时，脚本保留续命间隔和已有的 `autoTasks` 逐项设置。旧版 `autoMission3` 和 `autoMission4` 全局开关不会转换成新开关；请在任务列表中重新选择要自动执行的任务。

### 自动任务和进度刷新

- 打开某项任务的「自动」开关时，脚本立即检查该任务，并尝试完成待办项。以后每次桌面列表就绪时检查一次，随后每 10 分钟检查已开启的任务。
- 如果当天缓存显示已开启的任务均已完成，脚本会复用缓存。跨天、数据缺失或仍有待办项时，先刷新对应列表，再执行符合条件的任务。
- 执行时长任务期间，只有页面可见且选中「积分任务」时，脚本才会每分钟复查进度。确认任务提前完成后，脚本会断开预览连接并清理本次任务。

### 主站页面适配

此外，脚本会：

- 设置 `currentDirection`，使官方桌面列表使用纵向布局；
- 设置 `ctct.disabled` 并替换官方页面遥测接口；
- 恢复并锁定原生计时器函数，降低宿主脚本对计时任务的影响；
- 包装 `history.pushState` 和 `history.replaceState`，以响应 hash 页面切换。

这些操作只发生在当前天翼云电脑页面上下文中。

### 登录凭据

使用账号密码登录主站成功后，脚本会自动将账号密码加密保存在本机，供云智助手需要时自动登录。通过工具的「退出登录」可清除保存的凭据。

`src/utils/credentials.ts` 负责主站凭据读写：

- `saveCredentials()` 使用浏览器 Web Crypto AES-GCM 加密，将 `{ version, accountId, revision, iv, ciphertext }` 保存到 `https://pc.ctyun.cn` 的 localStorage，键名为 `CTYunPCKeepAlive_CREDENTIALS`。
- 云智助手人工密码登录时，登录页先用一次性公钥加密候选账号密码；主站收到后在内存中重新加密，助手登录成功后写入独立的 `CTYunPCKeepAlive_ASSISTANT_CREDENTIALS` 条目。
- 本地随机生成的 256 位不可导出密钥保存在同源 IndexedDB `CTYunPCKeepAlive` 中。
- `getCredentialStatus()` 读取主站或助手记录状态，`loadCredentials()` 按需解密供业务使用；主站密码凭据更新时会清理旧的助手记录。
- 记录与主站 `authData.userId` 匹配后才可读取；账号标识与凭据版本一起参与密文完整性校验。
- `src/utils/credential-capture.ts` 监听主站密码登录表单的提交操作。主站进入 `#/desktop-list` 且 `authData` 已更新时才加密保存。切换验证码登录或超时会丢弃待确认的输入。

### 云智助手登录

浏览器脚本和 Electron 客户端共用登录流程。浏览器通过消息通道与助手 iframe 交互，客户端由主站直接操作 iframe。

1. 主站账号就绪后，脚本检查已有的助手会话。使用密码登录主站时，会等加密保存结束再检查。扫码或验证码登录也可以复用已有的助手会话。
2. 需要登录时，先进入助手的官方统一登录页。官方直接回跳后会恢复会话；若页面要求密码，脚本按需使用已保存的加密凭据。
3. 后台检查遇到缺少凭据、验证码或二次验证时，「云智助手 Token」会显示原因。点击「登录云智助手」后，在官方密码表单完成登录，脚本会捕获本次用户主动提交的账号密码并在本机加密保存。登录成功后，登录页自动收起并刷新 Token 或继续任务。正在执行的交互任务需要人工介入时会直接打开登录页。
4. 已经登录但页面仍未收起时，点击右上角的「我已登录」立即检查。若助手工作台的登录状态尚未恢复，脚本会尝试重新加载一次工作台。遇到验证码或二次验证时，请先在原页面完成验证。关闭登录页会取消本次等待。

`CTYunPCKeepAlive_ASSISTANT_SESSION` 保存助手会话与当前主站账号、凭据版本的绑定。同账号并发任务合并执行；主站账号变化时终止原账号的等待和任务。

AI 任务使用助手 iframe 的 `fetch` 直接调用对话接口，复用当前登录态、租户、模型和官方请求签名。收到有效回复及正常结束标记后才记录成功，日志包含结束原因、回复字数、流事件数和会话 ID。HTTP 200 中的业务错误、空回复、长度截断、异常断流和超时均记录为失败。明确拒绝请求的 401 会自动重登并重试一次；已经开始生成或结果未知时保留现场。

HTTP 适配与响应解析分别位于 `src/utils/assistant-http.ts` 和 `src/utils/assistant-response.ts`。适配器按当前页面已加载模块的协议特征识别签名能力，并覆盖普通及 `wenc` 网关。完整对话设有 120 秒总超时。

## 数据与隐私

- 项目没有自建后端，也不发送项目遥测。
- 云电脑证书、密钥和 token 只在运行时内存中用于官方连接。
- 项目日志不会主动输出连接证书、密钥或 token。
- 脚本将设置和主站、云智助手登录凭据密文保存在主站 localStorage；云智助手人工登录时，密码候选在跨 iframe 传输前会加密，日志保存在当前页面内存，刷新后清空。
- 云智助手登录和统一认证跳转由 `eaichat.ctyun.cn`、`desk.ctyun.cn` 官方页面完成。

## 网络访问

安装或升级时，脚本管理器可能会提示确认新增的网站访问权限。具体声明见 [vite.config.ts](./vite.config.ts)。

- `pc.ctyun.cn`：主站登录、桌面列表和连接接口。脚本通过 `unsafeWindow` 访问页面提供的 SDK。
- `deskcdn.ctyun.cn`：官方网页 SDK 和背景资源。
- `eaichat.ctyun.cn`：云智助手登录、保活、Token 中心和 AI 积分任务。
- `desk.ctyun.cn`：云智助手统一账号登录与回跳、积分余额和任务列表。浏览器脚本通过 `GM_xmlhttpRequest` 和 `@connect desk.ctyun.cn` 跨域读取积分数据。
- `api.github.com`：查询 GitHub Releases。
- `4x25.github.io`：安装和更新用户脚本。

## 发布

### 开发版

每次推送到 `dev/` 开头的分支（包括 `dev/feature/test` 等多级分支），[Dev UserScript](../.github/workflows/dev-userscript.yml) 都会构建用户脚本。所有开发分支共用 `dist` 分支根目录的 `user-script.dev.user.js`，产物内容相同时跳过提交。开发版保留构建产物中的版本号和正式版更新地址。

### UserScript 正式版

1. 更新 `UserScript/package.json` 中的 `version`（如 `2026.12.27`），确认发布提交已包含版本变更。
2. 在该提交上创建并推送对应的 `@YYYY.MM.DD` 标签，例如：

   ```bash
   git tag '@2026.12.27'
   git push origin '@2026.12.27'
   ```

3. [Release UserScript](../.github/workflows/release.yml) 响应 `@*` 标签，校验版本、运行测试并构建脚本。工作流只更新 `dist` 分支中的 `user-script.user.js`，随后创建对应的 GitHub Release。
4. GitHub Pages 部署完成后，检查[正式安装地址](https://4x25.github.io/CTYunPCKeepAlive/user-script.user.js)的 `@version` 与发布版本是否一致。

浏览器中的「检查版本更新」从 GitHub Releases 查找 `@` 开头的正式版本，因此需要公开发布对应的 Release。手动重跑工作流时，请填写已有的脚本标签。工作流会用该标签的源码重新构建并覆盖正式脚本。

浏览器用户在脚本管理器中检查更新并确认安装后，刷新天翼云电脑页面。桌面用户重新打开客户端即可加载新版脚本。Windows 客户端通过 [`vX.Y.Z` 标签独立发布](../ElectronApp/README.md#发布与维护)。

## 常见问题

### 一直停留在“启动中”

先在浏览器控制台查找「云电脑 SDK 初始化失败」，查看失败阶段。脚本会先从官方页面运行时获取 SDK，失败后再尝试下载并适配官方 `main` 脚本。可据此检查脚本请求和页面改版情况。

### AI 积分任务提示未登录

在「云智助手 Token」里查看登录进度和具体提示。需要人工验证时点击「登录云智助手」；遇到加载错误可点「重试」。在「设置」→「查看日志」里选择「云智助手」模块，可以查看登录过程。密码更新后，在主站重新使用密码登录即可更新加密凭据。

### 修改间隔后计时从头开始

修改续命间隔后，倒计时会从头开始。如果本轮定时保活正在执行，新间隔从本轮结束时开始计算。

项目整体说明和许可证状态见 [根 README](../README.md)。
