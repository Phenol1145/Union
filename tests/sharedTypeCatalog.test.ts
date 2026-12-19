import { beforeEach, expect, it, vi } from 'vitest'
const rpc = vi.hoisted(() => vi.fn())
vi.mock('@/services/vscodeVol', () => ({ isVsCodeEnv: () => true, uniditListTypesRpc: rpc }))
import { refreshTypeCatalog, setTypeCatalog, typeCatalog } from '@/services/typeCatalog'

const entry = (id: string) => ({ id, name: '同名', slots: [] })
beforeEach(() => { rpc.mockReset(); setTypeCatalog([entry('old')]) })

it('a catalog push invalidates a slower remote reply from a previous canvas', async () => {
    let done!: (entries: unknown[]) => void
    rpc.mockReturnValueOnce(new Promise(resolve => { done = resolve }))
    const loading = refreshTypeCatalog()
    setTypeCatalog([entry('a'), entry('b')])
    done([entry('stale')])
    await loading
    expect(typeCatalog.value.map(t => t.id)).toEqual(['a', 'b'])
})

it('the most recent refresh wins and empty catalogs do not retain a previous workspace', async () => {
    let done!: (entries: unknown[]) => void
    rpc.mockReturnValueOnce(new Promise(resolve => { done = resolve }))
    const loading = refreshTypeCatalog()
    rpc.mockResolvedValueOnce([])
    await refreshTypeCatalog()
    done([entry('stale')])
    await loading
    expect(typeCatalog.value).toEqual([])
})

it('rejects duplicate stable IDs and does not expose mutable input state', () => {
    const fresh = entry('x')
    setTypeCatalog([fresh])
    fresh.name = 'changed'
    setTypeCatalog([entry('b'), entry('b')])
    expect(typeCatalog.value).toEqual([entry('x')])
})
