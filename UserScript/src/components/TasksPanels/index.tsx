import { FC, ReactNode } from "react";
import { Alert, Button, Flex, Progress, Spin, Switch, Tag, Tooltip } from "antd";
import { GiftOutlined } from "@ant-design/icons";
import type { PointTask, TokenTask } from "../../types/dashboard";
import type { StatusBadge } from "../../utils/task-summary";
import {
  formatPointNumber,
  formatTokenCount,
  formatUpdatedTime,
  pointCycleLabel,
  pointProgressPercent,
  pointProgressText,
  pointRewardText,
  pointTaskStatus,
  tokenRewardText,
  tokenTaskProgressPercent,
  tokenTaskProgressText,
  tokenTaskStatus,
  tokenUsageRatio,
  tokenUsageText,
  todayDone,
} from "../../utils/task-summary";
import {
  pointTaskCanRun,
  pointTaskIsComplete,
  pointTaskKey,
  pointTaskKind,
  pointTaskNeedsAction,
  tokenTaskIsComplete,
  tokenTaskKey,
  tokenTaskKind,
  tokenTaskNeedsAction,
} from "../../utils/task-automation";
import type { TasksDashboardState } from "../../hooks/useTasksDashboard";
import type { TaskAutomationControls } from "../../hooks/useTaskAutomation";
import useAssistant from "../../hooks/useAssistant";
import { hasOfficialDialog, openOfficialDialog } from "../../utils/ctyun-sdk";
import "./index.less";

interface TaskItemView {
  key: number;
  name: string;
  cycle: string | null;
  reward: string;
  progress: string;
  percent: number;
  progressHidden: boolean;
  status: StatusBadge;
  autoKey: string | null;
  actionable: boolean;
}

const PanelToolbar: FC<{ updatedDate: number; extra?: ReactNode }> = ({ updatedDate, extra }) => (
  <Flex align="center" justify="space-between" gap={8} className="tasks-panel__toolbar">
    <span className="tasks-panel__updated">
      {updatedDate ? `更新于 ${formatUpdatedTime(updatedDate)}` : "尚未更新"}
    </span>
    {extra}
  </Flex>
);

const TaskList: FC<{
  items: TaskItemView[];
  loading: boolean;
  empty: string;
  automation: TaskAutomationControls;
  onRun: (taskDefId: number) => void;
}> = ({ items, loading, empty, automation, onRun }) => (
  <Spin spinning={loading}>
    <div className="dashboard-task-list">
      <div className="dashboard-task-list__title">
        <span>任务列表</span>
        <span className="dashboard-task-list__count">{items.length}</span>
      </div>
      {items.length ? (
        items.map((item) => {
          const running = item.autoKey != null && automation.runningKeys.has(item.autoKey);
          return (
            <div className="dashboard-task" key={item.key}>
              <div className="dashboard-task__head">
                <span className="task-name-text" title={item.name}>{item.name}</span>
                {item.autoKey ? (
                  <Tooltip title="开启后自动完成该任务">
                    <Switch
                      className="task-auto-switch"
                      size="small"
                      aria-label={`自动完成${item.name}`}
                      checked={automation.isAutoEnabled(item.autoKey)}
                      checkedChildren="自动"
                      unCheckedChildren="自动"
                      onChange={(checked) => automation.setAutoEnabled(item.autoKey!, checked)}
                    />
                  </Tooltip>
                ) : item.cycle ? (
                  <Tag className="task-cycle-tag">{item.cycle}</Tag>
                ) : null}
                {item.actionable ? (
                  <Button
                    className="task-action-button"
                    type="primary"
                    size="small"
                    loading={running}
                    onClick={() => onRun(item.key)}
                  >
                    去完成
                  </Button>
                ) : (
                  <Tag color={item.status.color} className="task-status-tag">{item.status.label}</Tag>
                )}
              </div>
              <div className="dashboard-task__meta">
                <span className="task-meta-item">
                  <span className="task-meta-label">奖励</span>
                  <span className="task-reward" title={item.reward}>{item.reward}</span>
                </span>
                <span className="task-meta-item">
                  <span className="task-meta-label">进度</span>
                  <span className="task-progress-text" title={item.progress}>{item.progress}</span>
                </span>
              </div>
              {!item.progressHidden && (
                <Progress
                  className="task-progress-bar"
                  percent={item.percent}
                  showInfo={false}
                  size="small"
                />
              )}
            </div>
          );
        })
      ) : (
        <div className="dashboard-task-empty">{empty}</div>
      )}
    </div>
  </Spin>
);

function pointItem(task: PointTask): TaskItemView {
  const autoKey = task.status !== 3 &&
    pointTaskCanRun(task.taskDefId) &&
    pointTaskKind(task.taskDefId) != null
    ? pointTaskKey(task.taskDefId)
    : null;
  return {
    key: task.taskDefId,
    name: task.taskDefName,
    cycle: pointCycleLabel(task.taskCalendarType),
    reward: pointRewardText(task),
    progress: pointProgressText(task),
    percent: pointProgressPercent(task),
    progressHidden: task.isDisplayProgress === false,
    status: pointTaskIsComplete(task)
      ? { label: "已完成", color: "success" }
      : pointTaskStatus(task),
    autoKey,
    actionable: autoKey != null && pointTaskNeedsAction(task),
  };
}

