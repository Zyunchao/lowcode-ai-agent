import { Context } from '@deepseek-ai/cordis'
import { installConnection } from '@deepseek-ai/dsh-client-connection/client'
import { ClientUplinkQueue, RemoteStreamMuxClient } from '@deepseek-ai/dsh-api-gateway-stream'
import { canvasTools, type CanvasDismissValue, type CanvasDownlink, type CanvasMountTargetInput, type CanvasMountTargetValue, type CanvasReplyInput, type CanvasReplyValue, type CanvasStopValue, type CanvasSubmitInput, type CanvasSubmitValue, type CanvasTool } from '../canvas-contract.ts'
import type { CanvasClient, CanvasSessionEvent } from './api.d.ts'

/**
 * 建立可嵌入设计器的 dsh 客户端。
 * @param options - 使用同源反代理根路径，默认当前 Origin。
 */
export function createCanvasClient(options: { baseUrl?: string } = {}): CanvasClient {
  return {
    async connect({ target, token, editorId, sessionId, signal, onEditorFrame, onSessionEvent, onDisconnect }) {
      const base = new URL(options.baseUrl ?? '/', location.origin)
      if (base.origin !== location.origin || !base.pathname.endsWith('/') || base.search || base.hash || base.username || base.password)
        throw Error('画布服务必须使用同源反向代理根路径')
      const request = (path: string, init?: RequestInit) => fetch(new URL(path, base), { ...init, credentials: 'same-origin' })
      const admit = () => request('api/lowcode/session', {
        method: 'POST', signal, headers: { authorization: 'Bearer ' + token, 'content-type': 'application/json' },
        body: JSON.stringify({ ...target, ...(sessionId && { sessionId }) }),
      })
      let admitted = await admit()
      // 刷新时新页面的准入请求可能先于旧连接的关闭到达。
      if (sessionId && admitted.status === 409) {
        await new Promise(resolve => setTimeout(resolve, 250))
        admitted = await admit()
      }
      if (!admitted.ok) {
        const message = admitted.status === 409 ? '原会话仍连接着设计器，请稍后重连。'
          : `画布会话准入失败（HTTP ${admitted.status}）`
        throw Object.assign(Error(message), { status: admitted.status })
      }
      const result = await admitted.json()
      if (typeof result?.sessionId !== 'string' || !result.sessionId) throw Error('画布会话响应缺少会话 ID')
      const binding = { sessionId: result.sessionId as string, editorId }
      const withSession = (path: string | URL) => {
        const url = new URL(path, base)
        url.searchParams.set('lowcodeSessionId', binding.sessionId)
        return url
      }
      const ctx = new Context()
      installConnection(ctx, { location, interactions: 'none', transport: {
        fetch: (path, init) => request(withSession(path).href, init), streamBaseUrl: base.href,
      } })
      const connection = ctx.connection
      const mux = new RemoteStreamMuxClient(path => {
        const url = withSession(path.slice(1))
        return connection.openWebSocket(path + url.search)
      })
      const controller = new AbortController()
      const lifetime = AbortSignal.any([controller.signal, signal])
      const uplink = new ClientUplinkQueue('lowcode/editor')
      const ready = Promise.withResolvers<void>()
      // 写调用等待正在处理的提交或答复回执，以便侧栏匹配本次请求及授权。
      let receipt: Promise<unknown> | undefined
      let connected = false
      const openCards = new Set<string>()
      const tools = new Map<string, CanvasTool>()
      function forwardClose(cardId: string) {
        if (!openCards.delete(cardId)) return
        onEditorFrame({ type: 'card-closed', cardId })
      }
      function closeCards() {
        for (const cardId of [...openCards]) forwardClose(cardId)
      }
      function close(reason?: unknown) {
        if (controller.signal.aborted) return
        closeCards()
        controller.abort()
        ready.reject(reason ?? Error('画布连接已结束'))
        void mux.close()
        void ctx.fiber.dispose()
        if (connected && !signal.aborted) onDisconnect()
      }
      lifetime.addEventListener('abort', () => close(lifetime.reason), { once: true })
      async function call<Value>(endpoint: string, args: object): Promise<Value> {
        const reply = await connection.rpc.call('/api', endpoint, { args }, lifetime)
        if (!reply.ok) throw Error(reply.error.message)
        return reply.value as Value
      }
      function track<Value>(pending: Promise<Value>): Promise<Value> {
        receipt = pending
        const clear = () => { if (receipt === pending) receipt = undefined }
        void pending.then(clear, clear)
        return pending
      }
      mux.start()
      void (async () => {
        for await (const frame of mux.open('session/follow', { args: { request: {
          address: { kind: 'session', sessionId: binding.sessionId }, assistantStream: true,
        } } }, lifetime)) {
          project(frame, tools, onSessionEvent)
        }
        close()
      })().catch(close)
      void (async () => {
        for await (const raw of mux.open('lowcode/editor', { args: { ...binding, target } }, lifetime, uplink)) {
          const frame = raw as CanvasDownlink
          if (frame.type === 'ready') {
            connected = true
            ready.resolve()
          }
          if (frame.type === 'card') openCards.add(frame.cardId)
          if (frame.type === 'card-closed') {
            if (!openCards.delete(frame.cardId)) {
              // 本客户端已主动关闭该卡，不重复通知。
              continue
            }
          }
          // 同一个客户端的写调用须等本次提交或答复回执完成，使侧栏先取得授权范围。
          if (frame.type === 'call' && frame.authorizationId && receipt) {
            await receipt.catch(() => {})
          }
          if (!lifetime.aborted) onEditorFrame(frame)
        }
        close()
      })().catch(close)
      if (lifetime.aborted) close(lifetime.reason)
      await ready.promise
      return {
        sessionId: binding.sessionId,
        send: frame => uplink.push(frame),
        submit(input) {
          if (receipt) return Promise.reject(Error('有一条画布输入正在提交'))
          return track(call<CanvasSubmitValue>('lowcode/submit', { ...binding, input }))
        },
        reply(input) {
          if (receipt) return Promise.reject(Error('有一条画布输入正在提交'))
          return track(call<CanvasReplyValue>('lowcode/reply', { ...binding, input }))
        },
        mountTarget(input: CanvasMountTargetInput) {
          if (receipt) return Promise.reject(Error('有一条画布输入正在提交'))
          // 与 reply 一样等待回执，使侧栏先取得本次挂载授权范围。
          return track(call<CanvasMountTargetValue>('lowcode/mountTarget', { ...binding, input }))
        },
        dismissCard(input: { cardId: string }) {
          if (receipt) return Promise.reject(Error('有一条画布输入正在提交'))
          return call<CanvasDismissValue>('lowcode/dismissCard', { ...binding, input })
        },
        async stop() {
          const result = await call<CanvasStopValue>('lowcode/stop', binding)
          closeCards()
          return result
        },
      }
    },
  }
}

