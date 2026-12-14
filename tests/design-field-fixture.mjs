import assert from 'node:assert/strict'
import { pendingCard, requestContent, requestWrite, toolResult } from './fixture-tools.mjs'

export const designFieldFixtures = {
  'set-design-object': {
    text: '把 filters.status 改成 "ready"',
    args: { kind: 'object', stateKey: 'filters', path: 'status', valueJson: '"ready"' },
  },
  'set-design-dataset': {
    text: '把 orderData.current.quantity 改成 10',
    args: { kind: 'dataset', stateKey: 'orderData', path: 'quantity', valueJson: '10' },
  },
}

/** 用实际 dsh 模型请求验证匹配、JSON 类型和结算边界；写入先经确认卡。 */
export function designFieldScript({ fixture, check, toolCallResponse: call, textResponse, readOnly }) {
  const { args } = fixture
  const result = (options, id) => toolResult(options, id)
  const set = (id, patch) => call(id, 'lowcode_set_design_field', { ...args, ...patch })
  const blocked = (options, id) => assert.equal(result(options, id).status, 'blocked')
  if (readOnly) return [
    options => { check(options); return set('design-field-consult') },
    options => {
      blocked(options, 'design-field-consult')
      console.info('design-field fixture: consultation blocked')
      return textResponse('咨询未修改字段。')
    },
  ]
  return [
    options => {
      check(options)
      return requestWrite(call, 'design-field-proposal', {
        summary: '按当前确认范围修改一项设计态字段初值',
        scope: { addParentIds: [], editNodeIds: [], editAddedNodes: false, designFieldUpdate: args },
      })
    },
    options => {
      pendingCard(result(options, 'design-field-proposal'))
      return textResponse('已提交字段初值修改提案，等待确认。')
    },
    options => {
      assert.match(requestContent(options), /用户已确认写入提案/)
      return set('design-field-wrong-path', { path: 'unapproved' })
    },
    options => { blocked(options, 'design-field-wrong-path'); return set('design-field-wrong-type', {
      valueJson: args.kind === 'dataset' ? '"10"' : '10',
    }) },
    options => { blocked(options, 'design-field-wrong-type'); return set('design-field-forbidden-path', { path: 'constructor' }) },
    options => {
      // 保留键与非法 JSON 属于结构化契约错误，返回 failed 而不是范围 blocked。
      assert.equal(result(options, 'design-field-forbidden-path').status, 'failed')
      return set('design-field-structured', { valueJson: '{}' })
    },
    options => {
      assert.equal(result(options, 'design-field-structured').status, 'failed')
      return call('design-field-other-write', 'lowcode_add_node', { parentId: 'fixture-root', componentName: 'TButton' })
    },
    options => {
      blocked(options, 'design-field-other-write')
      return set('design-field-apply', { valueJson: ' ' + args.valueJson + ' ' })
    },
    options => {
      assert.deepEqual(result(options, 'design-field-apply'), { status: 'applied', ...args })
      console.info('design-field fixture: exact literal update passed')
      return textResponse('已修改字段的设计态初值。')
    },
  ]
}
