import { parseEventSequence } from './event-sequence.ts'
import { projectMaterials } from './materials.ts'
import { randomBytes, randomUUID } from 'node:crypto'
import { mkdir, readFile, writeFile } from 'node:fs/promises'
import { resolve } from 'node:path'
import { pathToFileURL } from 'node:url'
import type { IncomingMessage } from 'node:http'
import { formatAnswers, maxQuestions, parseQuestions, parseReply, validateAnswers, type ParsedReply } from './cards.ts'
import { isDesignValueTarget, parseDesignValue } from './design-value.ts'
import { projectPageContext } from './page-context.ts'
import {
  canvasTools,
  type CanvasAnswer,
  type CanvasBuiltinActions,
  type CanvasAuthorization,
  type CanvasCard,
  type CanvasDownlink,
  type CanvasEditorTool,
  type CanvasDismissValue,
  type CanvasMountTarget,
  type OutlineNode,
  type CanvasMountTargetValue,
  type CanvasPageMethodBinding,
  type CanvasQuestion,
  type CanvasReplyDecision,
  type CanvasReplyValue,
  type CanvasResult,
  type CanvasStopValue,
  type CanvasSubmitValue,
  type CanvasTarget,
  type CanvasTool,
  type CanvasWriteScope,
  type CanvasWriteScopeTemplate,
} from '../canvas-contract.ts'
import { authenticatePlatformUser, parseTarget, type PlatformSession } from './platform.ts'
import { createSessionLifetime } from './session-lifetime.ts'
import { reviewWriteIntent, userSuppliedDesignValue } from './write-intent.ts'

const root = process.env.LOWCODE_DSH_SOURCE!
const load = (file: string) => import(pathToFileURL(resolve(root, file)).href)
const { Remote, RemoteError, TypertRemoteService } = await load('packages/typert/protocol/lib/index.js')
const { defineTool } = await load('packages/core/tools/lib/index.js')
const { installModelSelection } = await load('packages/core/agent/lib/index.js')

export const inject = ['connection', 'connection.authentication', 'remoteAccess', 'sessionController',
  'sessionPersistence', 'agents', 'agentPresets', 'agentDefaultModel', 'tools', 'webServer', 'llm']
/** 画布工作流只暴露低码工具；原生问答工具不进入模型目录。 */
const allowedTools = Object.keys(canvasTools)
const actions = [
  'lowcode/editor', 'lowcode/submit', 'lowcode/stop', 'lowcode/reply', 'lowcode/mountTarget', 'lowcode/dismissCard',
  'session/follow', 'session/events', 'session/state', 'session/projections',
]
const cookieName = 'lowcode_agent'
const grantLifetime = 30 * 60 * 1000
/** 模型可见的卡片工具结果；编辑器不收到这两个工具。 */
const cardTools = new Set<CanvasTool>(['lowcode_ask_clarification', 'lowcode_request_write', 'lowcode_request_page_mount'])
const readTools = new Set<CanvasTool>(['lowcode_read_outline', 'lowcode_read_page_context', 'lowcode_read_materials', 'lowcode_read_builtin_actions'])

/** 一张已确认提案对应的可写范围与已落地事实；同一确认范围可跨轮次沿用。 */
type WriteGrant = {
  summary: string
  scope: CanvasWriteScope
  added: Map<string, string>
  addedButtonId?: string
  addedButtonIds: Set<string>
  stepApplied?: true
  /** 同一直接请求中已结算的普通节点操作，续步仅可编辑实际新增的节点。 */
  completed?: CanvasResult[]
  nodesWrapped?: true
  boundEvents: Set<string>
  createdStates: Set<string>
  designValueAdded: boolean
  mountedPageObject: boolean
  /** 本授权的 designValueAdd.payloadJson 有本轮用户输入出处；供浏览器窄豁免。 */
  userProvidedDesignValue?: true
}
type Authorization = { id: string; inputKey: string; editor: Editor; grant: WriteGrant }
type EditorSettlement = CanvasStopValue['settlements'][number] & {
  /** 模型不可见的 PAGE 挂载结算。 */
  privatePageObject?: true
  /** 下发该命令的工具与参数，用于结果未确认时整理恢复范围。 */
  tool?: CanvasEditorTool
  args?: Record<string, unknown>
  /** 用户已通过恢复卡确认以现状继续。 */
  resumed?: true
}
type PendingCard = {
  card: CanvasCard
  userInputs?: string[]
  /** 纯澄清待定操作的中性描述，随答复一起进入续步输入。 */
  context?: string
  /** 写入提案的原始范围模板，答复时替换占位并重新校验。 */
  template?: CanvasWriteScopeTemplate
  /** 恢复卡对应的未确认调用。 */
  unknownCallIds?: string[]
}
type Editor = {
  id: string
  peer: object
  memory: SessionMemory
  authorization?: Authorization
  directInput?: { requestId: string; userInputs: string[]; reviewOnly?: true }
  stopping: boolean
  admitting: boolean
  cards: Map<string, PendingCard>
  send: (frame: CanvasDownlink) => void
  pending: Map<string, (result: CanvasResult) => void>
}
type SessionMemory = {
  confirmed?: WriteGrant
  settlements: EditorSettlement[]
  /** 最近一次确认/恢复卡 reply 成功后的「当前已确认任务 token」；供用户显式续步 submit 校验。 */
}
type Grant = { sessionId: string; target: CanvasTarget; peer: any; temporary: boolean }

