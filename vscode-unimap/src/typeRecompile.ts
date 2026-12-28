import { compileLeanTypes, type CompileSchema } from './leanTypeCompiler'
import { createTypeRecompilePlan, type PlanType, type RecompileOptions } from './typeRecompilePlan'

type Visible = Parameters<typeof createTypeRecompilePlan>[2]
export interface CompileContext {
    workspace: string
    storageDir: string
    entries: readonly PlanType[]
    instances: Visible
    pending: readonly string[]
    diagnostics: Readonly<Record<string, string>>
}

/** Validate the host's snapshot, never a list of files or objects supplied by the webview. */
export async function recompileType(
    context: CompileContext, current: PlanType, raw: unknown, validate?: (type: PlanType) => void,
): Promise<string> {
    const { entries, instances, workspace, storageDir, pending, diagnostics } = context
    const options = raw as RecompileOptions
    const plan = createTypeRecompilePlan(entries, current, instances, options)
    if (plan.errors.length) throw new Error(plan.errors.slice(0, 5).join(' ') + ' 尚未提交本次修订。')
    const catalog = new Map(entries.map(t => [t.id, t]))
    catalog.set(current.id, current)
    const selected = plan.ids.map(id => {
        if (pending.includes(id) || diagnostics['*'] || (Object.hasOwn(diagnostics, id) && diagnostics[id])) {
            throw new Error('请先修复类型「' + id + '」的冲突或待写文件。')
        }
        const entry = catalog.get(id)!
        validate?.(entry)
        return entry as CompileSchema
    })
    const result = await compileLeanTypes(selected, {
        storageDir, workspace, keep: options.keep, strict: options.strict, registeredIds: [...catalog.keys()],
    })
    const report = [
        (options.strict ? '严格' : '非严格') + '重编译通过 · ' + selected.length + ' 个类型',
        instances.length ? '范围内可见实例 ' + plan.instanceCount + ' 个，未改写实例'
            : '当前目录没有提供可见实例，仅验证了类型定义',
    ]
    if (plan.warnings.length) report.push(plan.warnings.length + ' 条警告。' + plan.warnings.slice(0, 3).join(' '))
    if (result.oleanPath) report.push('已保留 ' + result.oleanPath)
    return report.join('。')
}
