import { ordinaryAddScript } from './ordinary-add-fixture.mjs'
import { capabilitiesScript, reloadScript } from './capabilities-fixture.mjs'
import { bindMethodScript, coreScripts } from './core-model-fixture.mjs'
import { designAdds, designAddScript } from './design-add-fixture.mjs'
import { designFieldFixtures, designFieldScript } from './design-field-fixture.mjs'
import { setStateScript } from './set-state-fixture.mjs'
import { pageContextScript } from './page-context-fixture.mjs'
import { mountCancelScript, mountCardScript, mountConsultScript } from './page-object-model-fixture.mjs'
import { stateScript } from './state-model-fixture.mjs'
import { composeScript } from './compose-model-fixture.mjs'
import { pendingCard, requestContent, requestWrite, toolResult } from './fixture-tools.mjs'
import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import { resolve } from 'node:path'
import { pathToFileURL } from 'node:url'

export const inject = ['llm', 'webServer', 'sessionController']

/** 在实际模型请求处验证工具目录，并按当前场景驱动画布读写。 */
export async function apply(ctx) {
  const { MockAdapter: FixtureAdapter, toolCallResponse, textResponse } = await import(pathToFileURL(
    resolve(process.env.LOWCODE_DSH_SOURCE, 'packages/core/agent-loop/tests/mock-adapter.ts')
  ).href)
  class MockAdapter extends FixtureAdapter {
    async * stream(options) {
      if (options.purpose === 'lowcode-write-review') yield* textResponse('ALLOW')
      else yield* super.stream(options)
    }
  }
  const { LlmError } = await import(pathToFileURL(
    resolve(process.env.LOWCODE_DSH_SOURCE, 'packages/llm/llm/lib/index.js')
  ).href)
  const { checkTools } = await import('./fixture-tools.mjs')
  const checkAll = options => checkTools(options)
  const scenario = process.env.LOWCODE_COMBINED_FIXTURE ?? process.env.LOWCODE_SMOKE_SCENARIO ?? 'read-only'
  if (scenario === 'resume-enqueue-fail') {
    // 夹具注入：对 resume 续步的第一次 prompt 入队注入一次性失败，验证 Host 回滚。
    const controller = ctx.sessionController
    const original = controller.prompt
    let failed = false
    controller.prompt = function (request, ...rest) {
      const text = (request?.content ?? []).map(part => part?.text ?? '').join('\n')
      if (!failed && text.includes('用户已确认以当前画布现状继续')) {
        failed = true
        console.info('resume-enqueue-fail fixture: injected one-shot prompt enqueue failure')
        return Promise.reject(new Error('fixture prompt enqueue failure'))
      }
      return original.call(this, request, ...rest)
    }
  }
  ctx.on('session/event', (_session, event) => {
    if (event.type === 'turn/end' && event.data.reason.kind === 'error'
        && event.data.reason.error.code === 'AUTH' && event.data.reason.error.status === 401) {
      console.info('browser fixture: dsh recorded turn/end error AUTH 401')
    }
    if (event.type === 'tool/result') console.info('fixture tool result', JSON.stringify(event.data.message.content))
  }, { global: true })
  const browser = process.env.LOWCODE_SMOKE_BROWSER === '1'
  if (browser) {
    const bundle = await readFile(new URL('../dist/browser-client.js', import.meta.url))
    for (const [path, contentType, content] of [
      ['/local-browser-client-smoke', 'text/html', '<!doctype html><title>Canvas client smoke</title>'],
      ['/browser-client.js', 'text/javascript', bundle],
    ]) {
      ctx.effect(() => ctx.webServer.register({
        kind: 'exact', path, auth: 'anonymous',
        handler(_request, response) {
          response.writeHead(200, { 'content-type': contentType })
          response.end(content)
        },
      }))
    }
    ctx.llm.registerAdapter(['plan35-service-fixture'], new MockAdapter([
      options => { checkAll(options); return toolCallResponse('browser-read', 'lowcode_read_outline', {}) },
      options => {
        toolResult(options, 'browser-read')
        return requestWrite(toolCallResponse, 'browser-card', {
          summary: '在浏览器测试根容器下新增一个按钮',
          scope: { addParentIds: ['browser-root'], editNodeIds: [], editAddedNodes: true },
        })
      },
      options => { pendingCard(toolResult(options, 'browser-card')); return textResponse('等待浏览器确认写入提案。') },
      options => {
        assert.match(requestContent(options), /用户已确认写入提案/)
        return toolCallResponse('browser-write', 'lowcode_add_node', { parentId: 'browser-root', componentName: 'TButton' })
      },
      options => {
        assert.equal(toolResult(options, 'browser-write').status, 'applied')
        return toolCallResponse('browser-failed', 'lowcode_read_outline', {})
      },
      options => {
        assert.equal(toolResult(options, 'browser-failed').status, 'failed')
        return toolCallResponse('browser-blocked', 'lowcode_add_node', { parentId: 'unauthorized-parent', componentName: 'TButton' })
      },
      options => {
        assert.equal(toolResult(options, 'browser-blocked').status, 'blocked')
        const text = 'fixture reasoning text must not reach the sidebar'
        return [
          { type: 'block-start', index: 0, blockType: 'reasoning' },
          { type: 'reasoning-delta', index: 0, text },
          { type: 'block-end', index: 0, block: { type: 'reasoning', text } },
          ...textResponse('浏览器确认写入完成。').map(chunk => 'index' in chunk ? { ...chunk, index: 1 } : chunk),
        ]
      },
      options => { checkAll(options); return toolCallResponse('browser-question', 'lowcode_ask_clarification', {
        context: '等待浏览器选择方向', questionsJson: JSON.stringify([{ id: 'direction', text: '请选择方向', allowCustom: true }]),
      }) },
      options => { pendingCard(toolResult(options, 'browser-question')); return textResponse('等待浏览器答复。') },
      () => { throw new LlmError('fixture provider details must not reach the sidebar', 'AUTH', { status: 401 }) },
    ]))
    return
  }
  if (scenario === 'direct-write' || scenario === 'write' || scenario === 'consult' || scenario === 'adjust' || scenario === 'disconnect'
      || scenario === 'stop' || scenario === 'clarify' || scenario === 'single-card' || scenario === 'read-only'
      || scenario === 'consult-read-only' || scenario === 'continuation-explicit'
      || scenario === 'continuation-explicit-out-of-scope' || scenario === 'resume-enqueue-fail'
      || scenario === 'card-summary-mismatch' || scenario === 'payload-text'
      || scenario === 'payload-fixed') {
    const build = coreScripts[scenario === 'consult' ? 'read-only' : scenario]
    const adapter = new MockAdapter(build({
      check: checkAll, toolCallResponse, textResponse,
    }))
    if (scenario === 'direct-write') {
      const stream = adapter.stream.bind(adapter)
      adapter.stream = async function* (options) {
        if (options.purpose !== 'lowcode-write-review') {
          yield* stream(options)
          return
        }
        assert.equal(options.tools?.length ?? 0, 0)
        assert.equal(options.messages.length, 1)
        const { userInputs, proposal } = JSON.parse(options.messages[0].content[0].text)
        assert.ok(proposal.scope || proposal.clarification)
        const [text] = userInputs
        if (text === '把提交按钮的文字改一下' && proposal.scope)
          assert.deepEqual(userInputs, [text, '保存'])
        if (text === '添加一个按钮，叫归档') {
          assert.deepEqual(userInputs, [text, '页面根容器'])
          yield* textResponse(proposal.scope?.buttonAdd?.label === '归档' ? 'ALLOW' : 'BUTTON_LABEL_REQUIRED')
          return
        }
        if (text === '只允许使用 TCard 包装' && proposal.scope?.nodeWrap) {
          yield* textResponse('DENY')
          return
        }
        if (proposal.summary === '测试审查不确定') {
          yield* textResponse('ASK')
          return
        }
        if (text === '添加一个按钮，叫提交' && proposal.scope?.buttonAdd?.label !== '提交') {
          yield* textResponse('BUTTON_LABEL_REQUIRED')
          return
        }
        yield* textResponse(text === '当前按钮是什么文案？' ? 'DENY'
          : text === '把保存按钮改成更合适的文案' ? 'ASK' : 'ALLOW')
      }
    }
    ctx.llm.registerAdapter(['plan35-service-fixture'], adapter)
    return
  }
  if (scenario === 'bind-method' || scenario === 'bind-method-consult') {
    ctx.llm.registerAdapter(['plan35-service-fixture'], new MockAdapter(bindMethodScript({
      check: checkAll, toolCallResponse, textResponse, readOnly: scenario === 'bind-method-consult',
    })))
    return
  }
  if (scenario === 'mount-card' || scenario === 'mount-cancel' || scenario === 'mount-consult') {
    const build = scenario === 'mount-card' ? mountCardScript
      : scenario === 'mount-cancel' ? mountCancelScript : mountConsultScript
    ctx.llm.registerAdapter(['plan35-service-fixture'], new MockAdapter(build({
      check: checkAll, toolCallResponse, textResponse,
    })))
    return
  }
  if (scenario === 'siblings' || scenario === 'multi' || scenario === 'ordinary-add') {
    const adapter = new MockAdapter(ordinaryAddScript({ toolCallResponse, textResponse, scenario }))
    const stream = adapter.stream.bind(adapter)
    adapter.stream = async function* (options) {
      if (options.purpose !== 'lowcode-write-review') {
        yield* stream(options)
        return
      }
      const { proposal } = JSON.parse(options.messages[0].content[0].text)
      if (scenario === 'multi' || scenario === 'siblings') {
        const child = proposal.scope.nodeAdd
        const siblings = proposal.completed?.filter(item => item.componentName === child?.componentName && item.parentId === child?.parentId)
        if (child && siblings?.length) {
          assert.equal(proposal.appliedCount, siblings.length)
          yield* textResponse(scenario === 'siblings' ? 'ALLOW 3' : 'ALLOW 1')
        } else yield* textResponse('ALLOW')
        return
      }
      if (proposal.completed) {
        const target = proposal.scope.nodeLiteral ?? proposal.scope.nodeAppearance
        assert.equal(target.nodeId, proposal.completed[0].nodeId)
        assert.equal(proposal.completed.length, proposal.scope.nodeLiteral ? 1 : 2)
        assert.ok(proposal.completed.every(result => result.status === 'applied'))
      } else assert.deepEqual(proposal.scope.nodeAdd, { parentId: 'fixture-root', componentName: 'TCard' })
      yield* textResponse('ALLOW')
    }
    ctx.llm.registerAdapter(['plan35-service-fixture'], adapter)
    return
  }
  if (scenario === 'init-current' || scenario === 'reload-single' || scenario === 'reload-sequence') {
    ctx.llm.registerAdapter(['plan35-service-fixture'], new MockAdapter(reloadScript({ toolCallResponse, textResponse, scenario })))
    return
  }
  if (scenario === 'capabilities') {
    ctx.llm.registerAdapter(['plan35-service-fixture'], new MockAdapter(capabilitiesScript({ toolCallResponse, textResponse })))
    return
  }
  if (scenario === 'page-context' || scenario === 'page-context-browser') {
    ctx.llm.registerAdapter(['plan35-service-fixture'], new MockAdapter(pageContextScript({
      check: checkAll, toolCallResponse, textResponse, browser: scenario === 'page-context-browser',
    })))
    return
  }
  if (scenario === 'state' || scenario === 'state-consult') {
    ctx.llm.registerAdapter(['plan35-service-fixture'], new MockAdapter(stateScript({
      check: checkAll, toolCallResponse, textResponse, readOnly: scenario === 'state-consult',
    })))
    return
  }
  if (scenario === 'compose' || scenario === 'compose-consult') {
    ctx.llm.registerAdapter(['plan35-service-fixture'], new MockAdapter(composeScript({
      check: checkAll, toolCallResponse, textResponse, readOnly: scenario === 'compose-consult',
    })))
    return
  }
  if (scenario === 'set-state' || scenario === 'set-state-consult') {
    ctx.llm.registerAdapter(['plan35-service-fixture'], new MockAdapter(setStateScript({
      check: checkAll, toolCallResponse, textResponse, readOnly: scenario === 'set-state-consult',
    })))
    return
  }
  if (Object.hasOwn(designAdds, scenario) || scenario === 'add-design-consult') {
    ctx.llm.registerAdapter(['plan35-service-fixture'], new MockAdapter(designAddScript({
      check: checkAll, toolCallResponse, textResponse,
      args: designAdds[scenario] ?? designAdds['add-design-state'],
      readOnly: scenario === 'add-design-consult',
    })))
    return
  }
  if (Object.hasOwn(designFieldFixtures, scenario) || scenario === 'set-design-consult') {
    ctx.llm.registerAdapter(['plan35-service-fixture'], new MockAdapter(designFieldScript({
      check: checkAll, toolCallResponse, textResponse,
      fixture: designFieldFixtures[scenario] ?? designFieldFixtures['set-design-object'],
      readOnly: scenario === 'set-design-consult',
    })))
    return
  }
  throw new Error('Unknown canvas fixture scenario: ' + scenario)
}
