import assert from 'node:assert/strict'
import test from 'node:test'
import { parseDesignValue } from '../src/lowcode-plugin/design-value.ts'
import { parseEventSequence } from '../src/lowcode-plugin/event-sequence.ts'
import { projectMaterials } from '../src/lowcode-plugin/materials.ts'

const steps = [
  { method: 'state.set', stateKey: 'phase', value: 'ready' },
  { method: 'interaction.message', content: '完成' },
]
const args = { nodeId: 'button', event: 'onClick', stepsJson: JSON.stringify(steps) }
test('顺序事件保持模型明确顺序，拒绝越界动作、脚本和额外字段', () => {
  assert.deepEqual(parseEventSequence(args), args)
  const reverse = { ...args, stepsJson: JSON.stringify([...steps].reverse()) }
  assert.deepEqual(parseEventSequence(reverse), reverse)
  for (const step of [...steps, ...['001', 'true', 'null', ''].map(value => ({ ...steps[0], value }))]) {
    const single = { ...args, stepsJson: JSON.stringify([step]) }
    assert.deepEqual(parseEventSequence(single), single)
  }
  for (const bad of [[], [steps[0], steps[0]],
    [{ ...steps[0], value: '${process.exit()}' }, steps[1]],
    [{ ...steps[0], value: '中文机器值' }, steps[1]],
    [{ ...steps[0], stateKey: '__proto__' }, steps[1]],
    [steps[0], { method: 'vueInsHttp.request', url: '/api' }],
    [steps[0], { ...steps[1], script: 'alert(1)' }],
    [steps[0], { ...steps[1], content: '{{state}}' }]])
    assert.equal(parseEventSequence({ ...args, stepsJson: JSON.stringify(bad) }), undefined)
  assert.equal(parseEventSequence({ ...args, event: 'onChange' }), undefined)
  assert.equal(parseEventSequence({ ...args, authorizationId: 'forged' }), undefined)
  assert.equal(parseEventSequence({ ...args, stepsJson: 'bad JSON' }), undefined)
})
test('布尔分支固定真、假动作，拒绝自定义条件、脚本和缺支', () => {
  const branch = { methodKey: 'canProceed', whenTrue: steps[0], whenFalse: steps[1] }
  const parse = value => parseEventSequence({ ...args, stepsJson: JSON.stringify(value) })
  assert.equal(parse({ whenFalse: steps[1], whenTrue: steps[0], methodKey: 'canProceed' })?.stepsJson, JSON.stringify(branch))
  assert.ok(parse({ ...branch, whenFalse: { ...steps[0], value: 'hold' } }))
  for (const bad of [{ ...branch, condition: 'true' }, { ...branch, whenFalse: undefined },
    { ...branch, methodKey: 'this.check()' }, { ...branch, methodKey: 'constructor' },
    { ...branch, whenTrue: { ...steps[0], value: '${injected}' } }, { ...branch, whenFalse: { method: 'http' } }])
    assert.equal(parse(bad), undefined)
})
test('物料只投影声明且绑定指定组件，拒绝非法字段形状', () => {
  const raw = { status: 'materials', source: 'secret',
    materials: [{ componentName: 'TButton', isContainer: false, snippet: 'secret' }],
    detail: { componentName: 'TButton', props: [{ name: 'theme', defaultValue: 'secret',
      options: [{ label: '主要', value: 'primary', source: 'secret' }] }],
      allowStyle: true, canAddNode: true, slots: [{ name: 'icon', source: 'secret' }],
      styleTargets: [{ id: 'title', label: '标题', selector: 'secret' }],
      events: [{ name: 'onClick', formalParams: ['event'], source: 'secret' }] } }
  assert.ok(!JSON.stringify(projectMaterials(raw, 'TButton')).includes('secret'))
  assert.deepEqual(projectMaterials(raw, 'TButton')?.detail?.styleTargets, [{ id: 'title', label: '标题' }])
  assert.equal(projectMaterials({ ...raw, detail: { ...raw.detail, styleTargets: [{ id: 'title' }] } }, 'TButton'), undefined)
  assert.equal(projectMaterials(raw)?.detail, undefined)
  assert.equal(projectMaterials(raw, 'TInput'), undefined)
  assert.equal(projectMaterials({ ...raw, detail: { ...raw.detail, events: [{ name: 'onClick', formalParams: [1] }] } }, 'TButton'), undefined)
  assert.equal(projectMaterials({ ...raw, materials: [{ componentName: 'TButton' }] }), undefined)
})

