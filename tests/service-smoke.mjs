import { builtinActionsResult, materialsResult } from './capabilities-fixture.mjs'
import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { once } from 'node:events'
import { mkdtemp, rm } from 'node:fs/promises'
import { createRequire } from 'node:module'
import { tmpdir } from 'node:os'
import { resolve } from 'node:path'
import { designAdds } from './design-add-fixture.mjs'
import { expectedContext, extraMarker, untrustedContext } from './page-context-fixture.mjs'
import { pageObjectResult, pageObjectTarget } from './page-object-model-fixture.mjs'
import { createPlatformFixture, target, other, owner } from './platform-fixture.mjs'

const project = resolve('lowcode-ai-agent')
const source = resolve('deepseek-harness')
const WebSocket = createRequire(resolve(source, 'packages/api/gateway/package.json'))('ws')
const home = await mkdtemp(resolve(tmpdir(), 'plan35-service-'))
const platform = createPlatformFixture()
platform.listen(0, '127.0.0.1')
await once(platform, 'listening')
const port = process.env.LOWCODE_SMOKE_PORT ?? '3109'
const origin = 'http://127.0.0.1:' + port
const child = spawn('bash', [resolve(project, 'start.sh'), '--patch', resolve(project, 'tests/service-fixture.patch.yml'),
  '--', '--port', port, '--no-open'], {
  env: { ...process.env, DSH_HOME: home, LOWCODE_PLATFORM_URL: `http://127.0.0.1:${platform.address().port}` },
})
const sockets = []
let log = ''
for (const output of [child.stdout, child.stderr]) output.on('data', chunk => { log += chunk })
const exited = once(child, 'exit')
async function until(check, timeout = 15000) {
  const deadline = Date.now() + timeout
  while (Date.now() < deadline && child.exitCode === null) {
    const value = await check()
    if (value) return value
    await new Promise(resolve => setTimeout(resolve, 30))
  }
  throw Error(log)
}
const sleep = ms => new Promise(resolve => setTimeout(resolve, ms))

/** 服务夹具的通用编辑器替身：按工具契约结算真实调用，并答复确认卡。 */
function createEditorDriver({ origin, sessionId, cookie, WebSocket, endpoint }) {
  let ws
  const frames = []
  const handledCards = new Set()
  const handledCalls = new Set()
  const nodes = new Map()
  let nodeSequence = 0
  let assistant = ''
  let followWs
  const binding = { sessionId, editorId: 'fixture-editor' }
  const rpc = async (method, args) => {
    const response = await fetch(origin + '/api/' + method + '?lowcodeSessionId=' + sessionId, {
      method: 'POST', headers: { cookie, 'content-type': 'application/json' },
      body: JSON.stringify({ type: 'client-request', rpcId: randomUUID(), method, payload: { args } }),
    })
    return (await response.json()).result
  }
  const connect = async (editorId = binding.editorId) => {
    ws = new WebSocket(endpoint + sessionId, { headers: { cookie } })
    await once(ws, 'open')
    const editorFrames = []
    ws.on('message', bytes => {
      const frame = JSON.parse(bytes)
      frames.push(frame)
      editorFrames.push(frame)
    })
    ws.send(JSON.stringify({ type: 'open', streamId: 'editor', endpoint: 'lowcode/editor',
      payload: { args: { sessionId, editorId, target } } }))
    await until(() => editorFrames.find(frame => frame.value?.type === 'ready'))
    return ws
  }
  const openFollow = async () => {
    followWs = new WebSocket(endpoint + sessionId, { headers: { cookie } })
    await once(followWs, 'open')
    followWs.on('message', bytes => {
      const frame = JSON.parse(bytes)
      if (frame.value?.type === 'assistant-stream') assistant += frame.value.frame?.chunk?.text ?? ''
    })
    followWs.send(JSON.stringify({ type: 'open', streamId: 'follow', endpoint: 'session/follow',
      payload: { args: { request: { address: { kind: 'session', sessionId }, assistantStream: true } } } }))
    await until(() => assistant.length >= 0)
  }
  const submit = text => rpc('lowcode/submit', { ...binding, input: { text } })
  const submitWhenIdle = text => until(async () => {
    const result = await submit(text)
    return result.error?.code === 'lowcode/editor-busy' ? undefined : result
  })
  const stop = () => rpc('lowcode/stop', binding)
  const reply = async (cardId, input) => {
    handledCards.add(cardId)
    return rpc('lowcode/reply', { ...binding, input: { cardId, ...input } })
  }
  const waitCard = (kind, fromIndex = 0) => until(() => frames.slice(fromIndex).find(
    frame => frame.value?.type === 'card' && frame.value.kind === kind && !handledCards.has(frame.value.cardId)))
  const waitCall = (callId, fromIndex = 0) => until(() => frames.slice(fromIndex).find(
    frame => frame.value?.type === 'call' && frame.value.callId === callId && !handledCalls.has(frame.value.callId)))
  const settle = (callId, result) => {
    handledCalls.add(callId)
    ws.send(JSON.stringify({ type: 'item', streamId: 'editor', value: { callId, result } }))
  }
  const settleGeneric = frame => {
    const { tool, args, callId } = frame.value
    switch (tool) {
      case 'lowcode_read_builtin_actions':
        return { ...builtinActionsResult, modules: builtinActionsResult.modules.map(module => ({
          ...module, actions: module.actions.map(action => ({ ...action, source: 'must-not-leak' }))
        })) }
      case 'lowcode_read_materials':
        if (args.componentName === 'MissingMaterial') return { status: 'blocked', reason: 'missing' }
        return { ...materialsResult, snippet: 'must-not-leak',
          detail: { ...materialsResult.detail, source: 'must-not-leak' } }
      case 'lowcode_bind_event_sequence':
        return { status: 'applied', ...args, flowId: 'sequence-flow' }
      case 'lowcode_read_outline':
        return { status: 'read', truncated: false, selection: [], root: { nodeId: 'fixture-root', componentName: 'Page', children: [] } }
      case 'lowcode_read_page_context':
        return frame.value.callId === 'page-context-failed'
          ? { status: 'failed', reason: extraMarker }
          : untrustedContext
      case 'lowcode_add_node': {
        const nodeId = 'node-' + (++nodeSequence)
        nodes.set(nodeId, args.componentName)
        return { status: 'applied', nodeId, parentId: args.parentId, componentName: args.componentName }
      }
      case 'lowcode_set_node_prop':
        return { status: 'applied', nodeId: args.nodeId, prop: args.prop, value: args.value }
      case 'lowcode_bind_message':
      case 'lowcode_bind_state_set':
        return { ...args, status: 'applied', flowId: 'fixture-' + callId }
      case 'lowcode_add_design_value':
        return { status: 'applied', op: args.op, target: args.target, payloadJson: args.payloadJson }
      case 'lowcode_set_design_field':
        return { status: 'applied', kind: args.kind, stateKey: args.stateKey, path: args.path, valueJson: args.valueJson }
      case 'lowcode_set_state':
        return { status: 'applied', stateKey: args.stateKey, valueJson: args.valueJson }
      case 'lowcode_mount_page_object':
        return pageObjectResult
      default:
        throw Error('Unexpected editor call ' + tool)
    }
  }
  const settleInitialRead = async (callId = 'read') => {
    await waitCall(callId)
    settle(callId, { status: 'read', truncated: false, selection: [],
      root: { nodeId: 'fixture-root', componentName: 'Page', children: [] } })
  }
  return {
    ws: () => ws, frames, binding, submit, submitWhenIdle, stop, reply, waitCard, waitCall, settle, settleGeneric,
    settleInitialRead, connect, openFollow, assistant: () => assistant, rpc,
    /** 自动结算调用并确认卡片，直到日志出现全部完成标记。 */
    async drive({ text, logs, timeout = 20000, answer }) {
      const result = await submit(text)
      assert.equal(result.value?.accepted, true, JSON.stringify(result))
      const done = () => logs.every(marker => log.includes(marker))
      const deadline = Date.now() + timeout
      while (!done()) {
        if (Date.now() > deadline) throw Error(log)
        const card = frames.find(frame => frame.value?.type === 'card' && !handledCards.has(frame.value.cardId))
        if (card) {
          const answers = answer?.(card.value)
          const receipt = await reply(card.value.cardId, { confirm: true, ...(answers && { answers }) })
          assert.equal(receipt.ok, true, JSON.stringify(receipt.error))
          continue
        }
        const call = frames.find(frame => frame.value?.type === 'call' && !handledCalls.has(frame.value.callId))
        if (call) {
          settle(call.value.callId, settleGeneric(call))
          continue
        }
        await sleep(30)
      }
    },
  }
}

