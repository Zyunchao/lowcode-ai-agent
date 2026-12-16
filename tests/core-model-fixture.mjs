import assert from 'node:assert/strict'
import { checkTools, pendingCard, requestContent, requestWrite, toolResult } from './fixture-tools.mjs'

/** 只读咨询：模型先读画布，直接尝试写被 Host 拒绝，全程无卡片和授权。 */
export function readOnlyScript({ toolCallResponse: call, textResponse }) {
  return [
    options => { checkTools(options); return call('read', 'lowcode_read_outline', {}) },
    options => {
      assert.equal(toolResult(options, 'read').status, 'read')
      return call('unconfirmed-write', 'lowcode_add_node', { parentId: 'fixture-root', componentName: 'TButton' })
    },
    options => {
      assert.equal(toolResult(options, 'unconfirmed-write').status, 'blocked')
      console.info('read-only fixture: unconfirmed write blocked')
      return textResponse('已读取画布，咨询未修改画布。')
    },
  ]
}

/** 写入确认：发卡后旧轮写被拒绝；确认后续步按回执范围执行一次真实命令。 */
export function writeScript({ toolCallResponse: call, textResponse }) {
  let nodeId
  let rootId
  return [
    options => { checkTools(options); return call('read', 'lowcode_read_outline', {}) },
    options => {
      const outline = toolResult(options, 'read')
      assert.equal(outline.status, 'read')
      rootId = outline.root.nodeId
      return requestWrite(call, 'write-proposal', {
        summary: '在画布根容器下新增一个按钮',
        scope: { addParentIds: [rootId], editNodeIds: [], editAddedNodes: true },
      })
    },
    options => {
      pendingCard(toolResult(options, 'write-proposal'))
      return call('write-while-pending', 'lowcode_add_node', { parentId: rootId, componentName: 'TButton' })
    },
    options => {
      assert.equal(toolResult(options, 'write-while-pending').status, 'blocked')
      console.info('write fixture: write blocked while card pending')
      return textResponse('已提交写入提案，等待用户确认。')
    },
    options => {
      const content = requestContent(options)
      assert.match(content, /用户已确认写入提案/)
      assert.match(content, /授权范围（最终）/)
      return call('confirmed-add', 'lowcode_add_node', { parentId: rootId, componentName: 'TButton' })
    },
    options => {
      const added = toolResult(options, 'confirmed-add')
      assert.equal(added.status, 'applied')
      nodeId = added.nodeId
      return call('confirmed-set', 'lowcode_set_node_prop', { nodeId, prop: 'children', value: '查询' })
    },
    options => {
      assert.deepEqual(toolResult(options, 'confirmed-set'), { status: 'applied', nodeId, prop: 'children', value: '查询' })
      return call('confirmed-foreign', 'lowcode_add_node', { parentId: 'foreign-root', componentName: 'TButton' })
    },
    options => {
      assert.equal(toolResult(options, 'confirmed-foreign').status, 'blocked')
      console.info('write fixture: confirmed scope executed once and stayed in range')
      return textResponse('已新增按钮并更新文案。')
    },
  ]
}

/** 纯澄清：澄清卡无可写范围，答复只绑定原操作并继续只读。 */
export function clarifyScript({ toolCallResponse: call, textResponse }) {
  let rootId
  return [
    options => { checkTools(options); return call('read', 'lowcode_read_outline', {}) },
    options => {
      const outline = toolResult(options, 'read')
      assert.equal(outline.status, 'read')
      rootId = outline.root.nodeId
      return call('clarify-question', 'lowcode_ask_clarification', {
        context: '新增一级布尔状态 flag，等待用户选择初始值',
        questionsJson: JSON.stringify([{
          id: 'initialValue',
          text: 'flag 的初始值是什么？',
          options: [{ label: '真', value: 'true' }, { label: '假', value: 'false' }],
        }]),
      })
    },
    options => {
      pendingCard(toolResult(options, 'clarify-question'))
      return textResponse('等待用户选择初始值。')
    },
    options => {
      const content = requestContent(options)
      assert.match(content, /原待定操作/)
      assert.match(content, /true/)
      return call('clarify-write', 'lowcode_add_node', { parentId: rootId, componentName: 'TButton' })
    },
    options => {
      assert.equal(toolResult(options, 'clarify-write').status, 'blocked')
      console.info('clarification fixture: answer bound and continuation stayed read-only')
      return textResponse('已收到答复；写入前还需要用户确认。')
    },
  ]
}

