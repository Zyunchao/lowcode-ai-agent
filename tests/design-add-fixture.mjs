import assert from 'node:assert/strict'
import { pendingCard, requestContent, requestWrite, toolResult } from './fixture-tools.mjs'

export const designAdds = {
  'add-design-state': { op: 'create_state', target: 'flag', payloadJson: 'false' },
  'add-design-object': { op: 'add_object_field', target: 'filters', payloadJson: '{"path":"pageSize","value":20}' },
  'add-design-array': { op: 'append_array_item', target: 'items', payloadJson: '"next"' },
  'add-design-field': { op: 'add_dataset_field', target: 'orderData', payloadJson: '{"fieldKey":"quantity","source":"existing"}' },
  'add-design-rows': { op: 'append_dataset_rows', target: 'tableData', payloadJson: '[{"quantity":10}]' },
}

/** 验证新增先经确认卡，且只执行授权命令、实际结算不可夹带额外字段。 */
export function designAddScript({ args, check, toolCallResponse: call, textResponse, readOnly }) {
  const result = (options, id) => toolResult(options, id)
  const add = (id, patch) => call(id, 'lowcode_add_design_value', { ...args, ...patch })
  const blocked = (options, id) => assert.equal(result(options, id).status, 'blocked')
  if (readOnly) return [
    options => { check(options); return add('design-add-consult') },
    options => {
      blocked(options, 'design-add-consult')
      console.info('design-add fixture: consultation blocked')
      return textResponse('咨询未修改设计态。')
    },
  ]
  const fixedBoolean = args.op === 'create_state' && args.payloadJson === 'false'
  return [
    ...(fixedBoolean ? [
      options => {
        check(options)
        return call('design-add-invalid-proposal', 'lowcode_request_write', { proposalJson: '{}' })
      },
    ] : []),
    options => {
      check(options)
      if (fixedBoolean) assert.equal(result(options, 'design-add-invalid-proposal').code, 'invalid-proposal')
      return requestWrite(call, 'design-add-proposal', {
        summary: fixedBoolean ? '把 flag 默认设为真' : '按当前确认范围新增一项设计态数据',
        scope: { addParentIds: [], editNodeIds: [], editAddedNodes: false,
          designValueAdd: fixedBoolean ? { ...args, payloadJson: 'true' } : args },
      })
    },
    options => {
      const proposal = result(options, 'design-add-proposal')
      pendingCard(proposal)
      if (fixedBoolean) assert.match(proposal.note, /由用户选择/)
      return textResponse('已提交设计态新增提案，等待确认。')
    },
    options => {
      assert.match(requestContent(options), /用户已确认写入提案/)
      return add('design-add-denied', { target: 'otherTarget' })
    },
    options => {
      blocked(options, 'design-add-denied')
      return call('design-add-other-write', 'lowcode_add_node', { parentId: 'fixture-root', componentName: 'TButton' })
    },
    options => { blocked(options, 'design-add-other-write'); return add('design-add-apply') },
    options => {
      assert.deepEqual(result(options, 'design-add-apply'), { status: 'applied', ...args })
      return add('design-add-repeat')
    },
    options => {
      blocked(options, 'design-add-repeat')
      console.info('design-add fixture: exact authorized addition passed')
      return textResponse('已完成设计态新增。')
    },
  ]
}
