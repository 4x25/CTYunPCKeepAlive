import { FC, ReactNode } from "react";
import { Alert, Button, Flex, Progress, Spin, Tag } from "antd";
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
import type { TasksDashboardState } from "../../hooks/useTasksDashboard";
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
}

const PanelToolbar: FC<{ updatedDate: number; extra?: ReactNode }> = ({ updatedDate, extra }) => (
  <Flex align="center" justify="space-between" gap={8} className="tasks-panel__toolbar">
    <span className="tasks-panel__updated">
      {updatedDate ? `更新于 ${formatUpdatedTime(updatedDate)}` : "尚未更新"}
    </span>
    {extra}
  </Flex>
);

const TaskList: FC<{ items: TaskItemView[]; loading: boolean; empty: string }> = ({
  items,
  loading,
  empty,
}) => (
  <Spin spinning={loading}>
    <div className="dashboard-task-list">
      <div className="dashboard-task-list__title">
        <span>任务列表</span>
        <span className="dashboard-task-list__count">{items.length}</span>
      </div>
      {items.length ? (
        items.map((item) => (
          <div className="dashboard-task" key={item.key}>
            <div className="dashboard-task__head">
              <span className="task-name-text" title={item.name}>{item.name}</span>
              {item.cycle && <Tag className="task-cycle-tag">{item.cycle}</Tag>}
              <Tag color={item.status.color} className="task-status-tag">{item.status.label}</Tag>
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
        ))
      ) : (
        <div className="dashboard-task-empty">{empty}</div>
      )}
    </div>
  </Spin>
);

function pointItem(task: PointTask): TaskItemView {
  return {
    key: task.taskDefId,
    name: task.taskDefName,
    cycle: pointCycleLabel(task.taskCalendarType),
    reward: pointRewardText(task),
    progress: pointProgressText(task),
    percent: pointProgressPercent(task),
    progressHidden: task.isDisplayProgress === false,
    status: pointTaskStatus(task),
  };
}

function tokenItem(task: TokenTask): TaskItemView {
  return {
    key: task.taskDefId,
    name: task.taskDefName,
    cycle: null,
    reward: tokenRewardText(task),
    progress: tokenTaskProgressText(task),
    percent: tokenTaskProgressPercent(task),
    progressHidden: task.isDisplayProgress === false,
    status: tokenTaskStatus(task),
  };
}

function openPointCenter() {
  document
    .getElementById("app")
    ?.__vue_app__?.config.globalProperties.$dialog.open("point");
}

const pointCenterAvailable = () =>
  typeof document.getElementById("app")?.__vue_app__?.config.globalProperties.$dialog.open === "function";

export const PointsPanel: FC<{ state: TasksDashboardState }> = ({ state }) => {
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
      />
    </div>
  );
};

export const TokenPanel: FC<{ state: TasksDashboardState }> = ({ state }) => {
  const loaded = state.token.updatedDate > 0;
  const usageAvailable = state.token.usageAvailable !== false;
  const ratioPercent = Math.round(tokenUsageRatio(state.token.token) * 100);

  return (
    <div className="tasks-panel">
      <PanelToolbar updatedDate={state.token.updatedDate} />

      {state.tokenError && (
        <Alert className="dashboard-alert" type="warning" showIcon title={state.tokenError} />
      )}

      {!loaded ? (
        state.tokenLoading ? (
          <Spin spinning>
            <div className="dashboard-task-empty">正在加载 Token 数据…</div>
          </Spin>
        ) : (
          <div className="dashboard-task-empty">
            {state.tokenError ? "点右上角刷新按钮重试" : "点右上角刷新按钮加载 Token 数据"}
          </div>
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
          />
        </>
      )}
    </div>
  );
};