/** 单卡合并：缺参问题与写入提案同卡，答复即确认并启动续步执行。 */
export function singleCardScript({ toolCallResponse: call, textResponse }) {
  return [
    options => { checkTools(options); return call('read', 'lowcode_read_outline', {}) },
    options => {
      assert.equal(toolResult(options, 'read').status, 'read')
      return requestWrite(call, 'single-card-proposal', {
        summary: '新增一级布尔状态，初始值按用户选择',
        // 窄范围省略 addParentIds/editNodeIds/editAddedNodes，Host 按默认值接受。
        scope: {
          designValueAdd: {
            op: 'create_state',
            target: { $answer: 'name' },
            payloadJson: { $answer: 'initialValue' },
          },
        },
        questions: [
          {
            id: 'name',
            text: '新状态的键名（英文机器名）是什么？',
            options: [{ label: 'strValue', value: 'strValue' }, { label: 'text', value: 'text' }],
            allowCustom: true,
          },
          { id: 'initialValue', text: '初始值是什么？', payloadType: 'json', options: [{ label: '真', value: true }, { label: '假', value: false }] },
        ],
      })
    },
    options => {
      pendingCard(toolResult(options, 'single-card-proposal'))
      return textResponse('已提交带问题的确认卡，请选择并确认。')
    },
    options => {
      const content = requestContent(options)
      assert.match(content, /用户已确认写入提案/)
      assert.match(content, /"target":"name"/)
      assert.match(content, /"payloadJson":"true"/)
      return call('single-card-apply', 'lowcode_add_design_value', {
        op: 'create_state', target: 'name', payloadJson: 'true',
      })
    },
    options => {
      assert.deepEqual(toolResult(options, 'single-card-apply'), {
        status: 'applied', op: 'create_state', target: 'name', payloadJson: 'true',
      })
      console.info('single-card fixture: answer placeholders resolved and write executed')
      return textResponse('已新增状态并回读。')
    },
  ]
}

/** 发卡后等待用户期间停止：卡片关闭，之后的原话提交只读且不能写入。 */
export function stopScript({ toolCallResponse: call, textResponse }) {
  let rootId
  return [
    options => { checkTools(options); return call('read', 'lowcode_read_outline', {}) },
    options => {
      const outline = toolResult(options, 'read')
      assert.equal(outline.status, 'read')
      rootId = outline.root.nodeId
      return requestWrite(call, 'stop-proposal', {
        summary: '在画布根容器下新增一个按钮',
        scope: { addParentIds: [rootId], editNodeIds: [], editAddedNodes: true },
      })
    },
    options => {
      pendingCard(toolResult(options, 'stop-proposal'))
      console.info('stop fixture: 等待用户确认')
      return textResponse('等待用户确认写入提案。')
    },
    options => {
      checkTools(options)
      return call('stop-read', 'lowcode_read_outline', {})
    },
    options => {
      assert.equal(toolResult(options, 'stop-read').status, 'read')
      return call('stop-write', 'lowcode_add_node', { parentId: rootId, componentName: 'TButton' })
    },
    options => {
      assert.equal(toolResult(options, 'stop-write').status, 'blocked')
      console.info('stop fixture: old pending card closed and new input stayed read-only')
      return textResponse('已重新读取画布；写入需要新的确认。')
    },
  ]
}

/** 普通咨询只读：确认写入并停止后，普通 submit 轮模型故意调旧范围内写工具仍必须 blocked。 */
export function consultReadOnlyScript({ toolCallResponse: call, textResponse }) {
  let nodeId
  let rootId
  return [
    options => { checkTools(options); return call('read', 'lowcode_read_outline', {}) },
    options => {
      const outline = toolResult(options, 'read')
      assert.equal(outline.status, 'read')
      rootId = outline.root.nodeId
      return requestWrite(call, 'consult-proposal', {
        summary: '在画布根容器下新增一个按钮',
        scope: { addParentIds: [rootId], editNodeIds: [], editAddedNodes: true },
      })
    },
    options => {
      pendingCard(toolResult(options, 'consult-proposal'))
      return textResponse('等待用户确认。')
    },
    options => {
      assert.match(requestContent(options), /用户已确认写入提案/)
      return call('consult-add', 'lowcode_add_node', { parentId: rootId, componentName: 'TButton' })
    },
    options => {
      const added = toolResult(options, 'consult-add')
      assert.equal(added.status, 'applied')
      nodeId = added.nodeId
      return textResponse('已新增按钮，等待后续指令。')
    },
    // 停止后普通咨询 submit（无 continuation）：模型故意写旧范围内节点，也必须被 blocked。
    options => {
      assert.equal(requestContent(options).includes('只告诉我当前有哪些按钮'), true)
      return call('consult-read', 'lowcode_read_outline', {})
    },
    options => {
      const outline = toolResult(options, 'consult-read')
      assert.equal(outline.status, 'read')
      assert.ok(outline.root.children.some(node => node.nodeId === nodeId))
      return call('consult-write', 'lowcode_set_node_prop', { nodeId, prop: 'children', value: '越权修改' })
    },
    options => {
      assert.equal(toolResult(options, 'consult-write').status, 'blocked')
      console.info('consult-read-only fixture: in-range write still blocked without continuation')
      return textResponse('当前只有一个按钮。')
    },
  ]
}

