import type { IDesktopInfo } from "../utils";

export enum UseStatus {
  CONTROLLING = "20", // 20-运行中（其他端正在远控中）
  RUNNING = "25", // 25-运行中
  SHUTDOWN = "105", // 105-已关机
}

export interface IDesktopListItem {
  id: string;
  objName: string;
  desktopName?: string;
  /** 官方 SDK 将普通桌面的 foreignDesktopId 映射为 uuid。 */
  uuid?: string | null;
  foreignDesktopId?: string | null;
  desktopCode: string;
  useStatus: UseStatus;
  useStatusText: string;
  useStatusColor: string;
  isExpired?: boolean;

  /** 是否需要唤醒 */
  needLineUp: boolean;
}

interface ICTYunConfig {
  uri: string;
  servername: string;
  host: string;
  port: number;
  cert: string;
  ca: string;
  ssl: boolean;
  key: string;
  screen: {
    w: number;
    h: number;
  };
  desktopId: string;
  token: string;
  deviceType: number;
  /** 只读预览连接：SDK 只建立主通道与画面通道 */
  displayOnly: boolean;
  deviceCode: string | null;
  osType: number;
  osName: string;
  userAccount: string;
  clipBoardIn: boolean;
  clipBoardOut: boolean;
  dragFileIn: boolean;
  dragFileOut: boolean;
  clientStrategy: number;
  oqs: number;
  flowChartConfig: number;
  picUpperFrameRatio: number;
  picQulity: number;
  videoQulity: number;
  subjpegQuality: number;
  videoFrameRatio: number;
}

interface ICTYun {
  /** 停止连接 */
  stop(): void;

  /** 运行客户端 */
  run(config: ICTYunConfig): string | void;

  context?: string;
  onClinkStateChange?: {
    on(listener: (event: { state: number }) => void): unknown;
    off(listener: (event: { state: number }) => void): void;
  };

  /** 退出客户端 */
  exit(): void;
}

export interface IDesktopPageQuery {
  getCnt: number;
  desktopTypes: string[];
  desktopStateFilter: string;
}

export interface ICTYunDesktop {
  getDesktopPageList(props: IDesktopPageQuery): Promise<IDesktopListItem[]>;
  getDesktopList(): Promise<IDesktopListItem[]>;
  createDesktopConnection(desktop: IDesktopListItem): Promise<void>;
  deleteDesktopConnection(id: string): Promise<void>;
  connectDesktop(id: string): Promise<{
    connectionInfo: {
      desktopInfo: IDesktopInfo;
    };
  }>;
}

interface AuthEvent {
  on(listener: () => void): unknown;
  off(listener: () => void): void;
}

export interface ICTYunAuth {
  onLogin?: AuthEvent;
  onLogout?: AuthEvent;
  /** 官方退出登录：清理会话、认证缓存并跳转登录页 */
  logout(options?: { quiet?: boolean }): Promise<void> | void;
}

export interface ICTYunSDKApp {
  clink: ICTYun;
  auth?: ICTYunAuth;
  desktop: ICTYunDesktop;
}

export interface ICTYunDialog {
  open(name: string, options?: unknown): void;
}

declare global {
  interface HTMLElement {
    __vue_app__?: {
      config: {
        globalProperties: {
          $dialog?: ICTYunDialog;
        };
      };
    };
  }

  interface Window {
    CTYunPCKeepAliveAppVersion: string;
    ctct: { identify: Function; init: Function; track: Function };
    __APP__: ICTYunSDKApp;
  }
}

export type { ICTYun, ICTYunConfig };
