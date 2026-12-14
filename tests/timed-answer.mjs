import assert from 'node:assert/strict'
import { resolve } from 'node:path'
import { pathToFileURL } from 'node:url'

const root = process.env.LOWCODE_DSH_SOURCE ?? resolve('deepseek-harness')
const load = path => import(pathToFileURL(resolve(root, 'packages', path)).href)
const { Context } = await load('api/gateway/node_modules/@deepseek-ai/cordis/lib/index.js')
const { Peer } = await load('client/connection/lib/index.js')
const { createUserMessage } = await load('llm/llm/lib/index.js')
const { MockAdapter, textResponse, toolCallResponse } = await load('core/agent-loop/tests/mock-adapter.ts')
const ctx = new Context()
try {
  for (const [path, config] of [
    ['typert/registry'], ['api/remote-access'], ['api/gateway'], ['llm/llm'], ['core/session'],
    ['session/session-projection'], ['core/system-prompt', { personaPrefix: 'Fixture' }], ['core/tools'],
    ['core/tool-registry-native'], ['core/agent'], ['core/agent-loop', { agents: [] }],
    ['interaction/user-questions'], ['interaction/tool-ask-user', { mode: 'timed', timeout: 1 }],
  ]) {
    const plugin = await load(path + '/lib/index.js')
    await ctx.plugin(plugin.default ?? plugin, config)
  }

  const id = 'plan35-question-fixture'
  const callId = 'timed-question'
  const questions = [{ id: 'direction', question: '请选择方向' }]
  const adapter = new MockAdapter([
    toolCallResponse(callId, 'ask_user_question', { questions }),
    textResponse('已等待问题回答'),
    textResponse('已收到回答'),
  ])
  ctx.llm.registerAdapter(['mock'], adapter)
  const agent = await ctx.agentLoop.create(id, { provider: 'mock', model: 'mock' })
  const peer = new Peer(ctx, { principal: { kind: 'lowcode-probe' }, interactions: 'none' })
  ctx.remoteAccess.registerPolicy('lowcode-probe', {
    bindings: () => [{
      resource: { kind: 'session', id },
      role: { name: 'probe', resource: 'session', actions: ['userQuestions/answer'] },
    }],
  })

  const request = {
    peer, namespace: 'userQuestions', method: 'answer',
    args: { agentId: id, callId, answer: { answers: [{ id: 'direction', selected: [], custom: '继续' }] } },
  }
  assert.equal(await ctx.typertGateway.invoke(request), false)
  agent.followup(createUserMessage({ content: [{ type: 'text', text: '询问方向' }], source: { kind: 'user' } }))
  await agent.whenIdle()
  assert.equal(adapter.requests.length, 2)
  assert.match(JSON.stringify(agent.session.snapshotEvents()), /"pending\\?":true/)
  assert.equal(await ctx.typertGateway.invoke(request), true)
  await agent.whenIdle()
  assert.equal(adapter.requests.length, 3)
  const reply = agent.session.snapshotEvents().find(event =>
    event.type === 'user/message' && event.data.source.kind === 'user-question-reply')
  assert.deepEqual(reply?.data.source, { kind: 'user-question-reply', callId, outcome: 'answered' })
  assert.match(JSON.stringify(adapter.requests[2].messages), /继续/)
  console.log('non-owner answered a continued timed question and the next model request received the reply')
} finally {
  await ctx.fiber.dispose()
}