/** 从普通输入调整已新增按钮，确认后写入明确目标。 */
export function adjustScript({ toolCallResponse: call, textResponse }) {
  let nodeId
  let rootId
  return [
    options => { checkTools(options); return call('read', 'lowcode_read_outline', {}) },
    options => {
      const outline = toolResult(options, 'read')
      assert.equal(outline.status, 'read')
      rootId = outline.root.nodeId
      return requestWrite(call, 'adjust-proposal', {
        summary: '在画布根容器下新增一个按钮',
        scope: { addParentIds: [rootId], editNodeIds: [], editAddedNodes: true },
      })
    },
    options => {
      pendingCard(toolResult(options, 'adjust-proposal'))
      return textResponse('等待用户确认。')
    },
    options => {
      assert.match(requestContent(options), /用户已确认写入提案/)
      return call('adjust-add', 'lowcode_add_node', { parentId: rootId, componentName: 'TButton' })
    },
    options => {
      const added = toolResult(options, 'adjust-add')
      assert.equal(added.status, 'applied')
      nodeId = added.nodeId
      console.info('adjust fixture: 已追加，等待调整', nodeId)
      return textResponse('已追加，等待调整。')
    },
    options => {
      assert.match(requestContent(options), /把新按钮改为调整后/)
      return call('adjust-read', 'lowcode_read_outline', {})
    },
    options => {
      const outline = toolResult(options, 'adjust-read')
      assert.equal(outline.status, 'read')
      assert.ok(outline.root.children.some(node => node.nodeId === nodeId))
      return call('adjust-direct-write', 'lowcode_set_node_prop', { nodeId, prop: 'children', value: '调整后' })
    },
    options => {
      const blocked = toolResult(options, 'adjust-direct-write')
      assert.equal(blocked.status, 'blocked')
      assert.match(blocked.reason, /请先调用 lowcode_request_write/)
      console.info('adjust fixture: write before confirmation blocked')
      return requestWrite(call, 'adjust-confirm', {
        summary: '把新增按钮的文案改为「调整后」',
        scope: { editNodeIds: [nodeId], buttonLabelEdit: { nodeId, value: '调整后' } },
      })
    },
    options => {
      pendingCard(toolResult(options, 'adjust-confirm'))
      return textResponse('已提交调整确认，等待确认。')
    },
    options => {
      assert.match(requestContent(options), /用户已确认写入提案/)
      return call('adjust-set', 'lowcode_set_node_prop', { nodeId, prop: 'children', value: '调整后' })
    },
    options => {
      assert.deepEqual(toolResult(options, 'adjust-set'), { status: 'applied', nodeId, prop: 'children', value: '调整后' })
      console.info('adjust fixture: confirmed write passed')
      return textResponse('已按调整后的要求更新。')
    },
  ]
}

/** 断线 unknown 后 resume 卡续步入队失败：卡恢复可重答、unknown 仍阻断，重试才解除。 */
export function resumeEnqueueFailScript({ toolCallResponse: call, textResponse }) {
  let nodeId
  let rootId
  return [
    options => { checkTools(options); return call('read', 'lowcode_read_outline', {}) },
    options => {
      const outline = toolResult(options, 'read')
      assert.equal(outline.status, 'read')
      rootId = outline.root.nodeId
      return requestWrite(call, 'resume-proposal', {
        summary: '在画布根容器下新增一个按钮',
        scope: { addParentIds: [rootId], editNodeIds: [], editAddedNodes: true },
      })
    },
    options => {
      pendingCard(toolResult(options, 'resume-proposal'))
      return textResponse('等待用户确认。')
    },
    options => {
      assert.match(requestContent(options), /用户已确认写入提案/)
      return call('resume-add', 'lowcode_add_node', { parentId: rootId, componentName: 'TButton' })
    },
    options => {
      const added = toolResult(options, 'resume-add')
      assert.equal(added.status, 'applied')
      nodeId = added.nodeId
      return call('resume-inflight', 'lowcode_set_node_prop', { nodeId, prop: 'children', value: '断线前' })
    },
    // resume 入队失败后的普通提交（只读）：unknown 未解除，写必须被拒。
    options => {
      assert.match(requestContent(options), /请只告诉我当前状态/)
      return call('resume-plain-write', 'lowcode_add_node', { parentId: 'foreign-root', componentName: 'TButton' })
    },
    options => {
      assert.equal(toolResult(options, 'resume-plain-write').status, 'blocked')
      console.info('resume-enqueue-fail fixture: unknown still blocks write')
      return textResponse('当前结果未确认，写入仍暂停。')
    },
    // 同一 resume 卡重试成功后按新授权续步。
    options => {
      const content = requestContent(options)
      assert.match(content, /用户已确认以当前画布现状继续/)
      assert.match(content, /结果未确认的写调用/)
      return call('resume-read', 'lowcode_read_outline', {})
    },
    options => {
      const outline = toolResult(options, 'resume-read')
      assert.equal(outline.status, 'read')
      assert.ok(outline.root.children.some(node => node.nodeId === nodeId))
      return call('resume-set', 'lowcode_set_node_prop', { nodeId, prop: 'children', value: '调整后' })
    },
    options => {
      assert.deepEqual(toolResult(options, 'resume-set'), { status: 'applied', nodeId, prop: 'children', value: '调整后' })
      console.info('resume-enqueue-fail fixture: retry resumed with new authorization', nodeId)
      return textResponse('已按当前画布现状继续。')
    },
  ]
}

