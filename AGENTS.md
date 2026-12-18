# CTYunPCKeepAlive

天翼云电脑保活助手是 Longbridge Native Shell 0.10.0 单进程桌面应用。原生 TSX 组件、账号会话和任务调度在同一进程内运行。目标平台为 Linux x64 和 Windows x64。

## 常用命令

- `npm ci` 安装依赖。首次执行 NSH 命令时，`scripts/nsh.mjs` 校验和缓存 SDK，NSH 在 `desktop/.nsh/` 生成类型声明。
- `npm run desktop:demo` 使用内存演示数据，`npm start` 使用本地配置，`npm run dev` 启动开发模式。
- `npm run desktop:check` 执行 NSH 类型检查和测试。测试脚本使用临时主目录。图形测试追加 `-- --target linux` 或 `-- --target windows`。
- `./node_modules/.bin/tsc --noEmit` 检查全部业务和界面代码，改动后必须通过。
- `npm run build` 生成 NSH 字节码。`npm run desktop:linux`、`npm run desktop:windows` 分别打包。在 Linux x64 上可用 `npm run desktop:build` 一次生成两种便携包和 SHA-256 文件，产物在 `release/`。

## 结构

- `nsh.json` 定义应用标识、原生窗口、权限和主题。`desktop/App.tsx` 读取 `--demo`，`desktop/Demo.tsx` 是测试入口。`desktop/Shell.tsx` 在应用根节点管理窗口和退出清理。
- `desktop/model.ts` 管理 NSH Signals、账号选中、页签、弹窗和通知。`desktop/components/` 放原生 TSX 展示组件。`desktop/lib/` 放展示计算和倒计时投影。
- `shared/service.ts` 定义 `DesktopService`，`shared/types.ts` 存放领域类型，`shared/changes.ts` 合并同一轮状态变更通知，`shared/constants.ts` 和 `shared/utils.ts` 放常量与纯函数。
- `core/manager.ts` 负责账号生命周期和启动恢复，`core/session.ts` 管理账号会话、设置和快照。`core/scheduler.ts` 和 `core/keepalive.ts` 负责保活。积分和 Token 任务由 `core/task-runner.ts`、`core/token-runner.ts` 调度。
- `upstream/` 用 NSH 的网络、流和加密能力实现云电脑和云智助手客户端。`store/` 负责配置原子替换、内存日志和磁盘归档。
- `demo/service.ts` 提供独立的模拟账号、实例、任务和日志。`desktop/screenshots/` 保存演示模式的原生窗口截图。

## 约定

- 使用 `nsh`、`nsh/base` 和 `nsh/desktop` 的原生组件，统一使用 `desktop/theme.json` 的语义色。品牌图标使用 LobeHub，基础图标使用 Heroicons，统一经 `desktop/components/icons.tsx` 渲染。
- 组件通过 `model.service` 调用业务方法。新操作同步实现本地和演示两种模式。状态变化由订阅驱动，计时器和订阅跟随窗口或账号生命周期清理。
- 账号用 `userId` 标识，实例和任务开关分别按 `desktopId` 和 `taskDefId` 恢复。凭据仅用于登录和本地配置。日志、通知和导出文件名使用掩码。
- 本地配置默认位于 `~/.ctyun-pc-keep-alive/`，可用 `CTYUN_PC_KEEPALIVE_HOME` 指定个人目录或应用数据目录下的子目录。测试和截图使用隔离数据。
