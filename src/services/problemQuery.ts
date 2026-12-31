import { ref, shallowRef, watch } from 'vue'
import type { AlgorithmQueryFilter, NodeQuery } from '@uni/unimap-engine'
import type { AlgorithmQueryInput } from './queryProjection'

/** The document carries only the selector. Pending requests and results belong to this mount. */
export function useProblemQuery(
    query: () => NodeQuery | undefined,
    request: (filter: AlgorithmQueryFilter) => Promise<AlgorithmQueryInput>,
) {
    const result = shallowRef<AlgorithmQueryInput>()
    const status = ref<'idle' | 'pending' | 'ready' | 'failed'>('idle')
    const refreshId = ref(0)
    function selection() {
        const current = query()
        return current?.source === 'algorithms' ? JSON.stringify(current.filter) : undefined
    }
    watch([selection,refreshId], async ([key], _, cleanup) => {
        let active = true
        cleanup(() => { active = false })
        result.value = undefined
        status.value = key ? 'pending' : 'idle'
        if (!key) return
        try {
            const response = await request(JSON.parse(key))
            if (active) {
                result.value = response
                status.value = 'ready'
            }
        } catch {
            if (active) status.value = 'failed'
        }
    }, {immediate:true})
    return {result,status,refresh:() => { refreshId.value++ }}
}
