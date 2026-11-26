# UserScript

CTYunPCKeepAlive 的核心业务模块。脚本运行在天翼云电脑网页中，复用官方页面 SDK 获取桌面列表、建立短暂连接完成保活，并提供可选的积分任务自动化。

同一份构建产物既可以安装到 Tampermonkey、Violentmonkey 等用户脚本管理器，也会被 Windows Electron 客户端加载。

## 安装

1. 安装 Tampermonkey、Violentmonkey 或其他兼容的用户脚本管理器。
2. 打开以下地址并确认安装：

   https://4x25.github.io/CTYunPCKeepAlive/user-script.user.js

3. 访问 https://pc.ctyun.cn/ 并完成登录。

脚本匹配天翼云电脑首页，并根据官方页面的 hash 路由展示登录页或桌面列表功能。

## 功能

- 支持手机验证码登录。
- 读取当前账户可用的云电脑、云手机等桌面列表。
- 按设定间隔自动执行保活，默认 19 分钟。
- 手动立即保活。
- 在内存中保留最近 1000 条运行日志。
- 可选的积分任务：
  - 连接云电脑并保持 1 小时；
  - 登录云智助手后触发一次 AI 对话任务。
- 检查 GitHub Release 中是否存在新的 Electron 版本。

## 开发环境

建议使用 Node.js 22 或更新版本和 npm。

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

package.json 中的 version 会写入用户脚本版本信息；pageUrl 用于生成 updateURL 和 downloadURL。

## SDK 注入机制

旧版本需要手工下载并修改天翼云网页 main.js，当前版本已经不再采用该流程。

现有流程为：

1. 脚本在 document-body 阶段启动，仅在进入云电脑列表页（`#/desktop-list`）后加载 SDK；登录页不加载 SDK。
2. 从当前页面查找 src 包含 main. 的官方脚本标签。
3. 获取对应官方 JavaScript bundle。
4. 定点替换应用挂载逻辑，并把官方内部应用实例暴露为 window.**APP**。
5. 通过 Blob URL 加载修改后的 bundle。
6. React 界面通过 window.**APP** 调用官方桌面和连接能力。

相关实现：

- src/layouts/ExternalLayout/useCTYunSDK.ts：动态加载和改写官方 SDK。
- src/utils/index.ts：页面钩子和保活 SDK 适配。
- src/utils/keepalive-task.ts：保活队列、连接状态确认、结果和清理。
- src/utils/assistant.ts：云智助手登录与 AI 任务。
- src/pages/DesktopList/index.tsx：桌面列表、倒计时和任务设置。
- src/components/DesktopListItem/index.tsx：单个桌面的状态和手动执行入口。

这套实现依赖天翼云网页内部 bundle 和 DOM 结构。官方页面改版后，字符串匹配、接口名称或页面选择器可能需要同步调整。

## 保活流程

1. 删除同一桌面的旧连接记录。
2. 调用官方接口创建并连接桌面。
3. 获取本次连接的证书、密钥、token 和节点信息。
4. 调用官方 clink 连接逻辑建立连接。
5. 等待 SDK 确认连接，默认保持约 8 秒；积分任务可保持 1 小时。
6. 停止连接并删除当前连接记录。

同一桌面执行中的任务会跳过重复触发；不同桌面排队使用 SDK 的共享连接实例。自动保活在本轮任务结束后重新开始间隔计时。

SDK 连接确认等待上限为 30 秒。连接失败、提前断开、等待超时和清理异常均记录具体阶段；SDK 状态事件不可用时，结果标记为“待确认”。

桌面准备请求和连接记录清理各设 30 秒期限。超时后当前任务记录失败，队列继续处理其他桌面；尚未返回的请求所对应的桌面暂缓重试，收到迟到结果后恢复后续调度。检测到外部连接接管时，记录冲突并保留其连接及记录。

## 运行日志

点击底部「运行日志」查看当前页面内存中最近 1000 条记录。日志按启动、配置变化、调度、桌面状态变化、连接事件和任务结果产生；刷新页面后清空。

