/** 阶段 A 浏览器执行流的候选入口，由 dsh Remote WebSocket 承载。 */
export const editorEndpoint = 'lowcode/editor'

/** 固定到本次验证使用的编辑器实例及页面。 */
export interface EditorBinding {
  sessionId: string
  appId: string
  pageId: string
  editorId: string
}

/** 导出大纲时只返回验证需要的节点事实。 */
export interface OutlineNode {
  nodeId: string
  componentName: string
  children: OutlineNode[]
}

/** Host 使用 dsh 原始 tool call ID 关联命令与结果。 */
export type EditorDownlink =
  | { type: 'ready' }
  | { type: 'call'; callId: string; operation: 'read-outline' }
  | { type: 'call'; callId: string; operation: 'insert-button'; parentId: string }
  | { type: 'cancel'; callId: string }

/** 浏览器按原调用回传实际结算。连接断开后不自动重放。 */
export type EditorUplink =
  | { type: 'result'; callId: string; operation: 'read-outline'; outline: OutlineNode[] }
  | { type: 'result'; callId: string; operation: 'insert-button'; nodeId: string }
  | { type: 'failed'; callId: string; reason: string }
  | { type: 'cancelled'; callId: string }