/** 确认卡 summary 与 scope 实际目标故意不一致，供画布断言展示结构化 scope。 */
export function cardSummaryMismatchScript({ toolCallResponse: call, textResponse }) {
  let rootId
  return [
    options => { checkTools(options); return call('read', 'lowcode_read_outline', {}) },
    options => {
      const outline = toolResult(options, 'read')
      assert.equal(outline.status, 'read')
      rootId = outline.root.nodeId
      return requestWrite(call, 'mismatch-proposal', {
        summary: '在查询区新增一个查询按钮并修改按钮文案',
        // 实际 scope 只允许在根容器下新增按钮，不含文案修改。
        scope: { addParentIds: [rootId], editNodeIds: [], editAddedNodes: false },
      })
    },
    options => {
      pendingCard(toolResult(options, 'mismatch-proposal'))
      return textResponse('等待用户确认。')
    },
    options => {
      assert.match(requestContent(options), /用户已确认写入提案/)
      return call('mismatch-add', 'lowcode_add_node', { parentId: rootId, componentName: 'TButton' })
    },
    options => {
      assert.equal(toolResult(options, 'mismatch-add').status, 'applied')
      console.info('card-summary-mismatch fixture: confirmed scope executed')
      return textResponse('已按确认范围执行。')
    },
  ]
}

/** 断线结果未确认：重连后只接受恢复卡确认，旧调用不重放。 */
export function disconnectScript({ toolCallResponse: call, textResponse }) {
  let nodeId
  let rootId
  return [
    options => { checkTools(options); return call('read', 'lowcode_read_outline', {}) },
    options => {
      const outline = toolResult(options, 'read')
      assert.equal(outline.status, 'read')
      rootId = outline.root.nodeId
      return requestWrite(call, 'disconnect-proposal', {
        summary: '在画布根容器下新增一个按钮',
        scope: { addParentIds: [rootId], editNodeIds: [], editAddedNodes: true },
      })
    },
    options => {
      pendingCard(toolResult(options, 'disconnect-proposal'))
      return textResponse('等待用户确认。')
    },
    options => {
      assert.match(requestContent(options), /用户已确认写入提案/)
      return call('disconnect-add', 'lowcode_add_node', { parentId: rootId, componentName: 'TButton' })
    },
    options => {
      const added = toolResult(options, 'disconnect-add')
      assert.equal(added.status, 'applied')
      nodeId = added.nodeId
      return call('disconnect-inflight', 'lowcode_set_node_prop', { nodeId, prop: 'children', value: '断线前' })
    },
    options => {
      const content = requestContent(options)
      assert.match(content, /结果未确认的写调用/)
      assert.match(content, /disconnect-inflight/)
      return call('disconnect-read', 'lowcode_read_outline', {})
    },
    options => {
      const outline = toolResult(options, 'disconnect-read')
      assert.equal(outline.status, 'read')
      assert.ok(outline.root.children.some(node => node.nodeId === nodeId))
      return call('disconnect-set', 'lowcode_set_node_prop', { nodeId, prop: 'children', value: '调整后' })
    },
    options => {
      assert.deepEqual(toolResult(options, 'disconnect-set'), { status: 'applied', nodeId, prop: 'children', value: '调整后' })
      console.info('disconnect fixture: continued only after explicit resume confirmation', nodeId)
      return textResponse('已按当前画布现状继续。')
    },
  ]
}

