import { FC, Fragment, useEffect, useRef, useState } from "react";
import {
  App,
  Button,
  Divider,
  Flex,
  InputNumber,
  Popover,
  Space,
  Spin,
  Switch,
  Tooltip,
} from "antd";
import {
  GiftOutlined,
  QuestionCircleOutlined,
  SettingOutlined,
  SyncOutlined,
} from "@ant-design/icons";
import { useInterval, useRequest } from "ahooks";
import { unsafeWindow } from "$";
import DesktopListItem from "../../components/DesktopListItem";
import CountdownProgress from "../../components/CountdownProgress";
import LoginDrawer from "../../components/LoginDrawer";
import useSettings from "../../hooks/useSettings";
import { canKeepalive, doMission4, runKeepalive } from "../../utils";
import { appVersion } from "../../utils/env";
import { createRunId, logger, type TriggerSource } from "../../utils/logger";
import type { KeepaliveOptions } from "../../utils/keepalive-task";
import type { IDesktopListItem } from "../../types/ctyun";
import "./index.less";

const DesktopList: FC<{}> = ({}) => {
  const { message, notification } = App.useApp();
  const {
    interval,
    setInterval,
    autoMission3,
    setAutoMission3,
    autoMission4,
    setAutoMission4,
  } = useSettings();
  const [loginPad, setLoginPad] = useState(false);
  const [runningIds, setRunningIds] = useState<Set<string>>(() => new Set());
  const [scheduledRunning, setScheduledRunning] = useState(false);
  const [scheduleCycle, setScheduleCycle] = useState(0);
  const announcedSchedule = useRef("");
  const previousList = useRef<string | undefined>(undefined);
  const previousListError = useRef<string | undefined>(undefined);
  const { loading: loadingMission3, run: runMission3 } = useRequest(
    () => runBatch("manual", 60 * 60 * 1000),
    {
      manual: true,
    },
  );
  const { loading: loadingMission4, run: runMission4 } = useRequest((source: TriggerSource) => doMission4({ source }), {
    manual: true,
  });

  const { loading, data } = useRequest(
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

  useInterval(
    () => {
      if (new Date().getHours() === 3) {
        runMission4("scheduled");
      }
    },
    autoMission4 ? 50 * 60 * 1000 : undefined,
  );

  const runDesktop = async (desktop: IDesktopListItem, options: KeepaliveOptions) => {
    if (runKeepalive.blockedReason(desktop.id)) {
      const result = await runKeepalive(desktop, options);
      if (options.source === "manual") message.info(`【${desktop.objName}】${result.reason}`);
      return result;
    }
    const holdMs = options.holdMs ?? (autoMission3 && new Date().getHours() === 3 ? 3_600_000 : 8000);
    setRunningIds((ids) => new Set(ids).add(desktop.id));
    try {
      const result = await runKeepalive(desktop, { ...options, holdMs });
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
    } finally {
      setRunningIds((ids) => {
        const next = new Set(ids);
        next.delete(desktop.id);
        return next;
      });
    }
  };

  const runBatch = async (source: TriggerSource, holdMs?: number) => {
    const batchId = createRunId("batch");
    const startedAt = Date.now();
    const targets = (data ?? []).filter((desktop) => canKeepalive(desktop) && !runKeepalive.blockedReason(desktop.id));
    const skipped = (data ?? []).filter((desktop) => !targets.includes(desktop)).map((desktop) => ({
      desktopId: desktop.id, desktopName: desktop.objName,
      reason: runKeepalive.blockedReason(desktop.id) ?? `桌面状态：${desktop.useStatusText}`,
    }));
    const context = {
      batchId, source, task: holdMs === 3_600_000 || autoMission3 && new Date().getHours() === 3 ? "mission3" : "keepalive",
      targetCount: targets.length, skipped,
    };
    if (!targets.length) {
      logger.info("scheduler", "batch.skipped", data ? "本轮保活已跳过，暂无可执行桌面" : "桌面列表尚未就绪，本轮保活已跳过", context);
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

  return (
    <Fragment>
      <div className="desktop-list">
        <CountdownProgress interval={interval} onEnd={onCountdownEnd} />

        <Flex vertical gap={12}>
          <Flex align="center" justify="flex-end" gap={12}>
            {typeof document.getElementById("app")?.__vue_app__?.config
              .globalProperties.$dialog.open === "function" && (
              <Button
                type="primary"
                icon={<GiftOutlined />}
                onClick={() =>
                  document
                    .getElementById("app")
                    ?.__vue_app__?.config.globalProperties.$dialog.open("point")
                }
              >
                积分中心
              </Button>
            )}

            <Button type="primary" icon={<SyncOutlined />} onClick={() => location.reload()}>
              刷新
            </Button>

            <Popover
              trigger="click"
              placement="bottomRight"
              content={
                <Flex orientation="vertical" gap={12}>
                  <Flex align="center" justify="space-between">
                    <span>续命间隔：</span>

                    <Space.Compact
                      size="small"
                      style={{ width: 120, flex: 1, whiteSpace: "nowrap" }}
                    >
                      <InputNumber
                        mode="spinner"
                        min={1}
                        max={59}
                        value={interval}
                        onChange={(value) => value && setInterval(value)}
                      />
                      <Space.Addon>分钟</Space.Addon>
                    </Space.Compact>
                  </Flex>
                  <Flex align="center" justify="space-between">
                    <span>快捷选择：</span>
                    <Space.Compact size="small">
                      {[9, 19, 29].map((item) => (
                        <Button key={item} onClick={() => setInterval(item)}>
                          {item}分钟
                        </Button>
                      ))}
                    </Space.Compact>
                  </Flex>
                  {Number(appVersion.replaceAll(".", "")) >= 120 && (
                    <Fragment>
                      <Divider style={{ margin: 0 }} />
                      <Flex align="center">
                        <span style={{ fontWeight: "bolder" }}>
                          自动积分任务（测试功能）&nbsp;
                          <Tooltip title="为避免影响白天使用云电脑功能，自动积分任务会在每天凌晨（3:00 ~ 4:00）期间执行">
                            <QuestionCircleOutlined />
                          </Tooltip>
                        </span>
                      </Flex>
                      <Flex vertical gap={6}>
                        <Flex align="center">
                          <span>使用1小时：</span>
                          <Switch
                            size="small"
                            checked={autoMission3}
                            onChange={(value) => setAutoMission3(value)}
                          />
                          {autoMission3 && (
                            <Button
                              type="link"
                              size="small"
                              loading={loadingMission3}
                              onClick={runMission3}
                            >
                              立即执行
                            </Button>
                          )}
                        </Flex>
                        <Flex align="center">
                          <span>与AI对话1次：</span>
                          <Switch
                            size="small"
                            checked={autoMission4}
                            onChange={(value) => {
                              if (value) {
                                message.info({
                                  content: "该功能需要登录云智助手",
                                  styles: {
                                    root: {
                                      zIndex: 1080,
                                    },
                                  },
                                });
                                setLoginPad(true);
                              } else {
                                setAutoMission4(value);
                              }
                            }}
                          />
                          {autoMission4 && (
                            <Button
                              type="link"
                              size="small"
                              loading={loadingMission4}
                              onClick={() => runMission4("manual")}
                            >
                              立即执行
                            </Button>
                          )}
                        </Flex>
                      </Flex>
                    </Fragment>
                  )}
                </Flex>
              }
            >
              <Button type="primary" icon={<SettingOutlined />} />
            </Popover>
          </Flex>

          <Spin spinning={loading && !data?.length}>
            {data?.map((item) => (
              <DesktopListItem
                key={item.id}
                data={item}
                loading={runningIds.has(item.id)}
                onRun={() => { void runDesktop(item, { source: "manual" }); }}
              />
            ))}
          </Spin>
        </Flex>
      </div>

      <LoginDrawer
        open={loginPad}
        onClose={() => setLoginPad(false)}
        onLogin={() => {
          setLoginPad(false);
          setAutoMission4(true);
        }}
      />
    </Fragment>
  );
};

export default DesktopList;
