import type { CanvasArgs } from '../canvas-contract.ts'

function record(value: unknown): value is Record<string, unknown> {
  return !!value && typeof value === 'object' && !Array.isArray(value)
}

function key(value: unknown): value is string {
  return typeof value === 'string' && !!value && value.trim() === value
    && !(value in Object.prototype) && value !== 'prototype'
}

/** 校验设计态新增使用的页面状态键。
 * @param value - 提案中的固定键或用户答复替换后的键。
 */
export function isDesignValueTarget(value: unknown): value is string {
  return key(value) && /^[A-Za-z][\w$]*$/.test(value)
}

function methodPair(value: unknown, target: string): value is string[] {
  return Array.isArray(value) && value.length === 2 && value.every(isDesignValueTarget)
    && value[0] !== value[1] && !value.includes(target)
}

function safeJson(value: unknown): boolean {
  if (value === null || typeof value === 'string' || typeof value === 'boolean') return true
  if (typeof value === 'number') return Number.isFinite(value)
  if (Array.isArray(value)) return value.every(safeJson)
  return record(value) && !['JSExpression', 'JSFunction', 'JSFuncFlow', 'JSSlot'].includes(value.type as string)
    && Object.entries(value).every(([name, item]) => key(name) && safeJson(item))
}

/**
 * 校验新增命令的目标与 JSON 形状，返回用于精确匹配授权的规范参数。
 * @param input - 由提交范围或工具参数传入的未信任命令。
 */
export function parseDesignValue(input: unknown): CanvasArgs<'lowcode_add_design_value'> | undefined {
  if (!record(input)) return
  const { op, target, payloadJson } = input
  if (!isDesignValueTarget(target) || typeof payloadJson !== 'string') return
  try {
    const payload: unknown = JSON.parse(payloadJson)
    if (!safeJson(payload)) return
    switch (op) {
      case 'create_state':
      case 'append_array_item':
        break
      case 'create_computed':
        if (!record(payload) || Object.keys(payload).length !== 1 || !isDesignValueTarget(payload.stateKey)) return
        break
      case 'update_computed':
        if (!record(payload) || Object.keys(payload).length !== 2 || !isDesignValueTarget(payload.stateKey)
            || !isDesignValueTarget(payload.previousStateKey) || payload.stateKey === payload.previousStateKey) return
        return { op, target, payloadJson: JSON.stringify({ previousStateKey: payload.previousStateKey, stateKey: payload.stateKey }) }
      case 'create_method_flow':
        if (!methodPair(payload, target)) return
        break
      case 'update_method_flow': {
        if (!record(payload) || Object.keys(payload).length !== 2) return
        const { previousMethodKeys, methodKeys } = payload
        if (!methodPair(previousMethodKeys, target) || !methodPair(methodKeys, target)
            || methodKeys.every((key, index) => key === previousMethodKeys[index])) return
        return { op, target, payloadJson: JSON.stringify({ previousMethodKeys, methodKeys }) }
      }
      case 'update_mounted_state_set':
      case 'update_inject':
      case 'update_provide': {
        if (!record(payload) || Object.keys(payload).length !== 2) return
        const { previousValue, value } = payload
        if (typeof previousValue !== typeof value || previousValue === value) return
        if (op === 'update_inject' && (!key(previousValue) || !key(value))) return
        if (typeof value !== 'string' && !(op === 'update_provide'
            && (typeof value === 'boolean' || typeof value === 'number'))) return
        return { op, target, payloadJson: JSON.stringify({ previousValue, value }) }
      }
      case 'create_mounted_state_set':
        if (typeof payload !== 'string') return
        break
      case 'update_watch':
        if (!record(payload) || Object.keys(payload).length !== 2 || !isDesignValueTarget(payload.previousMethodKey)
            || !isDesignValueTarget(payload.methodKey) || payload.methodKey === payload.previousMethodKey) return
        return { op, target, payloadJson: JSON.stringify({ previousMethodKey: payload.previousMethodKey, methodKey: payload.methodKey }) }
      case 'create_watch':
        if (!record(payload) || Object.keys(payload).length !== 1 || !isDesignValueTarget(payload.methodKey)) return
        break
      case 'create_inject':
        if (!record(payload) || Object.keys(payload).length !== 1 || !key(payload.from)) return
        break
      case 'create_provide':
        if (typeof payload !== 'string' && typeof payload !== 'boolean' && typeof payload !== 'number') return
        break
      case 'add_object_field':
        if (!record(payload) || Object.keys(payload).length !== 2 || !Object.hasOwn(payload, 'value')
          || typeof payload.path !== 'string' || !payload.path.split('.').every(key)) return
        break
      case 'create_relation':
        if (!record(payload) || Object.keys(payload).length !== 3 || !isDesignValueTarget(payload.mainTable)
            || payload.mainTable === target || !isDesignValueTarget(payload.mainField) || !isDesignValueTarget(payload.subField)) return
        break
      case 'create_local_form': {
        if (!record(payload) || Object.keys(payload).length !== 3 || !key(payload.parentId)
            || typeof payload.label !== 'string' || !payload.label.trim()
            || !Array.isArray(payload.fields) || !payload.fields.length || payload.fields.length > 50) return
        const names = new Set<string>()
        for (const field of payload.fields) {
          if (!record(field) || Object.keys(field).length !== 3 || !isDesignValueTarget(field.fieldKey)
              || names.has(field.fieldKey) || typeof field.label !== 'string' || !field.label.trim()
              || !['varchar', 'int', 'decimal', 'date'].includes(field.type as string)) return
          names.add(field.fieldKey)
        }
        break
      }
      case 'add_dataset_field':
        if (!record(payload) || !key(payload.fieldKey)) return
        if (payload.source === 'existing') {
          if (Object.keys(payload).length !== 2) return
        } else if (payload.source !== 'new' || Object.keys(payload).length !== 4
          || typeof payload.label !== 'string' || !payload.label.trim()
          || !['varchar', 'int', 'decimal', 'date', 'timestamp', 'json'].includes(payload.type as string)) return
        break
      case 'append_dataset_rows':
        if (!Array.isArray(payload) || !payload.length || payload.length > 20 || !payload.every(record)) return
        break
      default:
        return
    }
    return { op, target, payloadJson: JSON.stringify(payload) }
  } catch {
    return
  }
}
