import type { EditorDownlink, EditorUplink } from './stage-a.ts'

type Call = Extract<EditorDownlink, { type: 'call' }>
export type Editor = { send: (frame: EditorDownlink) => void; signal: AbortSignal }
export type Pending = { editor: Editor; operation: Call['operation']; settle: (value: EditorUplink) => void }

/**
 * 发出编辑器调用，收到 Host 取消时保留原调用直到浏览器报告实际结算。
 * @param editors - 当前已绑定的编辑器。
 * @param pending - 原调用与编辑器归属。
 * @param sessionId - 工具实际所属 dsh 会话。
 * @param call - 带 dsh 原调用 ID 的命令。
 * @param signal - dsh 工具执行的取消信号。
 */
export async function dispatchEditorCall(editors: Map<string, Editor>, pending: Map<string, Pending>, sessionId: string, call: Call, signal: AbortSignal): Promise<string> {
  signal.throwIfAborted()
  const editor = editors.get(sessionId)
  if (!editor || editor.signal.aborted) throw new Error('No connected editor for this session')
  const settlement = Promise.withResolvers<EditorUplink>()
  const cancel = () => {
    if (!editor.signal.aborted) editor.send({ type: 'cancel', callId: call.callId })
  }
  pending.set(call.callId, { editor, operation: call.operation, settle: settlement.resolve })
  signal.addEventListener('abort', cancel, { once: true })
  try {
    editor.send(call)
    const result = await settlement.promise
    console.info('lowcode-stage-a settlement', JSON.stringify(result))
    signal.throwIfAborted()
    if (result.type !== 'result') throw new Error(result.type === 'failed' ? result.reason : 'Editor operation cancelled')
    return JSON.stringify(result)
  } finally {
    pending.delete(call.callId)
    signal.removeEventListener('abort', cancel)
  }
}

