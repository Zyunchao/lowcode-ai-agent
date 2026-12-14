import type { CanvasAnswer, CanvasQuestion } from '../canvas-contract.ts'

export interface CanvasProposal {
  summary: string
  scope: unknown
  questions?: CanvasQuestion[]
}

export const maxQuestions = 8
const maxOptions = 20

function isText(value: unknown, max = 200): value is string {
  return typeof value === 'string' && !!value.trim() && value.length <= max
}

function isKey(value: unknown): value is string {
  return typeof value === 'string' && /^[A-Za-z][\w-]{0,40}$/.test(value)
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return !!value && typeof value === 'object' && !Array.isArray(value)
}

function parseOptions(value: unknown, allowBoolean: boolean): { label: string; value: string }[] | undefined {
  if (!Array.isArray(value) || !value.length || value.length > maxOptions) return
  const values = new Set<string>()
  const options: { label: string; value: string }[] = []
  for (const item of value) {
    if (!isRecord(item)) return
    const { label, value: input } = item
    const optionValue = allowBoolean && typeof input === 'boolean' ? String(input) : input
    if (!isText(label, 100) || typeof optionValue !== 'string' || !optionValue || optionValue.length > 200
        || values.has(optionValue)) return
    values.add(optionValue)
    options.push({ label: label.trim(), value: optionValue })
  }
  return options
}

/**
 * 严格解析模型提交的结构化问题数组，只保留契约字段。
 * @param value - 工具参数解析出的 JSON 问题数组。
 * @param booleanOptionQuestionId - 引用到一级状态初值的题目，允许将 JSON 布尔选项编码成现有字符串契约。
 */
export function parseQuestions(value: unknown, booleanOptionQuestionId?: string): CanvasQuestion[] | undefined {
  if (!Array.isArray(value) || !value.length || value.length > maxQuestions) return
  const ids = new Set<string>()
  const questions: CanvasQuestion[] = []
  for (const item of value) {
    if (!isRecord(item) || Object.keys(item).some(key => !['id', 'text', 'options', 'allowCustom', 'payloadType'].includes(key))) return
    const { id, text, options, allowCustom, payloadType } = item
    if (!isKey(id) || ids.has(id) || !isText(text, 400)) return
    if (allowCustom !== undefined && typeof allowCustom !== 'boolean') return
    if (payloadType !== undefined && payloadType !== 'string' && payloadType !== 'json') return
    const parsedOptions = options === undefined ? undefined : parseOptions(options, id === booleanOptionQuestionId && payloadType !== 'string')
    if (options !== undefined && !parsedOptions) return
    // 没有可选项的必须允许自定义输入，否则用户无法作答。
    if (!parsedOptions?.length && allowCustom !== true) return
    ids.add(id)
    questions.push({
      id,
      text: text.trim(),
      ...(parsedOptions && { options: parsedOptions }),
      ...(allowCustom !== undefined && { allowCustom }),
      ...(payloadType !== undefined && { payloadType }),
    })
  }
  return questions
}

export interface ParsedReply {
  cardId: string
  answers?: CanvasAnswer[]
  confirm?: boolean
}

/**
 * 严格解析答复 RPC 的输入形状，不信任浏览器字段。
 * @param value - lowcode/reply 的 input 参数。
 */
export function parseReply(value: unknown): ParsedReply | undefined {
  if (!isRecord(value) || Object.keys(value).some(key => !['cardId', 'answers', 'confirm'].includes(key))) return
  const { cardId, answers, confirm } = value
  if (typeof cardId !== 'string' || !cardId || cardId.length > 100) return
  if (confirm !== undefined && typeof confirm !== 'boolean') return
  if (answers === undefined) return { cardId, ...(confirm !== undefined && { confirm }) }
  if (!Array.isArray(answers) || answers.length > maxQuestions) return
  const parsed: CanvasAnswer[] = []
  for (const item of answers) {
    if (!isRecord(item) || Object.keys(item).some(key => !['id', 'selected', 'custom'].includes(key))) return
    const { id, selected, custom } = item
    if (!isKey(id) || !Array.isArray(selected) || !selected.every(option => typeof option === 'string')
        || selected.length > maxOptions) return
    if (custom !== undefined && !isText(custom, 500)) return
    parsed.push({ id, selected: [...selected], ...(custom !== undefined && { custom: custom.trim() }) })
  }
  return { cardId, answers: parsed, ...(confirm !== undefined && { confirm }) }
}

/**
 * 校验答复与卡片问题一一对应；不合规返回给用户可理解的原因。
 * @param questions - 卡片发布时保存的问题。
 * @param answers - 浏览器提交的结构化答复。
 * @returns 校验通过的答复，或拒绝原因。
 */
export function validateAnswers(questions: CanvasQuestion[], answers: CanvasAnswer[] | undefined): { answers: CanvasAnswer[] } | { error: string } {
  if (!questions.length) return answers?.length ? { error: '该卡片不接受问题答复' } : { answers: [] }
  if (!answers?.length) return { error: '卡片问题尚未全部作答' }
  const expected = new Map(questions.map(question => [question.id, question]))
  const seen = new Set<string>()
  for (const answer of answers) {
    const question = expected.get(answer.id)
    if (!question) return { error: '答复包含卡片未提出的问题' }
    if (seen.has(answer.id)) return { error: '同一问题被重复答复' }
    seen.add(answer.id)
    if (question.options?.length) {
      const custom = answer.custom?.trim()
      if (answer.selected.length && custom) return { error: '该问题只能选择选项或输入自定义值其中之一' }
      if (answer.selected.length) {
        if (answer.selected.length !== 1) return { error: '该问题需要且只能选择一个选项' }
        if (!question.options.some(option => option.value === answer.selected[0])) return { error: '所选选项不属于原问题' }
      } else {
        if (question.allowCustom !== true) return { error: '该问题需要从选项中选择一项' }
        if (!custom) return { error: '该问题需要选择选项或输入自定义值' }
      }
    } else {
      if (answer.selected.length) return { error: '该问题不接受选项答复' }
      if (!answer.custom) return { error: '该问题需要自定义输入' }
    }
  }
  if (seen.size !== expected.size) return { error: '卡片问题尚未全部作答' }
  return { answers }
}

/**
 * 把已校验答复渲染成模型续步可见的中性文本，机器值随标签一并保留。
 * @param questions - 卡片问题。
 * @param answers - 已校验答复。
 */
export function formatAnswers(questions: CanvasQuestion[], answers: CanvasAnswer[]): string {
  return answers.map(answer => {
    const question = questions.find(item => item.id === answer.id)
    if (!question) return ''
    if (question.options?.length) {
      if (!answer.selected.length) return `- ${question.text}：${answer.custom}`
      const selected = answer.selected[0]
      const label = question.options.find(option => option.value === selected)?.label ?? selected
      return `- ${question.text}：${label}（值：${selected}）`
    }
    return `- ${question.text}：${answer.custom}`
  }).filter(Boolean).join('\n')
}
