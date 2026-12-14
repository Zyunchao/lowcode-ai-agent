import assert from 'node:assert/strict'
import { pendingCard, requestContent, requestWrite, toolResult } from './fixture-tools.mjs'

export const setStateArgs = { stateKey: 'flag', valueJson: 'false' }

/** 验证布尔 false 在授权、命令和结算中保持原值；写入先经确认卡。 */
export function setStateScript({ check, toolCallResponse: call, textResponse, readOnly }) {
  const result = (options, id) => toolResult(options, id)
  const set = (id, args = setStateArgs) => call(id, 'lowcode_set_state', args)
  const blocked = (options, id) => assert.equal(result(options, id).status, 'blocked')
  if (readOnly) return [
    options => { check(options); return set('set-state-consult') },
    options => {
      blocked(options, 'set-state-consult')
      console.info('set-state fixture: consultation blocked')
      return textResponse('咨询未修改状态。')
    },
  ]
  return [
    options => { check(options); return call('set-state-context', 'lowcode_read_page_context', {}) },
    options => {
      assert.equal(result(options, 'set-state-context').status, 'context')
      return requestWrite(call, 'set-state-proposal', {
        summary: '把已有布尔状态 flag 的设计态初值改为 false',
        scope: { addParentIds: [], editNodeIds: [], editAddedNodes: false, stateUpdate: setStateArgs },
      })
    },
    options => {
      pendingCard(result(options, 'set-state-proposal'))
      return textResponse('已提交状态初值修改提案，等待确认。')
    },
    options => {
      assert.match(requestContent(options), /用户已确认写入提案/)
      return set('set-state-wrong-key', { stateKey: 'otherFlag', valueJson: 'false' })
    },
    options => { blocked(options, 'set-state-wrong-key'); return set('set-state-wrong-value', { stateKey: 'flag', valueJson: 'true' }) },
    options => { blocked(options, 'set-state-wrong-value'); return set('set-state-string', { stateKey: 'flag', valueJson: '"false"' }) },
    options => {
      blocked(options, 'set-state-string')
      return call('set-state-other-write', 'lowcode_add_node', { parentId: 'fixture-root', componentName: 'TButton' })
    },
    options => { blocked(options, 'set-state-other-write'); return set('set-state-apply') },
    options => {
      assert.deepEqual(result(options, 'set-state-apply'), { status: 'applied', ...setStateArgs })
      console.info('set-state fixture: exact boolean update passed')
      return textResponse('已将 flag 的设计态初值改为 false。')
    },
  ]
}
