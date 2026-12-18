# CTYunPCKeepAlive

天翼云电脑保活助手是基于 [Longbridge Native Shell (NSH)](https://github.com/longbridge/nsh) 的单进程桌面应用。原生 TSX 界面、账号管理、定时保活、积分任务和云智助手 Token 签到都在同一个 NSH 进程中运行。

![Linux 桌面端演示，主号下的云电脑列表](desktop/screenshots/linux.png)

[Windows 演示（Wine + DXVK）](desktop/screenshots/windows.png) · [浅色主题](desktop/screenshots/light.png) · [积分任务](desktop/screenshots/points.png) · [签到后余额](desktop/screenshots/token.png) · [运行日志](desktop/screenshots/logs.png) · [添加账号](desktop/screenshots/add.png) · [本地模式首次启动](desktop/screenshots/local.png)

## 直接运行便携包

完整解压 `release/` 中对应系统的压缩包，进入 `CTYunPCKeepAlive` 目录。主程序会从同级 `nsh/` 目录加载字节码和图标。应用以单实例运行，切换模式前先退出已打开的窗口。

| 平台 | 便携包 | 体验模拟数据 | 使用本地账号 |
| --- | --- | --- | --- |
| Linux x64 | `CTYunPCKeepAlive-2.0.0-linux-x64.tar.gz` | `./Demo.sh` | `./CTYunPCKeepAlive` |
| Windows x64 | `CTYunPCKeepAlive-2.0.0-windows-x64.zip` | 双击 `Demo.cmd` | 双击 `CTYunPCKeepAlive.exe` |

当前 Linux 包需要图形桌面、GTK 4、glibc 2.39 或更高版本和中文字体。日志导出使用系统文件选择器。在 Windows 上建议使用 Windows 10 或 11。

**演示模式**也可以通过给主程序传入 `--demo` 开启。左下角显示「演示模式」，只使用内存数据，退出后重置。可以按下面的顺序体验。

1. 选择「主号」，在 12 台实例中对「办公云电脑」点「立即保活」，观察倒计时和最近结果。调整间隔后，该账号的自动保活计划会一起重排。
2. 打开「积分任务」，执行「与AI对话1次」，等待完成数和积分更新。再打开「云智助手 Token」签到，可用余额从 175 万升到 195 万。
3. 在「运行日志」里选择 `ERROR`，搜索「支付」查看模拟超时。可以按级别、模块、关键词筛选，导出最近 1000 条匹配记录到个人目录。
4. 「测试号」演示凭据错误，「验证号」可以重试登录，「助手异常号」演示云智助手会话不可用。添加账号时可使用 `local@demo` 和任意模拟密码，使用 `error@demo` 可复现登录失败。

**本地模式**首次运行时可添加账号。之后每次启动会先显示账号列表，再逐个登录并恢复自动任务。关闭窗口时应用停止调度，等待配置和日志写入完成后退出。

### 数据目录

默认目录为 Linux 的 `~/.ctyun-pc-keep-alive/` 或 Windows 的 `%USERPROFILE%\.ctyun-pc-keep-alive\`。`config.json` 保存账号、明文密码、保活间隔、任务时段和自动开关。`log/` 按天保存最近 7 天的日志。界面中的「清空」只清理当前账号的内存记录。

可以用 `CTYUN_PC_KEEPALIVE_HOME` 选择用户主目录或应用数据目录下的子目录，例如 `~/ctyun-data`。Linux 下应用会以 `700` 权限创建目录。沿用已有目录时，请确保其权限为 `700`。导出日志时可在系统保存对话框中选择个人目录下的位置。

## 从源码运行和打包

开发和打包脚本使用 Node.js 24 和 npm。在 Linux x64 上可构建两个平台的便携包，在 Windows x64 上可构建 Windows 包。

```sh
npm ci
npm run desktop:demo
```

| 命令 | 用途 |
| --- | --- |
| `npm start` | 启动本地模式 |
| `npm run dev` | 启动 NSH 开发模式 |
| `npm run build` | 将 TSX 编译为 NSH 字节码 |
| `npm run desktop:check` | NSH 类型检查和无头交互测试 |
| `npm run desktop:check -- --target linux` | 在 Linux 图形环境运行交互测试 |
| `npm run desktop:linux` | 构建 Linux x64 包 |
| `npm run desktop:windows` | 构建 Windows x64 包 |
| `npm run desktop:build` | 在 Linux x64 上构建两种便携包 |

首次运行自动下载 NSH 0.10.0，校验 SHA-256 后缓存在 `.nsh/`。`NSH_RELEASE_URL` 可指向保留 `v0.10.0/` 目录结构的镜像根目录。打包结果和同名 `.sha256` 校验文件位于 `release/`。在 Linux 上跨平台打包时，Windows 资源管理器显示默认程序图标，应用窗口使用项目图标。

### 代码入口

- `nsh.json` 定义窗口和权限。`desktop/App.tsx` 读取启动参数，`desktop/Shell.tsx` 创建原生窗口并管理退出流程。
- `desktop/components/` 通过 `desktop/model.ts` 调用 `shared/service.ts` 定义的业务方法。`shared/changes.ts` 合并同一轮变更，通知 NSH Signals 更新界面。
- `core/manager.ts` 管理账号，`core/session.ts` 管理会话。保活、积分任务和每日签到由 `core/` 内的调度器执行。
- `upstream/` 使用 NSH 的 HTTPS、流和加密能力访问天翼云。`store/` 负责本地配置、原子替换和日志归档。
- `demo/service.ts` 实现内存演示模式。`desktop/Demo.tsx` 让 NSH 测试宿主加载同一套界面。`scripts/` 负责工具链准备、测试和打包。
