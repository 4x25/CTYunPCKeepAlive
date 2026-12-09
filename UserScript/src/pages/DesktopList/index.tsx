import { FC, useEffect, useRef, useState } from "react";
import { App, Button, Empty, Flex, Progress, Spin, Tabs, Tooltip } from "antd";
import type { TabsProps } from "antd";
import {
  BugOutlined,
  GiftOutlined,
  LogoutOutlined,
  OpenAIOutlined,
  SettingOutlined,
  SyncOutlined,
} from "@ant-design/icons";
import { useRequest } from "ahooks";
import { useStore } from "zustand";
import { unsafeWindow } from "$";
import DesktopListItem from "../../components/DesktopListItem";
import { PointsPanel, TokenPanel } from "../../components/TasksPanels";
import SettingsPanel from "../../components/SettingsPanel";
import useAssistant from "../../hooks/useAssistant";
import useSettings from "../../hooks/useSettings";
import useTasksDashboard from "../../hooks/useTasksDashboard";
import useTaskAutomation from "../../hooks/useTaskAutomation";
import useVersionUpdate from "../../hooks/useVersionUpdate";
import useKeepaliveCountdown from "../../hooks/useKeepaliveCountdown";
import { canKeepalive, runKeepalive, wait } from "../../utils";
import { clearCredentials } from "../../utils/credentials";
import {
  cancelManualAssistantLogin,
  invalidateAssistantSession,
} from "../../utils/assistant";
import { createRunId, logger, type TriggerSource } from "../../utils/logger";
import type { KeepaliveOptions } from "../../utils/keepalive-task";
import type { IDesktopListItem } from "../../types/ctyun";
import "./index.less";

type WorkbenchTabKey = "desktop" | "points" | "token" | "settings";

const BATCH_WAIT_LIMIT_MS = 60 * 60_000;

const DesktopPanel: FC<{
  desktops?: IDesktopListItem[];
  loading: boolean;
  runningIds: ReadonlySet<string>;
  onRun: (desktop: IDesktopListItem) => void;
}> = ({ desktops, loading, runningIds, onRun }) => (
  <Spin spinning={loading && !desktops?.length}>
    {desktops?.length ? (
      <Flex vertical gap={12}>
        {desktops.map((item) => (
          <DesktopListItem
            key={item.id}
            data={item}
            loading={runningIds.has(item.id)}
            onRun={() => onRun(item)}
          />
        ))}
      </Flex>
    ) : (
      !loading && <Empty image={Empty.PRESENTED_IMAGE_SIMPLE} description="暂无云电脑" />
    )}
  </Spin>
);

