import type { Adapter } from './index.mjs'
import type { OperationDefinition } from '@uni/platform-contracts'
import type { MountOptions } from '@uni/view-sdk'

export function createOperationViews(): {
  mount(target: HTMLElement, options: Pick<MountOptions, 'manifest' | 'source' | 'approval' | 'onError'> & {
    entry: Adapter
    actions: readonly {id: string, label: string, params: unknown}[]
    confirm?: (op: OperationDefinition, params: unknown) => boolean | Promise<boolean>
    onResult?: (id: string, value: unknown) => void
  }): Promise<{id?: string, dispose(): Promise<void>}>
}