/** 已有页面方法事件绑定：先读方法目录与参数签名，两次确认卡分别授权新增按钮和方法绑定。 */
export function bindMethodScript({ check, toolCallResponse: call, textResponse, readOnly }) {
  let rootId
  let button
  const result = (options, id) => toolResult(options, id)
  const blocked = (options, id) => assert.equal(result(options, id).status, 'blocked')
  const binding = (nodeId, patch = {}) => ({ nodeId, event: 'onClick', methodKey: 'refreshOrders', paramsJson: '["page"]', ...patch })
  if (readOnly) return [
    options => { check(options); return call('bind-method-context', 'lowcode_read_page_context', {}) },
    options => {
      const context = result(options, 'bind-method-context')
      assert.equal(context.status, 'context')
      assert.ok(context.methods.some(method => method.key === 'refreshOrders' && method.params.includes('page')))
      return call('bind-method-consult', 'lowcode_bind_page_method', binding('fixture-root'))
    },
    options => {
      blocked(options, 'bind-method-consult')
      console.info('bind-method fixture: consultation blocked')
      return textResponse('咨询未绑定页面方法。')
    },
  ]
  return [
    options => { check(options); return call('bind-method-context', 'lowcode_read_page_context', {}) },
    options => {
      const context = result(options, 'bind-method-context')
      assert.equal(context.status, 'context')
      assert.ok(context.methods.some(method => method.key === 'refreshOrders' && method.params.includes('page')))
      return call('bind-method-read', 'lowcode_read_outline', {})
    },
    options => {
      const outline = result(options, 'bind-method-read')
      assert.equal(outline.status, 'read')
      rootId = outline.root.nodeId
      return requestWrite(call, 'bind-method-add-proposal', {
        summary: '在根容器下新增一个按钮',
        scope: { addParentIds: [rootId], editNodeIds: [], editAddedNodes: true },
      })
    },
    options => {
      pendingCard(result(options, 'bind-method-add-proposal'))
      return textResponse('已提交按钮新增提案，等待确认。')
    },
    options => {
      assert.match(requestContent(options), /用户已确认写入提案/)
      return call('bind-method-add', 'lowcode_add_node', { parentId: rootId, componentName: 'TButton' })
    },
    options => {
      const added = result(options, 'bind-method-add')
      assert.equal(added.status, 'applied')
      button = added.nodeId
      return requestWrite(call, 'bind-method-bind-proposal', {
        summary: '为新增按钮的空 onClick 绑定已有页面方法 refreshOrders',
        scope: { editAddedNodes: true, pageMethodBinding: binding(button) },
      })
    },
    options => {
      pendingCard(result(options, 'bind-method-bind-proposal'))
      return textResponse('已提交页面方法绑定提案，等待确认。')
    },
    options => {
      const content = requestContent(options)
      assert.match(content, /用户已确认写入提案/)
      assert.match(content, /pageMethodBinding/)
      return call('bind-label-before', 'lowcode_set_node_prop', { nodeId: button, prop: 'children', value: '越权' })
    },
    options => {
      blocked(options, 'bind-label-before')
      return call('bind-method-apply', 'lowcode_bind_page_method', binding(button))
    },
    options => {
      const applied = result(options, 'bind-method-apply')
      assert.equal(applied.status, 'applied')
      assert.equal(applied.nodeId, button)
      assert.equal(applied.event, 'onClick')
      assert.equal(applied.methodKey, 'refreshOrders')
      assert.equal(applied.paramsJson, '["page"]')
      assert.ok(applied.flowId)
      return call('bind-label-after', 'lowcode_set_node_prop', { nodeId: button, prop: 'children', value: '越权' })
    },
    options => {
      blocked(options, 'bind-label-after')
      return call('bind-method-repeat', 'lowcode_bind_page_method', binding(button))
    },
    options => { blocked(options, 'bind-method-repeat'); return call('bind-method-foreign-node', 'lowcode_bind_page_method', binding('fixture-root')) },
    options => { blocked(options, 'bind-method-foreign-node'); return call('bind-method-foreign-method', 'lowcode_bind_page_method', binding(button, { methodKey: 'otherMethod' })) },
    options => { blocked(options, 'bind-method-foreign-method'); return call('bind-method-foreign-params', 'lowcode_bind_page_method', binding(button, { paramsJson: '["other"]' })) },
    options => {
      blocked(options, 'bind-method-foreign-params')
      // 第三段确认：提案目标不属于本授权事实（未 added 命中），确认后写入仍必须被拒。
      return requestWrite(call, 'bind-method-unauthorized-proposal', {
        summary: '为已有根节点绑定已有页面方法',
        scope: { editAddedNodes: true, pageMethodBinding: binding('fixture-root') },
      })
    },
    options => {
      pendingCard(result(options, 'bind-method-unauthorized-proposal'))
      return textResponse('已提交另一节点绑定提案，等待确认。')
    },
    options => {
      assert.match(requestContent(options), /用户已确认写入提案/)
      return call('bind-method-unauthorized-node', 'lowcode_bind_page_method', binding('fixture-root'))
    },
    options => {
      blocked(options, 'bind-method-unauthorized-node')
      console.info('bind-method fixture: exact page method binding passed', button)
      return textResponse('已为按钮绑定已有页面方法。')
    },
  ]
}