const DesktopList: FC<{}> = ({}) => {
  const { message, notification, modal } = App.useApp();
  const { interval, setInterval } = useSettings();
  const tasks = useTasksDashboard();
  const version = useVersionUpdate();
  const [activeTab, setActiveTab] = useState<WorkbenchTabKey>("desktop");
  const runningIds = useStore(runKeepalive.runningDesktops);
  const [scheduledRunning, setScheduledRunning] = useState(false);
  const [scheduleCycle, setScheduleCycle] = useState(0);
  const announcedSchedule = useRef("");
  const previousList = useRef<string | undefined>(undefined);
  const previousListError = useRef<string | undefined>(undefined);
  const mounted = useRef(true);

  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
      useAssistant.setState({ debugOpen: false });
    };
  }, []);

  const { loading, data, refresh: refreshDesktop, refreshAsync: refreshDesktopAsync } = useRequest(
    () =>
      (unsafeWindow || window).__APP__.desktop.getDesktopPageList({
        getCnt: 20,
        desktopTypes: ["1", "2001", "2002"],
        desktopStateFilter: "",
      }),
    {
      pollingInterval: 60 * 60 * 1000,
      pollingWhenHidden: false,
      refreshOnWindowFocus: true,
      onSuccess: (desktops) => {
        const summary = desktops.map((desktop) => ({
          desktopId: desktop.id,
          desktopName: desktop.objName,
          status: desktop.useStatus,
          statusText: desktop.useStatusText,
        })).sort((a, b) => a.desktopId.localeCompare(b.desktopId));
        const snapshot = JSON.stringify(summary);
        if (previousListError.current !== undefined) {
          logger.info("desktop", "list.recovered", "桌面列表获取已恢复", { count: desktops.length });
          previousListError.current = undefined;
        }
        if (snapshot !== previousList.current) {
          logger.info("desktop", previousList.current === undefined ? "list.loaded" : "list.changed",
            previousList.current === undefined ? "已获取桌面列表" : "桌面列表或状态发生变化",
            { count: desktops.length, available: desktops.filter(canKeepalive).length, desktops: summary });
          previousList.current = snapshot;
        }
      },
      onError: (error) => {
        const signature = String(error);
        if (signature !== previousListError.current) {
          logger.error("desktop", "list.failed", "获取桌面列表失败", { error });
          previousListError.current = signature;
        }
      },
    },
  );

  const automation = useTaskAutomation({
    desktops: data,
    keepaliveIntervalMs: interval * 60_000,
    refreshPoints: tasks.refreshPoints,
    refreshToken: tasks.refreshToken,
  });

  const runDesktop = async (desktop: IDesktopListItem, options: KeepaliveOptions) => {
    if (runKeepalive.blockedReason(desktop.id)) {
      const result = await runKeepalive(desktop, options);
      if (options.source === "manual") message.info(`【${desktop.objName}】${result.reason}`);
      return result;
    }
    const result = await runKeepalive(desktop, options);
    if (result.status === "completed") {
      message.success(`【${desktop.objName}】保活完成`);
    } else if (result.status === "unconfirmed") {
      message.warning(`【${desktop.objName}】流程已结束，连接结果待确认`);
    } else if (result.status === "failed") {
      notification.error({
        title: `【${desktop.objName}】保活流程失败`,
        description: `任务：${result.runId}\n详细原因及失败阶段见运行日志`,
        duration: 0,
        styles: { description: { whiteSpace: "pre-wrap" } },
      });
    }
    return result;
  };

  const runBatch = async (source: TriggerSource, holdMs?: number) => {
    if (!mounted.current) return;
    if (automation.isKeepaliveBusy()) {
      logger.info("scheduler", "batch.waiting", "自动续命任务执行中，等待结束后补跑本轮保活", {
        source,
      });
      const waitStarted = Date.now();
      while (
        automation.isKeepaliveBusy() &&
        mounted.current &&
        Date.now() - waitStarted < BATCH_WAIT_LIMIT_MS
      ) {
        await wait(1_000);
      }
      if (!mounted.current) return;
      if (automation.isKeepaliveBusy()) {
        logger.warn("scheduler", "batch.wait_timeout", "等待自动续命任务超时，本轮保活交由下一轮处理", {
          source,
          waitedMs: Date.now() - waitStarted,
        });
        return;
      }
      logger.info("scheduler", "batch.resumed", "自动续命任务已结束，补跑本轮保活", {
        source,
      });
    }
    let desktops = data ?? [];
    try {
      desktops = (await refreshDesktopAsync()) ?? desktops;
    } catch (error) {
      logger.warn("scheduler", "batch.refresh_failed", "补跑前刷新桌面列表失败，使用最近一次数据", { error });
    }
    if (!mounted.current) return;
    const batchId = createRunId("batch");
    const startedAt = Date.now();
    const targets = desktops.filter((desktop) => canKeepalive(desktop) && !runKeepalive.blockedReason(desktop.id));
    const skipped = desktops.filter((desktop) => !targets.includes(desktop)).map((desktop) => ({
      desktopId: desktop.id, desktopName: desktop.objName,
      reason: runKeepalive.blockedReason(desktop.id) ?? `桌面状态：${desktop.useStatusText}`,
    }));
    const context = {
      batchId, source, task: "keepalive",
      targetCount: targets.length, skipped,
    };
    if (!targets.length) {
      logger.info("scheduler", "batch.skipped", desktops.length ? "本轮保活已跳过，暂无可执行桌面" : "桌面列表尚未就绪，本轮保活已跳过", context);
      return;
    }
    logger.info("scheduler", "batch.started", "开始批量保活", context);
    const results = await Promise.all(targets.map((desktop) => runDesktop(desktop, { source, holdMs, batchId })));
    const failed = results.filter((result) => result.status === "failed").length;
    const unconfirmed = results.filter((result) => result.status === "unconfirmed").length;
    logger[failed || unconfirmed ? "warn" : "info"]("scheduler", "batch.completed", "本轮保活结束", {
      ...context,
      completed: results.filter((result) => result.status === "completed").length,
      failed,
      unconfirmed,
      durationMs: Date.now() - startedAt,
    });
  };

  const onCountdownEnd = async () => {
    setScheduledRunning(true);
    try {
      await runBatch("scheduled");
    } catch (error) {
      logger.error("scheduler", "batch.failed", "自动保活调度异常", { error });
    } finally {
      setScheduledRunning(false);
      setScheduleCycle((cycle) => cycle + 1);
    }
  };

  const { percent: countdownPercent, running: countdownRunning } = useKeepaliveCountdown(interval, onCountdownEnd);

  useEffect(() => {
    const key = `${interval}:${scheduleCycle}`;
    if (scheduledRunning || announcedSchedule.current === key) return;
    announcedSchedule.current = key;
    logger.info("scheduler", "schedule.ready", "已安排下一轮自动保活", {
      intervalMinutes: interval,
      expectedAt: new Date(Date.now() + interval * 60_000).toISOString(),
    });
  }, [interval, scheduledRunning, scheduleCycle]);

  useEffect(() => {
    const app = document.getElementById("app");
    if (app) {
      app.style.display = "none";

      return () => {
        app.style.display = "block";
      };
    }
  }, []);

  const currentLoading = activeTab === "desktop"
    ? loading
    : activeTab === "points"
      ? tasks.pointsLoading
      : activeTab === "token"
        ? tasks.tokenLoading
        : version.loading;

  const refreshCurrent = () => {
    if (activeTab === "desktop") void refreshDesktop();
    else if (activeTab === "points") void tasks.refreshPoints();
    else if (activeTab === "token") void tasks.refreshToken();
    else void version.check();
  };

  const refreshTitle = {
    desktop: "刷新云电脑列表",
    points: "刷新积分任务",
    token: "刷新云智助手 Token",
    settings: "检查版本更新",
  }[activeTab];

  const logout = async () => {
    try {
      clearCredentials();
    } catch {
      // 凭据存储不可用时仍允许退出登录。
    }
    invalidateAssistantSession();
    cancelManualAssistantLogin();
    try {
      const auth = (unsafeWindow || window).__APP__?.auth;
      if (typeof auth?.logout === "function") {
        await auth.logout({ quiet: true });
      } else {
        localStorage.removeItem("authData");
        document.cookie = "token=; Max-Age=0; path=/";
        document.cookie = "token=; Max-Age=0; domain=.ctyun.cn; path=/";
      }
      if (location.hash.startsWith("#/desktop-list")) {
        location.hash = "#/login?logout=true";
      }
      logger.info("app", "app.logout", "已退出天翼云电脑账号");
      message.success("已退出登录");
    } catch (error) {
      logger.error("app", "app.logout_failed", "退出登录失败", { error });
      message.error("退出登录失败，请刷新页面后重试");
    }
  };

  const confirmLogout = () => {
    modal.confirm({
      title: "退出登录",
      content: "退出后自动保活将暂停，需要重新登录后才能继续。",
      okText: "退出登录",
      okButtonProps: { danger: true },
      cancelText: "取消",
      onOk: logout,
    });
  };

  const tabItems: TabsProps["items"] = [
    {
      key: "desktop",
      label: <span className="workbench-tab-label">云电脑</span>,
      icon: (
        <Progress
          className="workbench-tab-timer"
          type="circle"
          percent={countdownPercent}
          size={18}
          strokeWidth={9}
          showInfo={false}
          status={countdownRunning ? "active" : "normal"}
          aria-label="自动续命计时进度"
        />
      ),
      children: (
        <DesktopPanel
          desktops={data}
          loading={loading}
          runningIds={runningIds}
          onRun={(item) => { void runDesktop(item, { source: "manual" }); }}
        />
      ),
    },
    {
      key: "points",
      label: <span className="workbench-tab-label">积分任务</span>,
      icon: <GiftOutlined />,
      children: <PointsPanel state={tasks} automation={automation} />,
    },
    {
      key: "token",
      label: <span className="workbench-tab-label">云智助手 Token</span>,
      icon: <OpenAIOutlined />,
      children: <TokenPanel state={tasks} automation={automation} />,
    },
    {
      key: "settings",
      label: <span className="workbench-tab-label">设置</span>,
      icon: <SettingOutlined />,
      children: (
        <SettingsPanel
          interval={interval}
          onIntervalChange={setInterval}
          version={version}
        />
      ),
    },
  ];

  return (
    <div className="workbench">
      <Tabs
        className="workbench__tabs"
        activeKey={activeTab}
        onChange={(key) => setActiveTab(key as WorkbenchTabKey)}
        items={tabItems}
        tabBarExtraContent={{
          right: (
            <Flex align="center" gap={2} className="workbench-actions">
              <Tooltip title="调试云智助手">
                <Button
                  type="text"
                  size="small"
                  aria-label="调试云智助手"
                  icon={<BugOutlined />}
                  onClick={() => useAssistant.setState({ active: true, debugOpen: true })}
                />
              </Tooltip>
              <Tooltip title={refreshTitle}>
                <Button
                  type="text"
                  size="small"
                  aria-label={refreshTitle}
                  disabled={currentLoading}
                  icon={<SyncOutlined spin={currentLoading} />}
                  onClick={refreshCurrent}
                />
              </Tooltip>
              <Tooltip title="退出登录">
                <Button
                  type="text"
                  size="small"
                  danger
                  aria-label="退出登录"
                  icon={<LogoutOutlined />}
                  onClick={confirmLogout}
                />
              </Tooltip>
            </Flex>
          ),
        }}
      />
    </div>
  );
};

export default DesktopList;
