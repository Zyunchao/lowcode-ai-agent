import assert from 'node:assert/strict'
import { checkTools, toolResult } from './fixture-tools.mjs'

const nodeAdd = { parentId: 'fixture-root', componentName: 'TCard' }

/** 通过真实 Host 核对普通物料新增范围和一次性额度。 */
export function ordinaryAddScript({ toolCallResponse: call, textResponse }) {
  const invalidCalls = [
    ['lowcode_wrap_nodes', { parentId: 'fixture-root', componentName: 'TSpace', nodeIdsJson: '["same","same"]' }, /包装参数/],
    ['lowcode_set_node_appearance', { nodeId: 'fixture-root', kind: 'bind_state', key: 'title', value: 'this.heading' }, /样式或绑定参数/],
    ['lowcode_set_node_literal', { nodeId: 'fixture-root', prop: 'title', valueJson: '{}' }, /组件字面量参数/],
  ]
  return [
    options => {
      checkTools(options)
      return call('card-meta', 'lowcode_read_materials', { componentName: 'TCard' })
    },
    options => {
      assert.equal(toolResult(options, 'card-meta').detail.canAddNode, true)
      return call('card-proposal', 'lowcode_request_write', {
        proposalJson: JSON.stringify({ summary: '在页面根新增一个卡片', executeNow: true, scope: { nodeAdd } }),
      })
    },
    options => {
      assert.equal(toolResult(options, 'card-proposal').status, 'authorized')
      return call('invalid-write-0', ...invalidCalls[0].slice(0, 2))
    },
    ...invalidCalls.map(([tool, args, reason], i) => options => {
      const result = toolResult(options, 'invalid-write-' + i)
      assert.equal(result.status, 'failed')
      assert.match(result.reason, reason)
      if (i + 1 < invalidCalls.length) return call('invalid-write-' + (i + 1), ...invalidCalls[i + 1].slice(0, 2))
      return call('card-other-component', 'lowcode_add_node', { ...nodeAdd, componentName: 'TButton' })
    }),
    options => {
      assert.equal(toolResult(options, 'card-other-component').status, 'blocked')
      return call('card-other-parent', 'lowcode_add_node', { ...nodeAdd, parentId: 'other-root' })
    },
    options => {
      assert.equal(toolResult(options, 'card-other-parent').status, 'blocked')
      return call('card-add', 'lowcode_add_node', nodeAdd)
    },
    options => {
      const result = toolResult(options, 'card-add')
      assert.equal(result.status, 'applied')
      assert.equal(result.componentName, 'TCard')
      assert.equal(result.parentId, nodeAdd.parentId)
      assert.ok(result.nodeId)
      return call('card-duplicate', 'lowcode_add_node', nodeAdd)
    },
    options => {
      assert.equal(toolResult(options, 'card-duplicate').status, 'blocked')
      console.info('ordinary add fixture: exact scope and one card passed')
      return textResponse('已新增一个卡片。')
    },
  ]
}