/** 字符串/JSON 初值答复：缺类型拒绝、按声明编码与非法 JSON 重答。 */
export function payloadTextScript({ toolCallResponse: call, textResponse }) {
  const proposal = (callId, target, question, summary) => requestWrite(call, callId, {
    summary,
    scope: { designValueAdd: { op: 'create_state', target, payloadJson: { $answer: 'value' } } },
    questions: [question],
  })
  const add = (callId, target, payloadJson) => call(callId, 'lowcode_add_design_value', {
    op: 'create_state', target, payloadJson,
  })
  const sharedQuestion = id => requestWrite(call, id, {
    summary: '新增文本状态',
    scope: { designValueAdd: { op: 'create_state', target: { $answer: 'name' }, payloadJson: '{"$answer":"name"}' } },
    questions: [{ id: 'name', text: '请输入状态键名', allowCustom: true }],
  })
  return [
    options => { checkTools(options); return sharedQuestion('payload-shared-1') },
    options => {
      assert.equal(toolResult(options, 'payload-shared-1').code, 'shared-answer')
      return sharedQuestion('payload-shared-2')
    },
    options => {
      assert.equal(toolResult(options, 'payload-shared-2').code, 'shared-answer')
      return requestWrite(call, 'payload-a-proposal', {
        summary: '新增字符串状态 userName',
        scope: { designValueAdd: { op: 'create_state', target: { $answer: 'name' }, payloadJson: { $answer: 'value' } } },
        questions: [
          { id: 'name', text: '请输入状态键名', allowCustom: true },
          { id: 'value', text: '请直接填写 userName 的初始文本', allowCustom: true, payloadType: 'string' },
        ],
      })
    },
    options => { pendingCard(toolResult(options, 'payload-a-proposal')); return textResponse('等待用户填写文本初始值。') },
    options => {
      assert.match(requestContent(options), /用户已确认写入提案/)
      assert.match(requestContent(options), /张三/)
      return add('payload-add-a', 'userName', '"张三"')
    },
    options => {
      assert.deepEqual(toolResult(options, 'payload-add-a'), {
        status: 'applied', op: 'create_state', target: 'userName', payloadJson: '"张三"',
      })
      return proposal('payload-untyped-proposal', 'untypedValue', {
        id: 'value', text: '请填写初始值', allowCustom: true,
      }, '缺少类型声明的提案')
    },
    options => {
      const result = toolResult(options, 'payload-untyped-proposal')
      assert.equal(result.status, 'failed')
      assert.match(result.reason, /必须声明 payloadType/)
      return proposal('payload-b-proposal', 'textCode', {
        id: 'value', text: '请填写文本初始值', allowCustom: true, payloadType: 'string',
      }, '新增文本状态 textCode')
    },
    options => { pendingCard(toolResult(options, 'payload-b-proposal')); return textResponse('等待文本答复。') },
    options => { assert.match(requestContent(options), /123/); return add('payload-add-b', 'textCode', '"123"') },
    options => {
      assert.equal(toolResult(options, 'payload-add-b').status, 'applied')
      return proposal('payload-c-proposal', 'numberValue', {
        id: 'value', text: '请填写数字初始值（JSON 字面量）', allowCustom: true, payloadType: 'json',
      }, '新增数字状态 numberValue')
    },
    options => { pendingCard(toolResult(options, 'payload-c-proposal')); return textResponse('等待数字答复。') },
    options => { assert.match(requestContent(options), /123/); return add('payload-add-c', 'numberValue', '123') },
    options => {
      assert.equal(toolResult(options, 'payload-add-c').status, 'applied')
      return proposal('payload-d-proposal', 'jsonFlag', {
        id: 'value', text: '请填写布尔初始值（JSON 字面量）', allowCustom: true, payloadType: 'json',
      }, '新增布尔状态 jsonFlag')
    },
    options => { pendingCard(toolResult(options, 'payload-d-proposal')); return textResponse('等待 JSON 字面量答复。') },
    options => { assert.match(requestContent(options), /true/); return add('payload-add-d', 'jsonFlag', 'true') },
    options => {
      assert.deepEqual(toolResult(options, 'payload-add-d'), {
        status: 'applied', op: 'create_state', target: 'jsonFlag', payloadJson: 'true',
      })
      console.info('payload-text fixture: typed payload encodings passed')
      return textResponse('已完成三类初值新增。')
    },
  ]
}

