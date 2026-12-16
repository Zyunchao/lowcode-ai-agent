import { isDesignValueTarget } from './design-value.ts'
import type { CanvasArgs, CanvasEventBranch, CanvasSequenceStep } from '../canvas-contract.ts'

/**
 * 在 Host 入口校验并规范化顺序和条件事件；不允许额外参数或可执行表达式。
 * @param value - 模型提案或工具参数，包含按钮、事件与动作 JSON。
 */
export function parseEventSequence(value: unknown): CanvasArgs<'lowcode_bind_event_sequence'> | undefined {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return
  const record = value as Record<string, unknown>
  if (Object.keys(record).some(key => !['nodeId', 'event', 'stepsJson'].includes(key))) return
  if (typeof record.nodeId !== 'string' || !record.nodeId.trim() || record.nodeId.length > 200
      || record.event !== 'onClick' || typeof record.stepsJson !== 'string') return
  let steps: unknown
  try { steps = JSON.parse(record.stepsJson) } catch { return }
  let branch: Record<string, unknown> | undefined
  if (!Array.isArray(steps)) {
    if (!steps || typeof steps !== 'object') return
    branch = steps as Record<string, unknown>
    if (Object.keys(branch).length !== 3 || typeof branch.methodKey !== 'string'
        || !/^[A-Za-z_$][\w$]*$/.test(branch.methodKey) || branch.methodKey in Object.prototype
        || branch.methodKey === 'prototype') return
  }
  const actions = branch ? [branch.whenTrue, branch.whenFalse] : steps
  if (!Array.isArray(actions) || actions.length < 1 || actions.length > 2) return
  const normalized: CanvasSequenceStep[] = []
  for (const raw of actions) {
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return
    const literal = (v: unknown): v is string => typeof v === 'string' && !v.includes('${') && !v.includes('{{')
    if (raw.method === 'state.set') {
      if (Object.keys(raw).some(key => !['method', 'stateKey', 'value'].includes(key))
          || typeof raw.stateKey !== 'string' || !/^[A-Za-z][\w$]*$/.test(raw.stateKey)
          || raw.stateKey in Object.prototype || !literal(raw.value)
          || /[\u3400-\u4dbf\u4e00-\u9fff\uf900-\ufaff]/.test(raw.value)) return
      normalized.push({ method: raw.method, stateKey: raw.stateKey, value: raw.value })
    } else if (raw.method === 'nav.toPage') {
      if (Object.keys(raw).length !== 3 || !literal(raw.targetPageId) || !raw.targetPageId.trim()
          || !literal(raw.targetName) || !raw.targetName.trim()) return
      normalized.push({ method: raw.method, targetPageId: raw.targetPageId, targetName: raw.targetName })
    } else if (['modal.open', 'modal.close', 'dom.show', 'dom.hide', 'dom.enable', 'dom.disable'].includes(raw.method)) {
      if (Object.keys(raw).length !== 2 || !literal(raw.targetId) || !raw.targetId.trim()
          || raw.targetId.trim() !== raw.targetId || raw.targetId.length > 200) return
      normalized.push({ method: raw.method, targetId: raw.targetId })
    } else if (raw.method === 'dataSetOpt.reload' || raw.method === 'dataSetOpt.initCurrent') {
      if (Object.keys(raw).length !== 2 || !Array.isArray(raw.targets) || !raw.targets.length
          || !raw.targets.every(isDesignValueTarget) || new Set(raw.targets).size !== raw.targets.length) return
      normalized.push({ method: raw.method, targets: raw.targets })
    } else if (raw.method === 'interaction.message') {
      if (Object.keys(raw).some(key => !['method', 'content'].includes(key))
          || !literal(raw.content) || !raw.content.trim()) return
      normalized.push({ method: raw.method, content: raw.content })
    } else return
  }
  if (branch) {
    const condition: CanvasEventBranch = {
      methodKey: branch.methodKey as string,
      whenTrue: normalized[0],
      whenFalse: normalized[1],
    }
    return { nodeId: record.nodeId, event: record.event, stepsJson: JSON.stringify(condition) }
  }
  if (new Set(normalized.map(step => step.method)).size !== normalized.length) return
  return { nodeId: record.nodeId, event: record.event, stepsJson: JSON.stringify(normalized) }
}
