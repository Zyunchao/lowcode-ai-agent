import assert from 'node:assert/strict'
import { pendingCard, requestContent, toolResult } from './fixture-tools.mjs'

// fieldName 刻意不用 page-context 夹具里出现过的字段名，确保隔离断言只针对内部三元组。
export const pageObjectTarget = { parentId: 'fixture-root', tableName: 'fixture_orders', fieldNames: ['phone_code', 'second_code'] }
export const pageObjectResult = { status: 'applied', nodeId: 'fixture-mounted-form', stateKey: 'fixtureDataSet' }

/**
 * 所有模型请求都必须满足：挂载工具严格空参，请求历史/输入/结算不含内部三元组、
 * 挂载节点 ID 或 DataSet 键。
 * @param check - 工具目录断言函数。
 * @param options - 当前模型请求参数。
 */
export function privatePageCheck(check, options) {
  check(options)
  const tools = options.tools ?? []
  const mount = tools.find(tool => tool.name === 'lowcode_mount_page_object')
  assert.deepEqual(mount.parameters.properties ?? {}, {})
  assert.equal(mount.parameters.additionalProperties, false)
  assert.ok(tools.find(tool => tool.name === 'lowcode_request_page_mount'), '缺少 lowcode_request_page_mount 工具')
  const messages = JSON.stringify(options.messages)
  for (const value of [...Object.values(pageObjectTarget).flat(), pageObjectResult.nodeId, pageObjectResult.stateKey]) {
      assert.ok(!messages.includes(value), 'Private fixture identity in model request: ' + value)
  }
}

/** 对话内发起挂载 → mount 卡 → 本地选择回执授权 → 无参工具 applied；随后一轮只见状态。 */
export function mountCardScript({ check, toolCallResponse: call, textResponse }) {
  return [
    options => {
      privatePageCheck(check, options)
      return call('mount-request', 'lowcode_request_page_mount', {
        description: '挂载用户在当前设计器目录中选择的已有 PAGE 数据对象及现有字段',
      })
    },
    options => {
      pendingCard(toolResult(options, 'mount-request'))
      return textResponse('等待用户在当前设计器目录中选择挂载目标。')
    },
    options => {
      privatePageCheck(check, options)
      assert.match(requestContent(options), /本地目录选定 PAGE 挂载目标/)
      return call('mount-apply', 'lowcode_mount_page_object', {})
    },
    options => {
      assert.deepEqual(toolResult(options, 'mount-apply'), { status: 'applied' })
      console.info('mount-card fixture: scoped mount passed')
      return textResponse('已挂载指定数据对象和字段。')
    },
    options => {
      privatePageCheck(check, options)
      const content = requestContent(options)
      assert.match(content, /前一轮画布工具的实际结算/)
      assert.match(content, /"status":"applied"/)
      console.info('mount-card fixture: later context contains only mount status')
      return textResponse('已看到上一步的挂载结果。')
    },
  ]
}

/** 用户取消 mount 卡：关闭卡片并只读续步，写操作被拒绝且不重试。 */
export function mountCancelScript({ check, toolCallResponse: call, textResponse }) {
  return [
    options => {
      privatePageCheck(check, options)
      return call('mount-cancel-request', 'lowcode_request_page_mount', {
        description: '挂载用户在当前设计器目录中选择的已有 PAGE 数据对象',
      })
    },
    options => {
      pendingCard(toolResult(options, 'mount-cancel-request'))
      return textResponse('等待用户选择挂载目标。')
    },
    options => {
      privatePageCheck(check, options)
      assert.match(requestContent(options), /用户取消了本地目标选择/)
      return call('mount-cancel-write', 'lowcode_add_node', { parentId: 'fixture-root', componentName: 'TButton' })
    },
    options => {
      assert.equal(toolResult(options, 'mount-cancel-write').status, 'blocked')
      console.info('mount-cancel fixture: read-only continuation blocked write')
      return textResponse('已取消挂载，本轮未写入。')
    },
  ]
}

/** 咨询：没有 mount 卡时直接调用无参挂载工具被拒，不产生卡片或授权。 */
export function mountConsultScript({ check, toolCallResponse: call, textResponse }) {
  return [
    options => { check(options); return call('mount-consult-context', 'lowcode_read_page_context', {}) },
    options => {
      assert.equal(toolResult(options, 'mount-consult-context').status, 'context')
      privatePageCheck(check, options)
      return call('mount-consult', 'lowcode_mount_page_object', {})
    },
    options => {
      assert.deepEqual(toolResult(options, 'mount-consult'), { status: 'blocked' })
      console.info('mount-consult fixture: mount without card blocked')
      return textResponse('咨询未挂载数据对象。')
    },
  ]
}