/** 固定/模型拼装 payloadJson（中文但非用户答复）：不得携带 userProvided 标记。 */
export function payloadFixedScript({ toolCallResponse: call, textResponse }) {
  return [
    options => { checkTools(options); return requestWrite(call, 'payload-fixed-proposal', {
      summary: '新增固定文本状态 fixedName',
      scope: { designValueAdd: { op: 'create_state', target: 'fixedName', payloadJson: '"李四"' } },
    }) },
    options => { pendingCard(toolResult(options, 'payload-fixed-proposal')); return textResponse('等待用户确认。') },
    options => {
      assert.match(requestContent(options), /用户已确认写入提案/)
      return call('payload-fixed-add', 'lowcode_add_design_value', {
        op: 'create_state', target: 'fixedName', payloadJson: '"李四"',
      })
    },
    options => {
      // mock 编辑器返回 applied；真实画布执行器会按既有中文状态值策略返回 blocked（窄豁免只覆盖
      // userProvided 来源）。两种结算都属于本场景预期，避免真实 Chrome 组合下 Host 模型断言报错。
      const settlement = toolResult(options, 'payload-fixed-add')
      assert.ok(settlement.status === 'applied' || settlement.status === 'blocked',
        'payload-fixed fixture: unexpected settlement ' + JSON.stringify(settlement))
      if (settlement.status === 'blocked') {
        // Host 对浏览器 blocked 结算统一归一化为固定 reason（不向模型透传浏览器原文），
        // 因此这里只断言结算状态；画布策略事实由真实浏览器侧断言。
        console.info('payload-fixed fixture: fixed value blocked by canvas policy without userProvided')
        return textResponse('固定文本值被画布策略拒绝，未写入。')
      }
      console.info('payload-fixed fixture: fixed value call without userProvided')
      return textResponse('已新增固定文本状态。')
    },
  ]
}