test('刷新动作只接收唯一的一级 DataSet 键，支持单步、顺序与分支', () => {
  const reload = { method: 'dataSetOpt.reload', targets: ['orders', 'items'] }
  const parse = (value: unknown) => parseEventSequence({ ...args, stepsJson: JSON.stringify(value) })
  for (const value of [[reload], [reload, steps[1]], [steps[0], reload],
    { methodKey: 'check', whenTrue: reload, whenFalse: steps[1] }])
    assert.equal(parse(value)?.stepsJson, JSON.stringify(value))
  for (const targets of [[], 'orders', ['orders', 'orders'], [null], ['constructor'], ['this.orders'],
    ['__proto__'], ['orders.current'], ['${orders}'], ['orders', '']])
    assert.equal(parse([{ ...reload, targets }]), undefined)
  for (const value of [[reload, reload], [{ ...reload, id: 'x' }], [{ ...reload, method: 'dataSetOpt.deleteOne' }]])
    assert.equal(parse(value), undefined)
})

test('缓存初始化可单用、排序或分支，禁止指定初值、嵌套路径及重复目标', () => {
  const init = { method: 'dataSetOpt.initCurrent', targets: ['draft', 'detail'] }
  const parse = (value: unknown) => parseEventSequence({ ...args, stepsJson: JSON.stringify(value) })
  for (const value of [[init], [steps[0], init], [init, steps[1]],
    { methodKey: 'check', whenTrue: init, whenFalse: steps[1] }])
    assert.equal(parse(value)?.stepsJson, JSON.stringify(value))
  for (const bad of [{ ...init, value: {} }, { ...init, targets: [] }, { ...init, targets: ['draft.current'] },
    { ...init, targets: ['draft', 'draft'] }, { ...init, targets: ['constructor'] }])
    assert.equal(parse([bad]), undefined)
})

test('弹框与元素动作只接收目标节点 ID，拒绝模型指定状态、交互结构和路由', () => {
  const parse = value => parseEventSequence({ ...args, stepsJson: JSON.stringify(value) })
  for (const method of ['modal.open', 'modal.close', 'dom.show', 'dom.hide', 'dom.enable', 'dom.disable']) {
    const step = { method, targetId: 'controlTarget' }
    for (const spec of [[step], [step, steps[1]], { methodKey: 'check', whenTrue: step, whenFalse: steps[1] }])
      assert.equal(parse(spec)?.stepsJson, JSON.stringify(spec))
    for (const bad of [{ ...step, modalBindState: 'foreign' }, { ...step, targets: [] },
      { ...step, targetId: '' }, { ...step, targetId: '${node}' }, { ...step, targetId: null }])
      assert.equal(parse([bad]), undefined)
  }
  assert.equal(parse([{ method: 'nav.toPage', targetId: 'other' }]), undefined)
})

test('普通页面导航只接受目录标识和名称，不允许另传路由或业务参数', () => {
  const target = { method: 'nav.toPage', targetPageId: 'page', targetName: '详情' }
  const parse = step => parseEventSequence({ ...args, stepsJson: JSON.stringify([step]) })
  assert.equal(parse(target)?.stepsJson, JSON.stringify([target]))
  for (const bad of [{ targetName: '' }, { targetPageId: null }, { targetPath: '/custom' },
    { targetUUID: 'x' }, { targetAppId: 'other' }, { query: {} }, { targetName: '${name}' }])
    assert.equal(parse({ ...target, ...bad }), undefined)
})

test('表单与创建关系只接受有序字段和明确的主从字段，禁止 Schema 与覆盖指令', () => {
  const parse = (op, payload) => parseDesignValue({ op, target: 'detail', payloadJson: JSON.stringify(payload) })
  const field = { fieldKey: 'code', label: '编号', type: 'varchar' }
  const form = { parentId: 'root', label: '登记', fields: [field] }
  assert.ok(parse('create_local_form', form))
  for (const fields of [[], [field, field], [{ ...field, schema: {} }], [{ ...field, type: 'function' }]])
    assert.equal(parse('create_local_form', { ...form, fields }), undefined)
  const pair = { mainTable: 'master', mainField: 'code', subField: 'ref' }
  assert.ok(parse('create_relation', pair))
  for (const extra of [{ mainTable: 'detail' }, { mainField: 'a.b' }, { subField: 'constructor' },
    { operation: 'update' }, { operation: 'clear' }, { watch: {} }])
    assert.equal(parse('create_relation', { ...pair, ...extra }), undefined)
})