/** 装配低码 tools、平台会话入口和受限编辑器通路。 */
export async function apply(ctx: any) {
  const baseUrl = new URL(process.env.LOWCODE_PLATFORM_URL!)
  if (!['https:', 'http:'].includes(baseUrl.protocol) || baseUrl.username || baseUrl.password)
    throw new Error('LOWCODE_PLATFORM_URL must be an HTTP(S) platform root')
  const directory = resolve(process.env.DSH_HOME!, 'lowcode-session-targets')
  await mkdir(directory, { recursive: true, mode: 0o700 })
  const lifetime = await createSessionLifetime(ctx, directory, installModelSelection)
  const grants = new Map<string, Grant>()
  const grantsByPeer = new WeakMap<object, Grant>()
  const editors = new Map<string, Editor>()
  const memories = new Map<string, SessionMemory>()
  const inputs = new Map<string, Authorization>()
  const active = new Map<string, { turn: number; authorization?: Authorization; directRequestId?: string; pageObjectTurn: boolean }>()
  const scheduleCleanup = (sessionId: string) => lifetime.schedule(sessionId, () => {
    memories.delete(sessionId)
    for (const grant of grants.values()) {
      if (grant.sessionId === sessionId) void grant.peer.dispose()
    }
  })

  const send = (editor: Editor, frame: CanvasDownlink): boolean => {
    try {
      editor.send(frame)
      return true
    } catch {
      return false
    }
  }
  const closeCard = (editor: Editor, cardId: string) => {
    if (!editor.cards.delete(cardId)) return
    send(editor, { type: 'card-closed', cardId })
  }
  /** 关闭待答卡片；结果未确认时保留恢复卡作为唯一解冻入口。 */
  const closeCards = (editor: Editor, keepResume: boolean) => {
    for (const [cardId, pending] of [...editor.cards]) {
      if (keepResume && pending.card.kind === 'resume') continue
      closeCard(editor, cardId)
    }
  }
  const revokeAuthorization = (editor: Editor) => {
    const authorization = editor.authorization
    if (!authorization) return
    editor.authorization = undefined
    inputs.delete(authorization.inputKey)
    send(editor, { type: 'revoked', authorizationId: authorization.id })
  }
  const bindAuthorization = (editor: Editor, sessionId: string, requestId: string, grant: WriteGrant): Authorization => {
    const authorization: Authorization = { id: randomUUID(), inputKey: sessionId + ':' + requestId, editor, grant }
    editor.authorization = authorization
    inputs.set(authorization.inputKey, authorization)
    return authorization
  }
  const unknownSettlements = (memory: SessionMemory) =>
    memory.settlements.filter(item => item.result.status === 'unknown' && !item.resumed)
  const hasUnknown = (memory: SessionMemory) => unknownSettlements(memory).length > 0
  /** 输入已接纳后清理已结算事实，只保留未确认结果供恢复与重连展示。 */
  const pruneSettlements = (memory: SessionMemory) => {
    memory.settlements = memory.settlements.filter(item => item.result.status === 'unknown' && !item.resumed)
  }
  /**
   * 由确认提案建立授权事实，并继承此前已实际落地的节点与状态。
   * @param summary - 面向用户的提案摘要。
   * @param scope - Host 校验后的最终写入范围。
   * @param memory - 当前会话的结算与既有确认。
   */
  const seedGrant = (summary: string, scope: CanvasWriteScope, memory: SessionMemory): WriteGrant => {
    const grant: WriteGrant = {
      summary,
      scope: structuredClone(scope),
      added: new Map(),
      boundEvents: new Set(),
      createdStates: new Set(),
      designValueAdded: false,
      mountedPageObject: false,
      addedButtonIds: new Set(),
    }
    const previous = memory.confirmed
    if (previous) {
      for (const [nodeId, component] of previous.added) grant.added.set(nodeId, component)
      for (const nodeId of previous.boundEvents) grant.boundEvents.add(nodeId)
      for (const stateKey of previous.createdStates) grant.createdStates.add(stateKey)
    }
    for (const settlement of memory.settlements) {
      if (settlement.result.status !== 'applied') continue
      const result = settlement.result as any
      if (settlement.tool === 'lowcode_add_node' && typeof result.nodeId === 'string' && typeof result.componentName === 'string')
        grant.added.set(result.nodeId, result.componentName)
      if (settlement.tool === 'lowcode_bind_message' || settlement.tool === 'lowcode_bind_state_set'
          || settlement.tool === 'lowcode_bind_page_method' || settlement.tool === 'lowcode_bind_event_sequence')
        if (typeof result.nodeId === 'string') grant.boundEvents.add(result.nodeId)
      if (settlement.tool === 'lowcode_add_design_value' && result.op === 'create_state' && typeof result.target === 'string')
        grant.createdStates.add(result.target)
    }
    return grant
  }
  /**
   * 由结果未确认的写命令整理恢复范围：已确认范围为基础，补入实际落点。
   * @param memory - 当前会话的结算与既有确认。
   */
  const buildResumeScope = (memory: SessionMemory): CanvasWriteScope | undefined => {
    const unknown = unknownSettlements(memory)
    if (!unknown.length) return
    const base = memory.confirmed?.scope ?? { addParentIds: [], editNodeIds: [], editAddedNodes: false }
    const scope = structuredClone(base)
    const singleButton = !!scope.buttonAdd
    if (singleButton) {
      // 丢失结算时可能已经消耗新增额度。以现状继续不得重新授予这次新增。
      delete scope.buttonAdd
      scope.addParentIds = []
      scope.editAddedNodes = false
    }
    const addNode = (nodeId: unknown) => {
      if (typeof nodeId !== 'string' || !nodeId.trim() || scope.editNodeIds.includes(nodeId)) return
      scope.editNodeIds.push(nodeId)
    }
    const addParent = (parentId: unknown) => {
      if (typeof parentId !== 'string' || !parentId.trim() || scope.addParentIds.includes(parentId)) return
      scope.addParentIds.push(parentId)
    }
    for (const settlement of memory.settlements) {
      if (settlement.result.status !== 'applied' || settlement.tool !== 'lowcode_add_node') continue
      const result = settlement.result as any
      addNode(result.nodeId)
    }
    for (const settlement of unknown) {
      const args = (settlement.args ?? {}) as Record<string, unknown>
      if (settlement.tool === 'lowcode_bind_message') delete scope.messageOnAddedButton
      if (settlement.tool === 'lowcode_bind_state_set') delete scope.stateChange
      if (settlement.tool === 'lowcode_bind_page_method') delete scope.pageMethodBinding
      if (settlement.tool === 'lowcode_bind_event_sequence') delete scope.eventSequence
      if (settlement.tool === 'lowcode_wrap_nodes') delete scope.nodeWrap
      if (settlement.tool === 'lowcode_move_node') delete scope.nodeMove
      if (settlement.tool === 'lowcode_set_node_appearance') delete scope.nodeAppearance
      if (settlement.tool === 'lowcode_set_node_literal') delete scope.nodeLiteral
      if (settlement.tool === 'lowcode_set_node_prop') addNode(args.nodeId)
      if (settlement.tool === 'lowcode_add_node' && scope.nodeAdd) delete scope.nodeAdd
      else if (settlement.tool === 'lowcode_add_node' && !singleButton) addParent(args.parentId)
    }
    return scope
  }
  /** 结果未确认且没有待答卡时发布恢复卡。 */
  const ensureResumeCard = (editor: Editor) => {
    if (editor.stopping || editor.cards.size) return
    const scope = buildResumeScope(editor.memory)
    if (!scope) return
    const summary = '画布写入结果未确认。确认后将以当前画布现状继续，旧命令不会重放。'
    const card: CanvasCard = { type: 'card', cardId: randomUUID(), kind: 'resume', summary, scope }
    const pending: PendingCard = { card, unknownCallIds: unknownSettlements(editor.memory).map(item => item.callId) }
    editor.cards.set(card.cardId, pending)
    if (!send(editor, card)) editor.cards.delete(card.cardId)
  }
  const publishCard = (editor: Editor, pending: PendingCard, note?: string): string => {
    editor.cards.set(pending.card.cardId, pending)
    if (!send(editor, pending.card)) {
      editor.cards.delete(pending.card.cardId)
      return JSON.stringify({ status: 'failed', reason: '卡片投递失败，请重试。' })
    }
    editor.directInput = undefined
    return JSON.stringify({ status: 'pending', cardId: pending.card.cardId, ...(note && { note }) })
  }
  const settlementsText = (memory: SessionMemory, redact: boolean): string => {
    const entries = memory.settlements.map(({ callId, result, privatePageObject }) =>
      redact || privatePageObject ? { status: result.status } : { callId, result })
    return '前一轮画布工具的实际结算：' + JSON.stringify(entries)
  }

  /** 低码工具执行入口；卡片工具与编辑器工具在这里分流。 */
  const executeTool = async (name: CanvasTool, args: any, exec: any): Promise<string> => {
    const sessionId = exec.agent.session.id
    const editor = editors.get(sessionId)
    if (!editor) return JSON.stringify(modelValueFor(name, { status: 'blocked', reason: '当前没有在线编辑器' }))
    const current = active.get(sessionId)
    const directInput = editor.directInput
    const canContinue = () => !!directInput
      && current?.directRequestId === directInput.requestId && editor.directInput === directInput
      && active.get(sessionId) === current && editors.get(sessionId) === editor
      && !editor.stopping && !editor.cards.size
      && !exec.signal.aborted
    if (name === 'lowcode_ask_clarification' || name === 'lowcode_request_write' || name === 'lowcode_request_page_mount') {
      if (editor.stopping) return JSON.stringify({ status: 'blocked', reason: '正在停止，请等待停止结束后重新读取当前画布。' })
      if (editor.cards.size) return JSON.stringify({ status: 'blocked', reason: '已有待答卡片，请等待用户答复，不要重复发布卡片。' })
      if (name === 'lowcode_request_write' && hasUnknown(editor.memory))
        return JSON.stringify({ status: 'blocked', reason: '画布写入结果未确认，请等待用户通过恢复卡确认以现状继续。' })
      if (name === 'lowcode_ask_clarification') {
        const context = typeof args?.context === 'string' ? args.context.trim() : ''
        if (!context || context.length > 400) return JSON.stringify({ status: 'failed', reason: 'context 需要是不含内部 ID 的原待定操作中性描述。' })
        const questions = parseJsonQuestions(args?.questionsJson)
        if (!questions) return JSON.stringify({ status: 'failed', reason: 'questionsJson 必须是符合契约的 JSON 问题数组。' })
        const continueWrite = args?.continueWrite === true && canContinue() && directInput && !directInput.reviewOnly
          ? await reviewWriteIntent(ctx.llm, exec.agent, directInput.userInputs, { clarification: context }, exec.signal) === 'ALLOW'
          : false
        if (exec.signal.aborted || editors.get(sessionId) !== editor || editor.stopping || editor.cards.size)
          return JSON.stringify({ status: 'blocked', reason: '本轮已停止或有待答问题。' })
        revokeAuthorization(editor)
        const card: CanvasCard = { type: 'card', cardId: randomUUID(), kind: 'clarification', questions,
          ...(continueWrite && { continueWrite: true as const }) }
        return publishCard(editor, { card, context, userInputs: canContinue() ? directInput?.userInputs : undefined })
      }
      if (name === 'lowcode_request_page_mount') {
        if (hasUnknown(editor.memory))
          return JSON.stringify({ status: 'blocked', reason: '画布写入结果未确认，请等待用户通过恢复卡确认以现状继续。' })
        const summary = typeof args?.description === 'string' ? args.description.trim() : ''
        if (!summary || summary.length > 400 || /[\u0000-\u001f]/.test(summary))
          return JSON.stringify({ status: 'failed', reason: 'description 需要是不含内部 ID 的中性中文描述（≤400 字）。' })
        revokeAuthorization(editor)
        const card: CanvasCard = { type: 'card', cardId: randomUUID(), kind: 'mount', summary }
        return publishCard(editor, { card })
      }
      const proposal = parseJsonProposal(args?.proposalJson)
      if (!proposal) return JSON.stringify({ status: 'failed', code: 'invalid-proposal', reason: 'proposalJson 必须是 { summary: string, scope: object, questions?: 数组 } 形式的合法 JSON。' })
      if ('error' in proposal) return JSON.stringify({ status: 'failed', code: 'invalid-questions', reason: proposal.error })
      const questions = proposal.questions ?? []
      const rawAdd = proposal.scope.designValueAdd
      if (isRecord(rawAdd)) {
        const targetQuestion = placeholderOf(rawAdd.target)
        const payloadQuestion = placeholderOf(rawAdd.payloadJson)
        if (targetQuestion && payloadQuestion && targetQuestion.$answer === payloadQuestion.$answer)
          return JSON.stringify({ status: 'failed', code: 'shared-answer', reason: '新增目标键与初值不能共用同一个答复。需要补齐两个值时，用两个不同的问题 ID，分别绑定 designValueAdd.target 和 payloadJson。文本初值的问题设 payloadType 为 string。' })
        const question = payloadQuestion && questions.find(item => item.id === payloadQuestion.$answer)
        if (question && question.allowCustom && !question.payloadType)
          return JSON.stringify({ status: 'failed', code: 'missing-payload-type', reason: '初值问题允许手填时，必须声明 payloadType。纯文本字符串设为 string，其他 JSON 值设为 json。' })
      }
      const template = parseScopeTemplate(proposal.scope, questions)
      if (!template) return JSON.stringify({ status: 'failed', code: 'invalid-scope',
        reason: proposal.scope.nodeLiteral || proposal.scope.nodeAppearance
          ? 'scope 只填 nodeLiteral 或 nodeAppearance 其中一项，不附带 editNodeIds、editAddedNodes 或其他范围。直接属性填 nodeId、prop、valueJson，valueJson 为 JSON.stringify 的结果。内联样式填 nodeId、kind=style、key、value。'
          : '写入范围不合法：' + scopeSchemaHint })
      const operation = template.designValueAdd?.op
      const changingContext = operation === 'create_relation' || operation === 'update_watch' || operation === 'update_method_flow'
        || operation === 'update_mounted_state_set' || operation === 'update_inject' || operation === 'update_provide'
      if (changingContext && (questions.length || template.editNodeIds.length
          || template.addParentIds.length || template.editAddedNodes
          || Object.keys(template).some(key => !['designValueAdd', 'editNodeIds', 'addParentIds', 'editAddedNodes'].includes(key))))
        return JSON.stringify({ status: 'failed', reason: '请先澄清缺失信息，再单独提交上下文修改确认。' })
      if (template.eventSequence && !template.editAddedNodes && !template.editNodeIds.includes(template.eventSequence.nodeId))
        return JSON.stringify({ status: 'failed', reason: '已有按钮的 nodeId 必须同时列入 editNodeIds 和 eventSequence.nodeId。' })
      const binding = template.pageMethodBinding
      if (binding?.previousMethodKey && (questions.length || template.editNodeIds.length !== 1
          || template.editNodeIds[0] !== binding.nodeId || template.editAddedNodes || template.addParentIds.length
          || Object.keys(template).some(key => !['pageMethodBinding', 'editNodeIds', 'addParentIds', 'editAddedNodes'].includes(key))))
        return JSON.stringify({ status: 'failed', reason: '换绑须单独提交，只在 editNodeIds 中提供当前按钮 ID。' })
      if (binding && !template.editNodeIds.includes(binding.nodeId) && !template.editAddedNodes)
        return JSON.stringify({ status: 'failed', code: 'missing-method-target', reason: '请将已有按钮的 nodeId 同时填入 editNodeIds 和 pageMethodBinding.nodeId，再提交绑定提案。' })
      if (!hasCapability(template)) return JSON.stringify({ status: 'failed', code: 'empty-scope', reason: '写入范围没有包含任何实际写入动作：' + scopeSchemaHint })
      let summary = proposal.summary.trim()
      let note: string | undefined
      const add = template.designValueAdd
      if (add?.op === 'create_state' && typeof add.payloadJson === 'string'
        && ['true', 'false'].includes(add.payloadJson.trim()) && !proposal.executeNow) {
        if (questions.length >= maxQuestions)
          return JSON.stringify({ status: 'failed', code: 'invalid-proposal', reason: '请保留必要问题，为布尔初值提供两个选项。' })
        // 布尔初值必须由用户选择。结构化提案里的固定布尔值只用于识别字段类型。
        const id = 'bool-' + randomUUID()
        add.payloadJson = { $answer: id }
        questions.push({ id, text: '布尔状态的初始值是什么？', options: [
          { label: '真 (true)', value: 'true' }, { label: '假 (false)', value: 'false' },
        ] })
        summary = '新增一级布尔状态，初始值由用户选择。'
        note = '确认卡已提供真和假，由用户选择初始值。等待答复，不要将原提案的布尔值描述成默认值。'
      }
      const changingBinding = template.nodeAppearance?.kind === 'replace_state_binding'
        || template.nodeAppearance?.kind === 'clear_state_binding'
        || template.nodeAppearance?.kind === 'clone_form_dataset'
        || template.nodeAppearance?.kind === 'rebind_form_dataset'
        || template.designValueAdd?.op === 'update_computed'
        || changingContext || !!binding?.previousMethodKey
      // 首次 executeNow 发起本请求的审查，新增结算后的每个普通属性仍须独立审查。
      const prior = current?.authorization
      const completed = prior?.grant.completed
      const followUp = completed && prior.grant.stepApplied
      const directWrite = (proposal.executeNow || followUp) && !questions.length && !directInput?.reviewOnly && !changingBinding
      if (directWrite) {
        if (!template.composeAddedRegion && !template.pageObjectMount && template.addParentIds.length) {
          if (template.addParentIds.length !== 1)
            return JSON.stringify({ status: 'failed', code: 'invalid-scope', reason: '单按钮直写须确定唯一容器。' })
          template.buttonAdd ??= {}
        }
      }
      const singleButton = !!template.buttonAdd || template.nodeAdd?.componentName === 'TButton'
        || (template.addParentIds.length === 1 && !template.composeAddedRegion && !template.pageObjectMount)
      const wrapping = !!template.nodeWrap
      if (directWrite || singleButton || wrapping || changingBinding) {
        const requestId = current?.directRequestId
        if (!requestId || !directInput || !canContinue() || (directWrite && (
          editor.pending.size || prior !== editor.authorization || (prior && (!completed || !prior.grant.stepApplied)))))
          return JSON.stringify({ status: 'blocked', reason: '当前写入提案缺少可核对的本轮用户请求，或已存在授权。请在原授权范围继续，或等待用户明确提出新修改。' })
        const scope = directWrite ? parseScope(template) : undefined
        if (directWrite && (!scope || scope.pageObjectMount))
          return JSON.stringify({ status: 'failed', code: 'invalid-scope', reason: '直接执行需要完整结构化范围；PAGE 挂载使用专用本地选择卡。' })
        const next = scope && completed ? allowsNextStep(scope, completed) : true
        if (!next)
          return JSON.stringify({ status: 'blocked', reason: '续步须单独申请，只能使用本次新增节点和状态的真实回执，不可重复写入或扩展到其他目标。' })
        // 单组件范围本身已包含完整落点，避免把其他操作的空权限字段当成本步的拒绝条件。
        const reviewScope = scope?.nodeAdd ? { nodeAdd: scope.nodeAdd }
          : scope?.nodeLiteral ? { nodeLiteral: scope.nodeLiteral }
          : scope?.nodeAppearance ? { nodeAppearance: scope.nodeAppearance }
          : scope ?? template
        const verdict = await reviewWriteIntent(ctx.llm, exec.agent, directInput.userInputs,
          next === true ? { summary, scope: reviewScope, completed }
            : { scope: reviewScope, completed, appliedCount: next.appliedCount }, exec.signal)
        if (!canContinue() || (directWrite && (current.authorization !== prior || editor.authorization !== prior || editor.pending.size)))
          return JSON.stringify({ status: 'blocked', reason: '本轮已停止或授权状态已变化。' })
        if (verdict === 'BUTTON_LABEL_REQUIRED')
          return JSON.stringify({ status: 'failed', code: 'button-label-required',
            reason: '用户指定了新按钮文案。请先重新提交单按钮提案，使用 addParentIds 和包含用户原文的 buttonAdd.label，不使用 nodeAdd。授权后新增工具会一次写入该文案。' })
        if (wrapping && verdict !== 'ALLOW')
          return JSON.stringify({ status: 'blocked', reason: '当前仅支持使用 TSpace 包装。请告知用户这一限制，只有在用户明确同意使用 TSpace 后才能继续包装。' })
        if (verdict === 'DENY')
          return JSON.stringify({ status: 'blocked', reason: '当前用户消息不支持该改动。本轮保持只读，不要重复提交写入。' })
        if (verdict === 'ASK' && singleButton && template.buttonAdd?.label === undefined)
          return JSON.stringify({ status: 'failed', code: 'button-label-uncertain',
            reason: '无法确认是否可以使用默认按钮文案，尚未新增按钮。请从原话补齐明确的 buttonAdd.label；若原话不明确，先询问用户文案或是否使用默认文案。' })
        if (verdict === 'ALLOW' && scope) {
          const grant = seedGrant(summary, scope, { settlements: [] })
          if (scope.nodeAdd || completed) grant.completed = completed ? [...completed] : []
          if (userSuppliedDesignValue(scope.designValueAdd?.payloadJson, directInput.userInputs))
            grant.userProvidedDesignValue = true
          const authorization = bindAuthorization(editor, sessionId, requestId, grant)
          if (!send(editor, { type: 'direct-authorization', requestId, authorization: authorizationValue(authorization) })) {
            revokeAuthorization(editor)
            return JSON.stringify({ status: 'failed', reason: '编辑器已断开，未启动写入。' })
          }
          current.authorization = authorization
          editor.memory.confirmed = grant
          return JSON.stringify({ status: 'authorized', note: '本轮可在既定范围内直接执行画布工具。请执行并回读实际结果。' })
        }
        if (directWrite) note = '当前无法确认直接写入范围，已发出确认卡。请等待用户确认。'
      }
      if (changingBinding) note = '更改已有绑定、流程或上下文声明须由用户确认。'
      revokeAuthorization(editor)
      const card: CanvasCard = {
        type: 'card', cardId: randomUUID(), kind: 'confirmation', summary,
        scope: template, ...(questions.length && { questions }),
      }
      return publishCard(editor, { card, template, userInputs: directInput?.userInputs }, note)
    }
    if (current?.pageObjectTurn && name !== 'lowcode_mount_page_object') {
      return JSON.stringify({ status: 'blocked', reason: '当前轮次已选定挂载目标，请调用无参数挂载工具，不要读取或写入其他内容。' })
    }
    const writing = !readTools.has(name)
    const authorization = writing ? current?.authorization : undefined
    if (writing) {
      if (editor.stopping) return JSON.stringify({ status: 'blocked', reason: '正在停止，请等待停止结束后重新读取当前画布。' })
      if (editor.cards.size) return JSON.stringify({ status: 'blocked', reason: '已有待答卡片，本轮暂停写入；请等待用户答复。' })
      if (hasUnknown(editor.memory)) return JSON.stringify({ status: 'blocked', reason: '画布写入结果未确认，请等待用户通过恢复卡确认以现状继续。' })
      if (editor.pending.size) return JSON.stringify({ status: 'blocked', reason: '已有画布操作等待结算，请等待其完成后再执行下一步。' })
      if (!authorization || editor.authorization !== authorization) return JSON.stringify(modelValueFor(name, { status: 'blocked', reason: name === 'lowcode_mount_page_object'
        ? '本轮没有 PAGE 挂载授权；请由用户在侧栏本地选择目标。'
        : '本轮没有画布写入授权。请先调用 lowcode_request_write。当前用户已明确给出普通修改及参数时标记 executeNow: true，缺参数时先提问。' }))
    }
    const editorArgs = name === 'lowcode_wrap_nodes' ? parseNodeWrap(args)
      : name === 'lowcode_set_node_appearance' ? parseNodeAppearance(args)
      : name === 'lowcode_set_node_literal' ? parseNodeLiteral(args)
      : name === 'lowcode_add_design_value' ? parseDesignValue(args)
      : name === 'lowcode_set_design_field' ? parseDesignField(args)
      : name === 'lowcode_set_state' ? parseStateUpdate(args)
      : name === 'lowcode_bind_event_sequence' ? parseEventSequence(args)
      : name === 'lowcode_bind_page_method' ? parsePageMethodBinding(args)
      : name === 'lowcode_mount_page_object' ? authorization?.grant.scope.pageObjectMount
      : args
    if (writing) {
      if (!editorArgs) return JSON.stringify({ status: 'failed', reason: name === 'lowcode_add_design_value'
        ? '新增参数不符合设计态新增契约（op/target/payloadJson 类型不正确）。'
        : name === 'lowcode_bind_event_sequence'
          ? '需要按钮 nodeId、onClick 和合法步骤。数组填写一个动作或两项不同动作，分支流程填写 methodKey、whenTrue 和 whenFalse。'
        : name === 'lowcode_bind_page_method'
          ? '页面方法绑定参数不符合契约（nodeId/event/methodKey/paramsJson：paramsJson 为基本 JSON 字面量数组字符串）。'
        : name === 'lowcode_wrap_nodes'
          ? '包装参数不合法。需提供 parentId、TSpace 和由至少两个不同节点 ID 组成的 nodeIdsJson 数组。'
        : name === 'lowcode_set_node_appearance'
          ? '样式或绑定参数不合法。需提供 nodeId、kind、key 和非空 value，作用点样式和页面类名样式另需 targetId，绑定时 value 只填一级状态键。'
        : name === 'lowcode_set_node_literal'
          ? '组件字面量参数不合法。需提供 nodeId、普通属性 prop，以及编码为 JSON 的字符串、有限数字或布尔值 valueJson。'
          : name === 'lowcode_set_state'
            ? '一级状态初值须为 JSON 字符串、布尔值或有限数字。'
            : '字段初值参数不符合契约（kind/stateKey/path/valueJson 类型不正确）。' })
      if (!allowsCanvasWrite(authorization!.grant, name as CanvasEditorTool, editorArgs)) return JSON.stringify(modelValueFor(name, { status: 'blocked', reason: '当前授权范围不包含这次写入；超出范围的操作需要重新调用 lowcode_request_write 获取确认。' }))
    }
    const { signal, callId } = exec
    signal.throwIfAborted()
    const settlement = Promise.withResolvers<CanvasResult>()
    editor.pending.set(callId, settlement.resolve)
    const cancel = () => {
      if (editors.get(sessionId) === editor) send(editor, { type: 'cancel', callId })
    }
    signal.addEventListener('abort', cancel, { once: true })
    try {
      const dispatchedAuthorization = authorization
      if (dispatchedAuthorization && name === 'lowcode_mount_page_object') dispatchedAuthorization.grant.mountedPageObject = true
      const dispatched = send(editor, {
        type: 'call', callId, tool: name, args: editorArgs,
        ...(writing && dispatchedAuthorization && { authorizationId: dispatchedAuthorization.id }),
        ...(writing && dispatchedAuthorization?.grant.userProvidedDesignValue
          && name === 'lowcode_add_design_value' ? { userProvided: true } : {}),
      } as CanvasDownlink)
      if (!dispatched) return JSON.stringify(modelValueFor(name, { status: 'blocked', reason: '编辑器已断开，操作未下发。' }))
      const buttonLabel = name === 'lowcode_add_node' ? dispatchedAuthorization?.grant.scope.buttonAdd?.label : undefined
      const result = readSettlement(await settlement.promise, name,
        buttonLabel === undefined ? editorArgs ?? args : { ...editorArgs, label: buttonLabel })
      if (writing) {
        if (result.status === 'applied' && dispatchedAuthorization) {
          const grant = dispatchedAuthorization.grant
          grant.completed?.push(result)
          const applied = result as any
          if (name === 'lowcode_add_node' && typeof applied.nodeId === 'string' && typeof applied.componentName === 'string')
            grant.added.set(applied.nodeId, applied.componentName)
          if (name === 'lowcode_add_node' && grant.scope.editAddedNodes && applied.componentName === 'TButton')
            grant.addedButtonIds.add(applied.nodeId)
          if (name === 'lowcode_wrap_nodes') grant.nodesWrapped = true
          if (grant.completed || grant.scope.nodeLiteral || grant.scope.nodeAppearance) grant.stepApplied = true
          if (name === 'lowcode_add_node' && grant.scope.buttonAdd && applied.componentName === 'TButton')
            grant.addedButtonId = applied.nodeId
          if ((name === 'lowcode_bind_message' || name === 'lowcode_bind_state_set'
            || name === 'lowcode_bind_page_method' || name === 'lowcode_bind_event_sequence') && typeof applied.nodeId === 'string')
            grant.boundEvents.add(applied.nodeId)
          if (name === 'lowcode_add_design_value' && applied.op) grant.designValueAdded = true
          if (name === 'lowcode_add_design_value' && applied.op === 'create_state' && typeof applied.target === 'string')
            grant.createdStates.add(applied.target)
        }
        editor.memory.settlements.push({
          callId, result,
          ...(name === 'lowcode_mount_page_object' && { privatePageObject: true as const }),
          tool: name as CanvasEditorTool, args: editorArgs as Record<string, unknown>,
        })
        if (editors.get(sessionId) === editor) send(editor, { type: 'settlement', callId, result })
        if (result.status === 'unknown') {
          revokeAuthorization(editor)
          ensureResumeCard(editor)
        }
      }
      signal.throwIfAborted()
      return JSON.stringify(modelValueFor(name, result))
    } finally {
      editor.pending.delete(callId)
      signal.removeEventListener('abort', cancel)
    }
  }

  ctx.effect(() => ctx.connection.authentication.register({
    authenticate(request: { headers: Headers | { cookie?: string }; url?: string }) {
      const sessionId = new URL(request.url ?? '', 'http://localhost').searchParams.get('lowcodeSessionId')
      if (!sessionId || !/^[a-zA-Z0-9_-]{1,100}$/.test(sessionId)) return
      const cookie = request.headers instanceof Headers ? request.headers.get('cookie') : request.headers.cookie
      const name = `${cookieName}_${sessionId}=`
      const key = cookie?.split(';').map(item => item.trim()).find(item => item.startsWith(name))?.slice(name.length)
      const grant = key ? grants.get(key) : undefined
      return grant?.sessionId === sessionId ? grant.peer : undefined
    },
  }), 'lowcode auth')

  ctx.effect(() => ctx.remoteAccess.registerPolicy('lowcode-platform', {
    bindings: (principal: { sessionId: string }) => [{
      resource: { kind: 'session', id: principal.sessionId },
      role: { name: 'lowcode-editor', resource: 'session', actions },
    }],
  }), 'lowcode access')

  ctx.effect(() => ctx.webServer.register({
    kind: 'exact',
    path: '/api/lowcode/session',
    auth: 'anonymous',
    async handler(request: IncomingMessage, response: import('node:http').ServerResponse) {
      const reply = (status: number, body: object) => {
        response.writeHead(status, { 'content-type': 'application/json', 'cache-control': 'no-store' })
        response.end(JSON.stringify(body))
      }
      if (request.method !== 'POST') return reply(405, { error: 'Method not allowed' })
      const authorization = request.headers.authorization
      if (!authorization?.startsWith('Bearer ')) return reply(401, { error: 'Platform sign-in required' })
      let input: Record<string, unknown>
      try {
        input = await readRequest(request)
      } catch {
        return reply(400, { error: 'Invalid request' })
      }
      const target = parseTarget(input)
      const resume = input?.sessionId
      if (!target || (resume !== undefined && (typeof resume !== 'string' || !/^[a-zA-Z0-9_-]{1,100}$/.test(resume)))) {
        return reply(400, { error: 'Invalid editor target or session' })
      }
      try {
        const user = await authenticatePlatformUser(baseUrl, authorization, AbortSignal.timeout(8000))
        if (!user) return reply(401, { error: 'Platform sign-in required' })
        const binding: PlatformSession = { ...target, ...user }
        let sessionId = resume
        let temporary = true
        if (sessionId) {
          const existing = await readFile(resolve(directory, sessionId + '.json'), 'utf8').catch((error) => {
            if (error.code !== 'ENOENT') throw error
          })
          if (!existing || lifetime.expiring(sessionId)) return reply(410, { error: 'Session expired' })
          const stored = JSON.parse(existing)
          if (!matches(binding, stored)) return reply(403, { error: 'Session access denied' })
          if (editors.has(sessionId)) return reply(409, { error: 'The session already has a connected editor' })
          temporary = stored.temporary === true
          if (temporary) {
            scheduleCleanup(sessionId)
            await lifetime.resume(sessionId)
          }
        } else {
          sessionId = await lifetime.create()
          await writeFile(resolve(directory, sessionId + '.json'), JSON.stringify({ ...binding, temporary }), { flag: 'wx', mode: 0o600 })
          scheduleCleanup(sessionId)
        }
        const key = randomBytes(32).toString('hex')
        const peer = ctx.connection.createPeer({ principal: { kind: 'lowcode-platform', sessionId }, interactions: 'none' })
        const grant = { sessionId, target, peer, temporary }
        grants.set(key, grant)
        grantsByPeer.set(peer, grant)
        const expiry = setTimeout(() => { void peer.dispose() }, grantLifetime)
        expiry.unref()
        peer.ctx.effect(() => () => {
          clearTimeout(expiry)
          grants.delete(key)
          grantsByPeer.delete(peer)
        }, 'lowcode credential expiry')
        const secure = ctx.webServer.protocol === 'https:' || process.env.LOWCODE_SECURE_COOKIE === '1'
        response.setHeader('set-cookie', `${cookieName}_${sessionId}=${key}; Path=/api; HttpOnly; SameSite=Strict; Max-Age=${grantLifetime / 1000}${secure ? '; Secure' : ''}`)
        reply(200, { sessionId })
      } catch (error) {
        console.warn('Lowcode session admission failed', error)
        reply(502, { error: 'Platform session admission failed' })
      }
    },
  }), 'lowcode session admission')

  ctx.on('agent/created', ({ agent }: any) => {
    agent.ctx.tools.restrict({ allow: allowedTools })
    agent.ctx.on('agent/pre-step', async ({ messages, turn }: any, next: () => Promise<any>) => {
      const decision = await next()
      if (decision.kind !== 'enter') return decision
      const userInputs = messages.filter(({ source }: any) => source.kind === 'user' || source.kind === 'retry')
      const previous = active.get(agent.session.id)
      let directRequestId = previous && previous.turn === turn && !userInputs.length ? previous.directRequestId : undefined
      let authorization = previous?.turn === turn ? previous?.authorization : undefined
      if (previous?.turn !== turn) {
        const first = userInputs.length === 1 ? userInputs[0].source.rpcId : undefined
        authorization = first ? inputs.get(agent.session.id + ':' + first) : undefined
        if (first && editors.get(agent.session.id)?.directInput?.requestId === first) directRequestId = first
      } else if (userInputs.length) {
        authorization = undefined
      }
      const pageObjectTurn = (previous && previous.turn === turn && previous.pageObjectTurn) || userInputs.some(
        ({ source }: any) => source.rpcId && inputs.get(agent.session.id + ':' + source.rpcId)?.grant.scope.pageObjectMount)
      active.set(agent.session.id, { turn, authorization, directRequestId, pageObjectTurn: !!pageObjectTurn })
      return decision
    })
  }, { global: true })

  class EditorRemote extends TypertRemoteService {
    constructor(scope: any) {
      super(scope, 'lowcode')
    }

    private boundEditor(sessionId: string, editorId: string): Editor {
      const editor = editors.get(sessionId)
      if (!editor || editor.id !== editorId || editor.peer !== this.ctx.invocation.peer)
        throw new RemoteError('lowcode/editor-denied', 'An active editor binding is required', {})
      return editor
    }

    @Remote
    async submit(sessionId: string, editorId: string, input: unknown, signal: AbortSignal): Promise<CanvasSubmitValue> {
      const editor = this.boundEditor(sessionId, editorId)
      if (!isRecord(input)) throw new RemoteError('gateway/bad-request', 'Invalid canvas input', {})
      // 旧授权链下线：只接收原话。旧授权字段由 Host 拒绝。
      if (Object.keys(input).some(key => key !== 'text'))
        throw new RemoteError('lowcode/legacy-input', 'Canvas submit accepts only { text }', {})
      const text = input.text
      if (typeof text !== 'string' || !text.trim() || text.length > 8000)
        throw new RemoteError('gateway/bad-request', 'Invalid canvas input', {})
      const agent = ctx.agents.get(sessionId)
      if (editor.stopping || editor.admitting || editor.pending.size || agent && agent.status !== 'idle')
        throw new RemoteError('lowcode/editor-busy', 'Stop and settle the previous turn before submitting a new input', {})
      closeCards(editor, hasUnknown(editor.memory))
      revokeAuthorization(editor)
      const previousSettlements = editor.memory.settlements.length
      const requestId = randomUUID()
      editor.directInput = { requestId, userInputs: [text] }
      const content: { type: 'text'; text: string }[] = [{ type: 'text', text }]
      if (previousSettlements) content.push({ type: 'text', text: settlementsText(editor.memory, false) })
      editor.admitting = true
      try {
        await ctx.sessionController.prompt({ sessionId, requestId, mode: 'queue', content }, signal)
        pruneSettlements(editor.memory)
        return { accepted: true, requestId }
      } catch (error) {
        editor.directInput = undefined
        revokeAuthorization(editor)
        throw error
      } finally {
        editor.admitting = false
      }
    }

    @Remote
    async reply(sessionId: string, editorId: string, input: unknown, signal: AbortSignal): Promise<CanvasReplyValue> {
      const editor = this.boundEditor(sessionId, editorId)
      const parsed = parseReply(input)
      if (!parsed) throw new RemoteError('gateway/bad-request', 'Invalid card reply', {})
      const pending = editor.cards.get(parsed.cardId)
      if (!pending || editor.stopping) throw new RemoteError('lowcode/card-invalid', 'The card is no longer answerable', {})
      const card = pending.card
      if (card.kind === 'mount') throw new RemoteError('gateway/bad-request', '请在编辑器本地选择挂载目标', {})
      const questions = card.kind === 'clarification' ? card.questions
        : card.kind === 'confirmation' ? card.questions ?? [] : []
      const validated = validateAnswers(questions, parsed.answers)
      if ('error' in validated) throw new RemoteError('gateway/bad-request', validated.error, {})
      let decision: CanvasReplyDecision
      let finalScope: CanvasWriteScope | undefined
      let templateUserProvided = false
      if (card.kind === 'clarification') {
        if (parsed.confirm !== undefined) throw new RemoteError('gateway/bad-request', 'Clarification cards do not accept confirm', {})
        decision = 'clarification'
      } else {
        if (parsed.confirm !== true) throw new RemoteError('gateway/bad-request', 'Confirm is required before a write authorization is issued', {})
        if (card.kind === 'confirmation') {
          // 占位替换后重新走完整范围校验；不合法时卡片保持可答且不签发授权。
          const resolved = pending.template
            ? resolveScopeTemplate(pending.template, questions, validated.answers)
            : (() => { const scope = parseScope(card.scope); return scope ? { scope } : { error: '提案范围不合法' } })()
          if ('error' in resolved) throw new RemoteError('gateway/bad-request', resolved.error, {})
          finalScope = resolved.scope
          if ('userProvided' in resolved && resolved.userProvided) templateUserProvided = true
          decision = 'confirmed'
        } else {
          finalScope = card.scope
          decision = 'resume'
        }
      }
      // 先关卡拉、先标记 resumed、先绑授权以满足续步竞态；入队失败时整体回滚。
      const confirmedSnapshot = editor.memory.confirmed
      const resumedCallIds: string[] = []
      closeCard(editor, card.cardId)
      let grant: WriteGrant | undefined
      if (card.kind === 'confirmation' && finalScope) {
        grant = seedGrant(card.summary, finalScope, editor.memory)
        // 独立确认只允许当前按钮重新绑定一次，成功后仍由 boundEvents 防止重复执行。
        if (finalScope.pageMethodBinding?.previousMethodKey)
          grant.boundEvents.delete(finalScope.pageMethodBinding.nodeId)
        if (templateUserProvided || userSuppliedDesignValue(finalScope.designValueAdd?.payloadJson, pending.userInputs ?? []))
          grant.userProvidedDesignValue = true
        // PAGE 挂载是一次性本地选择，不成为后续原话提交的同范围授权。
        if (!finalScope.pageObjectMount) editor.memory.confirmed = grant
      } else if (card.kind === 'resume' && finalScope) {
        for (const settlement of editor.memory.settlements) {
          if (settlement.result.status !== 'unknown' || settlement.resumed) continue
          settlement.resumed = true
          resumedCallIds.push(settlement.callId)
        }
        grant = seedGrant(card.summary, finalScope, editor.memory)
        if (finalScope.editAddedNodes && confirmedSnapshot)
          grant.addedButtonIds = new Set(confirmedSnapshot.addedButtonIds)
        editor.memory.confirmed = grant
      }
      const requestId = randomUUID()
      const authorization = grant ? bindAuthorization(editor, sessionId, requestId, grant) : undefined
      const clarificationInputs = card.kind === 'clarification' ? pending.userInputs : undefined
      const directRequestId = clarificationInputs && card.kind === 'clarification' && card.continueWrite ? requestId : undefined
      editor.directInput = clarificationInputs ? {
        requestId,
        userInputs: [...clarificationInputs, ...validated.answers.flatMap(item => item.custom ?? item.selected)],
        ...(!directRequestId && { reviewOnly: true as const }),
      } : undefined
      const content: { type: 'text'; text: string }[] = [{ type: 'text', text: replyContinuation(pending, questions, validated.answers, decision, finalScope) }]
      if (editor.memory.settlements.length) content.push({ type: 'text', text: settlementsText(editor.memory, !!grant?.scope.pageObjectMount) })
      try {
        await ctx.sessionController.prompt({ sessionId, requestId, mode: 'queue', content }, signal)
        pruneSettlements(editor.memory)
      } catch (error) {
        // 入队失败：撤销授权、回滚 resumed/confirmed 快照、恢复同一 cardId 的卡片供重试，
        // unknown 闸门保持（只有同一卡有效重试成功才标记 resumed 并 prune）。
        revokeAuthorization(editor)
        editor.directInput = undefined
        for (const callId of resumedCallIds) {
          const settlement = editor.memory.settlements.find(item => item.callId === callId)
          if (settlement) delete settlement.resumed
        }
        editor.memory.confirmed = confirmedSnapshot
        editor.cards.set(card.cardId, pending)
        send(editor, card)
        throw error
      }
      return {
        cardId: card.cardId,
        decision,
        ...(directRequestId && { directRequestId }),
        ...(authorization && { authorization: authorizationValue(authorization) }),
      }
    }

    /** 浏览器在 mount 卡内本地选定目标后提交三元组；Host 校验卡片、签发仅含挂载范围的授权并中性续步。 */
    @Remote
    async mountTarget(sessionId: string, editorId: string, input: unknown, signal: AbortSignal): Promise<CanvasMountTargetValue> {
      const editor = this.boundEditor(sessionId, editorId)
      if (!isRecord(input) || Object.keys(input).some(key => !['cardId', 'parentId', 'tableName', 'fieldNames', 'label'].includes(key)))
        throw new RemoteError('gateway/bad-request', 'Invalid mount target', {})
      const { cardId, parentId, tableName, fieldNames, label } = input
      if (typeof cardId !== 'string' || !cardId || cardId.length > 100)
        throw new RemoteError('gateway/bad-request', 'Invalid mount card', {})
      if (!isIdList(fieldNames) || !fieldNames.length || new Set(fieldNames).size !== fieldNames.length
          || [parentId, tableName].some(value => typeof value !== 'string' || !(value as string).trim() || (value as string).length > 200)
          || label !== undefined && (typeof label !== 'string' || !label.trim() || label.length > 100))
        throw new RemoteError('gateway/bad-request', 'Invalid mount target', {})
      if (editor.stopping || editor.admitting) throw new RemoteError('lowcode/editor-busy', 'A canvas control request is in progress', {})
      const pending = editor.cards.get(cardId)
      if (!pending || pending.card.kind !== 'mount')
        throw new RemoteError('lowcode/card-invalid', 'The mount card is no longer answerable', {})
      const target: CanvasMountTarget = { parentId: parentId as string, tableName: tableName as string, fieldNames }
      const scope = parseScope({ addParentIds: [target.parentId], editNodeIds: [], editAddedNodes: false, pageObjectMount: target })
      if (!scope) throw new RemoteError('gateway/bad-request', 'Invalid mount target', {})
      closeCard(editor, cardId)
      const requestId = randomUUID()
      const grant = seedGrant(pending.card.summary, scope, editor.memory)
      // PAGE 挂载是一次性本地选择，不成为后续原话提交的同范围授权。
      const authorization = bindAuthorization(editor, sessionId, requestId, grant)
      const content: { type: 'text'; text: string }[] = [{
        type: 'text',
        text: '用户已在当前编辑器本地目录选定 PAGE 挂载目标。只调用无参数挂载工具，不要重新查询或猜测对象、表和字段。',
      }]
      try {
        await ctx.sessionController.prompt({ sessionId, requestId, mode: 'queue', content }, signal)
        pruneSettlements(editor.memory)
      } catch (error) {
        revokeAuthorization(editor)
        throw error
      }
      return { cardId, authorization: authorizationValue(authorization) }
    }

    /** 用户取消待答卡片；关闭卡片后只读续步，不产生授权、不重试写入。 */
    @Remote
    async dismissCard(sessionId: string, editorId: string, input: unknown, signal: AbortSignal): Promise<CanvasDismissValue> {
      const editor = this.boundEditor(sessionId, editorId)
      if (!isRecord(input) || Object.keys(input).some(key => key !== 'cardId')
          || typeof input.cardId !== 'string' || !input.cardId || input.cardId.length > 100)
        throw new RemoteError('gateway/bad-request', 'Invalid card id', {})
      if (editor.stopping || editor.admitting) throw new RemoteError('lowcode/editor-busy', 'A canvas control request is in progress', {})
      const cardId = input.cardId as string
      const pending = editor.cards.get(cardId)
      if (!pending) throw new RemoteError('lowcode/card-invalid', 'The card is no longer answerable', {})
      closeCard(editor, cardId)
      const requestId = randomUUID()
      const content: { type: 'text'; text: string }[] = [{
        type: 'text',
        text: '用户取消了本地目标选择/关闭了该卡片。本轮保持只读：不要重试写入，也不要重复发同一张卡片，等待用户新指令。',
      }]
      try {
        await ctx.sessionController.prompt({ sessionId, requestId, mode: 'queue', content }, signal)
        pruneSettlements(editor.memory)
      } catch (error) {
        throw error
      }
      return { cardId, dismissed: true, requestId }
    }

    @Remote
    async stop(sessionId: string, editorId: string): Promise<CanvasStopValue> {
      const editor = this.boundEditor(sessionId, editorId)
      if (editor.admitting || editor.stopping) throw new RemoteError('lowcode/editor-busy', 'A canvas control request is in progress', {})
      editor.stopping = true
      editor.directInput = undefined
      closeCards(editor, false)
      revokeAuthorization(editor)
      try {
        const agent = ctx.agents.get(sessionId)
        agent?.cancel({ kind: 'user' }, { keepInbox: false })
        await agent?.whenIdle()
        return {
          stopped: true,
          settlements: editor.memory.settlements.map(({ callId, result }) => ({ callId, result })),
        }
      } finally {
        editor.stopping = false
        ensureResumeCard(editor)
      }
    }

    @Remote({ mode: 'stream' })
    async *editor(sessionId: string, editorId: string, target: CanvasTarget, signal: AbortSignal) {
      const grant = grantsByPeer.get(this.ctx.invocation.peer)
      if (grant?.sessionId !== sessionId || !editorId.trim() || !matches(grant.target, target))
        throw new RemoteError('lowcode/editor-denied', 'Editor target does not match the platform session', {})
      if (grant.temporary && (lifetime.expiring(sessionId) || !ctx.agents.get(sessionId)))
        throw new RemoteError('session/not-found', 'Canvas session expired', { sessionId })
      if (editors.has(sessionId)) throw new RemoteError('lowcode/editor-busy', 'The session already has a connected editor', {})
      const memory = memories.get(sessionId) ?? { settlements: [] }
      memories.set(sessionId, memory)
      let close!: () => void
      const editor: Editor = {
        id: editorId, peer: grant.peer, memory, cards: new Map(),
        stopping: false, admitting: false, send: () => {}, pending: new Map(),
      }
      const outgoing = new ReadableStream<CanvasDownlink>({
        start(controller) {
          editor.send = frame => controller.enqueue(frame)
          close = () => controller.close()
        },
      })
      editors.set(sessionId, editor)
      if (grant.temporary) lifetime.attach(sessionId)
      const received = (async () => {
        try {
          for await (const frame of this.ctx.invocation.uplink()) {
            const settle = editor.pending.get(frame?.callId)
            if (!settle) continue
            settle(frame.result)
          }
        } finally {
          close()
        }
      })()
      void received.catch(() => {})
      try {
        signal.throwIfAborted()
        yield { type: 'ready' }
        for (const { callId, result } of editor.memory.settlements)
          yield { type: 'settlement', callId, result }
        ensureResumeCard(editor)
        yield* outgoing
        await received
      } finally {
        editor.stopping = true
        if (editor.authorization) inputs.delete(editor.authorization.inputKey)
        editor.authorization = undefined
        editor.cards.clear()
        active.delete(sessionId)
        const agent = ctx.agents.get(sessionId)
        agent?.cancel({ kind: 'user' }, { keepInbox: false })
        for (const settle of editor.pending.values()) settle({ status: 'unknown', reason: '编辑器已断开，结果未确认' })
        try {
          await agent?.whenIdle()
        } finally {
          editors.delete(sessionId)
          if (!hasUnknown(editor.memory) && !editor.memory.confirmed) memories.delete(sessionId)
          if (grant.temporary) scheduleCleanup(sessionId)
        }
      }
    }
  }

  ctx.plugin(EditorRemote)
  for (const [name, definition] of Object.entries(canvasTools) as [CanvasTool, (typeof canvasTools)[CanvasTool]][]) {
    const tool = defineTool({
      name,
      ...definition,
      output: { schema: { type: 'string' }, render: (_args: unknown, value: string) => [{ type: 'text', text: value }] },
      execute: (args: unknown, exec: any) => executeTool(name, args, exec),
    })
    // defineTool 引用同一份参数 Schema 校验模型调用，封闭根对象以排除未约定的字段。
    tool.parameters.additionalProperties = false
    ctx.tools.register(tool)
  }
}

