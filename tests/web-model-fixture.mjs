import assert from 'node:assert/strict'
import { resolve } from 'node:path'
import { pathToFileURL } from 'node:url'

export const inject = ['llm']

/** 为循环和浏览器联验安装定序模型，不访问外部服务。 */
export async function apply(ctx) {
  const source = process.env.LOWCODE_DSH_SOURCE
  const { MockAdapter, toolCallResponse, textResponse } = await import(pathToFileURL(
    resolve(source, 'packages/core/agent-loop/tests/mock-adapter.ts')
  ).href)
  const scenario = process.env.LOWCODE_WEB_FIXTURE
  const cancel = [toolCallResponse('plan35-host-first', 'lowcode_insert_button', { parentId: 'plan35-root' })]
  const question = [
    toolCallResponse('plan35-timed-question', 'ask_user_question', {
      timeout: 1, questions: [{ id: 'direction', question: '请选择方向' }],
    }),
    textResponse('已进入 continued'),
    options => {
      assert.match(JSON.stringify(options.messages), /plan35-browser-answer/)
      console.info('lowcode-stage-a fixture: next model request contains browser answer')
      return textResponse('已收到测试回答')
    },
  ]
  assert.match(scenario, /^(cancel|question)$/)
  ctx.llm.registerAdapter(['plan35-fixture'], new MockAdapter(scenario === 'cancel' ? cancel : question))
  console.info('lowcode-stage-a fixture:', scenario)
}
