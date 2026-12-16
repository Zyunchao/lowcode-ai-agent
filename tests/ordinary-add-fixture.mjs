import assert from 'node:assert/strict'
import { checkTools, toolResult } from './fixture-tools.mjs'

const nodeAdd = { parentId: 'fixture-root', componentName: 'TCard' }

/** 通过真实 Host 核对普通物料新增范围和一次性额度。 */
export function ordinaryAddScript({ toolCallResponse: call, textResponse, scenario }) {
  if (scenario === 'multi' || scenario === 'siblings') {
    let parentId, cardId, buttonId
    const state = { op: 'create_state', target: 'taskPhase', payloadJson: '"idle"' }
    const space = { parentId: 'fixture-root', componentName: 'TSpace' }
    const card = () => ({ parentId, componentName: 'TCard' })
    const binding = () => ({ nodeId: cardId, kind: 'bind_state', key: 'title', value: state.target })
    const event = () => ({ nodeId: buttonId, event: 'onClick', stepsJson: JSON.stringify([
      { method: 'state.set', stateKey: state.target, value: 'started' },
    ]) })
    const script = []
    let last
    function step(id, scope, tool, args, save) {
      script.push(options => {
        if (last) assert.equal(toolResult(options, last).status, 'blocked', last)
        return call(id, 'lowcode_request_write', {
          proposalJson: JSON.stringify({ summary: id, executeNow: true, scope: scope() }),
        })
      })
      if (!tool) {
        script.push(options => {
          assert.equal(toolResult(options, id).status, 'blocked', id)
          last = id + '-blocked'
          return call(last, 'lowcode_add_node', space)
        })
        return
      }
      script.push(options => {
        const result = toolResult(options, id)
        assert.equal(result.status, 'authorized', JSON.stringify(result))
        return call(id + '-apply', tool, args())
      })
      script.push(options => {
        const result = toolResult(options, id + '-apply')
        assert.equal(result.status, 'applied', JSON.stringify(result))
        save?.(result.nodeId)
        last = id + '-repeat'
        return call(last, tool, args())
      })
    }
    step('space', () => ({ nodeAdd: space }), 'lowcode_add_node', () => space, id => { parentId = id })
    step('card', () => ({ nodeAdd: card() }), 'lowcode_add_node', card, id => { cardId = id })
    if (scenario === 'siblings') {
      for (const id of ['second', 'third']) step(id, () => ({ nodeAdd: card() }), 'lowcode_add_node', card)
    }
    step('duplicate-child', () => ({ nodeAdd: card() }))
    step('wrong-parent', () => ({ nodeAdd: { ...card(), parentId: 'fixture-root' } }))
    if (scenario === 'siblings') {
      script.push(options => {
        assert.equal(toolResult(options, last).status, 'blocked')
        return textResponse('已完成同父新增。')
      })
      return script
    }
    step('button', () => ({ addParentIds: [parentId], buttonAdd: { label: '开始' } }),
      'lowcode_add_node', () => ({ parentId, componentName: 'TButton' }), id => { buttonId = id })
    step('state', () => ({ designValueAdd: state }), 'lowcode_add_design_value', () => state)
    step('duplicate-state', () => ({ designValueAdd: state }))
    step('foreign-state', () => ({ nodeAppearance: { ...binding(), value: 'other' } }))
    step('mixed', () => ({ editNodeIds: [buttonId], eventSequence: event(), designValueAdd: state }))
    step('bind', () => ({ nodeAppearance: binding() }), 'lowcode_set_node_appearance', binding)
    step('wrong-target', () => ({ editNodeIds: [cardId], eventSequence: { ...event(), nodeId: cardId } }))
    step('event', () => ({ editNodeIds: [buttonId], eventSequence: event() }), 'lowcode_bind_event_sequence', event)
    script.push(options => { assert.equal(toolResult(options, last).status, 'blocked'); return textResponse('已完成组合。') })
    return script
  }
  let nodeId
  const literal = () => ({ nodeId, prop: 'title', valueJson: '"库存概览"' })
  const style = () => ({ nodeId, kind: 'style', key: 'backgroundColor', value: '#dceeff' })
  const propose = (id, scope) => call(id, 'lowcode_request_write', {
    proposalJson: JSON.stringify({ summary: '继续配置新增卡片', ...(id !== 'title-grant' && { executeNow: true }), scope }),
  })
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
      nodeId = result.nodeId
      return call('card-duplicate', 'lowcode_add_node', nodeAdd)
    },
    options => {
      assert.equal(toolResult(options, 'card-duplicate').status, 'blocked')
      return propose('foreign', { nodeLiteral: { ...literal(), nodeId: 'fixture-root' } })
    },
    options => {
      assert.equal(toolResult(options, 'foreign').status, 'blocked')
      return propose('duplicate-add', { nodeAdd })
    },
    options => {
      assert.equal(toolResult(options, 'duplicate-add').status, 'blocked')
      return propose('title-grant', { nodeLiteral: literal() })
    },
    options => {
      assert.equal(toolResult(options, 'title-grant').status, 'authorized')
      return propose('premature', { nodeAppearance: style() })
    },
    options => {
      assert.equal(toolResult(options, 'premature').status, 'blocked')
      return call('title', 'lowcode_set_node_literal', literal())
    },
    options => {
      assert.equal(toolResult(options, 'title').status, 'applied')
      return call('repeat-title', 'lowcode_set_node_literal', literal())
    },
    options => {
      assert.equal(toolResult(options, 'repeat-title').status, 'blocked')
      return propose('duplicate-title', { nodeLiteral: literal() })
    },
    options => {
      assert.equal(toolResult(options, 'duplicate-title').status, 'blocked')
      return propose('style-grant', { nodeAppearance: style() })
    },
    options => {
      assert.equal(toolResult(options, 'style-grant').status, 'authorized')
      return call('style', 'lowcode_set_node_appearance', style())
    },
    options => {
      assert.equal(toolResult(options, 'style').status, 'applied')
      console.info('ordinary add fixture: exact scope and one card passed')
      return textResponse('已新增一个卡片。')
    },
  ]
}