/** 只把模型可见范围渲染成续步文本；PAGE 本地三元组不得进入模型上下文。 */
function scopeText(scope: CanvasWriteScopeTemplate | CanvasWriteScope): string {
  if (scope.pageObjectMount) return '挂载目标已由用户在当前编辑器本地选定。'
  const visible: Record<string, unknown> = { ...scope }
  delete visible.pageObjectMount
  return JSON.stringify(visible)
}

/**
 * 回执只暴露授权标识与 Host 校验后的最终范围。
 * 已实际落地的新增节点会补进回执 scope.editNodeIds，浏览器才能按回执范围核对同一节点；
 * 扩展仅在提案本身允许编辑新增节点（editAddedNodes）时发生，不扩大原始提案范围。
 */
function authorizationValue(authorization: Authorization): CanvasAuthorization {
  const scope = structuredClone(authorization.grant.scope)
  if (scope.editAddedNodes) {
    if (authorization.grant.addedButtonIds.size) scope.addedButtonIds = [...authorization.grant.addedButtonIds]
    for (const nodeId of authorization.grant.added.keys()) {
      if (!scope.editNodeIds.includes(nodeId)) scope.editNodeIds.push(nodeId)
    }
  }
  return { authorizationId: authorization.id, scope }
}

/** 续步输入只含已校验的提案、答复和中性指令。 */
function replyContinuation(pending: PendingCard, questions: CanvasQuestion[], answers: CanvasAnswer[],
  decision: CanvasReplyDecision, scope: CanvasWriteScope | undefined): string {
  const { card } = pending
  if (card.kind === 'clarification') {
    return [
      '用户已答复原问题。',
      `原待定操作：${pending.context}`,
      `答复：\n${formatAnswers(questions, answers)}`,
      card.continueWrite
        ? '请按答复继续原明确搭建指令。目标与参数已确定时调用 lowcode_request_write，设 executeNow: true 后直接执行。'
        : '继续只读澄清，不调用画布写入工具。',
    ].join('\n')
  }
  if (card.kind === 'confirmation' && card.scope.pageObjectMount) {
    return '用户已确认挂载当前编辑器本地选定的 PAGE 数据对象及字段。调用无参数挂载工具，不需要重新查询目标。'
  }
  if (decision === 'resume') {
    return [
      '用户已确认以当前画布现状继续，旧命令不会重放。',
      `结果未确认的写调用：${(pending.unknownCallIds ?? []).join('、')}`,
      '请先读取当前画布事实，再在授权范围内继续。',
      ...(scope ? [`授权范围（最终）：${scopeText(scope)}`] : []),
    ].join('\n')
  }
  return [
    '用户已确认写入提案，本次续步的写入授权已生效。',
    `提案：${card.summary}`,
    ...(questions.length ? [`用户答复：\n${formatAnswers(questions, answers)}`] : []),
    ...(scope ? [`授权范围（最终）：${scopeText(scope)}`] : []),
    '请按最终授权范围执行画布写入；超出范围的操作会被拒绝。',
  ].join('\n')
}

