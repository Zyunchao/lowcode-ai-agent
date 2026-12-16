import assert from 'node:assert/strict'
import { toolResult, checkTools, requestWrite, pendingCard } from './fixture-tools.mjs'

export const sequenceArgs = {
  nodeId: 'fixture-sequence-button', event: 'onClick',
  stepsJson: JSON.stringify([
    { method: 'state.set', stateKey: 'status', value: 'ready' },
    { method: 'interaction.message', content: '顺序动作完成' },
  ]),
}
export const materialsResult = {
  status: 'materials', materials: [{ componentName: 'TButton', isContainer: false }],
  detail: { componentName: 'TButton', props: [{ name: 'children' }], allowStyle: true, canAddNode: true,
    slots: [], styleTargets: [], events: [{ name: 'onClick', formalParams: ['event'] }] },
}

export const builtinActionsResult = {
  status: 'builtin-actions',
  modules: [{ namespace: 'dataSetOpt', actions: [
    { method: 'dataSetOpt.reload', label: '刷新/查询', paramsHint: 'targets', callStyle: 'async', canvasConfigurable: true }
  ] }]
}

/** 在真实 dsh 中核对只读目录、授权范围、顺序事件结算和拒绝路径。 */
export function capabilitiesScript({ toolCallResponse: call, textResponse }) {
  return [
    options => { checkTools(options); return call('materials-list', 'lowcode_read_materials', {}) },
    options => {
      const r = toolResult(options, 'materials-list')
      assert.equal(r.status, 'materials')
      assert.ok(r.materials.some(item => item.componentName === 'TButton'))
      assert.equal(r.detail, undefined)
      assert.ok(!JSON.stringify(r).includes('must-not-leak'))
      return call('materials-detail', 'lowcode_read_materials', { componentName: 'TButton' })
    },
    options => {
      const r = toolResult(options, 'materials-detail')
      assert.equal(r.detail.componentName, 'TButton')
      assert.ok(r.detail.props.some(item => item.name === 'children'))
      assert.ok(r.detail.events.some(item => item.name === 'onClick'))
      assert.ok(!JSON.stringify(r).includes('must-not-leak'))
      return call('materials-missing', 'lowcode_read_materials', { componentName: 'MissingMaterial' })
    },
    options => {
      assert.equal(toolResult(options, 'materials-missing').status, 'blocked')
      return call('builtin-dataset', 'lowcode_read_builtin_actions', { namespace: 'dataSetOpt' })
    },
    options => {
      const directory = toolResult(options, 'builtin-dataset')
      assert.equal(directory.status, 'builtin-actions')
      assert.deepEqual(directory.modules.map(module => module.namespace), ['dataSetOpt'])
      const reload = directory.modules[0].actions.find(action => action.method === 'dataSetOpt.reload')
      assert.equal(reload?.canvasConfigurable, true)
      assert.equal(reload?.callStyle, 'async')
      assert.match(reload?.paramsHint, /targets/)
      assert.ok(!JSON.stringify(directory).includes('must-not-leak'))
      return call('sequence-no-auth', 'lowcode_bind_event_sequence', sequenceArgs)
    },
    options => {
      assert.equal(toolResult(options, 'sequence-no-auth').status, 'blocked')
      return requestWrite(call, 'sequence-proposal', { summary: '绑定状态赋值后显示消息的顺序事件',
        scope: { editNodeIds: [sequenceArgs.nodeId], eventSequence: sequenceArgs } })
    },
    options => { pendingCard(toolResult(options, 'sequence-proposal')); return textResponse('请确认顺序事件。') },
    options => {
      checkTools(options)
      return call('sequence-tampered', 'lowcode_bind_event_sequence', {
        ...sequenceArgs, stepsJson: JSON.stringify(JSON.parse(sequenceArgs.stepsJson).reverse()),
      })
    },
    options => {
      assert.equal(toolResult(options, 'sequence-tampered').status, 'blocked')
      return call('label-before', 'lowcode_set_node_prop', { nodeId: sequenceArgs.nodeId, prop: 'children', value: '越权' })
    },
    options => {
      assert.equal(toolResult(options, 'label-before').status, 'blocked')
      return call('sequence-apply', 'lowcode_bind_event_sequence', sequenceArgs)
    },
    options => {
      assert.equal(toolResult(options, 'sequence-apply').status, 'applied')
      return call('label-after', 'lowcode_set_node_prop', { nodeId: sequenceArgs.nodeId, prop: 'children', value: '越权' })
    },
    options => {
      assert.equal(toolResult(options, 'label-after').status, 'blocked')
      return call('sequence-repeat', 'lowcode_bind_event_sequence', sequenceArgs)
    },
    options => {
      assert.equal(toolResult(options, 'sequence-repeat').status, 'blocked')
      console.info('capabilities fixture: material queries, authorization and sequence passed')
      return textResponse('物料查询与顺序事件已完成。')
    },
  ]
}

/**
 * 用定序模型核对数据集动作目标投影、授权、篡改拒绝和结算。
 * @param options - 测试场景及 dsh 工具与文本响应生成器。
 */
export function reloadScript(options) {
  const { toolCallResponse: call, textResponse, scenario } = options
  const init = scenario === 'init-current'
  const single = scenario === 'reload-single'
  const targets = init ? ['localData'] : single ? ['ordersData', 'summaryData'] : ['ordersData']
  const steps = [{ method: init ? 'dataSetOpt.initCurrent' : 'dataSetOpt.reload', targets }]
  if (scenario === 'reload-sequence') steps.push({ method: 'state.set', stateKey: 'approvalPhase', value: 'loaded' })
  const eventSequence = { ...sequenceArgs, stepsJson: JSON.stringify(steps) }
  return [
    () => call('context', 'lowcode_read_page_context', {}),
    options => {
      const { dataSets } = toolResult(options, 'context')
      assert.deepEqual(dataSets.filter(ds => ds.canInitCurrent).map(ds => ds.key).sort(),
        ['invalidData', 'localData', 'ordersData', 'summaryData'])
      assert.deepEqual(dataSets.filter(ds => ds.canReload).map(ds => ds.key).sort(), ['ordersData', 'summaryData'])
      return call('authorize', 'lowcode_request_write', { proposalJson: JSON.stringify({
        summary: init ? '配置点击初始化' : '配置点击查询', executeNow: true, scope: { editNodeIds: [eventSequence.nodeId], eventSequence }
      }) })
    },
    options => {
      assert.equal(toolResult(options, 'authorize').status, 'authorized')
      return call('tamper', 'lowcode_bind_event_sequence', {
        ...eventSequence, stepsJson: JSON.stringify([{ ...steps[0], targets: ['summaryData'] }, ...steps.slice(1)])
      })
    },
    options => {
      assert.equal(toolResult(options, 'tamper').status, 'blocked')
      return call('swap-method', 'lowcode_bind_event_sequence', {
        ...eventSequence, stepsJson: JSON.stringify([{ ...steps[0],
          method: init ? 'dataSetOpt.reload' : 'dataSetOpt.initCurrent' }, ...steps.slice(1)])
      })
    },
    options => {
      assert.equal(toolResult(options, 'swap-method').status, 'blocked')
      return call('apply', 'lowcode_bind_event_sequence', eventSequence)
    },
    options => {
      const result = toolResult(options, 'apply')
      assert.equal(result.status, 'applied')
      assert.equal(result.stepsJson, eventSequence.stepsJson)
      return textResponse(init ? '已配置点击初始化。' : '已配置点击查询。')
    }
  ]
}