const proposalIssues = {
  'invalid-proposal': '提案或问题格式不正确，确认卡未生成。',
  'invalid-questions': '提案里的问题或选项格式不正确，确认卡未生成。',
  'shared-answer': '提案把状态键名和初值绑到了同一个答案，需要助手分开提问。',
  'missing-payload-type': '提案没有说明初值是文本还是 JSON，确认卡未生成。',
  'button-label-uncertain': '按钮文案待确认，画布尚未新增按钮。',
  'button-label-required': '请先补齐用户指定的按钮文案，画布尚未新增按钮。',
  'invalid-scope': '写入范围或待答参数不符合要求，确认卡未生成。',
  'empty-scope': '提案缺少具体的写入动作，确认卡未生成。',
}

function project(raw: unknown, tools: Map<string, CanvasTool>, emit: (event: CanvasSessionEvent) => void) {
  const session = raw as any
  const chunk = session?.frame?.chunk
  if (session?.type === 'assistant-stream' && chunk?.type === 'text-delta' && typeof chunk.text === 'string')
    emit({ type: 'assistant-delta', text: chunk.text })
  if (session?.type === 'assistant-stream' && chunk?.type === 'reasoning-delta'
    && typeof chunk.text === 'string' && chunk.text.trim())
    emit({ type: 'reasoning-activity' })
  const event = session?.event
  if (!event) return
  const reason = event.data?.reason
  if (event.type === 'turn/start' || event.type === 'turn/end')
    emit({ type: 'turn', running: event.type === 'turn/start', outcome:
      reason?.kind === 'error' || reason?.kind === 'failed' || reason?.kind === 'blocked' || reason?.kind === 'max-tokens' ? 'failed'
        : reason?.kind === 'aborted' || reason?.kind === 'interrupted' ? 'stopped' : undefined })
  if (event.type === 'turn/end' && (reason?.kind === 'error' || reason?.kind === 'failed')) {
    const authenticationFailed = reason.error?.code === 'AUTH' || reason.error?.status === 401
    emit({ type: 'error', message: authenticationFailed
      ? '模型认证失败，请检查 Agent 服务的 DEEPSEEK_API_KEY 后重启服务。'
      : '模型请求失败，请稍后重试。' })
  }
  if (event.type === 'tool/call' && typeof event.data?.callId === 'string'
    && Object.hasOwn(canvasTools, event.data.name)) tools.set(event.data.callId, event.data.name)
  if (event.type !== 'tool/result') return
  const message = event.data?.message
  const callId = message?.toolCallId
  const tool = typeof callId === 'string' ? tools.get(callId) : undefined
  if (!tool) return
  tools.delete(callId)
  const payload = parse(message.content?.find((part: any) => part?.type === 'text')?.text)
  const code = event.data?.error?.code
  const status = payload?.status ?? (code === 'ABORTED' || code === 'TOOL_NOT_STARTED' ? 'cancelled' : code === 'TOOL_OUTCOME_UNKNOWN' ? 'unknown' : message.isError ? 'failed' : undefined)
  if (status !== 'blocked' && status !== 'failed' && status !== 'cancelled' && status !== 'unknown') return
  const messages = {
    blocked: '这一步未获授权或不符合编辑器条件，未继续执行。',
    failed: '这一步执行失败。',
    cancelled: '这一步已取消。',
    unknown: '这一步结果未确认，请检查当前画布。',
  }
  const issue = payload?.code
  const messageText = tool === 'lowcode_request_write' && status === 'failed'
    ? typeof issue === 'string' && Object.hasOwn(proposalIssues, issue)
      ? proposalIssues[issue as keyof typeof proposalIssues]
      : '提案提交失败，确认卡未生成。'
    : messages[status]
  emit({ type: 'tool-notice', callId, tool, status, message: messageText })
}

function parse(value: unknown) {
  if (typeof value !== 'string') return
  try { return JSON.parse(value) } catch { return undefined }
}
