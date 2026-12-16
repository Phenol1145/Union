import { ref } from 'vue'
import { BUILTIN_TYPE_SCHEMAS, type UnionTypeSchema } from '@/utils/typedNodes'
import { isVsCodeEnv, uniditListTypesRpc } from '@/services/vscodeVol'

/**
 * Union 类型目录（UnionTypeSchema[]）前端响应式缓存
 * - 启动/刷新时经 vscode-unimap 宿主优先从工作区 `UniMap/node-types.umt`（`unidit.umt.get`）加载，
 *   支持 `.umt` 保存热重载（经宿主 `__onelookHost.typeCatalog` 实时广播）；
 * - 离线、独立浏览器或 RPC 尚未就绪时静默回退到 `unidit.types.list` 或 4 套内置模板
 */
export const typeCatalog = ref<UnionTypeSchema[]>([...BUILTIN_TYPE_SCHEMAS])

function isValidSchema(item: unknown): item is UnionTypeSchema {
    if (!item || typeof item !== 'object') return false
    const rec = item as Record<string, unknown>
    return typeof rec.id === 'string' && rec.id.trim().length > 0 && typeof rec.name === 'string' && Array.isArray(rec.slots)
}

export function setTypeCatalog(types: readonly UnionTypeSchema[] | undefined | null): void {
    if (!Array.isArray(types)) return
    const valid = types.filter(isValidSchema)
    if (valid.length > 0) {
        typeCatalog.value = valid
    }
}

export function resetTypeCatalogToBuiltin(): void {
    typeCatalog.value = [...BUILTIN_TYPE_SCHEMAS]
}

export async function refreshTypeCatalog(): Promise<UnionTypeSchema[]> {
    if (!isVsCodeEnv()) {
        return typeCatalog.value
    }
    try {
        const res = await uniditListTypesRpc()
        if (Array.isArray(res) && res.length > 0) {
            setTypeCatalog(res)
        }
    } catch {
        // 保持当前目录或内置回退
    }
    return typeCatalog.value
}
