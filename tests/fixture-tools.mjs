import assert from 'node:assert/strict'

/** 当前画布工作流实际暴露给模型的完整工具目录（无 dsh 原生问答）。 */
export const expectedTools = [
  'lowcode_add_design_value',
  'lowcode_add_node',
  'lowcode_read_materials',
  'lowcode_read_builtin_actions',
  'lowcode_bind_event_sequence',
  'lowcode_ask_clarification',
  'lowcode_bind_message',
  'lowcode_bind_page_method',
  'lowcode_bind_state_set',
  'lowcode_mount_page_object',
  'lowcode_read_outline',
  'lowcode_read_page_context',
  'lowcode_request_page_mount',
  'lowcode_request_write',
  'lowcode_set_design_field',
  'lowcode_set_node_prop',
  'lowcode_set_node_literal',
  'lowcode_set_node_appearance',
  'lowcode_move_node',
  'lowcode_wrap_nodes',
  'lowcode_set_state',
].sort()

/** 每次模型请求都核对工具目录，防止原生问答或旧工具回流。 */
export function checkTools(options) {
  assert.deepEqual((options.tools ?? []).map(tool => tool.name).sort(), expectedTools)
}

/** 读取最近的工具结算 JSON，并顺带核对工具目录。 */
export function toolResult(options, callId) {
  checkTools(options)
  const message = options.messages.findLast(item => item.role === 'tool' && item.toolCallId === callId)
  assert.ok(message, 'Missing tool settlement for ' + callId)
  return JSON.parse(message.content.find(part => part.type === 'text').text)
}

/** 读取本轮用户输入（含 Host 续步指令）的原始文本，便于断言绑定内容。 */
export function requestContent(options) {
  checkTools(options)
  const message = options.messages.findLast(item => item.role === 'user')
  return (message?.content ?? []).filter(part => part?.type === 'text').map(part => part.text).join('\n')
}

/** 断言一次写入提案得到待答卡片。 */
export function pendingCard(result, label) {
  assert.equal(result.status, 'pending', label)
  assert.ok(typeof result.cardId === 'string' && result.cardId)
  return result.cardId
}

/** 组装 request_write 的工具调用。 */
export function requestWrite(call, callId, { summary, scope, questions }) {
  return call(callId, 'lowcode_request_write', {
    proposalJson: JSON.stringify({ summary, scope, ...(questions?.length && { questions }) }),
  })
}
