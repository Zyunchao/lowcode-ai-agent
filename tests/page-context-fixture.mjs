import assert from 'node:assert/strict'

export const extraMarker = 'fixture-extra-must-not-appear'
export const expectedContext = {
  status: 'context',
  dataObjects: [{ key: 'orders', label: '订单', type: 'PAGE', fields: [{ key: 'orderNo', label: '单号', type: 'string' }] }],
  state: [{ key: 'status', type: 'string' }],
  dataSets: [{ key: 'ordersData', fields: [{ key: 'orderNo', type: 'string' }] }],
  methods: [{ key: 'refreshOrders', label: '刷新', params: ['page'] }],
  vueContext: {
    computed: [{ key: 'summary', writable: true }],
    watch: [{ key: 'status', deep: false, immediate: true }],
    inject: [{ key: 'theme', from: 'sharedTheme' }],
    provide: [{ key: 'localTheme' }], provideMode: 'object',
    lifeCycles: [{ key: 'mounted' }],
  },
}

export const untrustedContext = {
  ...expectedContext, login: extraMarker, schema: extraMarker,
  dataObjects: [{
    ...expectedContext.dataObjects[0], id: extraMarker,
    fields: [{ ...expectedContext.dataObjects[0].fields[0], defaultValue: extraMarker }],
  }],
  state: [{ ...expectedContext.state[0], value: extraMarker }],
  dataSets: [{ ...expectedContext.dataSets[0], records: [extraMarker],
    fields: [{ ...expectedContext.dataSets[0].fields[0], label: extraMarker }] }],
  methods: [{ ...expectedContext.methods[0], source: extraMarker, credentials: extraMarker }],
  vueContext: {
    ...expectedContext.vueContext,
    computed: [{ ...expectedContext.vueContext.computed[0], source: extraMarker }],
    watch: [{ ...expectedContext.vueContext.watch[0], handler: extraMarker }],
    inject: [{ ...expectedContext.vueContext.inject[0], default: extraMarker }],
    provide: [{ ...expectedContext.vueContext.provide[0], value: extraMarker }],
    lifeCycles: [{ ...expectedContext.vueContext.lifeCycles[0], source: extraMarker }],
  },
}

/** 在实际模型适配器验证目录形状和异常输出边界。 */
export function pageContextScript({ check, toolCallResponse: call, textResponse, browser = false }) {
  const result = (options, callId) => {
    check(options)
    assert.ok(!JSON.stringify(options.messages).includes(extraMarker))
    const message = options.messages.findLast(item => item.role === 'tool' && item.toolCallId === callId)
    assert.ok(message)
    return JSON.parse(message.content.find(part => part.type === 'text').text)
  }
  if (browser) {
    const initial = {
      ...expectedContext,
      dataObjects: [{ ...expectedContext.dataObjects[0],
        fields: [{ ...expectedContext.dataObjects[0].fields[0], type: 'varchar' }] }],
      state: [...expectedContext.state, { key: 'computedState' }],
    }
    return [
      options => { check(options); return call('page-context-first', 'lowcode_read_page_context', {}) },
      options => {
        assert.deepEqual(result(options, 'page-context-first'), initial)
        return textResponse('已读取当前页面的设计态目录。')
      },
      options => {
        assert.ok(!JSON.stringify(options.messages).includes(extraMarker))
        check(options)
        return call('page-context-second', 'lowcode_read_page_context', {})
      },
      options => {
        assert.deepEqual(result(options, 'page-context-second'), {
          ...initial, state: [...initial.state, { key: 'addedByHand', type: 'boolean' }],
          vueContext: { ...initial.vueContext, inject: [{ key: 'locale', from: 'locale' }] },
        })
        console.info('page context fixture: both Designer reads passed')
        return textResponse('已重新读取，目录包含手动新增的状态。')
      },
    ]
  }
  return [
    options => { check(options); return call('page-context-read', 'lowcode_read_page_context', {}) },
    options => {
      assert.deepEqual(result(options, 'page-context-read'), expectedContext)
      return call('page-context-failed', 'lowcode_read_page_context', {})
    },
    options => {
      assert.deepEqual(result(options, 'page-context-failed'), { status: 'failed', reason: '无法读取当前页面设计态目录' })
      console.info('page context fixture: allowed facts received without extra or error fields')
      return textResponse('已读取设计态目录。')
    },
  ]
}
