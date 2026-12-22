import type { OperationDefinition, OperationRequest, SchemaValue } from '@uni/platform-contracts'

type Entry = 'vscode' | 'workflow' | 'mcp'
export type Meta = Pick<OperationRequest, 'traceId' | 'idempotencyKey'>
export interface Options {
  manifests: readonly unknown[]
  allow?: readonly string[]
  supported?: readonly string[]
  session?: {
    entry: Entry
    call(request: OperationRequest): Promise<unknown>
    subscribe?(operationId: string, onEvent: (event: unknown) => void): () => void
  }
  filter?: (operation: OperationDefinition) => boolean
}
export interface Adapter {
  readonly entry: Entry
  readonly connected: boolean
  readonly operations: readonly OperationDefinition[]
  invoke(id: string, params: unknown, meta?: Meta): Promise<unknown>
  observe(id: string, listener: (event: unknown) => void): () => void
  dispose(): void
}
export interface TypedCalls<Op extends OperationDefinition> {
  invoke<K extends Op['id']>(id: K, params: SchemaValue<Extract<Op, {id: K}>['input']>, meta?: Meta):
    Promise<SchemaValue<Extract<Op, {id: K}>['output']>>
}
export function createEntry(options: Options & {entry: Entry}): Adapter
export function mountCommands(options: Options & {
  commands: { registerCommand(id: string, callback: (params: unknown) => Promise<unknown>): {dispose(): void} }
}): Adapter
export function workflowNodes(options: Options): Adapter & {
  nodes: ReadonlyMap<string, {operation: OperationDefinition, run(params: unknown, meta?: Meta): Promise<unknown>}>
}
