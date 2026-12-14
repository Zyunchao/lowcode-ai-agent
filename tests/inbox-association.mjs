import assert from 'node:assert/strict'
import { resolve } from 'node:path'
import { pathToFileURL } from 'node:url'

const root = process.env.LOWCODE_DSH_SOURCE ?? resolve('deepseek-harness')
const load = path => import(pathToFileURL(resolve(root, 'packages', path)).href)
const { Context } = await load('api/gateway/node_modules/@deepseek-ai/cordis/lib/index.js')
const { MockAdapter, textResponse, toolCallResponse } = await load('core/agent-loop/tests/mock-adapter.ts')
const { createUserMessage } = await load('llm/llm/lib/index.js')
const { defineTool } = await load('core/tools/lib/index.js')
const ctx = new Context()
try {
  for (const [path, config] of [
    ['llm/llm'], ['core/session'], ['session/session-projection'], ['core/system-prompt', { personaPrefix: 'Fixture' }],
    ['core/tools'], ['core/tool-registry-native'], ['core/agent'], ['core/agent-loop', { agents: [] }],
  ]) {
    const plugin = await load(path + '/lib/index.js')
    await ctx.plugin(plugin.default ?? plugin, config)
  }

  const adapter = new MockAdapter([
    toolCallResponse('initial-tool', 'probe_mix', {}),
    toolCallResponse('steered-tool', 'probe_mix', {}),
    textResponse('turn settled'),
    textResponse('queue settled'),
  ])
  ctx.llm.registerAdapter(['mock'], adapter)
  const agent = await ctx.agentLoop.create('inbox-fixture', { provider: 'mock', model: 'mock' })
  const message = rpcId => createUserMessage({ content: [{ type: 'text', text: rpcId }], source: { kind: 'user', rpcId } })
  const claims = []
  const tools = []
  agent.ctx.on('agent/pre-step', async ({ turn, step, messages }, next) => {
    const decision = await next()
    if (decision.kind === 'enter') claims.push({ turn, step, requests: messages.map(item => item.source.rpcId).filter(Boolean) })
    return decision
  })
  ctx.tools.register(defineTool({
    name: 'probe_mix',
    description: 'Collect fixture position.',
    parameters: {},
    output: { schema: { type: 'string' }, render: (_args, value) => [{ type: 'text', text: value }] },
    execute(_args, exec) {
      tools.push({ callId: exec.callId, ...claims.at(-1) })
      if (exec.callId === 'initial-tool') {
        agent.followup(message('queued-request'))
        agent.steer(message('steer-a'))
        agent.steer(message('steer-b'))
      }
      return 'ok'
    },
  }))

  agent.followup(message('initial-request'))
  await agent.whenIdle()
  assert.deepEqual(tools, [
    { callId: 'initial-tool', turn: 1, step: 1, requests: ['initial-request'] },
    { callId: 'steered-tool', turn: 1, step: 2, requests: ['steer-a', 'steer-b'] },
  ])
  assert.deepEqual(claims.find(item => item.requests.includes('queued-request')), {
    turn: 2, step: 1, requests: ['queued-request'],
  })
  console.log(JSON.stringify({ tools, claims }))
} finally {
  await ctx.fiber.dispose()
}
