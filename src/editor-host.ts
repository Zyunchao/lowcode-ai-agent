import { timingSafeEqual } from 'node:crypto'
import { resolve } from 'node:path'
import { pathToFileURL } from 'node:url'
import type { EditorBinding, EditorDownlink } from './stage-a.ts'
import { dispatchEditorCall, type Editor, type Pending } from './dispatch-editor.ts'

const root = process.env.LOWCODE_DSH_SOURCE!
const load = (file: string) => import(pathToFileURL(resolve(root, file)).href)
const { Remote, TypertRemoteService } = await load('packages/typert/protocol/lib/index.js')
const { defineTool } = await load('packages/core/tools/lib/index.js')

export const inject = ['connection', 'connection.authentication', 'remoteAccess', 'tools']

/** 挂载本地验证用编辑器流、工具和单一非 owner 测试主体。 */
export function apply(ctx: any) {
  const token = process.env.LOWCODE_EDITOR_TOKEN
  if (!token || !/^[a-f0-9]{64}$/.test(token)) throw new Error('LOWCODE_EDITOR_TOKEN must contain 64 lowercase hexadecimal characters')
  const sessionId = process.env.LOWCODE_EDITOR_SESSION_ID
  const expectedToken = Buffer.from(token)
  const peer = ctx.connection.createPeer({ principal: { kind: 'lowcode-probe' }, interactions: 'none' })
  ctx.connection.authentication.register({
    authenticate(request: { headers: Headers | Record<string, unknown> }) {
      const cookie = request.headers instanceof Headers ? request.headers.get('cookie') : request.headers.cookie
      if (typeof cookie !== 'string') return
      const actual = /(?:^|;\s*)lowcode_probe=([a-f0-9]{64})(?:;|$)/.exec(cookie)?.[1]
      if (actual && timingSafeEqual(Buffer.from(actual), expectedToken)) return peer
    },
  })
  ctx.remoteAccess.registerPolicy('lowcode-probe', {
    bindings: () => sessionId ? [{
      resource: { kind: 'session', id: sessionId },
      role: { name: 'editor-probe', resource: 'session', actions: ['lowcode/editor', 'userQuestions/answer'] },
    }] : [],
  })

  const positions = new WeakMap<object, { turn: number; step: number }>()
  ctx.on('agent/created', ({ agent }: any) => {
    if (agent.session.id !== sessionId) return
    agent.ctx.on('agent/pre-step', async ({ turn, step, messages }: any, next: () => Promise<any>) => {
      const decision = await next()
      if (decision.kind === 'enter') {
        positions.set(agent, { turn, step })
        const inputs = messages.map(({ id, source }: any) => ({ id, kind: source.kind, requestId: source.rpcId }))
        console.info('lowcode-stage-a claimed', JSON.stringify({ sessionId, turn, step, inputs }))
      }
      return decision
    })
  }, { global: true })

  const editors = new Map<string, Editor>()
  const pending = new Map<string, Pending>()
  class EditorRemote extends TypertRemoteService {
    constructor(scope: any) {
      super(scope, 'lowcode')
    }

    @Remote({ mode: 'stream' })
    async *editor(binding: EditorBinding, signal: AbortSignal) {
      if (this.ctx.invocation.peer !== peer) throw new Error('Editor requires the probe identity')
      if (![binding?.sessionId, binding?.appId, binding?.pageId, binding?.editorId]
        .every(value => typeof value === 'string' && value.length > 0)) throw new Error('Invalid editor binding')
      if (editors.has(binding.sessionId)) throw new Error('Session already has an editor')
      const lifetime = AbortSignal.any([signal, peer.signal])
      let close!: () => void
      let editor!: Editor
      const outgoing = new ReadableStream<EditorDownlink>({
        start(controller) {
          editor = { send: frame => controller.enqueue(frame), signal: lifetime }
          close = () => controller.close()
        },
      })
      editors.set(binding.sessionId, editor)
      const receive = async () => {
        try {
          for await (const frame of this.ctx.invocation.uplink()) {
            if (typeof frame?.callId !== 'string') continue
            const call = pending.get(frame.callId)
            if (call?.editor !== editor) continue
            if (frame.type === 'failed' && typeof frame.reason === 'string' || frame.type === 'cancelled'
              || frame.type === 'result' && frame.operation === call.operation
              && (frame.operation === 'read-outline' ? validOutline(frame.outline) : typeof frame.nodeId === 'string' && frame.nodeId.length > 0)) {
              call.settle(frame)
            }
          }
        } finally {
          close()
        }
      }
      const received = receive()
      // Observe failures immediately while the downlink is waiting.
      void received.catch(() => {})
      try {
        yield { type: 'ready' }
        yield* outgoing
        await received
      } finally {
        editors.delete(binding.sessionId)
        for (const [callId, call] of pending) {
          if (call.editor === editor) call.settle({ type: 'failed', callId, reason: 'Editor disconnected; outcome may be unknown' })
        }
      }
    }
  }
  ctx.plugin(EditorRemote)
  const output = { schema: { type: 'string' }, render: (_args: unknown, value: string) => [{ type: 'text', text: value }] }
  ctx.tools.register(defineTool({
    name: 'lowcode_read_outline',
    description: '读取当前绑定的编辑器大纲。',
    parameters: {},
    output,
    execute(_args: unknown, exec: any) {
      console.info('lowcode-stage-a tool', exec.agent.session.id, positions.get(exec.agent), exec.callId, 'read-outline')
      return dispatchEditorCall(editors, pending, exec.agent.session.id, { type: 'call', callId: exec.callId, operation: 'read-outline' }, exec.signal)
    },
  }))
  ctx.tools.register(defineTool({
    name: 'lowcode_insert_button',
    description: '在明确指定的容器下请求插入普通按钮。浏览器必须取得用户的显式同意。',
    parameters: { parentId: { type: 'string', required: true } },
    output,
    execute(args: { parentId: string }, exec: any) {
      console.info('lowcode-stage-a tool', exec.agent.session.id, positions.get(exec.agent), exec.callId, 'insert-button')
      return dispatchEditorCall(editors, pending, exec.agent.session.id, { type: 'call', callId: exec.callId, operation: 'insert-button', parentId: args.parentId }, exec.signal)
    },
  }))
}

function validOutline(value: unknown): boolean {
  return Array.isArray(value) && value.every(node => node && typeof node.nodeId === 'string'
    && typeof node.componentName === 'string' && validOutline(node.children))
}
