import { ref } from 'vue'
import { BUILTIN_TYPE_SCHEMAS, type UnionTypeSchema } from '@/utils/typedNodes'
import { isVsCodeEnv, uniditListTypesRpc } from '@/services/vscodeVol'

// Accept only a complete catalog for the current canvas. A later push supersedes older reads.
let epoch = 0
export function catalogEpoch(): number { return epoch }
export const typeCatalog = ref<UnionTypeSchema[]>([...BUILTIN_TYPE_SCHEMAS])

function isValidSchema(item: unknown): item is UnionTypeSchema {
    if (!item || typeof item !== 'object') return false
    const rec = item as Record<string, unknown>
    return typeof rec.id === 'string' && rec.id.trim().length > 0 && typeof rec.name === 'string' && Array.isArray(rec.slots)
}

export function setTypeCatalog(types: readonly UnionTypeSchema[] | undefined | null): void {
    if (!Array.isArray(types)) return
    if (!types.every(isValidSchema) || new Set(types.map(t => t.id)).size !== types.length) return
    ++epoch
    typeCatalog.value = structuredClone([...types])
}

export function resetTypeCatalogToBuiltin(): void {
    setTypeCatalog(BUILTIN_TYPE_SCHEMAS)
}

export async function refreshTypeCatalog(): Promise<UnionTypeSchema[]> {
    if (!isVsCodeEnv()) {
        return typeCatalog.value
    }
    const request = ++epoch
    try {
        const res = await uniditListTypesRpc()
        if (request === epoch && Array.isArray(res)) {
            setTypeCatalog(res)
        }
    } catch {
        // 保持当前目录或内置回退
    }
    return typeCatalog.value
}