/** PAGE 挂载工具返回模型时只保留状态，内部标识与理由留在本地结算。 */
function modelValueFor<T extends { status: string }>(tool: CanvasTool, value: T): object {
  return tool === 'lowcode_mount_page_object' ? { status: value.status } : value
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return !!value && typeof value === 'object' && !Array.isArray(value)
}

/** 解析模型提交的 JSON 问题数组；格式不合规返回 undefined。 */
function parseJsonQuestions(value: unknown): CanvasQuestion[] | undefined {
  if (typeof value !== 'string' || value.length > 8000) return
  try {
    return parseQuestions(JSON.parse(value))
  } catch {
    return
  }
}

/** 解析模型提交的写入提案 JSON；格式不合规返回 undefined。 */
function parseJsonProposal(value: unknown): { summary: string; scope: Record<string, unknown>; questions?: CanvasQuestion[]; executeNow?: true } | { error: string } | undefined {
  if (typeof value !== 'string' || value.length > 16000) return
  let parsed: unknown
  try {
    parsed = JSON.parse(value)
  } catch {
    return
  }
  if (!isRecord(parsed) || Object.keys(parsed).some(key => !['summary', 'scope', 'questions', 'executeNow'].includes(key))) return
  const { summary, scope, questions, executeNow } = parsed
  if (executeNow !== undefined && executeNow !== true) return
  if (typeof summary !== 'string' || !summary.trim() || summary.length > 200) return
  if (!isRecord(scope)) return
  const proposal = { summary, scope, ...(executeNow === true && { executeNow: true as const }) }
  if (questions === undefined) return proposal
  const add = scope.designValueAdd
  const initialValue = isRecord(add) && add.op === 'create_state' ? placeholderOf(add.payloadJson) : undefined
  const parsedQuestions = parseQuestions(questions, initialValue?.$answer)
  if (!parsedQuestions) return { error: 'questions 格式不合法。每题需要唯一的 id 和 text，必须提供选项或设置 allowCustom: true。选项由 label 和字符串 value 组成，payloadType 仅允许 string 或 json。' }
  return { ...proposal, questions: parsedQuestions }
}

