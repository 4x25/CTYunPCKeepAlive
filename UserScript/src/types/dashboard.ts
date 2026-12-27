/** 云电脑积分任务 / 云智助手 Token 任务的展示契约。 */

/** 0 未完成、1 待领取、2 已完成、3 已失效 */
export type TaskStatus = 0 | 1 | 2 | 3;

export interface TaskReward {
  type: number;
  typeDesc: string;
  value: number;
}

export interface PointTypeTotal {
  pointType: number;
  pointTypeName: string;
  points: number;
}

/** 积分任务（字段与积分中心 iframe 使用的接口一致）。 */
export interface PointTask {
  taskDefId: number;
  taskDefName: string;
  /** 5 每日 3 每周 2 每月 1 每年 0 长期 */
  taskCalendarType: number;
  pointsList: TaskReward[];
  currentProgress: number;
  totalProgress: number;
  status: TaskStatus;
  /** false 时明确不展示进度；null/true 均展示 */
  isDisplayProgress: boolean | null;
}

export interface PointsSnapshot {
  pointsList: PointTypeTotal[];
  tasks: PointTask[];
  updatedDate: number;
}

/** 云智助手 Token 任务（与积分任务分开维护）。 */
export interface TokenTask {
  taskDefId: number;
  taskDefName: string;
  taskCalendarType: number;
  pointsList: TaskReward[];
  currentProgress: number;
  totalProgress: number;
  status: TaskStatus;
  isDisplayProgress: boolean | null;
  canReceive: boolean;
  isSatisfiedCondition: boolean;
  /** 连续签到进度：key 为 "1".."7"，1 = 当天已签到 */
  receiveProgressMap: Record<string, number>;
  taskSort: number;
}

export interface TokenSummary {
  totalTokens: number;
  usedTokens: number;
  expTokens: number;
  remainTokens: number;
}

export interface TokenSnapshot {
  token: TokenSummary;
  tasks: TokenTask[];
  updatedDate: number;
  /** 任务列表是否成功读取并解析；false 时自动任务扫描需要重试 */
  tasksAvailable: boolean;
  /** usage 是否成功解析；false 时 token 全 0 仅作占位，不代表真实用量 */
  usageAvailable?: boolean;
  /** 部分数据获取失败时的提示；null/undefined 表示完整成功 */
  warning?: string | null;
}