- 默认记录 `INFO`、`WARN`、`ERROR`；开启「调试日志」后，同时记录后续的 SDK 内部阶段和助手登录检查详情。
- 支持按级别、模块筛选和搜索；展开记录可查看错误原因、堆栈、清理异常和事件名称，也可复制筛选结果。
- 任务记录包含桌面、手动/自动触发来源、任务 ID、批次 ID 和耗时。通过任务 ID 可关联一次执行的全部阶段。
- 保活完成以 SDK 连接确认和保持阶段结束为依据；AI 任务记录实际观察到的发送结果，积分领取状态以官方积分中心为准。
- 项目控制台输出统一带有 `[CTYunPCKeepAlive]` 前缀，和面板使用相同的结构化记录及敏感字段脱敏规则。

日志格式、错误序列化与脱敏位于 `src/utils/logging.ts`，页面存储和接口位于 `src/utils/logger.ts`，查看界面位于 `src/components/LogDrawer`。

运行日志和模拟 SDK 的生命周期测试：

```bash
npm test
```

## 设置和本地数据

设置通过 Zustand persist 保存在页面 localStorage 中，键名为：

    CTYunPCKeepAlive_SETTINGS

当前设置包括：

| 设置         | 默认值 | 说明                          |
| ------------ | ------ | ----------------------------- |
| interval     | 19     | 保活间隔，单位为分钟          |
| autoMission3 | false  | 凌晨执行使用云电脑 1 小时任务 |
| autoMission4 | false  | 凌晨执行云智助手 AI 对话任务  |

此外，脚本会：

- 设置 currentDirection，使官方桌面列表使用纵向布局；
- 设置 ctct.disabled 并替换官方页面遥测接口；
- 恢复并锁定原生 timer 函数，降低宿主脚本对计时任务的影响；
- 包装 history.pushState 和 history.replaceState，以响应 hash 页面切换。

这些操作只发生在当前天翼云电脑页面上下文中。

## 数据与隐私

- 项目没有自建后端，也不发送项目遥测。
- 云电脑证书、密钥和 token 只在运行时内存中用于官方连接。
- 项目日志不会主动输出连接证书、密钥或 token。
- 设置保存在 localStorage；日志只保存在当前页面内存，刷新后清空。
- 云智助手登录和跳转由 eaichat.ctyun.cn 官方页面完成。

## 网络访问

- pc.ctyun.cn：官方登录、桌面列表和连接接口。
- deskcdn.ctyun.cn：官方网页 SDK 和背景资源。
- eaichat.ctyun.cn：云智助手登录和 AI 积分任务。
- api.github.com：检查最新 GitHub Release。
- 4x25.github.io：用户脚本安装和更新。

## 发布

发布由仓库根目录的 GitHub Actions workflow 自动化完成：

1. 更新 `UserScript/package.json` 中的 version（日期格式，如 `2026.08.09`）。
2. 按 Electron 版本打 tag（如 `v1.3.1`）并推送：

   ```bash
   git tag v1.3.1 && git push origin v1.3.1
   ```

3. Workflow 自动执行：构建用户脚本 → 发布到 `dist` 分支（GitHub Pages 安装地址与 Electron 加载地址同时生效）→ 构建 Electron Windows x64 → 创建 Release 并上传安装包与便携版。
4. 可选：创建 `@YYYY.MM.DD` 标签的脚本快照 Release（见[根 README](../README.md) 的版本命名规则），作为本次脚本更新的说明页。

脚本快照（`@YYYY.MM.DD`）每次刷新页面时自动更新，无需手动操作。

## 常见问题

### 一直停留在“启动中”

通常表示官方 main bundle 获取失败、定点替换没有匹配，或 window.**APP** 未成功暴露。先检查浏览器控制台和网络请求，再确认天翼云页面是否刚刚改版。

### AI 积分任务提示未登录

先在设置中打开对应选项，并在弹出的云智助手页面完成登录。任务执行依赖官方登录状态和页面结构。

### 修改间隔后计时从头开始

这是预期行为。interval 变化时，倒计时进度会重置为 0。

项目整体说明和许可证状态见 [根 README](../README.md)。