/** 模型提交写入范围时的精简 schema 说明，用于可自纠错的失败原因。 */
const scopeSchemaHint = 'scope 形如 { addParentIds?: string[], editNodeIds?: string[], editAddedNodes?: boolean, 以及 designValueAdd/designFieldUpdate/stateUpdate/stateChange/pageMethodBinding/eventSequence/nodeAdd/nodeLiteral/nodeAppearance/nodeMove/nodeWrap/buttonAdd/buttonLabelEdit/composeAddedRegion/messageOnAddedButton 之一或多个 }；designValueAdd = { op, target, payloadJson(JSON 字符串) }；eventSequence = { nodeId, event: "onClick", stepsJson }，stepsJson 是 JSON 字符串，单动作也用数组，同类多个目标放在一个数据集动作的 targets 数组内；pageMethodBinding = { nodeId, event: "onClick", methodKey, previousMethodKey?, paramsJson? }。相对移动 nodeMove = { nodeId, fromParentId, toParentId, anchorId?, position? }。普通组件新增范围 nodeAdd = { parentId, componentName, slotName? }，单独提交。组合搭建先新增容器，子组件用真实父 ID 逐个新增，状态、属性绑定和事件分别申请。原指令还要求修改新增组件时，先新增，再用返回的真实 nodeId 逐项以 executeNow 申请 nodeLiteral 或 nodeAppearance 内联样式并执行，每项单独提交。单按钮新增范围 buttonAdd = { label?: string }，指定文案时填写原文。占位只能放在 designValueAdd.target 或 payloadJson。填充 payloadJson 且允许自由输入的问题必须声明 payloadType 为 string 或 json。'

const scopeFields = new Set([
  'addParentIds', 'editNodeIds', 'editAddedNodes', 'nodeAdd', 'nodeLiteral', 'nodeAppearance', 'nodeMove', 'nodeWrap', 'buttonAdd', 'buttonLabelEdit', 'composeAddedRegion',
  'messageOnAddedButton', 'pageObjectMount', 'designValueAdd', 'designFieldUpdate', 'stateUpdate', 'stateChange',
  'pageMethodBinding', 'eventSequence',
])
const designValueOps = new Set(['create_state', 'create_computed', 'update_computed', 'create_watch', 'update_watch', 'create_method_flow', 'update_method_flow', 'create_mounted_state_set', 'update_mounted_state_set', 'create_inject', 'update_inject', 'create_provide', 'update_provide', 'add_object_field', 'append_array_item', 'create_relation', 'create_local_form', 'add_dataset_field', 'append_dataset_rows'])
const placeholderKeys = new Set(['$answer'])

function isIdList(value: unknown): value is string[] {
  return Array.isArray(value) && value.length <= 50 && value.every(id => typeof id === 'string' && !!id.trim() && id.length <= 200)
}
function isPlaceholder(value: unknown): value is { $answer: string } {
  return isRecord(value) && Object.keys(value).length === 1 && typeof value.$answer === 'string' && /^[A-Za-z][\w-]{0,40}$/.test(value.$answer)
}

/** payloadJson 是 JSON 字符串字段，兼容模型把占位对象写成转义字符串的形式。 */
function placeholderOf(value: unknown): { $answer: string } | undefined {
  if (isPlaceholder(value)) return value
  if (typeof value !== 'string' || !value.includes('$answer')) return
  try {
    const parsed: unknown = JSON.parse(value)
    return isPlaceholder(parsed) ? parsed : undefined
  } catch {
    return undefined
  }
}
function isSafeKey(value: unknown): value is string {
  return typeof value === 'string' && !!value && value.trim() === value && !(value in Object.prototype) && value !== 'prototype'
}
/** 校验组件字面量工具的外部参数，并规范化 JSON 以供授权比对。
 * @param value - 模型传入的提案或工具参数。
 */
function parseNodeLiteral(value: unknown): CanvasWriteScope['nodeLiteral'] {
  if (!isRecord(value) || Object.keys(value).some(key => !['nodeId', 'prop', 'valueJson'].includes(key))
      || !isSafeKey(value.nodeId) || !isSafeKey(value.prop)
      || !/^[a-zA-Z][\w-]*$/.test(value.prop) || ['style', 'class', 'children'].includes(value.prop)
      || /^on[A-Z]/.test(value.prop) || typeof value.valueJson !== 'string') return
  try {
    const literal: unknown = JSON.parse(value.valueJson)
    if (typeof literal !== 'string' && typeof literal !== 'boolean'
        && !(typeof literal === 'number' && Number.isFinite(literal))) return
    return { nodeId: value.nodeId, prop: value.prop, valueJson: JSON.stringify(literal) }
  } catch {
    return
  }
}

/** 校验已有一级状态写入并规范化标量 JSON。 */
function parseStateUpdate(input: unknown): CanvasWriteScope['stateUpdate'] {
  if (!isRecord(input) || Object.keys(input).some(key => !['stateKey', 'valueJson'].includes(key))
      || !isSafeKey(input.stateKey) || !/^[A-Za-z][\w$]*$/.test(input.stateKey)) return
  const parsed = parseNodeLiteral({ nodeId: input.stateKey, prop: 'state', valueJson: input.valueJson })
  return parsed && { stateKey: input.stateKey, valueJson: parsed.valueJson }
}

/** 校验模型提供的样式或状态绑定参数。
 * @param input - 工具参数或写入提案范围。
 */