function tokenItem(task: TokenTask): TaskItemView {
  const kind = tokenTaskKind(task.taskDefId);
  const autoKey = task.status !== 3 && kind != null
    ? tokenTaskKey(task.taskDefId)
    : null;
  return {
    key: task.taskDefId,
    name: task.taskDefName,
    cycle: null,
    reward: tokenRewardText(task),
    progress: tokenTaskProgressText(task),
    percent: tokenTaskProgressPercent(task),
    progressHidden: task.isDisplayProgress === false,
    status: tokenTaskIsComplete(task) && kind != null
      ? { label: "已完成", color: "success" }
      : tokenTaskStatus(task),
    autoKey,
    actionable: autoKey != null && tokenTaskNeedsAction(task),
  };
}

function openPointCenter() {
  openOfficialDialog("point");
}

const pointCenterAvailable = () => hasOfficialDialog();

export const PointsPanel: FC<{
  state: TasksDashboardState;
  automation: TaskAutomationControls;
}> = ({ state, automation }) => {
  const done = todayDone(state.points.tasks);
  return (
    <div className="tasks-panel">
      <PanelToolbar
        updatedDate={state.points.updatedDate}
        extra={pointCenterAvailable() ? (
          <Button size="small" icon={<GiftOutlined />} onClick={openPointCenter}>
            积分中心
          </Button>
        ) : null}
      />

      {state.pointsError && (
        <Alert className="dashboard-alert" type="warning" showIcon title={state.pointsError} />
      )}

      <div className="dashboard-summary">
        <div className="dashboard-point-totals">
          {state.points.pointsList.length ? (
            state.points.pointsList.map((group) => (
              <div className="dashboard-point-total" key={group.pointType}>
                <span className="dashboard-summary-label">{group.pointTypeName}</span>
                <span className="dashboard-point-value">{formatPointNumber(group.points)}</span>
              </div>
            ))
          ) : (
            <div className="dashboard-point-total">
              <span className="dashboard-summary-label">当前积分</span>
              <span className="dashboard-point-value">0</span>
            </div>
          )}
        </div>
        <div className="dashboard-summary-progress">
          <div className="dashboard-summary-progress__head">
            <span className="dashboard-summary-label">今日任务完成度</span>
            <span className="dashboard-summary-number">{done.done} / {done.total}</span>
          </div>
          <Progress
            className="dashboard-summary-bar"
            percent={Math.round(done.ratio * 100)}
            showInfo={false}
            size="small"
          />
        </div>
      </div>

      <TaskList
        items={state.points.tasks.map(pointItem)}
        loading={state.pointsLoading}
        empty="暂无积分任务"
        automation={automation}
        onRun={(taskDefId) => void automation.runPointTask(taskDefId)}
      />
    </div>
  );
};

export const TokenPanel: FC<{
  state: TasksDashboardState;
  automation: TaskAutomationControls;
}> = ({ state, automation }) => {
  const status = useAssistant((assistant) => assistant.status);
  const message = useAssistant((assistant) => assistant.message);
  const waiting = state.mainStatus === "waiting";
  const signedOut = state.mainStatus === "signed-out";
  const manual = status === "manual";
  const checking = status === "checking" || status === "logging-in";
  const progress = waiting ? "正在确认天翼云电脑登录状态…"
    : status === "checking" ? "正在检查云智助手登录状态…"
    : status === "logging-in" ? "正在登录云智助手…"
    : status === "idle" ? "正在初始化云智助手…" : "正在加载 Token 数据…";
  const notice = signedOut ? "主站登录已失效，请重新登录天翼云电脑"
    : waiting || checking ? null
    : manual ? message || "请手动完成云智助手登录"
    : state.tokenError || (status === "error" ? message : null);
  const loaded = state.token.updatedDate > 0;
  const usageAvailable = state.token.usageAvailable !== false;
  const ratioPercent = Math.round(tokenUsageRatio(state.token.token) * 100);

  return (
    <div className="tasks-panel">
      <PanelToolbar updatedDate={state.token.updatedDate} />

      {notice && (
        <Alert
          className="dashboard-alert"
          type={manual && !signedOut ? "info" : "warning"}
          showIcon
          title={notice}
          action={!signedOut && (
            <Button
              size="small"
              disabled={state.tokenLoading}
              onClick={() => manual ? void state.loginAssistant() : void state.refreshToken()}
            >
              {manual ? "登录云智助手" : "重试"}
            </Button>
          )}
        />
      )}

      {!loaded ? (
        !notice && (
          <Flex className="dashboard-task-empty" role="status" align="center" justify="center" gap={8}>
            <Spin size="small" />
            {progress}
          </Flex>
        )
      ) : (
        <>
          <div className="dashboard-summary">
            <div className="dashboard-token-available">
              <span className="dashboard-summary-label">可用 Token</span>
              <span className="dashboard-token-value">
                {usageAvailable ? formatTokenCount(state.token.token.remainTokens) : "—"}
              </span>
            </div>
            <div className="dashboard-summary-progress">
              <div className="dashboard-summary-progress__head">
                <span className="dashboard-summary-label">
                  {usageAvailable ? tokenUsageText(state.token.token) : "用量暂不可用"}
                </span>
                <span className="dashboard-summary-number">{usageAvailable ? `${ratioPercent}%` : "—"}</span>
              </div>
              {usageAvailable && (
                <Progress
                  className="dashboard-summary-bar"
                  percent={ratioPercent}
                  showInfo={false}
                  size="small"
                />
              )}
            </div>
          </div>

          <TaskList
            items={state.token.tasks.map(tokenItem)}
            loading={state.tokenLoading}
            empty="暂无 Token 任务"
            automation={automation}
            onRun={(taskDefId) => void automation.runTokenTask(taskDefId)}
          />
        </>
      )}
    </div>
  );
};
