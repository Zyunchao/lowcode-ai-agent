import type {
  CanvasDismissValue, CanvasDownlink, CanvasTool, CanvasMountTargetInput, CanvasMountTargetValue, CanvasReplyInput, CanvasReplyValue,
  CanvasStopValue, CanvasSubmitInput, CanvasSubmitValue, CanvasTarget, CanvasUplink
} from '../canvas-contract.js';

/** 精简 dsh 浏览器入口交付给设计器的会话能力。 */
export interface CanvasClient {
  connect(options: {
    target: CanvasTarget;
    token: string;
    editorId: string;
    sessionId?: string;
    signal: AbortSignal;
    onEditorFrame: (frame: CanvasDownlink) => void;
    onSessionEvent: (event: CanvasSessionEvent) => void;
    onDisconnect: () => void;
  }): Promise<CanvasConnection>;
}

export interface CanvasConnection {
  readonly sessionId: string;
  send(frame: CanvasUplink): void;
  submit(input: CanvasSubmitInput): Promise<CanvasSubmitValue>;
  reply(input: CanvasReplyInput): Promise<CanvasReplyValue>;
  /** 在 mount 卡片内本地选定 PAGE 挂载目标；三元组只走浏览器与 Host，回执授权是启用写入的唯一依据。 */
  mountTarget(input: CanvasMountTargetInput): Promise<CanvasMountTargetValue>;
  /** 取消待答卡片（含 mount 卡）；Host 关闭卡片并以只读续步继续。 */
  dismissCard(input: { cardId: string }): Promise<CanvasDismissValue>;
  stop(): Promise<CanvasStopValue>;
}

/** 将 dsh 会话流投影到侧栏实际使用的展示事实；卡片走编辑器下行帧。 */
export type CanvasSessionEvent =
  | { type: 'assistant-delta'; text: string }
  | { type: 'reasoning-activity' }
  | { type: 'turn'; running: boolean; outcome?: 'failed' | 'stopped' }
  | { type: 'error'; message: string }
  | { type: 'tool-notice'; callId: string; tool: CanvasTool; status: 'blocked' | 'failed' | 'cancelled' | 'unknown'; message: string };

/**
 * 建立可嵌入设计器的 dsh 客户端。
 * @param options - 使用同源反代理根路径，默认当前 Origin。
 */
export function createCanvasClient(options?: { baseUrl?: string }): CanvasClient