function parseNodeAppearance(input: unknown): CanvasWriteScope['nodeAppearance'] {
  if (!isRecord(input) || Object.keys(input).some(key => !['nodeId', 'kind', 'key', 'value', 'targetId'].includes(key))) return
  const { nodeId, kind, key, value, targetId } = input
  if (!isSafeKey(nodeId) || !isSafeKey(key) || !/^[a-zA-Z][\w-]*$/.test(key)
      || typeof value !== 'string' || !value.trim()) return
  if (kind === 'page_selector_style') {
    if (typeof targetId !== 'string' || targetId !== targetId.trim() || targetId.length > 160) return
    const selectors = targetId.split(',').map(selector => selector.replace(/^[ \t]+|[ \t]+$/g, ''))
    const classChain = /^\.[a-zA-Z_][\w-]*(?:(?:[ \t]*>[ \t]*|[ \t]+)\.[a-zA-Z_][\w-]*)*(?::(?:hover|focus|focus-visible|focus-within|active))?$/
    if (selectors.some(selector => !classChain.test(selector) || /[\r\n\u2028\u2029]/.test(selector))) return
    const normalized = selectors.map(selector => selector.replace(/[ \t]*>[ \t]*/g, ' > ').replace(/[ \t]+/g, ' '))
    return { nodeId, kind, key, value, targetId: normalized.join(', ') }
  }
  if (kind === 'style_target' || kind === 'page_class_style') {
    if (!isSafeKey(targetId) || !/^[a-zA-Z_][\w-]*$/.test(targetId)) return
    return { nodeId, kind, key, value, targetId }
  }
  if (kind === 'rebind_form_dataset' || kind === 'clone_form_dataset') {
    const keyPattern = /^[a-zA-Z][\w]*$/
    if (key !== 'data' || !isSafeKey(targetId) || !keyPattern.test(targetId)
        || !isSafeKey(value) || !keyPattern.test(value) || targetId === value) return
    return { nodeId, kind, key, value, targetId }
  }
  if (kind === 'replace_state_binding' || kind === 'clear_state_binding') {
    const validPath = (path: string) => path.split('.').every(key => isSafeKey(key) && /^[a-zA-Z_][\w]*$/.test(key))
    if (typeof targetId !== 'string' || !validPath(targetId)) return
    if (kind === 'clear_state_binding') {
      const literal = parseNodeLiteral({ nodeId, prop: key, valueJson: value })
      return literal ? { nodeId, kind, key, value: literal.valueJson, targetId } : undefined
    }
    if (targetId === value || !validPath(value)) return
    return { nodeId, kind, key, value, targetId }
  }
  if (targetId !== undefined) return
  if (kind === 'bind_state_path' || kind === 'bind_dataset_field') {
    const keys = value.split('.')
    if (keys.length < 2 || keys.some(key => !isSafeKey(key) || !/^[a-zA-Z_][\w]*$/.test(key))
        || (kind === 'bind_dataset_field' && (keys.length !== 3 || keys[1] !== 'current'))) return
  } else if (kind === 'bind_state' || kind === 'bind_computed') {
    if (!isSafeKey(value) || !/^[a-zA-Z_$][\w$]*$/.test(value)) return
  } else if (kind !== 'style' && kind !== 'page_style') return
  return { nodeId, kind, key, value }
}

/** 校验并规范化包装节点范围。
 * @param input - 来自模型的提案或工具参数。
 */
function parseNodeWrap(input: unknown): CanvasWriteScope['nodeWrap'] {
  if (!isRecord(input) || Object.keys(input).some(key => !['parentId', 'componentName', 'nodeIdsJson'].includes(key))
      || !isSafeKey(input.parentId) || input.componentName !== 'TSpace' || typeof input.nodeIdsJson !== 'string') return
  try {
    const ids: unknown = JSON.parse(input.nodeIdsJson)
    if (!Array.isArray(ids) || ids.length < 2 || !isIdList(ids) || !ids.every(isSafeKey)
        || new Set(ids).size !== ids.length || ids.includes(input.parentId)) return
    return { parentId: input.parentId, componentName: input.componentName, nodeIdsJson: JSON.stringify(ids) }
  } catch {
    return
  }
}

function isMachineString(value: unknown): value is string {
  return typeof value === 'string' && !/\p{Script=Han}/u.test(value) && !value.includes('${') && !value.includes('{{')
}

/** 省略 paramsJson 和空数组统一为无参数，非空基本字面量数组规范化为 JSON 字符串。 */
function parseMethodParams(value: unknown): { ok: true; value: string | undefined } | { ok: false } {
  if (value === undefined) return { ok: true, value: undefined }
  if (typeof value !== 'string' || value.length > 4000) return { ok: false }
  try {
    const parsed: unknown = JSON.parse(value)
    if (!Array.isArray(parsed) || parsed.length > 10) return { ok: false }
    const isLiteral = (item: unknown) => item === null || (typeof item === 'string' && !item.includes('${') && !item.includes('{{')) || typeof item === 'boolean'
      || typeof item === 'number' && Number.isFinite(item)
    if (!parsed.every(isLiteral)) return { ok: false }
    return { ok: true, value: parsed.length ? JSON.stringify(parsed) : undefined }
  } catch {
    return { ok: false }
  }
}

/** 严格解析页面方法绑定形状；方法与参数是否存在由浏览器按当前文档核对。 */
function parsePageMethodBinding(value: unknown): CanvasPageMethodBinding | undefined {
  if (!isRecord(value) || Object.keys(value).some(key => !['nodeId', 'event', 'methodKey', 'previousMethodKey', 'paramsJson'].includes(key))) return
  const { nodeId, event, methodKey, previousMethodKey, paramsJson } = value
  if (!isSafeKey(nodeId) || event !== 'onClick' || !isSafeKey(methodKey)
      || !/^[A-Za-z_$][\w$]*$/.test(methodKey) || methodKey in Object.prototype) return
  const params = parseMethodParams(paramsJson)
  if (!params.ok) return
  if (previousMethodKey !== undefined && (!isSafeKey(previousMethodKey) || !/^[A-Za-z_$][\w$]*$/.test(previousMethodKey)
      || previousMethodKey in Object.prototype || previousMethodKey === methodKey || params.value !== undefined)) return
  return { nodeId, event, methodKey, ...(previousMethodKey !== undefined && { previousMethodKey }), ...(params.value !== undefined && { paramsJson: params.value }) }
}

/** 校验 scope 中除 designValueAdd 之外的字段；返回规范对象或 undefined。 */
function parseScopeBase(record: Record<string, unknown>): CanvasWriteScope | undefined {
  if (Object.keys(record).some(key => !scopeFields.has(key))) return
  const { composeAddedRegion, messageOnAddedButton, stateChange, pageObjectMount, stateUpdate,
    designFieldUpdate, buttonAdd, buttonLabelEdit, pageMethodBinding, eventSequence, nodeAdd, nodeLiteral, nodeAppearance, nodeMove, nodeWrap } = record
  const addParentIds = record.addParentIds ?? []
  const editNodeIds = record.editNodeIds ?? []
  const editAddedNodes = record.editAddedNodes ?? false
  if (!isIdList(addParentIds) || !isIdList(editNodeIds) || typeof editAddedNodes !== 'boolean') return
  if (composeAddedRegion !== undefined && composeAddedRegion !== true) return
  if (messageOnAddedButton !== undefined && messageOnAddedButton !== true) return
  const scope: CanvasWriteScope = { addParentIds: [...addParentIds], editNodeIds: [...editNodeIds], editAddedNodes }
  if (composeAddedRegion === true) scope.composeAddedRegion = true
  if (messageOnAddedButton === true) scope.messageOnAddedButton = true
  if (nodeWrap !== undefined) {
    const parsed = parseNodeWrap(nodeWrap)
    if (!parsed || addParentIds.length || editNodeIds.length || editAddedNodes
        || Object.keys(record).some(key => !['nodeWrap', 'addParentIds', 'editNodeIds', 'editAddedNodes'].includes(key))) return
    scope.nodeWrap = parsed
  }
  if (nodeMove !== undefined) {
    if (!isRecord(nodeMove) || Object.keys(nodeMove).some(key => !['nodeId', 'fromParentId', 'toParentId', 'anchorId', 'position'].includes(key))
        || !isSafeKey(nodeMove.nodeId) || !isSafeKey(nodeMove.fromParentId) || !isSafeKey(nodeMove.toParentId)
        || nodeMove.nodeId === nodeMove.toParentId
        || (nodeMove.fromParentId === nodeMove.toParentId
          ? !isSafeKey(nodeMove.anchorId) || nodeMove.anchorId === nodeMove.nodeId
            || (nodeMove.position !== 'before' && nodeMove.position !== 'after')
          : nodeMove.anchorId !== undefined || nodeMove.position !== undefined)
        || addParentIds.length || editNodeIds.length || editAddedNodes
        || Object.keys(record).some(key => !['nodeMove', 'addParentIds', 'editNodeIds', 'editAddedNodes'].includes(key))) return
    scope.nodeMove = { nodeId: nodeMove.nodeId, fromParentId: nodeMove.fromParentId, toParentId: nodeMove.toParentId,
      ...(typeof nodeMove.anchorId === 'string' && (nodeMove.position === 'before' || nodeMove.position === 'after')
        && { anchorId: nodeMove.anchorId, position: nodeMove.position }) }
  }
  if (nodeAppearance !== undefined) {
    const parsed = parseNodeAppearance(nodeAppearance)
    if (!parsed || addParentIds.length || editNodeIds.length || editAddedNodes
        || Object.keys(record).some(key => !['nodeAppearance', 'addParentIds', 'editNodeIds', 'editAddedNodes'].includes(key))) return
    scope.nodeAppearance = parsed
  }
  if (nodeLiteral !== undefined) {
    const parsed = parseNodeLiteral(nodeLiteral)
    if (!parsed || addParentIds.length || editNodeIds.length || editAddedNodes
        || Object.keys(record).some(key => !['nodeLiteral', 'addParentIds', 'editNodeIds', 'editAddedNodes'].includes(key))) return
    scope.nodeLiteral = parsed
  }
  if (nodeAdd !== undefined) {
    if (!isRecord(nodeAdd) || Object.keys(nodeAdd).some(key => !['parentId', 'componentName', 'slotName'].includes(key))
        || !isSafeKey(nodeAdd.parentId) || !isSafeKey(nodeAdd.componentName)
        || (nodeAdd.slotName !== undefined && !isSafeKey(nodeAdd.slotName))
        || addParentIds.length || editNodeIds.length || editAddedNodes
        || Object.keys(record).some(key => !['nodeAdd', 'addParentIds', 'editNodeIds', 'editAddedNodes'].includes(key))) return
    scope.nodeAdd = { parentId: nodeAdd.parentId, componentName: nodeAdd.componentName,
      ...(typeof nodeAdd.slotName === 'string' && { slotName: nodeAdd.slotName }) }
  }
  if (buttonAdd !== undefined) {
    if (!isRecord(buttonAdd) || Object.keys(buttonAdd).some(key => key !== 'label')
        || (buttonAdd.label !== undefined && typeof buttonAdd.label !== 'string')
        || addParentIds.length !== 1 || composeAddedRegion || pageObjectMount || buttonLabelEdit) return
    scope.buttonAdd = { ...(typeof buttonAdd.label === 'string' && { label: buttonAdd.label }) }
  }
  if (pageObjectMount !== undefined) {
    if (!isRecord(pageObjectMount) || Object.keys(pageObjectMount).some(key => !['parentId', 'tableName', 'fieldNames'].includes(key))
        || !isIdList(pageObjectMount.fieldNames) || !pageObjectMount.fieldNames.length
        || new Set(pageObjectMount.fieldNames).size !== pageObjectMount.fieldNames.length
        || !['parentId', 'tableName'].every(key => isSafeKey((pageObjectMount as Record<string, unknown>)[key]))
        || !addParentIds.includes(pageObjectMount.parentId as string)) return
    scope.pageObjectMount = {
      parentId: pageObjectMount.parentId as string,
      tableName: pageObjectMount.tableName as string,
      fieldNames: pageObjectMount.fieldNames,
    }
  }
  if (buttonLabelEdit !== undefined) {
    if (!isRecord(buttonLabelEdit) || Object.keys(buttonLabelEdit).some(key => !['nodeId', 'value'].includes(key))
        || !isSafeKey(buttonLabelEdit.nodeId) || typeof buttonLabelEdit.value !== 'string'
        || editNodeIds.length !== 1 || !editNodeIds.includes(buttonLabelEdit.nodeId as string)) return
    scope.buttonLabelEdit = { nodeId: buttonLabelEdit.nodeId as string, value: buttonLabelEdit.value }
  }
  if (stateUpdate !== undefined) {
    const parsed = parseStateUpdate(stateUpdate)
    if (!parsed) return
    scope.stateUpdate = parsed
  }
  if (designFieldUpdate !== undefined) {
    const parsed = parseDesignField(designFieldUpdate)
    if (!parsed) return
    scope.designFieldUpdate = parsed
  }
  if (stateChange !== undefined) {
    if (!isRecord(stateChange) || Object.keys(stateChange).some(key => !['stateKey', 'value'].includes(key))
        || !isSafeKey(stateChange.stateKey) || !/^[A-Za-z][\w$]*$/.test(stateChange.stateKey as string)
        || !isMachineString(stateChange.value)) return
    scope.stateChange = { stateKey: stateChange.stateKey as string, value: stateChange.value }
  }
  if (eventSequence !== undefined) {
    const parsed = parseEventSequence(eventSequence)
    if (!parsed) return
    scope.eventSequence = parsed
  }
  if (pageMethodBinding !== undefined) {
    const parsed = parsePageMethodBinding(pageMethodBinding)
    if (!parsed) return
    scope.pageMethodBinding = parsed
  }
  return scope
}

