import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { once } from 'node:events'
import { mkdtemp, rm } from 'node:fs/promises'
import { createRequire } from 'node:module'
import { tmpdir } from 'node:os'
import { resolve } from 'node:path'
import { createPlatformFixture, target, owner } from './platform-fixture.mjs'

/**
 * 真实模型启动路径 smoke：不加载定序夹具，模型读低码 .env.local 的真实 DeepSeek。
 * 默认只读咨询；LOWCODE_REAL_CARD=1 时用真实模型验证单卡确认+澄清链路（隔离编辑器替身，
 * 不代表真实 Designer 落地）。
 */
const cardMode = process.env.LOWCODE_REAL_CARD === '1'
const project = resolve('lowcode-ai-agent')
const source = resolve('deepseek-harness')
const WebSocket = createRequire(resolve(source, 'packages/api/gateway/package.json'))('ws')
const home = await mkdtemp(resolve(tmpdir(), 'plan35-real-'))
const platform = createPlatformFixture()
platform.listen(0, '127.0.0.1')
await once(platform, 'listening')
const port = process.env.LOWCODE_SMOKE_PORT ?? '3191'
const origin = 'http://127.0.0.1:' + port
const child = spawn('bash', [resolve(project, 'start.sh'), '--', '--host', '127.0.0.1', '--port', port, '--no-open'], {
  env: { ...process.env, DSH_HOME: home, LOWCODE_PLATFORM_URL: `http://127.0.0.1:${platform.address().port}` },
})
const sockets = []
let log = ''
for (const output of [child.stdout, child.stderr]) output.on('data', chunk => { log += chunk })
const exited = once(child, 'exit')
async function until(check, timeout = 20000) {
  const deadline = Date.now() + timeout
  while (Date.now() < deadline && child.exitCode === null) {
    const value = await check()
    if (value) return value
    await new Promise(resolve => setTimeout(resolve, 50))
  }
  throw Error(log)
}
try {
  await until(async () => (await fetch(origin + '/api/lowcode/session').catch(() => undefined))?.status === 405)
  const admitted = await fetch(origin + '/api/lowcode/session', {
    method: 'POST', headers: { authorization: owner, 'content-type': 'application/json' }, body: JSON.stringify(target),
  })
  assert.equal(admitted.status, 200, await admitted.clone().text())
  const { sessionId } = await admitted.json()
  const cookie = admitted.headers.get('set-cookie').split(';')[0]
  const endpoint = origin.replace(/^http/, 'ws') + '/api/remote.mux?lowcodeSessionId='
  const rpc = async (method, args) => {
    const response = await fetch(origin + '/api/' + method + '?lowcodeSessionId=' + sessionId, {
      method: 'POST', headers: { cookie, 'content-type': 'application/json' },
      body: JSON.stringify({ type: 'client-request', rpcId: randomUUID(), method, payload: { args } }),
    })
    return (await response.json()).result
  }
  const editorWs = new WebSocket(endpoint + sessionId, { headers: { cookie } })
  sockets.push(editorWs)
  await once(editorWs, 'open')
  const frames = []
  const calls = []
  const settled = new Set()
  editorWs.on('message', bytes => {
    const frame = JSON.parse(bytes)
    frames.push(frame)
    if (frame.value?.type === 'call') calls.push(frame.value)
  })
  editorWs.send(JSON.stringify({ type: 'open', streamId: 'editor', endpoint: 'lowcode/editor',
    payload: { args: { sessionId, editorId: 'real-model-editor', target } } }))
  await until(() => frames.find(frame => frame.value?.type === 'ready'))

  const followWs = new WebSocket(endpoint + sessionId, { headers: { cookie } })
  sockets.push(followWs)
  await once(followWs, 'open')
  let assistant = ''
  const events = []
  let snapped = false
  let turnEnded = false
  followWs.on('message', bytes => {
    const frame = JSON.parse(bytes)
    const value = frame.value
    if (value?.type === 'assistant-stream') assistant += value.frame?.chunk?.text ?? ''
    if (value?.type === 'snapshot') snapped = true
    if (value?.event) events.push(value.event)
    if (value?.event?.type === 'turn/end') turnEnded = true
  })
  followWs.send(JSON.stringify({ type: 'open', streamId: 'follow', endpoint: 'session/follow',
    payload: { args: { request: { address: { kind: 'session', sessionId }, assistantStream: true } } } }))
  await until(() => snapped)

  const replies = []
  const answerFor = question => {
    const options = question.options ?? []
    if (options.length) {
      const preferred = options.find(option => option.value === 'true')
        ?? options.find(option => /真|是|true/i.test(option.label))
        ?? options[0]
      return { id: question.id, selected: [preferred.value] }
    }
    return { id: question.id, selected: [], custom: /名|键|叫/.test(question.text) ? 'flag' : 'true' }
  }
  /** 驱动一轮真实模型：应答读工具、按卡片契约答复，返回本轮的卡片与最终写入。 */
  const driveRound = async text => {
    const before = calls.length
    const cardResults = []
    turnEnded = false
    let submitted
    for (let attempt = 0; attempt < 200; attempt += 1) {
      submitted = await rpc('lowcode/submit', { sessionId, editorId: 'real-model-editor', input: { text } })
      if (submitted.value?.accepted) break
      await new Promise(resolve => setTimeout(resolve, 30))
    }
    if (!submitted.value?.accepted) {
      console.error('REAL CARD BUSY DIAGNOSTICS', JSON.stringify({
        error: submitted,
        cards: cardResults,
        callIds: calls.slice(before).map(call => ({ tool: call.tool, authorizationId: !!call.authorizationId })),
        events: events.slice(-15).map(event => ({ type: event.type, name: event.data?.name,
          content: event.data?.message?.content?.map(part => part.text).filter(Boolean).slice(0, 1) })),
        turnEnded,
      }, null, 2))
    }
    assert.equal(submitted.value?.accepted, true, JSON.stringify(submitted))
    const deadline = Date.now() + 180000
    for (;;) {
      if (Date.now() > deadline) throw Error('真实模型轮次超时')
      if (turnEnded && calls.slice(before).some(call => call.authorizationId)) break
      if (turnEnded && cardResults.length === 0) break
      const call = frames.find(frame => frame.value?.type === 'call' && !settled.has(frame.value.callId))
      if (call) {
        settled.add(call.value.callId)
        if (call.value.tool === 'lowcode_read_outline' || call.value.tool === 'lowcode_read_page_context') {
          assert.equal(call.value.authorizationId, undefined)
          editorWs.send(JSON.stringify({ type: 'item', streamId: 'editor', value: { callId: call.value.callId,
            result: call.value.tool === 'lowcode_read_outline'
              ? { status: 'read', truncated: false, selection: [], root: { nodeId: 'real-root', componentName: 'Page', children: [] } }
              : { status: 'context', dataObjects: [], state: [], dataSets: [], methods: [], vueContext: { computed: [], watch: [], inject: [], provide: [], provideMode: 'object', lifeCycles: [] } } } }))
          continue
        }
        assert.ok(call.value.authorizationId, '写调用缺少授权标识: ' + call.value.tool)
        const args = call.value.args
        const result = call.value.tool === 'lowcode_add_design_value'
          ? { status: 'applied', op: args.op, target: args.target, payloadJson: args.payloadJson }
          : { status: 'applied', ...args }
        editorWs.send(JSON.stringify({ type: 'item', streamId: 'editor', value: { callId: call.value.callId, result } }))
        continue
      }
      const card = frames.find(frame => frame.value?.type === 'card'
        && !cardResults.some(item => item.cardId === frame.value.cardId))
      if (card) {
        const { cardId, kind, questions = [] } = card.value
        cardResults.push({ cardId, kind, questions, scope: card.value.scope, summary: card.value.summary })
        turnEnded = false
        if (kind === 'clarification') {
          const replied = await rpc('lowcode/reply', { sessionId, editorId: 'real-model-editor',
            input: { cardId, answers: questions.map(answerFor) } })
          assert.equal(replied.value?.decision, 'clarification', JSON.stringify(replied))
          assert.equal(replied.value.authorization, undefined)
          replies.push(replied.value)
        } else if (kind === 'confirmation') {
          const replied = await rpc('lowcode/reply', { sessionId, editorId: 'real-model-editor',
            input: { cardId, answers: questions.length ? questions.map(answerFor) : undefined, confirm: true } })
          assert.equal(replied.value?.decision, 'confirmed', JSON.stringify(replied))
          assert.ok(replied.value.authorization?.authorizationId)
          replies.push(replied.value)
        } else {
          const replied = await rpc('lowcode/reply', { sessionId, editorId: 'real-model-editor',
            input: { cardId, confirm: true } })
          replies.push(replied.value)
        }
        continue
      }
      await new Promise(resolve => setTimeout(resolve, 100))
    }
    assert.equal(turnEnded, true, '真实模型轮次未在 180s 内结束')
    return { cardResults, writes: calls.slice(before).filter(call => call.authorizationId) }
  }

  if (!cardMode) {
    const { writes } = await driveRound('只读咨询：请先读取当前画布大纲，然后告诉我根节点有哪些内容。不要修改画布，也不要请求写入确认。')
    assert.equal(writes.length, 0, '只读咨询不应产生写调用')
    assert.ok(assistant.trim().length > 0, '真实模型没有文本答复')
    const toolNames = events.filter(event => event.type === 'tool/call').map(event => event.data?.name)
    assert.ok(toolNames.length > 0, '真实模型没有调用画布工具')
    assert.ok(!toolNames.includes('ask_user_question'), '原生问答工具仍在目录中')
    assert.ok(!toolNames.includes('lowcode_create_state'), '旧 lowcode_create_state 仍在目录中')
    assert.ok(toolNames.every(name => name === 'lowcode_read_outline' || name === 'lowcode_read_page_context'),
      '只读咨询模型调用了写工具: ' + toolNames.join(','))
    console.log('Real-model Host startup smoke passed; tools:', toolNames.join(','))
  } else {
    // 阶段 D 真实模型验收的两种布尔语序由统筹在真实 Designer 上覆盖；本 smoke 只验证一条单卡链路。
    const rounds = []
    for (const text of ['新增一个叫 flag 的布尔值']) {
      const round = await driveRound(text)
      rounds.push(round)
      const create = round.writes.find(call => call.tool === 'lowcode_add_design_value')
      if (!create) {
        const diagnostics = {
          cards: round.cardResults,
          writes: round.writes,
          replyDecisions: replies.map(reply => ({ decision: reply.decision, scope: reply.authorization?.scope })),
          toolEvents: events.filter(event => event.type === 'tool/call' || event.type === 'tool/result').map(event => ({
            type: event.type,
            name: event.data?.name,
            content: event.data?.message?.content?.map(part => part.text).filter(Boolean).slice(0, 1),
            isError: event.data?.message?.isError,
          })),
          assistantTail: assistant.slice(-2000),
        }
        console.error('REAL CARD DIAGNOSTICS', JSON.stringify(diagnostics, null, 2))
      }
      assert.ok(create, '真实模型没有在确认后执行状态新增: ' + JSON.stringify(round.writes))
      assert.deepEqual(
        { op: create.args.op, target: create.args.target, payloadJson: create.args.payloadJson },
        { op: 'create_state', target: 'flag', payloadJson: 'true' },
        '真实模型新增参数与预期不符（初始值应由用户在单卡中选择真）: ' + JSON.stringify(create.args))
      assert.ok(round.cardResults.some(card => card.kind === 'confirmation' || card.kind === 'clarification'),
        '真实模型没有发布任何可答卡')
    }
    const receipts = replies.filter(reply => reply.authorization)
    assert.ok(receipts.length > 0, '没有签发写入授权回执')
    console.log('Real-model single-card smoke passed; rounds:',
      JSON.stringify(rounds.map(round => ({
        cards: round.cardResults.map(card => ({ kind: card.kind, questions: card.questions.map(question => question.id) })),
        writes: round.writes.map(call => call.tool),
      }))))
  }
  assert.ok(!frames.some(frame => frame.value?.type === 'authorization'), '旧 authorization 帧不应出现')
} finally {
  for (const socket of sockets) socket.terminate()
  child.kill()
  await exited
  platform.close()
  await rm(home, { recursive: true, force: true })
}
