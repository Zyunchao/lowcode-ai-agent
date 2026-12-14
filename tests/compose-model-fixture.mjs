import assert from 'node:assert/strict'
import { pendingCard, requestContent, requestWrite, toolResult } from './fixture-tools.mjs'

/** 依照真实工具结算串行产生首批 Web 组合动作，写入先经确认卡。 */
export function composeScript({ check, toolCallResponse: call, textResponse, readOnly }) {
  const result = (options, callId) => toolResult(options, callId)
  const applied = (options, id, expected) => {
    const value = result(options, id)
    assert.equal(value.status, 'applied')
    for (const [key, field] of Object.entries(expected)) assert.equal(value[key], field)
    assert.ok(value.nodeId)
    return value.nodeId
  }
  const blocked = (options, id) => assert.equal(result(options, id).status, 'blocked')
  const add = (id, parentId, componentName) => call(id, 'lowcode_add_node', { parentId, componentName })
  const set = (id, nodeId, prop, value) => call(id, 'lowcode_set_node_prop', { nodeId, prop, value })
  const bind = (id, nodeId) => call(id, 'lowcode_bind_message', { nodeId, event: 'onClick', method: 'interaction.message', content: '操作已完成' })
  let region, input, button
  let rootId
  if (readOnly) return [
    options => { check(options); return call('compose-read', 'lowcode_read_outline', {}) },
    options => {
      rootId = result(options, 'compose-read').root.nodeId
      return add('compose-consult-region', rootId, 'TSpace')
    },
    options => {
      blocked(options, 'compose-consult-region')
      console.info('compose fixture: consultation blocked')
      return textResponse('咨询未修改画布。')
    },
  ]
  return [
    options => { check(options); return call('compose-read', 'lowcode_read_outline', {}) },
    options => {
      const outline = result(options, 'compose-read')
      assert.equal(outline.status, 'read')
      rootId = outline.root.nodeId
      return requestWrite(call, 'compose-proposal', {
        summary: '在根容器下新增间距容器、输入框和按钮，并绑定消息事件',
        scope: {
          addParentIds: [rootId], editNodeIds: [], editAddedNodes: true,
          composeAddedRegion: true, messageOnAddedButton: true,
        },
      })
    },
    options => {
      pendingCard(result(options, 'compose-proposal'))
      return textResponse('已提交组合写入提案，等待确认。')
    },
    options => {
      assert.match(requestContent(options), /用户已确认写入提案/)
      return add('compose-region', rootId, 'TSpace')
    },
    options => {
      region = applied(options, 'compose-region', { parentId: rootId, componentName: 'TSpace' })
      return set('compose-direction', region, 'direction', 'vertical')
    },
    options => {
      applied(options, 'compose-direction', { nodeId: region, prop: 'direction', value: 'vertical' })
      return add('compose-input', region, 'TInput')
    },
    options => {
      input = applied(options, 'compose-input', { parentId: region, componentName: 'TInput' })
      return set('compose-placeholder', input, 'placeholder', '请输入关键词')
    },
    options => {
      applied(options, 'compose-placeholder', { nodeId: input, prop: 'placeholder', value: '请输入关键词' })
      return add('compose-button', region, 'TButton')
    },
    options => {
      button = applied(options, 'compose-button', { parentId: region, componentName: 'TButton' })
      return set('compose-label', button, 'children', '查询')
    },
    options => {
      applied(options, 'compose-label', { nodeId: button, prop: 'children', value: '查询' })
      return bind('compose-message', button)
    },
    options => {
      assert.ok(result(options, 'compose-message').flowId)
      applied(options, 'compose-message', { nodeId: button, event: 'onClick', method: 'interaction.message', content: '操作已完成' })
      return bind('compose-overwrite', button)
    },
    options => { blocked(options, 'compose-overwrite'); return bind('compose-foreign-message', rootId) },
    options => { blocked(options, 'compose-foreign-message'); return add('compose-foreign-parent', input, 'TButton') },
    options => {
      blocked(options, 'compose-foreign-parent')
      console.info('compose fixture: scoped composition passed', region, input, button)
      return textResponse('区域、表单积木和消息事件已配置。')
    },
  ]
}