// 只以同一请求已回读的新增事实确定落点。每一步仍须独立审查用户原话。
function allowsNextStep(scope: CanvasWriteScope, completed: CanvasResult[]): boolean | { appliedCount: number } {
  const { addParentIds, editNodeIds, editAddedNodes, ...actions } = scope
  if (editAddedNodes || Object.keys(actions).length !== 1) return false
  const done = completed.filter(item => item.status === 'applied')
  const nodes = done.flatMap(item => 'componentName' in item && 'parentId' in item && !('nodeIdsJson' in item) ? [item] : [])
  const created = (key: string) => done.some(item => 'op' in item && item.op === 'create_state' && item.target === key)
  const { nodeAdd, buttonAdd, nodeLiteral, nodeAppearance, designValueAdd, eventSequence } = actions
  if (addParentIds.length !== Number(!!buttonAdd) || editNodeIds.length !== Number(!!eventSequence)) return false
  if (nodeAdd || buttonAdd) {
    const child = nodeAdd ?? { parentId: addParentIds[0], componentName: 'TButton', slotName: undefined }
    if (!nodes.some(node => node.nodeId === child.parentId)) return false
    const appliedCount = nodes.filter(node => node.parentId === child.parentId && node.componentName === child.componentName
      && node.slotName === child.slotName && node.label === buttonAdd?.label).length
    if (!appliedCount) return true
    // 单按钮仍只授权一次。普通同类续增交给独立审查，数量不取自工具提案。
    return child.componentName !== 'TButton' && { appliedCount }
  }
  if (designValueAdd) return designValueAdd.op === 'create_state' && !created(designValueAdd.target)
  if (eventSequence) {
    const steps = JSON.parse(eventSequence.stepsJson)
    return editNodeIds[0] === eventSequence.nodeId
      && nodes.some(node => node.nodeId === eventSequence.nodeId && node.componentName === 'TButton')
      && !done.some(item => 'event' in item && item.nodeId === eventSequence.nodeId)
      && Array.isArray(steps) && steps.every(step => step.method === 'interaction.message'
        || (step.method === 'state.set' && created(step.stateKey)))
  }
  const id = (nodeLiteral ?? nodeAppearance)?.nodeId
  if (!nodes.some(node => node.nodeId === id)) return false
  const style = nodeAppearance?.kind === 'style'
  if (!nodeLiteral && !style && !(nodeAppearance?.kind === 'bind_state' && created(nodeAppearance.value))) return false
  const key = nodeLiteral?.prop ?? nodeAppearance?.key
  return !done.some(item => 'nodeId' in item && item.nodeId === id && (
    ('prop' in item && !style && item.prop === key)
    || ('key' in item && (item.kind === 'style') === style && item.key === key)))
}

/** 范围是否至少包含一种可执行写入动作。 */
function hasCapability(scope: CanvasWriteScopeTemplate | CanvasWriteScope): boolean {
  return !!(scope.nodeWrap || scope.nodeMove || scope.nodeAppearance || scope.nodeLiteral || scope.nodeAdd || scope.designValueAdd || scope.designFieldUpdate || scope.stateUpdate || scope.stateChange
    || scope.eventSequence || scope.pageMethodBinding || scope.pageObjectMount || scope.buttonLabelEdit || scope.composeAddedRegion
    || scope.messageOnAddedButton || scope.addParentIds.length)
}

/** 校验写入范围；designValueAdd 的 JSON 会规范化为可精确匹配的形式。 */
function parseScope(value: unknown): CanvasWriteScope | undefined {
  if (!isRecord(value)) return
  const scope = parseScopeBase(value)
  if (!scope) return
  const designValueAdd = value.designValueAdd
  if (designValueAdd === undefined) return scope
  const parsed = parseDesignValue(designValueAdd)
  if (!parsed) return
  if (scope.stateChange && parsed.op === 'create_state' && parsed.target !== scope.stateChange.stateKey) return
  return { ...scope, designValueAdd: parsed }
}

/**
 * 校验提案卡片展示用的范围模板；占位只允许出现在 designValueAdd.target/payloadJson，
 * 且必须引用同一提案中提出的问题。payload 占位的自由输入须预先声明编码类型。
 */
function parseScopeTemplate(value: unknown, questions: CanvasQuestion[]): CanvasWriteScopeTemplate | undefined {
  if (!isRecord(value)) return
  const scope = parseScopeBase(value)
  if (!scope) return
  const base = scope as Omit<CanvasWriteScope, 'designValueAdd'>
  const designValueAdd = value.designValueAdd
  if (designValueAdd === undefined) return base
  if (!isRecord(designValueAdd) || Object.keys(designValueAdd).some(key => !['op', 'target', 'payloadJson'].includes(key))) return
  const { op, target, payloadJson } = designValueAdd
  if (!designValueOps.has(op as string)) return
  const targetPlaceholder = placeholderOf(target)
  const payloadPlaceholder = placeholderOf(payloadJson)
  if (targetPlaceholder && !questions.some(question => question.id === targetPlaceholder.$answer)) return
  if (payloadPlaceholder) {
    if (!questions.some(question => question.id === payloadPlaceholder.$answer)) return
  }
  if (!targetPlaceholder && !payloadPlaceholder) {
    const parsed = parseDesignValue(designValueAdd)
    if (!parsed) return
    if (scope.stateChange && parsed.op === 'create_state' && parsed.target !== scope.stateChange.stateKey) return
    return { ...base, designValueAdd: { op: parsed.op, target: parsed.target, payloadJson: parsed.payloadJson } }
  }
  if (!targetPlaceholder) {
    // 目标键固定时可以先用同形状 JSON 校验 payload 的静态规则；失败说明模板本身不合法。
    if (typeof target !== 'string') return
    const parsed = parseDesignValue({ op, target, payloadJson: 'null' })
    if (!parsed) return
    if (scope.stateChange && op === 'create_state' && target !== scope.stateChange.stateKey) return
  } else if (!payloadPlaceholder) {
    const parsed = parseDesignValue({ op, target: 'placeholderProbe', payloadJson })
    if (!parsed) return
  }
  return {
    ...base,
    designValueAdd: {
      op: op as NonNullable<CanvasWriteScopeTemplate['designValueAdd']>['op'],
      target: (targetPlaceholder ?? target) as string | { $answer: string },
      payloadJson: (payloadPlaceholder ?? payloadJson) as string | { $answer: string },
    },
  }
}

/** 用已校验答复替换模板占位，并重新走完整范围校验。 */
function resolveScopeTemplate(template: CanvasWriteScopeTemplate, questions: CanvasQuestion[], answers: CanvasAnswer[]): { scope: CanvasWriteScope; userProvided?: boolean } | { error: string } {
  const designValueAdd = template.designValueAdd
  if (!designValueAdd) return { scope: template as CanvasWriteScope, userProvided: false }
  const lookup = (placeholder: { $answer: string }) => {
    const value = answers.find(item => item.id === placeholder.$answer)
    const question = questions.find(item => item.id === placeholder.$answer)
    if (!value || !question) return
    return { value, question }
  }
  // target 占位仍取选项机器值或 custom 原文（machine key 由最终 scope 校验）。
  const targetAnswer = (placeholder: { $answer: string }): string | undefined => {
    const found = lookup(placeholder)
    if (!found) return
    const selected = found.value.selected[0]
    if (selected !== undefined) {
      const option = found.question.options?.find(item => item.value === selected)
      if (option) return option.value
    }
    return found.question.allowCustom === true ? found.value.custom?.trim() || undefined : undefined
  }
  // 卡片发布前已校验自由输入的编码类型，选项直接使用机器值。
  const payloadAnswer = (placeholder: { $answer: string }): { value: string; source: 'option' | 'custom' } | { error: string } | undefined => {
    const found = lookup(placeholder)
    if (!found) return
    const selected = found.value.selected[0]
    if (selected !== undefined) {
      const option = found.question.options?.find(item => item.value === selected)
      if (option) return { value: option.value, source: 'option' }
    }
    if (found.question.allowCustom !== true) return
    const custom = found.value.custom?.trim()
    if (!custom) return
    if (found.question.payloadType === 'string') return { value: JSON.stringify(custom), source: 'custom' }
    try {
      return { value: JSON.stringify(JSON.parse(custom)), source: 'custom' }
    } catch {
      return { error: '初始值需要合法的 JSON 值。请按确认卡要求输入数字、布尔值或 JSON。' }
    }
  }
  const target = isPlaceholder(designValueAdd.target) ? targetAnswer(designValueAdd.target) : designValueAdd.target
  let payloadJson: string | undefined
  let userProvided = false
  if (isPlaceholder(designValueAdd.payloadJson)) {
    const resolved = payloadAnswer(designValueAdd.payloadJson)
    if (resolved && 'error' in resolved) return { error: resolved.error }
    payloadJson = resolved?.value
    userProvided = resolved?.source === 'custom'
  } else {
    payloadJson = designValueAdd.payloadJson
  }
  if (!isDesignValueTarget(target)) return { error: '状态键名必须以英文字母开头，只能包含字母、数字、下划线或 $，且不能使用保留键名。请修改键名。' }
  if (!payloadJson) return { error: '缺少设计态初始值，请填写对应问题。' }
  const finalScope = parseScope({
    ...template,
    designValueAdd: { op: designValueAdd.op, target, payloadJson },
  })
  if (!finalScope) return { error: '答复替换后的写入范围不合法，请重新选择或输入' }
  return { scope: finalScope, userProvided }
}

/** 当前授权内是否允许这次编辑器写入；窄范围与组合范围分别判定。 */
function allowsCanvasWrite(grant: WriteGrant, tool: CanvasEditorTool, args: Record<string, unknown>): boolean {
  const { scope, added, boundEvents, createdStates } = grant
  if (grant.stepApplied) return false
  if (scope.nodeWrap) return tool === 'lowcode_wrap_nodes' && !grant.nodesWrapped
    && args.parentId === scope.nodeWrap.parentId && args.componentName === scope.nodeWrap.componentName
    && args.nodeIdsJson === scope.nodeWrap.nodeIdsJson
  if (scope.nodeMove) return tool === 'lowcode_move_node'
    && args.nodeId === scope.nodeMove.nodeId && args.fromParentId === scope.nodeMove.fromParentId
    && args.toParentId === scope.nodeMove.toParentId
    && args.anchorId === scope.nodeMove.anchorId && args.position === scope.nodeMove.position
  if (scope.nodeAppearance) return tool === 'lowcode_set_node_appearance'
    && args.nodeId === scope.nodeAppearance.nodeId && args.kind === scope.nodeAppearance.kind
    && args.key === scope.nodeAppearance.key && args.value === scope.nodeAppearance.value
    && args.targetId === scope.nodeAppearance.targetId
  if (scope.nodeLiteral) return tool === 'lowcode_set_node_literal'
    && args.nodeId === scope.nodeLiteral.nodeId && args.prop === scope.nodeLiteral.prop
    && args.valueJson === scope.nodeLiteral.valueJson
  if (scope.nodeAdd) return tool === 'lowcode_add_node'
    && args.parentId === scope.nodeAdd.parentId && args.componentName === scope.nodeAdd.componentName
    && args.slotName === scope.nodeAdd.slotName
  const component = added.get(args.nodeId as string)
  switch (tool) {
    case 'lowcode_add_design_value': {
      const target = scope.designValueAdd
      return !!target && !grant.designValueAdded && args.op === target.op
        && args.target === target.target && args.payloadJson === target.payloadJson
    }
    case 'lowcode_set_design_field': {
      const target = scope.designFieldUpdate
      return !!target && args.kind === target.kind && args.stateKey === target.stateKey
        && args.path === target.path && args.valueJson === target.valueJson
    }
    case 'lowcode_set_state': {
      const target = scope.stateUpdate
      return !!target && args.stateKey === target.stateKey && args.valueJson === target.valueJson
    }
    case 'lowcode_mount_page_object': {
      const target = scope.pageObjectMount
      return !!target && !grant.mountedPageObject && args.parentId === target.parentId
        && args.tableName === target.tableName && Array.isArray(args.fieldNames)
        && args.fieldNames.length === target.fieldNames.length && args.fieldNames.every((key, i) => key === target.fieldNames[i])
    }
    case 'lowcode_add_node': {
      if (args.slotName !== undefined) return false
      if (scope.buttonAdd) return !grant.addedButtonId && args.componentName === 'TButton'
        && scope.addParentIds.includes(args.parentId as string)
      const inNewRegion = scope.composeAddedRegion && added.get(args.parentId as string) === 'TSpace'
      if (args.componentName === 'TButton') return scope.addParentIds.includes(args.parentId as string) || !!inNewRegion
      if (args.componentName === 'TInput') return !!inNewRegion
      return args.componentName === 'TSpace' && !!scope.composeAddedRegion && scope.addParentIds.includes(args.parentId as string)
    }
    case 'lowcode_set_node_prop': {
      if (args.prop === 'children') {
        if (scope.buttonAdd && args.nodeId === grant.addedButtonId)
          return scope.buttonAdd.label !== undefined
            && args.value === scope.buttonAdd.label
        if (scope.buttonLabelEdit) return args.nodeId === scope.buttonLabelEdit.nodeId && args.value === scope.buttonLabelEdit.value
        return !!scope.editAddedNodes && grant.addedButtonIds.has(args.nodeId as string)
      }
      if (!scope.composeAddedRegion) return false
      return (args.prop === 'placeholder' && component === 'TInput')
        || (args.prop === 'direction' && component === 'TSpace' && ['horizontal', 'vertical'].includes(args.value as string))
    }
    case 'lowcode_bind_message':
      return !!scope.messageOnAddedButton && component === 'TButton' && !boundEvents.has(args.nodeId as string)
        && typeof args.content === 'string' && !!args.content.trim()
        && !args.content.includes('${') && !args.content.includes('{{')
    case 'lowcode_bind_event_sequence': {
      const target = scope.eventSequence
      return !!target && !boundEvents.has(target.nodeId) && args.nodeId === target.nodeId
        && args.event === target.event && args.stepsJson === target.stepsJson
        && (scope.editNodeIds.includes(target.nodeId)
          || !!scope.editAddedNodes && added.get(target.nodeId) === 'TButton')
    }
    case 'lowcode_bind_page_method': {
      const target = scope.pageMethodBinding
      const nodeId = target?.nodeId
      return !!target && !boundEvents.has(nodeId as string) && args.nodeId === target.nodeId
        && args.event === target.event && args.methodKey === target.methodKey
        && args.previousMethodKey === target.previousMethodKey
        && (args.paramsJson ?? undefined) === target.paramsJson
        && (scope.editNodeIds.includes(nodeId as string)
          || !!scope.editAddedNodes && added.get(nodeId as string) === 'TButton')
    }
    case 'lowcode_bind_state_set':
      return component === 'TButton' && !boundEvents.has(args.nodeId as string) && !!scope.stateChange
        && createdStates.has(args.stateKey as string) && args.stateKey === scope.stateChange.stateKey
        && args.value === scope.stateChange.value
    default:
      return false
  }
}

