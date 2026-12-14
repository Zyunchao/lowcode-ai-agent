import { isDesignValueTarget } from './design-value.ts'
import type { CanvasPageContext } from '../canvas-contract.ts'

function record(value: unknown): Record<string, unknown> | undefined {
  if (value && typeof value === 'object' && !Array.isArray(value)) return value as Record<string, unknown>
}

function list<T>(value: unknown, project: (row: Record<string, unknown>) => T | undefined): T[] | undefined {
  if (!Array.isArray(value)) return
  const entries: T[] = []
  for (const item of value) {
    const row = record(item)
    const projected = row && project(row)
    if (!projected) return
    entries.push(projected)
  }
  return entries
}

function field(row: Record<string, unknown>, label = true) {
  if (typeof row.key !== 'string' || !row.key.trim()) return
  return {
    key: row.key,
    ...(label && typeof row.label === 'string' && { label: row.label }),
    ...(typeof row.type === 'string' && { type: row.type }),
  }
}

/**
 * 从浏览器结算只保留声明目录，不把整行对象或错误理由转给模型。
 * @param value - 当前编辑器回传的未信任结算。
 */
export function projectPageContext(value: unknown): CanvasPageContext | undefined {
  const result = record(value)
  if (result?.status !== 'context') return
  const dataObjects = list(result.dataObjects, row => {
    const fields = list(row.fields, item => field(item))
    if (typeof row.key !== 'string' || !row.key.trim() || typeof row.label !== 'string' || typeof row.type !== 'string' || !fields) return
    return { key: row.key, label: row.label, type: row.type, fields }
  })
  const state = list(result.state, row => field(row))
  const dataSets = list(result.dataSets, row => {
    const fields = list(row.fields, item => field(item, false))
    if (typeof row.key !== 'string' || !row.key.trim() || !fields) return
    return { key: row.key, fields,
      ...(row.canReload === true && { canReload: true as const }),
      ...(row.canInitCurrent === true && { canInitCurrent: true as const }) }
  })
  const methods = list(result.methods, row => {
    if (typeof row.key !== 'string' || !row.key.trim() || !Array.isArray(row.params)
        || !row.params.every(param => typeof param === 'string')) return
    return { key: row.key, ...(typeof row.label === 'string' && { label: row.label }), params: [...row.params],
      ...(Array.isArray(row.methodKeys) && row.methodKeys.length === 2 && row.methodKeys.every(isDesignValueTarget)
        && { methodKeys: [...row.methodKeys] }) }
  })
  const vue = record(result.vueContext)
  const keyOnly = (row: Record<string, unknown>) =>
    typeof row.key === 'string' && row.key.trim() ? { key: row.key } : undefined
  const computed = list(vue?.computed, row => {
    const item = keyOnly(row)
    return item && typeof row.writable === 'boolean' ? { ...item, writable: row.writable,
      ...(typeof row.sourceStateKey === 'string' && { sourceStateKey: row.sourceStateKey }) } : undefined
  })
  const watch = list(vue?.watch, row => {
    const item = keyOnly(row)
    return item && typeof row.deep === 'boolean' && typeof row.immediate === 'boolean'
      ? { ...item, deep: row.deep, immediate: row.immediate,
          ...(isDesignValueTarget(row.methodKey) && { methodKey: row.methodKey }) } : undefined
  })
  const inject = list(vue?.inject, row => {
    const item = keyOnly(row)
    return item && typeof row.from === 'string' ? { ...item, from: row.from } : undefined
  })
  const provide = list(vue?.provide, keyOnly)
  const lifeCycles = list(vue?.lifeCycles, keyOnly)
  const provideMode = vue?.provideMode
  if (dataObjects && state && dataSets && methods && computed && watch && inject && provide && lifeCycles
      && (provideMode === 'object' || provideMode === 'function'))
    return { status: 'context', dataObjects, state, dataSets, methods,
      vueContext: { computed, watch, inject, provide, lifeCycles, provideMode } }
}