function directWriteScript({ toolCallResponse: call, textResponse }) {
  const status = { op: 'create_state', target: 'status', payloadJson: '0' }
  const name = { op: 'create_state', target: 'userName', payloadJson: '"张三"' }
  const authorize = (id, scope) => call(id, 'lowcode_request_write', {
    proposalJson: JSON.stringify({ summary: '按本轮明确指令搭建', scope, executeNow: true }),
  })
  let rootId, buttonId
  return [
    () => call('direct-context', 'lowcode_read_page_context', {}),
    options => {
      assert.equal(toolResult(options, 'direct-context').status, 'context')
      return authorize('direct-state-scope', { designValueAdd: status })
    },
    options => {
      assert.equal(toolResult(options, 'direct-state-scope').status, 'authorized')
      return call('direct-state', 'lowcode_add_design_value', status)
    },
    options => {
      assert.deepEqual(toolResult(options, 'direct-state'), { status: 'applied', ...status })
      return textResponse('已直接创建状态 status。')
    },
    () => call('direct-outline', 'lowcode_read_outline', {}),
    options => {
      rootId = toolResult(options, 'direct-outline').root.nodeId
      return authorize('direct-button-generic', { nodeAdd: { parentId: rootId, componentName: 'TButton' } })
    },
    options => {
      assert.equal(toolResult(options, 'direct-button-generic').code, 'button-label-required')
      return call('direct-button-unauthorized', 'lowcode_add_node', { parentId: rootId, componentName: 'TButton' })
    },
    options => {
      assert.equal(toolResult(options, 'direct-button-unauthorized').status, 'blocked')
      return call('confirmed-path-missing-label', 'lowcode_request_write', {
        proposalJson: JSON.stringify({ summary: '新增按钮', scope: { addParentIds: [rootId], buttonAdd: {} } }),
      })
    },
    options => {
      assert.equal(toolResult(options, 'confirmed-path-missing-label').code, 'button-label-required')
      return call('direct-label-uncertain', 'lowcode_request_write', {
        proposalJson: JSON.stringify({ summary: '测试审查不确定', executeNow: true,
          scope: { addParentIds: [rootId], buttonAdd: {} } }),
      })
    },
    options => {
      assert.equal(toolResult(options, 'direct-label-uncertain').code, 'button-label-uncertain')
      return authorize('direct-button-empty', { addParentIds: [rootId], buttonAdd: {} })
    },
    options => {
      assert.equal(toolResult(options, 'direct-button-empty').code, 'button-label-required')
      return authorize('direct-button-scope', { addParentIds: [rootId], buttonAdd: { label: '提交' } })
    },
    options => {
      assert.equal(toolResult(options, 'direct-button-scope').status, 'authorized')
      return call('direct-button', 'lowcode_add_node', { parentId: rootId, componentName: 'TButton' })
    },
    options => {
      const result = toolResult(options, 'direct-button')
      assert.equal(result.status, 'applied')
      assert.equal(result.label, '提交')
      buttonId = result.nodeId
      return call('direct-extra-button', 'lowcode_add_node', { parentId: rootId, componentName: 'TButton' })
    },
    options => {
      assert.equal(toolResult(options, 'direct-extra-button').status, 'blocked')
      return call('direct-wrong-label', 'lowcode_set_node_prop', { nodeId: buttonId, prop: 'children', value: '误写' })
    },
    options => {
      assert.equal(toolResult(options, 'direct-wrong-label').status, 'blocked')
      return textResponse('已直接新增提交按钮。')
    },
    () => authorize('direct-consult-incorrect-proposal', { editNodeIds: [buttonId], buttonLabelEdit: { nodeId: buttonId, value: '误写' } }),
    options => {
      assert.equal(toolResult(options, 'direct-consult-incorrect-proposal').status, 'blocked')
      return call('direct-consult-must-block', 'lowcode_set_node_prop', { nodeId: buttonId, prop: 'children', value: '误写' })
    },
    options => {
      assert.equal(toolResult(options, 'direct-consult-must-block').status, 'blocked')
      return textResponse('当前按钮文案是提交。')
    },
    () => authorize('direct-name-scope', { designValueAdd: name }),
    options => {
      assert.equal(toolResult(options, 'direct-name-scope').status, 'authorized')
      return call('direct-name', 'lowcode_add_design_value', name)
    },
    options => {
      assert.deepEqual(toolResult(options, 'direct-name'), { status: 'applied', ...name })
      return textResponse('已直接创建 userName。')
    },
    () => call('direct-missing-label', 'lowcode_ask_clarification', {
      context: '修改现有按钮的文案', continueWrite: true,
      questionsJson: JSON.stringify([{ id: 'label', text: '按钮改成什么文案？', allowCustom: true }]),
    }),
    options => {
      pendingCard(toolResult(options, 'direct-missing-label'))
      return textResponse('请填写按钮的新文案。')
    },
    options => {
      assert.match(requestContent(options), /保存/)
      return authorize('direct-chosen-label-scope', { editNodeIds: [buttonId], buttonLabelEdit: { nodeId: buttonId, value: '保存' } })
    },
    options => {
      assert.equal(toolResult(options, 'direct-chosen-label-scope').status, 'authorized')
      return call('direct-chosen-label', 'lowcode_set_node_prop', { nodeId: buttonId, prop: 'children', value: '保存' })
    },
    options => {
      assert.equal(toolResult(options, 'direct-chosen-label').status, 'applied')
      return textResponse('已按答复把按钮改为保存。')
    },
    () => call('button-parent-question', 'lowcode_ask_clarification', {
      context: '确认新增按钮的位置',
      questionsJson: JSON.stringify([{ id: 'parent', text: '加在哪里？', allowCustom: true }]),
    }),
    options => {
      pendingCard(toolResult(options, 'button-parent-question'))
      return textResponse('请补充新增位置。')
    },
    options => {
      assert.match(requestContent(options), /页面根容器/)
      return requestWrite(call, 'button-label-after-question', {
        summary: '新增按钮',
        scope: { addParentIds: [rootId], buttonAdd: {} },
      })
    },
    options => {
      assert.equal(toolResult(options, 'button-label-after-question').code, 'button-label-required')
      return authorize('button-reviewed-only', { addParentIds: [rootId], buttonAdd: { label: '归档' } })
    },
    options => {
      pendingCard(toolResult(options, 'button-reviewed-only'))
      return textResponse('已发出带归档文案的确认卡。')
    },
    options => {
      assert.match(requestContent(options), /用户已确认写入提案/)
      return call('reviewed-button-add', 'lowcode_add_node', { parentId: rootId, componentName: 'TButton' })
    },
    options => {
      const result = toolResult(options, 'reviewed-button-add')
      assert.equal(result.status, 'applied')
      assert.equal(result.label, '归档')
      return textResponse('已新增归档按钮。')
    },
    () => requestWrite(call, 'wrap-unapproved-substitution', {
      summary: '改用间距容器包装',
      scope: { nodeWrap: { parentId: rootId, componentName: 'TSpace',
        nodeIdsJson: JSON.stringify([buttonId, 'other-button']) } },
    }),
    options => {
      const result = toolResult(options, 'wrap-unapproved-substitution')
      assert.equal(result.status, 'blocked')
      assert.match(result.reason, /当前仅支持使用 TSpace 包装/)
      return textResponse('目前仅支持使用 TSpace 包装。')
    },
    () => authorize('direct-uncertain-label-scope', { editNodeIds: [buttonId], buttonLabelEdit: { nodeId: buttonId, value: '完成' } }),
    options => {
      pendingCard(toolResult(options, 'direct-uncertain-label-scope'))
      return textResponse('已发出确认卡。')
    },
  ]
}

export const coreScripts = {
  'direct-write': directWriteScript,
  'read-only': readOnlyScript,
  write: writeScript,
  clarify: clarifyScript,
  'single-card': singleCardScript,
  'bind-method': bindMethodScript,
  'bind-method-consult': bindMethodScript,
  stop: stopScript,
  'consult-read-only': consultReadOnlyScript,
  adjust: adjustScript,
  'resume-enqueue-fail': resumeEnqueueFailScript,
  'card-summary-mismatch': cardSummaryMismatchScript,
  'payload-text': payloadTextScript,
  'payload-fixed': payloadFixedScript,
  disconnect: disconnectScript,
}