function readSettlement(result: any, tool: CanvasTool, args: Record<string, unknown>): CanvasResult {
  if (tool === 'lowcode_add_design_value') {
    if (result?.status === 'applied' && result.op === args.op && result.target === args.target
      && result.payloadJson === args.payloadJson)
      return { status: 'applied', op: result.op, target: result.target, payloadJson: result.payloadJson }
    if (result?.status === 'cancelled') return { status: 'cancelled' }
    if (result?.status === 'unknown') return { status: 'unknown', reason: '无法确认设计态新增是否完成' }
    if (result?.status === 'blocked') return { status: 'blocked', reason: '当前编辑器未允许此次新增' }
    return { status: 'failed', reason: '新增结算不符合本次授权' }
  }
  if (tool === 'lowcode_set_design_field') {
    if (result?.status === 'applied' && result.kind === args.kind && result.stateKey === args.stateKey
      && result.path === args.path && result.valueJson === args.valueJson)
      return { status: 'applied', kind: result.kind, stateKey: result.stateKey, path: result.path, valueJson: result.valueJson }
    if (result?.status === 'cancelled') return { status: 'cancelled' }
    if (result?.status === 'unknown') return { status: 'unknown', reason: '无法确认字段初值是否已更新' }
    if (result?.status === 'blocked') return { status: 'blocked', reason: '当前编辑器未允许修改该字段初值' }
    return { status: 'failed', reason: '字段初值结算不符合本次授权' }
  }
  if (tool === 'lowcode_set_state') {
    if (result?.status === 'applied' && result.stateKey === args.stateKey
      && typeof result.valueJson === 'string' && result.valueJson === args.valueJson)
      return { status: 'applied', stateKey: result.stateKey, valueJson: result.valueJson }
    if (result?.status === 'cancelled') return { status: 'cancelled' }
    if (result?.status === 'unknown') return { status: 'unknown', reason: '无法确认状态初值是否已更新' }
    if (result?.status === 'blocked') return { status: 'blocked', reason: '当前编辑器未允许修改该状态初值' }
    return { status: 'failed', reason: '状态初值结算不符合本次授权' }
  }
  if (tool === 'lowcode_read_builtin_actions') {
    if (result?.status === 'cancelled') return { status: 'cancelled' }
    if (result?.status === 'blocked') return { status: 'blocked', reason: '当前未找到该内置动作命名空间' }
    const modules: CanvasBuiltinActions['modules'] = []
    if (result?.status === 'builtin-actions' && Array.isArray(result.modules)) {
      for (const module of result.modules) {
        if (!isRecord(module) || typeof module.namespace !== 'string'
            || (args.namespace !== undefined && args.namespace !== module.namespace)
            || !Array.isArray(module.actions)) return { status: 'failed', reason: '内置动作目录不符合契约' }
        const actions: CanvasBuiltinActions['modules'][number]['actions'] = []
        for (const action of module.actions) {
          if (!isRecord(action) || typeof action.method !== 'string' || !action.method.startsWith(module.namespace + '.')
              || (action.callStyle !== 'sync' && action.callStyle !== 'async') || typeof action.canvasConfigurable !== 'boolean')
            return { status: 'failed', reason: '内置动作目录不符合契约' }
          actions.push({ method: action.method, callStyle: action.callStyle, canvasConfigurable: action.canvasConfigurable,
            ...(typeof action.label === 'string' && { label: action.label }),
            ...(typeof action.description === 'string' && { description: action.description }),
            ...(typeof action.paramsHint === 'string' && { paramsHint: action.paramsHint }) })
        }
        modules.push({ namespace: module.namespace, actions })
      }
      if (args.namespace === 'nav') {
        if (!Array.isArray(result.pages) || result.pages.some((page: unknown) =>
          !isRecord(page) || typeof page.pageId !== 'string' || typeof page.name !== 'string'))
          return { status: 'failed', reason: '导航目录不符合契约' }
        return { status: 'builtin-actions', modules, pages: result.pages.map(({ pageId, name }: { pageId: string; name: string }) => ({ pageId, name })) }
      }
      return { status: 'builtin-actions', modules }
    }
    return { status: 'failed', reason: '无法读取内置动作目录' }
  }
  if (tool === 'lowcode_read_materials') {
    if (result?.status === 'cancelled') return { status: 'cancelled' }
    if (result?.status === 'blocked') return { status: 'blocked', reason: '当前 Web 未加载指定物料或文档不可读取' }
    return projectMaterials(result, args.componentName as string | undefined)
      ?? { status: 'failed', reason: '无法读取当前 Web 物料能力' }
  }
  if (tool === 'lowcode_bind_event_sequence') {
    const parsed = parseEventSequence(result?.status === 'applied'
      ? { nodeId: result.nodeId, event: result.event, stepsJson: result.stepsJson } : undefined)
    if (parsed && parsed.nodeId === args.nodeId && parsed.event === args.event
        && parsed.stepsJson === args.stepsJson && typeof result.flowId === 'string' && result.flowId.trim())
      return { status: 'applied', ...parsed, flowId: result.flowId }
    if (result?.status === 'cancelled') return { status: 'cancelled' }
    if (result?.status === 'unknown') return { status: 'unknown', reason: '无法确认事件流程是否绑定' }
    if (result?.status === 'blocked') return { status: 'blocked', reason: '当前编辑器未允许该事件流程绑定' }
    return { status: 'failed', reason: '事件流程结算不符合本次授权' }
  }
  if (tool === 'lowcode_read_page_context') {
    if (result?.status === 'cancelled') return { status: 'cancelled' }
    return projectPageContext(result) ?? { status: 'failed', reason: '无法读取当前页面设计态目录' }
  }
  function isOutlineEntry(node: any): boolean {
    return node && typeof node.nodeId === 'string' && typeof node.componentName === 'string'
      && (node.title === undefined || typeof node.title === 'string')
      && (node.text === undefined || typeof node.text === 'string')
      && (node.clickMethodKey === undefined || typeof node.clickMethodKey === 'string')
      && (node.bindings === undefined || (Array.isArray(node.bindings) && node.bindings.every(
        (binding: any) => binding && typeof binding.prop === 'string' && typeof binding.path === 'string')))
  }
  function isOutline(node: any): boolean {
    return isOutlineEntry(node) && Array.isArray(node.children) && node.children.every(isOutline)
  }
  if (tool === 'lowcode_bind_page_method') {
    const params = parseMethodParams(result?.paramsJson)
    if (result?.status === 'applied' && result.nodeId === args.nodeId && result.event === args.event
        && result.previousMethodKey === args.previousMethodKey
        && result.methodKey === args.methodKey && params.ok && params.value === (args.paramsJson as string | undefined)
        && typeof result.flowId === 'string' && result.flowId.trim())
      return { status: 'applied', nodeId: result.nodeId as string, event: 'onClick',
        ...(args.previousMethodKey !== undefined && { previousMethodKey: args.previousMethodKey as string }),
        methodKey: result.methodKey as string, ...(args.paramsJson !== undefined && { paramsJson: args.paramsJson as string }),
        flowId: result.flowId }
    if (result?.status === 'cancelled') return { status: 'cancelled' }
    if (result?.status === 'unknown') return { status: 'unknown', reason: '无法确认页面方法绑定是否完成' }
    if (result?.status === 'blocked') return { status: 'blocked', reason: '当前编辑器未允许该页面方法绑定' }
    return { status: 'failed', reason: '页面方法绑定结算不符合本次授权' }
  }
  if (result?.status === 'applied' && typeof result.nodeId === 'string' && result.nodeId.trim()) {
    if (tool === 'lowcode_mount_page_object' && typeof result.stateKey === 'string' && result.stateKey.trim())
      // 浏览器按契约只回 nodeId/stateKey；内部三元组由 Host 从本次授权填入本地结算。
      {
        const mounted = { status: 'applied' as const, nodeId: result.nodeId, parentId: args.parentId as string,
          tableName: args.tableName as string, fieldNames: args.fieldNames as string[], stateKey: result.stateKey }
        return mounted
      }
    if (tool === 'lowcode_add_node' && result.parentId === args.parentId && result.componentName === args.componentName
        && result.slotName === args.slotName && result.label === args.label)
      return { status: 'applied', nodeId: result.nodeId, parentId: result.parentId, componentName: result.componentName,
        ...(typeof args.slotName === 'string' && { slotName: args.slotName }),
        ...(typeof args.label === 'string' && { label: args.label }) }
    if (tool === 'lowcode_bind_state_set' && result.nodeId === args.nodeId && result.event === args.event
        && result.method === args.method && result.stateKey === args.stateKey && result.value === args.value
        && typeof result.flowId === 'string' && result.flowId.trim())
      return { status: 'applied', nodeId: result.nodeId, event: result.event, method: result.method,
        stateKey: result.stateKey, value: result.value, flowId: result.flowId }
    if (tool === 'lowcode_bind_message' && result.nodeId === args.nodeId && result.event === args.event
        && result.method === args.method && result.content === args.content && typeof result.flowId === 'string' && result.flowId.trim())
      return { status: 'applied', nodeId: result.nodeId, event: result.event, method: result.method, content: result.content, flowId: result.flowId }
    if (tool === 'lowcode_wrap_nodes' && result.parentId === args.parentId
        && result.componentName === args.componentName && result.nodeIdsJson === args.nodeIdsJson)
      return { status: 'applied', nodeId: result.nodeId, parentId: result.parentId,
        componentName: result.componentName, nodeIdsJson: result.nodeIdsJson }
    if (tool === 'lowcode_move_node' && result.nodeId === args.nodeId
        && result.fromParentId === args.fromParentId && result.toParentId === args.toParentId
        && result.anchorId === args.anchorId && result.position === args.position)
      return { status: 'applied', nodeId: result.nodeId, fromParentId: result.fromParentId,
        toParentId: result.toParentId, ...(typeof args.anchorId === 'string'
          && (args.position === 'before' || args.position === 'after') && { anchorId: args.anchorId, position: args.position }) }
    if (tool === 'lowcode_set_node_appearance' && result.nodeId === args.nodeId
        && result.kind === args.kind && result.key === args.key && result.value === args.value
        && result.targetId === args.targetId && typeof result.actual === 'string')
      return { status: 'applied', nodeId: result.nodeId, kind: result.kind, key: result.key,
        value: result.value, actual: result.actual, ...(typeof args.targetId === 'string' && { targetId: args.targetId }) }
    if (tool === 'lowcode_set_node_literal' && result.nodeId === args.nodeId
        && result.prop === args.prop && result.valueJson === args.valueJson)
      return { status: 'applied', nodeId: result.nodeId, prop: result.prop, valueJson: result.valueJson }
    if (tool === 'lowcode_set_node_prop' && result.nodeId === args.nodeId && result.prop === args.prop && result.value === args.value)
      return { status: 'applied', nodeId: result.nodeId, prop: result.prop, value: result.value }
  }
  if (result?.status === 'unknown' && typeof result.reason === 'string') return { status: 'unknown', reason: result.reason }
  if (result?.status === 'blocked' && typeof result.reason === 'string') return { status: 'blocked', reason: result.reason }
  if (tool === 'lowcode_read_outline' && result?.status === 'read' && typeof result.truncated === 'boolean' && isOutline(result.root)
      && Array.isArray(result.selection) && result.selection.every(isOutlineEntry))
    return { status: 'read', root: result.root, truncated: result.truncated,
      selection: result.selection.map(({ nodeId, componentName, title, text, bindings, clickMethodKey }: Omit<OutlineNode, 'children'>) =>
        ({ nodeId, componentName, title, text, bindings, clickMethodKey })) }
  if (result?.status === 'cancelled') return { status: 'cancelled' }
  if (result?.status === 'failed' && typeof result.reason === 'string') return { status: 'failed', reason: result.reason }
  return { status: 'failed', reason: '画布响应不符合契约' }
}

function parseDesignField(value: unknown): import('../canvas-contract.ts').CanvasArgs<'lowcode_set_design_field'> | undefined {
  if (!isRecord(value)) return
  const { kind, stateKey, path, valueJson } = value
  if ((kind !== 'object' && kind !== 'dataset') || typeof stateKey !== 'string'
    || !/^[A-Za-z][\w$]*$/.test(stateKey) || stateKey in Object.prototype
    || typeof path !== 'string' || typeof valueJson !== 'string') return
  const segments = path.split('.')
  if ((kind === 'dataset' && segments.length !== 1)
    || segments.some(segment => !segment || segment.trim() !== segment
      || segment in Object.prototype || segment === 'prototype')) return
  try {
    const literal: unknown = JSON.parse(valueJson)
    if (literal !== null && typeof literal !== 'string' && typeof literal !== 'boolean'
      && !(typeof literal === 'number' && Number.isFinite(literal))) return
    return { kind, stateKey, path, valueJson: JSON.stringify(literal) }
  } catch {
    return undefined
  }
}

function matches(expected: object, actual: unknown): boolean {
  return actual !== null && typeof actual === 'object'
    && Object.entries(expected).every(([key, value]) => (actual as Record<string, unknown>)[key] === value)
}

async function readRequest(request: IncomingMessage): Promise<Record<string, unknown>> {
  let body = ''
  for await (const chunk of request) {
    body += chunk.toString()
    if (body.length > 8192) throw new Error('Request too large')
  }
  return JSON.parse(body)
}
