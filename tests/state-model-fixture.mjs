import assert from 'node:assert/strict'
import { pendingCard, requestContent, requestWrite, toolResult } from './fixture-tools.mjs'

/** 统一状态新增 + 按钮 state.set 绑定；按确认范围串行驱动并验证越权拒绝。 */
export function stateScript({ check, toolCallResponse: call, textResponse, readOnly }) {
  const result = (options, callId) => toolResult(options, callId)
  const create = id => call(id, 'lowcode_add_design_value', { op: 'create_state', target: 'searchStatus', payloadJson: '"idle"' })
  const bind = (id, nodeId, stateKey = 'searchStatus', value = 'ready') =>
    call(id, 'lowcode_bind_state_set', { nodeId, event: 'onClick', method: 'state.set', stateKey, value })
  const blocked = (options, id) => assert.equal(result(options, id).status, 'blocked')
  let button
  let rootId
  if (readOnly) return [
    options => { check(options); return call('state-read', 'lowcode_read_outline', {}) },
    options => {
      rootId = result(options, 'state-read').root.nodeId
      return call('state-consult-create', 'lowcode_add_design_value', {
        op: 'create_state', target: 'searchStatus', payloadJson: '"idle"',
      })
    },
    options => {
      blocked(options, 'state-consult-create')
      console.info('state fixture: consultation blocked')
      return textResponse('咨询未创建状态。')
    },
  ]
  return [
    options => { check(options); return call('state-read', 'lowcode_read_outline', {}) },
    options => {
      const outline = result(options, 'state-read')
      assert.equal(outline.status, 'read')
      rootId = outline.root.nodeId
      return requestWrite(call, 'state-proposal', {
        summary: '新增状态 searchStatus 并在本轮新增按钮上绑定 state.set',
        scope: {
          addParentIds: [rootId], editNodeIds: [], editAddedNodes: true,
          designValueAdd: { op: 'create_state', target: 'searchStatus', payloadJson: '"idle"' },
          stateChange: { stateKey: 'searchStatus', value: 'ready' },
        },
      })
    },
    options => {
      pendingCard(result(options, 'state-proposal'))
      return textResponse('已提交状态与事件绑定提案，等待确认。')
    },
    options => {
      assert.match(requestContent(options), /用户已确认写入提案/)
      return call('state-add', 'lowcode_add_node', { parentId: rootId, componentName: 'TButton' })
    },
    options => {
      const added = result(options, 'state-add')
      assert.equal(added.status, 'applied')
      assert.equal(added.parentId, rootId)
      assert.equal(added.componentName, 'TButton')
      assert.ok(added.nodeId && added.nodeId !== 'fixture-button')
      button = added.nodeId
      return bind('state-before-create', button)
    },
    options => { blocked(options, 'state-before-create'); return create('state-create') },
    options => {
      assert.deepEqual(result(options, 'state-create'), {
        status: 'applied', op: 'create_state', target: 'searchStatus', payloadJson: '"idle"',
      })
      return create('state-create-repeat')
    },
    options => { blocked(options, 'state-create-repeat'); return bind('state-forged-key', button, 'unapprovedStatus') },
    options => { blocked(options, 'state-forged-key'); return bind('state-wrong-value', button, 'searchStatus', 'other') },
    options => { blocked(options, 'state-wrong-value'); return bind('state-old-node', rootId) },
    options => { blocked(options, 'state-old-node'); return bind('state-bind', button) },
    options => {
      const binding = result(options, 'state-bind')
      assert.deepEqual(binding, { status: 'applied', nodeId: button, event: 'onClick', method: 'state.set',
        stateKey: 'searchStatus', value: 'ready', flowId: binding.flowId })
      assert.ok(binding.flowId)
      return bind('state-rebind', button)
    },
    options => {
      blocked(options, 'state-rebind')
      console.info('state fixture: unified state add and bind passed', button)
      return textResponse('已创建页面状态并配置按钮事件。')
    },
  ]
}
