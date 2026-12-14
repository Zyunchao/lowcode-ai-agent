import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import { resolve } from 'node:path'

/** 在实际浏览器中从静态 ESM 入口连接真实 dsh Host，验证卡片确认与授权回执。 */
export async function browserClientSmoke(origin, target, token) {
  const { chromium } = createRequire(resolve('deepseek-harness/apps/web/package.json'))('playwright')
  const browser = await chromium.launch({ channel: 'chrome' })
  try {
    const page = await browser.newPage()
    const network = await page.context().newCDPSession(page)
    await network.send('Network.enable')
    const statuses = []
    page.on('console', message => { if (message.type() === 'error') statuses.push(message.text()) })
    network.on('Network.webSocketCreated', event => statuses.push(new URL(event.url).pathname))
    network.on('Network.webSocketFrameError', event => statuses.push(event.errorMessage))
    network.on('Network.webSocketHandshakeResponseReceived', event => statuses.push(event.response.status))
    await page.goto(origin + '/local-browser-client-smoke')
    const summary = await page.evaluate(async ({ target, token }) => {
      const { createCanvasClient } = await import('/browser-client.js')
      const events = []
      const frames = []
      window.__smoke = { events, frames }
      const lifetime = new AbortController()
      const waitFor = async (check, timeout = 15000) => {
        const deadline = Date.now() + timeout
        while (Date.now() < deadline) {
          const value = check()
          if (value) return value
          await new Promise(resolve => setTimeout(resolve, 20))
        }
        throw Error('browser smoke wait timeout')
      }
      let receiptId
      let writeBeforeReceipt = false
      let connection
      connection = await createCanvasClient().connect({
        target, token, editorId: 'browser-smoke', signal: lifetime.signal,
        onSessionEvent(event) { events.push(event) },
        onEditorFrame(frame) {
          frames.push(frame)
          if (frame.type !== 'call') return
          if (frame.tool === 'lowcode_add_node') {
            if (!receiptId || frame.authorizationId !== receiptId) writeBeforeReceipt = true
            connection.send({ callId: frame.callId, result: {
              status: 'applied', nodeId: 'browser-button', parentId: 'browser-root', componentName: 'TButton',
            } })
            return
          }
          if (frame.tool === 'lowcode_read_outline') {
            connection.send({ callId: frame.callId, result: frame.callId === 'browser-failed'
              ? { status: 'failed', reason: 'fixture raw failure must not reach side panel' }
              : { status: 'read', truncated: false, selection: [], root: { nodeId: 'browser-root', componentName: 'Page', children: [] } } })
          }
        },
        onDisconnect() { events.push({ type: 'disconnect' }) },
      })
      const secondLifetime = new AbortController()
      const second = await createCanvasClient().connect({
        target, token, editorId: 'browser-second-tab', signal: secondLifetime.signal,
        onSessionEvent() {}, onEditorFrame() {}, onDisconnect() {},
      })
      const separateSessions = second.sessionId !== connection.sessionId
      if (typeof connection.mountTarget !== 'function') throw Error('mountTarget is not exposed')

      // 第一轮：读画布 → 确认卡 → 答复回执 → 授权写入。
      await connection.submit({ text: '在浏览器测试根容器下新增按钮' })
      const card = await waitFor(() => frames.find(frame => frame.type === 'card' && frame.kind === 'confirmation'))
      const read = await waitFor(() => frames.find(frame => frame.type === 'call' && frame.tool === 'lowcode_read_outline'))
      if (read.authorizationId !== undefined) throw Error('Read calls must not carry authorization')
      const replied = await connection.reply({ cardId: card.cardId, confirm: true })
      receiptId = replied.authorization.authorizationId
      const write = await waitFor(() => frames.find(frame => frame.type === 'call' && frame.tool === 'lowcode_add_node'))
      if (write.authorizationId !== receiptId) throw Error('Write call authorization mismatch')
      await waitFor(() => events.filter(event => event.type === 'assistant-delta').map(event => event.text).join('').includes('浏览器确认写入完成'))
      const notices = events.filter(event => event.type === 'tool-notice')
      const blocked = writeBeforeReceipt ? 'write-before-receipt' : 'ok'

      // 第二轮：待答澄清卡在停止时关闭，停止后答复无效。
      await connection.submit({ text: '触发第二个等待卡片' })
      const clarify = await waitFor(() => frames.find(frame => frame.type === 'card' && frame.kind === 'clarification'))
      await waitFor(() => events.filter(event => event.type === 'assistant-delta').map(event => event.text).join('').includes('等待浏览器答复'))
      const stopped = await connection.stop()
      await waitFor(() => frames.filter(frame => frame.type === 'card-closed' && frame.cardId === clarify.cardId).length >= 1)
      const closedOnce = frames.filter(frame => frame.type === 'card-closed' && frame.cardId === clarify.cardId).length
      let replyAfterStop = ''
      try {
        await connection.reply({ cardId: clarify.cardId, answers: [{ id: 'direction', selected: [], custom: 'answer' }] })
      } catch (error) {
        replyAfterStop = error.message
      }

      // 第三轮：模型认证失败要以固定文本上报。
      await connection.submit({ text: '触发隔离认证错误' })
      await waitFor(() => events.some(event => event.type === 'error'))
      lifetime.abort()
      secondLifetime.abort()
      return {
        separateSessions,
        cardKind: card.kind,
        cardScope: card.scope,
        cardHasQuestions: Array.isArray(card.questions),
        decision: replied.decision,
        receiptScopeAuthorized: !!replied.authorization?.scope,
        blocked,
        closedOnce,
        stopped: stopped.stopped,
        replyAfterStop,
        notices,
        reasoning: events.filter(event => event.type === 'reasoning-activity'),
        exposedReasoningText: JSON.stringify(events).includes('fixture reasoning text'),
        errors: events.filter(event => event.type === 'error'),
        clarificationQuestions: clarify.questions,
      }
    }, { target, token }).catch(async error => {
      const cookieNames = (await page.context().cookies()).map(cookie => cookie.name)
      const frames = await page.evaluate(() => (window.__smoke?.frames ?? []).map(frame => ({
        type: frame.type, tool: frame.tool, kind: frame.kind, callId: frame.callId,
      }))).catch(() => [])
      const events = await page.evaluate(() => (window.__smoke?.events ?? []).map(event => ({
        type: event.type, callId: event.callId, status: event.status,
      }))).catch(() => [])
      throw Error(`${error.message}; WebSocket statuses: ${JSON.stringify(statuses)}; Cookie names: ${cookieNames}; Frames: ${JSON.stringify(frames)}; Events: ${JSON.stringify(events)}`)
    })
    assert.equal(summary.separateSessions, true)
    assert.equal(summary.cardKind, 'confirmation')
    assert.deepEqual(summary.cardScope.addParentIds, ['browser-root'])
    assert.equal(summary.cardHasQuestions, false)
    assert.equal(summary.decision, 'confirmed')
    assert.equal(summary.receiptScopeAuthorized, true)
    assert.equal(summary.blocked, 'ok')
    assert.equal(summary.closedOnce, 1)
    assert.equal(summary.stopped, true)
    assert.deepEqual(summary.reasoning, [{ type: 'reasoning-activity' }])
    assert.equal(summary.exposedReasoningText, false)
    assert.match(summary.replyAfterStop, /card|卡片|answerable|无效|失效/i)
    assert.deepEqual(summary.notices, [
      { type: 'tool-notice', callId: 'browser-failed', tool: 'lowcode_read_outline', status: 'failed', message: '这一步执行失败。' },
      { type: 'tool-notice', callId: 'browser-blocked', tool: 'lowcode_add_node', status: 'blocked', message: '这一步未获授权或不符合编辑器条件，未继续执行。' },
    ])
    assert.deepEqual(summary.errors, [{ type: 'error', message: '模型认证失败，请检查 Agent 服务的 DEEPSEEK_API_KEY 后重启服务。' }])
    console.log('Bundled browser Client passed admission, card confirmation, receipt authorization, follow, stop and native-question retirement')
  } finally {
    await browser.close()
  }
}
