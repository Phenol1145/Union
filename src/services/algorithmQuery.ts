import { isAlgorithmQueryFilter, type AlgorithmQueryFilter } from '@uni/unimap-engine'
import type { AlgorithmQueryResult } from '@uni/unidataengine/algorithms'
import { algorithmQueryRpc, isVsCodeEnv, vscodeVol } from './vscodeVol'
import { gatewayRpc, gatewayVol } from './gatewayVol'

export { isAlgorithmQueryFilter, type AlgorithmQueryFilter, type AlgorithmQueryResult }

/** A query node may request a public selection only from the active host. */
export async function queryAlgorithmProblems(filter: AlgorithmQueryFilter): Promise<AlgorithmQueryResult> {
    if (!isAlgorithmQueryFilter(filter)) throw new Error('无效的算法题查询条件')
    const params = { filter: { ...filter } }
    if (vscodeVol.active) return algorithmQueryRpc<AlgorithmQueryResult>(params.filter)
    if (isVsCodeEnv() || !gatewayVol.active) throw new Error('请先连接资料库')
    return gatewayRpc<AlgorithmQueryResult>('algorithm', 'query', params)
}
