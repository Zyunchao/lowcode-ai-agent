import type { CanvasMaterials } from '../canvas-contract.ts'

/**
 * 校验浏览器物料结算并只保留能力元信息，防止 snippet、默认值或源码进入模型历史。
 * @param value - 浏览器返回的未信任结算。
 * @param componentName - 本次指定查询的组件名，省略表示只查目录。
 */
export function projectMaterials(value: unknown, componentName?: string): CanvasMaterials | undefined {
  const record = (v: unknown): v is Record<string, any> => !!v && typeof v === 'object' && !Array.isArray(v)
  if (!record(value) || value.status !== 'materials' || !Array.isArray(value.materials)) return
  const materials: CanvasMaterials['materials'] = []
  for (const row of value.materials) {
    if (!record(row) || typeof row.componentName !== 'string' || !row.componentName.trim()
        || typeof row.isContainer !== 'boolean') return
    materials.push({ componentName: row.componentName, isContainer: row.isContainer,
      ...(typeof row.title === 'string' && { title: row.title }) })
  }
  if (componentName === undefined) return { status: 'materials', materials }
  const d = value.detail
  if (!record(d) || d.componentName !== componentName || !materials.some(row => row.componentName === componentName)
      || !Array.isArray(d.props) || !Array.isArray(d.slots) || !Array.isArray(d.events) || !Array.isArray(d.styleTargets) || typeof d.allowStyle !== 'boolean' || typeof d.canAddNode !== 'boolean') return
  const named = (row: unknown) => record(row) && typeof row.name === 'string' && !!row.name.trim()
  const title = (row: Record<string, any>) => typeof row.title === 'string' ? { title: row.title } : {}
  const props: NonNullable<CanvasMaterials['detail']>['props'] = []
  for (const row of d.props) {
    if (!named(row)) return
    const options: { label: string; value: string | number | boolean }[] = []
    if (row.options !== undefined) {
      if (!Array.isArray(row.options)) return
      for (const option of row.options) {
        if (!record(option) || typeof option.label !== 'string'
            || !(typeof option.value === 'string' || typeof option.value === 'boolean'
              || typeof option.value === 'number' && Number.isFinite(option.value))) return
        options.push({ label: option.label, value: option.value })
      }
    }
    props.push({ name: row.name, ...title(row), ...(row.options !== undefined && { options }) })
  }
  if (!d.slots.every(named) || !d.events.every(named)) return
  const slots = d.slots.map((row: Record<string, any>) => ({ name: row.name as string, ...title(row) }))
  const events: NonNullable<CanvasMaterials['detail']>['events'] = []
  for (const row of d.events) {
    if (row.formalParams !== undefined && (!Array.isArray(row.formalParams)
        || !row.formalParams.every((param: unknown) => typeof param === 'string'))) return
    events.push({ name: row.name, ...title(row), ...(row.formalParams !== undefined && { formalParams: [...row.formalParams] }) })
  }
  const styleTargets: NonNullable<CanvasMaterials['detail']>['styleTargets'] = []
  for (const row of d.styleTargets) {
    if (!record(row) || typeof row.id !== 'string' || !row.id.trim()
        || typeof row.label !== 'string' || !row.label.trim()) return
    styleTargets.push({ id: row.id, label: row.label })
  }
  return { status: 'materials', materials, detail: {
    componentName, props, allowStyle: d.allowStyle, canAddNode: d.canAddNode, slots, events, styleTargets,
  } }
}