try {
  await until(async () => (await fetch(origin + '/api/lowcode/session').catch(() => undefined))?.status === 405)
  const admit = (authorization, body) => fetch(origin + '/api/lowcode/session', {
    method: 'POST', headers: { authorization, 'content-type': 'application/json' }, body: JSON.stringify(body),
  })
  if (process.env.LOWCODE_SMOKE_BROWSER === '1') {
    const { browserClientSmoke } = await import('./browser-client-smoke.mjs')
    await browserClientSmoke(origin, target, 'fixture-user')
    assert.ok(log.includes('browser fixture: dsh recorded turn/end error AUTH 401'))
    console.log('Browser Client card fixture passed')
  } else {
    // 准入与会话归属回归。
    assert.equal((await admit('Bearer invalid', target)).status, 401)
    const first = await admit(owner, target)
    assert.equal(first.status, 200, await first.clone().text())
    const cookie = first.headers.get('set-cookie').split(';')[0]
    const { sessionId } = await first.json()
    const second = await admit('Bearer fixture-other', other)
    assert.equal(second.status, 200)
    const foreignCookie = second.headers.get('set-cookie').split(';')[0]
    const foreign = (await second.json()).sessionId
    assert.equal((await admit('Bearer fixture-other', { ...other, sessionId })).status, 403)
    assert.equal((await admit('Bearer fixture-other', target)).status, 200)
    assert.equal((await admit('Bearer fixture-other', { ...target, sessionId })).status, 403)
    assert.equal((await admit(owner, { ...target, sessionId: foreign })).status, 403)
    assert.equal((await admit(owner, { ...target, sessionId })).status, 200)
    assert.equal((await admit(owner, { ...target, profile: 'MOBILE' })).status, 400)

    const endpoint = origin.replace(/^http/, 'ws') + '/api/remote.mux?lowcodeSessionId='
    const invalid = new WebSocket(endpoint + sessionId, { headers: { cookie: foreignCookie } })
    sockets.push(invalid)
    await assert.rejects(once(invalid, 'open'), /401/)
    const secondTab = new WebSocket(endpoint + foreign, { headers: { cookie: foreignCookie } })
    sockets.push(secondTab)
    await once(secondTab, 'open')
    const secondFrame = once(secondTab, 'message')
    secondTab.send(JSON.stringify({ type: 'open', streamId: 'second-tab', endpoint: 'lowcode/editor',
      payload: { args: { sessionId: foreign, editorId: 'second-tab', target: other } } }))
    assert.equal(JSON.parse((await secondFrame)[0]).value.type, 'ready')

    const driver = createEditorDriver({ origin, sessionId, cookie, WebSocket, endpoint })
    await driver.connect()
    sockets.push(driver.ws())
    assert.equal((await driver.rpc('lowcode/submit', { sessionId, editorId: 'wrong-editor', input: { text: 'fixture' } })).error.code,
      'lowcode/editor-denied')
    // 旧授权链已下线：携带 scope/resumeUnknown 的提交明确拒绝且不启动模型。
    for (const legacy of [
      { text: '旧格式', scope: { addParentIds: ['fixture-root'], editNodeIds: [], editAddedNodes: true } },
      { text: '旧格式', resumeUnknown: true },
    ]) {
      assert.equal((await driver.rpc('lowcode/submit', { ...driver.binding, input: legacy })).error.code, 'lowcode/legacy-input')
    }
    // 原生问答不再属于画布工作流权限，不能承载画布确认。
    assert.equal((await driver.rpc('userQuestions/answer', { agentId: sessionId, callId: 'x', answer: { answers: [] } })).error.code,
      'remote-access/denied')
    const scenario = process.env.LOWCODE_COMBINED_FIXTURE ?? process.env.LOWCODE_SMOKE_SCENARIO ?? 'read-only'

    if (scenario === 'read-only' || scenario === 'consult') {
      const accepted = await driver.submit('当前画布有哪些内容？')
      assert.equal(accepted.value?.accepted, true)
      assert.equal(accepted.value.authorization, undefined)
      await driver.waitCall('read')
      driver.settle('read', driver.settleGeneric({ value: { callId: 'read', tool: 'lowcode_read_outline', args: {} } }))
      await until(() => log.includes('read-only fixture: unconfirmed write blocked'))
      const calls = driver.frames.filter(frame => frame.value?.type === 'call').map(frame => frame.value.callId)
      assert.deepEqual(calls, ['read'])
      assert.ok(!driver.frames.some(frame => frame.value?.type === 'card'))
      assert.ok(!driver.frames.some(frame => frame.value?.type === 'authorization'))
      console.log('Stage D read-only service fixture passed')
    } else if (scenario === 'write') {
      const accepted = await driver.submit('在根容器下新增一个按钮')
      assert.equal(accepted.value?.accepted, true)
      assert.equal(accepted.value.authorization, undefined)
      await driver.settleInitialRead()
      const cardFrame = await driver.waitCard('confirmation')
      assert.equal(cardFrame.value.type, 'card')
      assert.ok(cardFrame.value.summary)
      assert.deepEqual(cardFrame.value.scope.addParentIds, ['fixture-root'])
      assert.equal(cardFrame.value.scope.editAddedNodes, true)
      await until(() => log.includes('write fixture: write blocked while card pending'))
      // 未确认前的写命令不下发。
      assert.ok(!driver.frames.some(frame => frame.value?.type === 'call' && frame.value.callId === 'write-while-pending'))
      // 他人或其他编辑器不能答复这张卡。
      assert.equal((await driver.rpc('lowcode/reply', { sessionId, editorId: 'other-editor',
        input: { cardId: cardFrame.value.cardId, confirm: true } })).error.code, 'lowcode/editor-denied')
      assert.equal((await driver.reply(cardFrame.value.cardId, { confirm: false })).error.code, 'gateway/bad-request')
      assert.equal((await driver.reply(cardFrame.value.cardId, { answers: [{ id: 'x', selected: [] }], confirm: true })).error.code,
        'gateway/bad-request')
      const confirmed = await driver.reply(cardFrame.value.cardId, { confirm: true })
      assert.ok(confirmed.value, JSON.stringify(confirmed))
      assert.equal(confirmed.value.decision, 'confirmed')
      assert.ok(confirmed.value.authorization.authorizationId)
      assert.deepEqual(confirmed.value.authorization.scope, cardFrame.value.scope)
      const add = await driver.waitCall('confirmed-add')
      assert.equal(add.value.authorizationId, confirmed.value.authorization.authorizationId)
      driver.settle('confirmed-add', { status: 'applied', nodeId: 'node-confirmed', parentId: 'fixture-root', componentName: 'TButton' })
      const set = await driver.waitCall('confirmed-set')
      assert.equal(set.value.authorizationId, confirmed.value.authorization.authorizationId)
      driver.settle('confirmed-set', { status: 'applied', nodeId: 'node-confirmed', prop: 'children', value: '查询' })
      await until(() => log.includes('write fixture: confirmed scope executed once and stayed in range'))
      assert.ok(!driver.frames.some(frame => frame.value?.type === 'call' && frame.value.callId === 'confirmed-foreign'))
      await until(() => driver.frames.filter(frame => frame.value?.type === 'card-closed'
        && frame.value.cardId === cardFrame.value.cardId).length === 1)
      assert.equal((await driver.reply(cardFrame.value.cardId, { confirm: true })).error.code, 'lowcode/card-invalid')
      console.log('Stage D write-card service fixture passed')
    } else if (scenario === 'single-card') {
      await driver.submit('新增一个布尔状态')
      await driver.settleInitialRead()
      const card = await driver.waitCard('confirmation')
      assert.equal(card.value.questions.length, 2)
      assert.deepEqual(card.value.questions[0].options.map(option => option.value), ['strValue', 'text'])
      assert.deepEqual(card.value.questions[1].options.map(option => option.value), ['true', 'false'])
      assert.equal(card.value.questions[0].allowCustom, true)
      assert.deepEqual(card.value.scope.designValueAdd.target, { $answer: 'name' })
      assert.deepEqual(card.value.scope.designValueAdd.payloadJson, { $answer: 'initialValue' })
      // 答复不完整时拒绝答复且卡片保持可答。
      assert.equal((await driver.reply(card.value.cardId, { confirm: true,
        answers: [{ id: 'name', selected: [], custom: 'name' }] })).error.code, 'gateway/bad-request')
      // options+allowCustom 同时给 selected 与 custom 必须明确拒绝。
      const mixed = await driver.reply(card.value.cardId, { confirm: true,
        answers: [
          { id: 'name', selected: ['strValue'], custom: 'name' },
          { id: 'initialValue', selected: ['true'] },
        ] })
      assert.equal(mixed.error.code, 'gateway/bad-request')
      assert.match(mixed.error.message, /只能选择选项或输入自定义值/)
      // 既没有选项也没有自定义值时拒绝。
      assert.equal((await driver.reply(card.value.cardId, { confirm: true,
        answers: [
          { id: 'name', selected: [] },
          { id: 'initialValue', selected: ['true'] },
        ] })).error.code, 'gateway/bad-request')
      // options+allowCustom 用自定义原文作答，占位替换为 custom（不同于任何 option）。
      const confirmed = await driver.reply(card.value.cardId, { confirm: true,
        answers: [
          { id: 'name', selected: [], custom: 'name' },
          { id: 'initialValue', selected: ['true'] },
        ] })
      assert.equal(confirmed.value.decision, 'confirmed')
      assert.deepEqual(confirmed.value.authorization.scope.designValueAdd,
        { op: 'create_state', target: 'name', payloadJson: 'true' })
      const call = await driver.waitCall('single-card-apply')
      assert.equal(call.value.authorizationId, confirmed.value.authorization.authorizationId)
      // 选项机器值/模型拼装的 payloadJson 不带 userProvided 标记。
      assert.equal(call.value.userProvided, undefined)
      assert.deepEqual(call.value.args, { op: 'create_state', target: 'name', payloadJson: 'true' })
      driver.settle('single-card-apply', { status: 'applied', op: 'create_state', target: 'name', payloadJson: 'true' })
      await until(() => log.includes('single-card fixture: answer placeholders resolved and write executed'))
      console.log('Stage D single-card confirmation fixture passed')
    } else if (scenario === 'clarify') {
      const accepted = await driver.submit('新增一个叫 flag 的布尔值')
      assert.equal(accepted.value?.accepted, true)
      await driver.settleInitialRead()
      const card = await driver.waitCard('clarification')
      assert.equal(card.value.questions[0].id, 'initialValue')
      assert.equal('scope' in card.value, false)
      const replied = await driver.reply(card.value.cardId, {
        answers: [{ id: 'initialValue', selected: ['true'] }],
      })
      assert.equal(replied.value.decision, 'clarification')
      assert.equal(replied.value.authorization, undefined)
      await until(() => log.includes('clarification fixture: answer bound and continuation stayed read-only'))
      assert.ok(!driver.frames.some(frame => frame.value?.type === 'call' && frame.value.callId === 'clarify-write'))
      await until(() => driver.frames.filter(frame => frame.value?.type === 'card-closed'
        && frame.value.cardId === card.value.cardId).length === 1)
      assert.equal((await driver.reply(card.value.cardId, {
        answers: [{ id: 'initialValue', selected: ['true'] }],
      })).error.code, 'lowcode/card-invalid')
      console.log('Stage D clarification fixture passed')
    } else if (scenario === 'stop') {
      await driver.openFollow()
      await driver.submit('新增一个按钮')
      await driver.settleInitialRead()
      const card = await driver.waitCard('confirmation')
      await until(() => driver.assistant().includes('等待用户确认'))
      const stopped = await driver.stop()
      assert.equal(stopped.value?.stopped, true)
      await until(() => driver.frames.filter(frame => frame.value?.type === 'card-closed'
        && frame.value.cardId === card.value.cardId).length === 1)
      assert.equal((await driver.reply(card.value.cardId, { confirm: true })).error.code, 'lowcode/card-invalid')
      const next = await driver.submit('新请求')
      assert.equal(next.value?.accepted, true)
      assert.equal(next.value.authorization, undefined)
      await driver.waitCall('stop-read')
      driver.settle('stop-read', { status: 'read', truncated: false, selection: [],
        root: { nodeId: 'fixture-root', componentName: 'Page', children: [] } })
      await until(() => log.includes('stop fixture: old pending card closed and new input stayed read-only'))
      assert.ok(!driver.frames.some(frame => frame.value?.type === 'call' && frame.value.callId === 'stop-write'))
      console.log('Stage D stop-while-waiting service fixture passed')
    } else if (scenario === 'consult-read-only') {
      await driver.openFollow()
      await driver.submit('新增一个按钮')
      await driver.settleInitialRead()
      const card = await driver.waitCard('confirmation')
      const receipt = await driver.reply(card.value.cardId, { confirm: true })
      const add = await driver.waitCall('consult-add')
      assert.equal(add.value.authorizationId, receipt.value.authorization.authorizationId)
      driver.settle('consult-add', { status: 'applied', nodeId: 'node-consult',
        parentId: 'fixture-root', componentName: 'TButton' })
      await until(() => driver.assistant().includes('已新增按钮，等待后续指令'))
      await driver.stop()
      const framesAfterStop = driver.frames.length
      // 普通 submit（无 continuation）整轮只读：即使模型故意写旧范围内节点也 blocked。
      const consult = await driver.submit('只告诉我当前有哪些按钮，不要修改画布')
      assert.equal(consult.value?.accepted, true)
      assert.equal(consult.value.authorization, undefined)
      const read = await driver.waitCall('consult-read')
      assert.equal(read.value.authorizationId, undefined)
      driver.settle('consult-read', { status: 'read', truncated: false, selection: [],
        root: { nodeId: 'fixture-root', componentName: 'Page',
          children: [{ nodeId: 'node-consult', componentName: 'TButton', children: [] }] } })
      await until(() => log.includes('consult-read-only fixture: in-range write still blocked without continuation'))
      assert.ok(!driver.frames.some(frame => frame.value?.type === 'call' && frame.value.callId === 'consult-write'))
      assert.ok(!driver.frames.some(frame => frame.value?.type === 'call' && frame.value.authorization))
      assert.ok(!driver.frames.some(frame => frame.value?.type === 'authorization'))
      assert.equal(driver.frames.filter(frame => frame.value?.type === 'card').length, 1)
      // 草稿不变：咨询轮读调用不产生结算帧，写被 blocked 后也没有任何新结算。
      assert.ok(!driver.frames.slice(framesAfterStop).some(frame => frame.value?.type === 'settlement'))
      console.log('Stage D consult-read-only service fixture passed')
    } else if (scenario === 'adjust') {
      await driver.openFollow()
      await driver.submit('新增一个按钮')
      await driver.settleInitialRead()
      const card = await driver.waitCard('confirmation')
      const receipt = await driver.reply(card.value.cardId, { confirm: true })
      const token = receipt.value.authorization.authorizationId
      const add = await driver.waitCall('adjust-add')
      assert.equal(add.value.authorizationId, token)
      driver.settle('adjust-add', { status: 'applied', nodeId: 'node-continuation-scope',
        parentId: 'fixture-root', componentName: 'TButton' })
      await until(() => driver.assistant().includes('已追加，等待调整'))
      await driver.stop()
      const rejected = await driver.rpc('lowcode/submit', { ...driver.binding,
        input: { text: '把新按钮改为调整后', continuation: { authorizationId: token } } })
      assert.equal(rejected.error.code, 'lowcode/legacy-input')
      const continued = await driver.submit('把新按钮改为调整后')
      assert.equal(continued.value?.accepted, true)
      assert.equal(continued.value.authorization, undefined)
      const read = await driver.waitCall('adjust-read')
      driver.settle('adjust-read', { status: 'read', truncated: false, selection: [],
        root: { nodeId: 'fixture-root', componentName: 'Page',
          children: [{ nodeId: 'node-continuation-scope', componentName: 'TButton', children: [] }] } })
      await until(() => log.includes('adjust fixture: write before confirmation blocked'))
      assert.ok(!driver.frames.some(frame => frame.value?.type === 'call'
        && frame.value.callId === 'adjust-direct-write'))
      // 普通提交只读。新操作由确认卡答复签发授权。
      const confirmCard = await driver.waitCard('confirmation')
      assert.deepEqual(confirmCard.value.scope.buttonLabelEdit, { nodeId: 'node-continuation-scope', value: '调整后' })
      const confirmReceipt = await driver.reply(confirmCard.value.cardId, { confirm: true })
      assert.equal(confirmReceipt.value.decision, 'confirmed')
      const set = await driver.waitCall('adjust-set')
      assert.equal(set.value.authorizationId, confirmReceipt.value.authorization.authorizationId)
      assert.equal(set.value.authorization, undefined)
      driver.settle('adjust-set', { status: 'applied', nodeId: 'node-continuation-scope',
        prop: 'children', value: '调整后' })
      await until(() => log.includes('adjust fixture: confirmed write passed'))
      assert.equal(driver.frames.filter(frame => frame.value?.type === 'card').length, 2)
      assert.ok(!driver.frames.some(frame => frame.value?.type === 'authorization'))
      console.log('Stage D adjust service fixture passed')
    } else if (scenario === 'resume-enqueue-fail') {
      await driver.submit('新增一个按钮')
      await driver.settleInitialRead()
      const card = await driver.waitCard('confirmation')
      const receipt = await driver.reply(card.value.cardId, { confirm: true })
      const add = await driver.waitCall('resume-add')
      assert.equal(add.value.authorizationId, receipt.value.authorization.authorizationId)
      driver.settle('resume-add', { status: 'applied', nodeId: 'node-resume', parentId: 'fixture-root', componentName: 'TButton' })
      await driver.waitCall('resume-inflight')
      const firstWs = driver.ws()
      const closed = once(firstWs, 'close')
      firstWs.terminate()
      await closed
      const framesBefore = driver.frames.length
      const ws = await driver.connect()
      sockets.push(ws)
      await until(() => driver.frames.slice(framesBefore).find(frame => frame.value?.type === 'settlement'
        && frame.value.callId === 'resume-inflight' && frame.value.result.status === 'unknown'))
      await until(() => driver.frames.slice(framesBefore).find(frame => frame.value?.type === 'card'
        && frame.value.kind === 'resume'))
      const resumeCard = driver.frames.slice(framesBefore).find(frame => frame.value?.type === 'card'
        && frame.value.kind === 'resume').value
      assert.ok(resumeCard.cardId)
      // 第一次答复 resume：夹具注入 prompt 入队失败 → 回执报错，卡恢复且同一 cardId 可重答。
      const failed = await driver.reply(resumeCard.cardId, { confirm: true })
      assert.ok(failed.error, JSON.stringify(failed))
      await until(() => log.includes('resume-enqueue-fail fixture: injected one-shot prompt enqueue failure'))
      await until(() => driver.frames.filter(frame => frame.value?.type === 'card'
        && frame.value.cardId === resumeCard.cardId).length >= 2)
      assert.ok(!driver.frames.slice(framesBefore).some(frame => frame.value?.type === 'authorization'))
      // unknown 未解除：普通提交只读，模型写被 blocked 且不下发。
      const plain = await driver.submit('请只告诉我当前状态，不要修改画布')
      assert.equal(plain.value?.accepted, true)
      assert.equal(plain.value.authorization, undefined)
      await until(() => log.includes('resume-enqueue-fail fixture: unknown still blocks write'))
      assert.ok(!driver.frames.some(frame => frame.value?.type === 'call' && frame.value.callId === 'resume-plain-write'))
      // 同一 resume 卡重试成功后才解除 unknown 并按新授权续步。
      const retried = await driver.reply(resumeCard.cardId, { confirm: true })
      assert.equal(retried.value?.decision, 'resume', JSON.stringify(retried))
      assert.ok(retried.value.authorization.authorizationId)
      const read = await driver.waitCall('resume-read', framesBefore)
      assert.equal(read.value.authorizationId, undefined)
      driver.settle('resume-read', { status: 'read', truncated: false, selection: [],
        root: { nodeId: 'fixture-root', componentName: 'Page', children: [{ nodeId: 'node-resume', componentName: 'TButton', children: [] }] } })
      const set = await driver.waitCall('resume-set', framesBefore)
      assert.equal(set.value.authorizationId, retried.value.authorization.authorizationId)
      driver.settle('resume-set', { status: 'applied', nodeId: 'node-resume', prop: 'children', value: '调整后' })
      await until(() => log.includes('resume-enqueue-fail fixture: retry resumed with new authorization'))
      await until(() => driver.frames.filter(frame => frame.value?.type === 'card-closed'
        && frame.value.cardId === resumeCard.cardId).length >= 2)
      assert.ok(!driver.frames.slice(framesBefore).some(frame => frame.value?.type === 'call'
        && frame.value.callId === 'resume-inflight'))
      console.log('Stage E resume-enqueue-fail service fixture passed')
    } else if (scenario === 'card-summary-mismatch') {
      await driver.submit('新增按钮并改文案')
      await driver.settleInitialRead()
      const card = await driver.waitCard('confirmation')
      // 卡片 summary 与 scope 实际目标不一致；画布 UI 必须展示结构化 scope。
      assert.match(card.value.summary, /查询区新增.*按钮.*文案/)
      assert.deepEqual(card.value.scope.addParentIds, ['fixture-root'])
      assert.equal(card.value.scope.editAddedNodes, false)
      assert.equal(card.value.scope.buttonLabelEdit, undefined)
      const receipt = await driver.reply(card.value.cardId, { confirm: true })
      assert.equal(receipt.value.decision, 'confirmed')
      const add = await driver.waitCall('mismatch-add')
      assert.equal(add.value.authorizationId, receipt.value.authorization.authorizationId)
      driver.settle('mismatch-add', { status: 'applied', nodeId: 'node-mismatch', parentId: 'fixture-root', componentName: 'TButton' })
      await until(() => log.includes('card-summary-mismatch fixture: confirmed scope executed'))
      assert.ok(!driver.frames.some(frame => frame.value?.type === 'call' && frame.value.tool === 'lowcode_set_node_prop'))
      console.log('Stage E card-summary-mismatch service fixture passed')
    } else if (scenario === 'payload-text') {
      const accepted = await driver.submit('新增一个字符串状态 userName')
      assert.equal(accepted.value?.accepted, true)
      assert.equal(accepted.value.authorization, undefined)
      const replyText = (cardId, text, name) => driver.reply(cardId, { confirm: true,
        answers: [...(name ? [{ id: 'name', selected: [], custom: name }] : []),
          { id: 'value', selected: [], custom: text }] })
      // A：payloadType:'string'，中文自由文本按 JSON 字符串编码。
      const cardA = await driver.waitCard('confirmation')
      assert.equal(cardA.value.questions[1].payloadType, 'string')
      assert.equal(cardA.value.questions[1].allowCustom, true)
      assert.deepEqual(cardA.value.scope.designValueAdd,
        { op: 'create_state', target: { $answer: 'name' }, payloadJson: { $answer: 'value' } })
      const wrongKey = await replyText(cardA.value.cardId, '张三', '张三')
      assert.match(wrongKey.error.message, /状态键名必须以英文字母开头/)
      const receiptA = await replyText(cardA.value.cardId, '张三', 'userName')
      assert.equal(receiptA.value.decision, 'confirmed')
      assert.deepEqual(receiptA.value.authorization.scope.designValueAdd,
        { op: 'create_state', target: 'userName', payloadJson: '"张三"' })
      const addA = await driver.waitCall('payload-add-a')
      assert.equal(addA.value.authorizationId, receiptA.value.authorization.authorizationId)
      // 用户自定义答复填充 payloadJson：调用带 userProvided 来源标记，供画布做中文值窄豁免。
      assert.equal(addA.value.userProvided, true)
      driver.settle('payload-add-a', { status: 'applied', ...addA.value.args })
      // B：缺类型的提案被拒，补上 string 后数字形态的文本仍保存为字符串。
      const cardB = await driver.waitCard('confirmation')
      assert.equal(cardB.value.questions[0].payloadType, 'string')
      const receiptB = await replyText(cardB.value.cardId, '123')
      assert.deepEqual(receiptB.value.authorization.scope.designValueAdd,
        { op: 'create_state', target: 'textCode', payloadJson: '"123"' })
      const addB = await driver.waitCall('payload-add-b')
      assert.equal(addB.value.authorizationId, receiptB.value.authorization.authorizationId)
      assert.equal(addB.value.userProvided, true)
      driver.settle('payload-add-b', { status: 'applied', ...addB.value.args })
      // C：同一输入在声明为 JSON 时保存为数字。
      const cardC = await driver.waitCard('confirmation')
      assert.equal(cardC.value.questions[0].payloadType, 'json')
      const receiptC = await replyText(cardC.value.cardId, '123')
      assert.deepEqual(receiptC.value.authorization.scope.designValueAdd,
        { op: 'create_state', target: 'numberValue', payloadJson: '123' })
      const addC = await driver.waitCall('payload-add-c')
      assert.equal(addC.value.authorizationId, receiptC.value.authorization.authorizationId)
      assert.equal(addC.value.userProvided, true)
      driver.settle('payload-add-c', { status: 'applied', ...addC.value.args })
      // D：payloadType:'json' 非法文本 → gateway/bad-request，卡片保持可答，不签授权。
      const cardD = await driver.waitCard('confirmation')
      assert.equal(cardD.value.questions[0].payloadType, 'json')
      const cardsBefore = driver.frames.filter(frame => frame.value?.type === 'card').length
      const invalid = await driver.reply(cardD.value.cardId, { confirm: true,
        answers: [{ id: 'value', selected: [], custom: '不是 JSON' }] })
      assert.equal(invalid.error.code, 'gateway/bad-request')
      assert.match(invalid.error.message, /JSON/)
      assert.equal(driver.frames.filter(frame => frame.value?.type === 'card').length, cardsBefore)
      assert.equal(driver.frames.filter(frame => frame.value?.type === 'card-closed').length, 3)
      const receiptD = await replyText(cardD.value.cardId, 'true')
      assert.deepEqual(receiptD.value.authorization.scope.designValueAdd,
        { op: 'create_state', target: 'jsonFlag', payloadJson: 'true' })
      const addD = await driver.waitCall('payload-add-d')
      assert.equal(addD.value.authorizationId, receiptD.value.authorization.authorizationId)
      assert.equal(addD.value.userProvided, true)
      driver.settle('payload-add-d', { status: 'applied', ...addD.value.args })
      await until(() => log.includes('payload-text fixture: typed payload encodings passed'))
      assert.equal(driver.frames.filter(frame => frame.value?.type === 'card').length, 4)
      assert.equal(driver.frames.filter(frame => frame.value?.type === 'card-closed').length, 4)
      assert.ok(!driver.frames.some(frame => frame.value?.type === 'authorization'))
      console.log('Stage E payload-text service fixture passed')
    } else if (scenario === 'payload-fixed') {
      const accepted = await driver.submit('新增固定文本状态 fixedName')
      assert.equal(accepted.value?.accepted, true)
      assert.equal(accepted.value.authorization, undefined)
      const card = await driver.waitCard('confirmation')
      assert.equal(card.value.questions, undefined)
      assert.deepEqual(card.value.scope.designValueAdd,
        { op: 'create_state', target: 'fixedName', payloadJson: '"李四"' })
      const receipt = await driver.reply(card.value.cardId, { confirm: true })
      assert.equal(receipt.value.decision, 'confirmed')
      const add = await driver.waitCall('payload-fixed-add')
      assert.equal(add.value.authorizationId, receipt.value.authorization.authorizationId)
      // 固定 payload / 模型拼装值不是用户自定义答复，不得携带 userProvided 标记。
      assert.equal(add.value.userProvided, undefined)
      driver.settle('payload-fixed-add', { status: 'applied', ...add.value.args })
      await until(() => log.includes('payload-fixed fixture: fixed value call without userProvided'))
      assert.ok(!driver.frames.some(frame => frame.value?.type === 'authorization'))
      console.log('Stage E payload-fixed service fixture passed')
    } else if (scenario === 'disconnect') {
      await driver.submit('新增一个按钮')
      await driver.settleInitialRead()
      const card = await driver.waitCard('confirmation')
      await driver.reply(card.value.cardId, { confirm: true })
      const add = await driver.waitCall('disconnect-add')
      driver.settle('disconnect-add', { status: 'applied', nodeId: 'node-disconnect', parentId: 'fixture-root', componentName: 'TButton' })
      await driver.waitCall('disconnect-inflight')
      const firstWs = driver.ws()
      const closed = once(firstWs, 'close')
      firstWs.terminate()
      await closed
      const framesBefore = driver.frames.length
      const ws = await driver.connect()
      sockets.push(ws)
      await until(() => driver.frames.slice(framesBefore).find(frame => frame.value?.type === 'settlement'
        && frame.value.callId === 'disconnect-inflight' && frame.value.result.status === 'unknown'))
      const resume = await driver.waitCard('resume', framesBefore)
      assert.ok(resume.value.scope)
      assert.equal((await driver.rpc('lowcode/submit', { ...driver.binding,
        input: { text: '旧格式', scope: { addParentIds: [], editNodeIds: [], editAddedNodes: false } } })).error.code,
      'lowcode/legacy-input')
      const resumed = await driver.reply(resume.value.cardId, { confirm: true })
      assert.equal(resumed.value.decision, 'resume')
      assert.ok(resumed.value.authorization)
      const read = await driver.waitCall('disconnect-read', framesBefore)
      assert.equal(read.value.authorizationId, undefined)
      driver.settle('disconnect-read', { status: 'read', truncated: false, selection: [],
        root: { nodeId: 'fixture-root', componentName: 'Page', children: [{ nodeId: 'node-disconnect', componentName: 'TButton', children: [] }] } })
      const set = await driver.waitCall('disconnect-set', framesBefore)
      assert.equal(set.value.authorizationId, resumed.value.authorization.authorizationId)
      driver.settle('disconnect-set', { status: 'applied', nodeId: 'node-disconnect', prop: 'children', value: '调整后' })
      await until(() => log.includes('disconnect fixture: continued only after explicit resume confirmation'))
      assert.ok(!driver.frames.slice(framesBefore).some(frame => frame.value?.type === 'call'
        && ['disconnect-inflight', 'disconnect-add'].includes(frame.value.callId)))
      console.log('Stage D disconnect-resume service fixture passed')
    } else if (scenario === 'bind-method' || scenario === 'bind-method-consult') {
      const readOnly = scenario === 'bind-method-consult'
      if (readOnly) {
        const accepted = await driver.submit('当前页面有哪些页面方法？')
        assert.equal(accepted.value?.accepted, true)
        const context = await driver.waitCall('bind-method-context')
        driver.settle('bind-method-context', expectedContext)
        await until(() => log.includes('bind-method fixture: consultation blocked'))
        assert.ok(!driver.frames.some(frame => frame.value?.type === 'call' && frame.value.callId === 'bind-method-consult'))
        assert.ok(!driver.frames.some(frame => frame.value?.type === 'card'))
        assert.ok(!driver.frames.some(frame => frame.value?.type === 'authorization'))
      } else {
        const accepted = await driver.submit('新增按钮并绑定已有页面方法')
        assert.equal(accepted.value?.accepted, true)
        assert.equal(accepted.value.authorization, undefined)
        const context = await driver.waitCall('bind-method-context')
        driver.settle('bind-method-context', expectedContext)
        const outline = await driver.waitCall('bind-method-read')
        driver.settle('bind-method-read', { status: 'read', truncated: false, selection: [],
          root: { nodeId: 'fixture-root', componentName: 'Page', children: [] } })
        // 第一次确认：新增按钮。
        const addCard = await driver.waitCard('confirmation')
        assert.ok(addCard.value.summary)
        const addReceipt = await driver.reply(addCard.value.cardId, { confirm: true })
        assert.equal(addReceipt.value.decision, 'confirmed')
        assert.deepEqual(addReceipt.value.authorization.scope.addParentIds, ['fixture-root'])
        const add = await driver.waitCall('bind-method-add')
        assert.equal(add.value.authorizationId, addReceipt.value.authorization.authorizationId)
        driver.settle('bind-method-add', { status: 'applied', nodeId: 'node-bind-method',
          parentId: 'fixture-root', componentName: 'TButton' })
        // 第二次确认：为真实返回节点绑定已有页面方法与参数。
        const bindCard = await driver.waitCard('confirmation')
        assert.deepEqual(bindCard.value.scope.pageMethodBinding, {
          nodeId: 'node-bind-method', event: 'onClick', methodKey: 'refreshOrders', paramsJson: '["page"]',
        })
        const bindReceipt = await driver.reply(bindCard.value.cardId, { confirm: true })
        assert.equal(bindReceipt.value.decision, 'confirmed')
        assert.deepEqual(bindReceipt.value.authorization.scope.pageMethodBinding, {
          nodeId: 'node-bind-method', event: 'onClick', methodKey: 'refreshOrders', paramsJson: '["page"]',
        })
        // 回执 scope 必须包含上一段确认实际落地的新增节点，浏览器才能按回执核对同一节点。
        assert.ok(bindReceipt.value.authorization.scope.editNodeIds.includes('node-bind-method'))
        const apply = await driver.waitCall('bind-method-apply')
        assert.equal(apply.value.authorizationId, bindReceipt.value.authorization.authorizationId)
        assert.deepEqual(apply.value.args, {
          nodeId: 'node-bind-method', event: 'onClick', methodKey: 'refreshOrders', paramsJson: '["page"]',
        })
        driver.settle('bind-method-apply', { status: 'applied', ...apply.value.args, flowId: 'fixture-bind-flow' })
        // 第三段确认：提案目标不在本授权 added/editNodeIds 事实内，确认后写入仍被拒且不下发。
        const unauthorizedCard = await driver.waitCard('confirmation')
        assert.deepEqual(unauthorizedCard.value.scope.pageMethodBinding, {
          nodeId: 'fixture-root', event: 'onClick', methodKey: 'refreshOrders', paramsJson: '["page"]',
        })
        const unauthorizedReceipt = await driver.reply(unauthorizedCard.value.cardId, { confirm: true })
        assert.equal(unauthorizedReceipt.value.decision, 'confirmed')
        await until(() => log.includes('bind-method fixture: exact page method binding passed'))
        for (const blockedCall of ['bind-method-repeat', 'bind-method-foreign-node', 'bind-method-foreign-method',
          'bind-method-foreign-params', 'bind-method-unauthorized-node']) {
          assert.ok(!driver.frames.some(frame => frame.value?.type === 'call' && frame.value.callId === blockedCall),
            '越权页面方法绑定不应下发: ' + blockedCall)
        }
        await until(() => driver.frames.filter(frame => frame.value?.type === 'card-closed').length === 3)
        assert.ok(!driver.frames.some(frame => frame.value?.type === 'authorization'))
      }
      console.log('Stage E bind-method service fixture passed')
    } else if (scenario === 'mount-card') {
      const accepted = await driver.submit('把当前页面已有的数据对象挂载到画布')
      assert.equal(accepted.value?.accepted, true)
      assert.equal(accepted.value.authorization, undefined)
      const card = await driver.waitCard('mount')
      assert.ok(card.value.summary)
      assert.equal('scope' in card.value, false)
      assert.equal('questions' in card.value, false)
      // 卡片内本地目录选择：浏览器把 cardId 与内部三元组交给 Host，三元组不进入模型。
      for (const fieldNames of [[], ['duplicate', 'duplicate'], ['']]) {
        const rejected = await driver.rpc('lowcode/mountTarget', { ...driver.binding, input: {
          cardId: card.value.cardId, ...pageObjectTarget, fieldNames,
        } })
        assert.equal(rejected.error?.code, 'gateway/bad-request')
      }
      const mounted = await driver.rpc('lowcode/mountTarget', { ...driver.binding, input: {
        cardId: card.value.cardId, ...pageObjectTarget, label: 'fixture 手机表/手机名称',
      } })
      assert.ok(mounted.value, JSON.stringify(mounted))
      assert.equal(mounted.value.cardId, card.value.cardId)
      assert.ok(mounted.value.authorization.authorizationId)
      assert.deepEqual(mounted.value.authorization.scope.pageObjectMount, pageObjectTarget)
      assert.deepEqual(mounted.value.authorization.scope.addParentIds, [pageObjectTarget.parentId])
      const mountCall = await driver.waitCall('mount-apply')
      assert.equal(mountCall.value.tool, 'lowcode_mount_page_object')
      assert.deepEqual(mountCall.value.args, pageObjectTarget)
      assert.equal(mountCall.value.authorizationId, mounted.value.authorization.authorizationId)
      driver.settle('mount-apply', pageObjectResult)
      await until(() => log.includes('mount-card fixture: scoped mount passed'))
      await until(() => driver.frames.filter(frame => frame.value?.type === 'card-closed'
        && frame.value.cardId === card.value.cardId).length === 1)
      assert.equal((await driver.reply(card.value.cardId, { confirm: true })).error.code, 'lowcode/card-invalid')
      // 挂载后的下一轮只回只读状态，内部标识不进入模型请求（夹具逐请求断言）。
      await driver.submitWhenIdle('请说明上一步结果')
      await until(() => log.includes('mount-card fixture: later context contains only mount status'))
      assert.ok(!driver.frames.some(frame => frame.value?.type === 'authorization'))
      console.log('Stage E mount-card service fixture passed')
    } else if (scenario === 'mount-cancel') {
      await driver.submit('帮我挂载一个已有数据对象')
      const card = await driver.waitCard('mount')
      const dismissed = await driver.rpc('lowcode/dismissCard', { ...driver.binding, input: { cardId: card.value.cardId } })
      assert.equal(dismissed.value?.dismissed, true, JSON.stringify(dismissed))
      assert.equal(dismissed.value.cardId, card.value.cardId)
      assert.ok(typeof dismissed.value.requestId === 'string')
      await until(() => log.includes('mount-cancel fixture: read-only continuation blocked write'))
      assert.ok(!driver.frames.some(frame => frame.value?.type === 'call' && frame.value.callId === 'mount-cancel-write'))
      assert.ok(!driver.frames.some(frame => frame.value?.type === 'authorization'))
      await until(() => driver.frames.filter(frame => frame.value?.type === 'card-closed'
        && frame.value.cardId === card.value.cardId).length === 1)
      assert.equal((await driver.reply(card.value.cardId, { confirm: true })).error.code, 'lowcode/card-invalid')
      console.log('Stage E mount-cancel service fixture passed')
    } else if (scenario === 'mount-consult') {
      await driver.submit('当前页面有哪些数据对象可以用？')
      const contextCall = await driver.waitCall('mount-consult-context')
      driver.settle('mount-consult-context', expectedContext)
      await until(() => log.includes('mount-consult fixture: mount without card blocked'))
      const calls = driver.frames.filter(frame => frame.value?.type === 'call').map(frame => frame.value.callId)
      assert.deepEqual(calls, ['mount-consult-context'])
      assert.ok(!driver.frames.some(frame => frame.value?.type === 'card'))
      assert.ok(!driver.frames.some(frame => frame.value?.type === 'authorization'))
      console.log('Stage E mount-consult service fixture passed')
    } else if (scenario === 'capabilities') {
      await driver.drive({ text: '查询物料并给按钮配置状态赋值后显示消息',
        logs: ['capabilities fixture: material queries, authorization and sequence passed'] })
      const calls = driver.frames.filter(frame => frame.value?.type === 'call')
      assert.deepEqual(calls.map(frame => frame.value.callId),
        ['materials-list', 'materials-detail', 'materials-missing', 'builtin-dataset', 'sequence-apply'])
      assert.ok(calls.slice(0, 3).every(frame => !frame.value.authorizationId))
      assert.equal(calls[3].value.authorizationId, undefined)
      assert.ok(calls[4].value.authorizationId)
      console.log('Stage E capabilities service fixture passed')
    } else if (scenario === 'page-context') {
      await driver.drive({
        text: '当前页面有哪些状态和方法？',
        logs: ['page context fixture: allowed facts received without extra or error fields'],
      })
      assert.ok(!driver.frames.some(frame => frame.value?.type === 'card'))
      console.log('Stage D page-context service fixture passed')
    } else if (scenario === 'state' || scenario === 'state-consult') {
      const readOnly = scenario === 'state-consult'
      await driver.drive({
        text: readOnly ? '看看当前页面状态' : '新增状态并绑定按钮事件',
        logs: [readOnly ? 'state fixture: consultation blocked' : 'state fixture: unified state add and bind passed'],
      })
      assert.ok(!driver.frames.some(frame => frame.value?.type === 'authorization'))
      console.log('Stage D state service fixture passed')
    } else if (scenario === 'compose' || scenario === 'compose-consult') {
      const readOnly = scenario === 'compose-consult'
      await driver.drive({
        text: readOnly ? '咨询：怎么布局查询区' : '在根容器下新增查询区组合',
        logs: [readOnly ? 'compose fixture: consultation blocked' : 'compose fixture: scoped composition passed'],
      })
      assert.ok(!driver.frames.some(frame => frame.value?.type === 'authorization'))
      console.log('Stage D compose service fixture passed')
    } else if (scenario === 'set-state' || scenario === 'set-state-consult') {
      const readOnly = scenario === 'set-state-consult'
      await driver.drive({
        text: readOnly ? '咨询：flag 现在是什么' : '把当前页面的 flag 改成 false',
        logs: [readOnly ? 'set-state fixture: consultation blocked' : 'set-state fixture: exact boolean update passed'],
      })
      console.log('Stage D set-state service fixture passed')
    } else if (Object.hasOwn(designAdds, scenario) || scenario === 'add-design-consult') {
      const readOnly = scenario === 'add-design-consult'
      await driver.drive({
        text: scenario === 'add-design-state' ? '添加一个 flag' : '执行设计态新增',
        logs: [readOnly ? 'design-add fixture: consultation blocked' : 'design-add fixture: exact authorized addition passed'],
        ...(scenario === 'add-design-state' && { answer: card => {
          const [question] = card.questions
          assert.deepEqual(question.options.map(option => option.value), ['true', 'false'])
          assert.deepEqual(card.scope.designValueAdd.payloadJson, { $answer: question.id })
          return [{ id: question.id, selected: ['false'] }]
        } }),
      })
      console.log('Stage D design-add service fixture passed')
    } else if (scenario === 'set-design-object' || scenario === 'set-design-dataset' || scenario === 'set-design-consult') {
      const readOnly = scenario === 'set-design-consult'
      await driver.drive({
        text: '修改设计态字段初值',
        logs: [readOnly ? 'design-field fixture: consultation blocked' : 'design-field fixture: exact literal update passed'],
      })
      console.log('Stage D design-field service fixture passed')
    } else {
      throw Error('Unknown smoke scenario: ' + scenario)
    }
    assert.ok(!driver.frames.some(frame => frame.value?.type === 'authorization'), 'Removed authorization frame must not reappear')
  }
} finally {
  for (const socket of sockets) socket.terminate()
  child.kill()
  await exited
  platform.close()
  await rm(home, { recursive: true, force: true })
}
