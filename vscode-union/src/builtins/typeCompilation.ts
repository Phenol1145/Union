import { isDeepStrictEqual } from 'node:util'
import { recompileType } from '../../../vscode-unimap/src/typeRecompile'
import {
  validateSharedTypeEntry,
  type SharedTypeSchema,
  type SharedTypeInstance,
} from '../../../vscode-unidit/src/types/sharedTypeModel'
import type { CompileDraft } from '../services/typeEditorService.js'
import type { TypeSchema } from '../services/types.js'

/** Only the builtin editor can request compilation. Paths, drafts and grants come from the host. */
export function prepareRecompile(
  options: unknown,
  version: number,
  expected: TypeSchema,
  visible: () => readonly SharedTypeInstance[],
): CompileDraft | undefined {
  if (options === undefined) return
  const instances = visible()
  return async (snapshot, draft, storageDir) => {
    if (draft.version !== version || !isDeepStrictEqual(draft.entry, JSON.parse(JSON.stringify(expected)))) {
      throw new Error('草稿在重编译之前发生变化，请核对当前内容。')
    }
    const catalog = [...snapshot.types.filter(t => t.id !== draft.typeId), draft.entry] as unknown as SharedTypeSchema[]
    const message = await recompileType({
      entries: snapshot.types, instances, pending: snapshot.pending, diagnostics: snapshot.diagnostics,
      storageDir, workspace: JSON.stringify([snapshot.endpoint, snapshot.workspaceId]),
    }, draft.entry, options, type => {
      const result = validateSharedTypeEntry(type as SharedTypeSchema, { catalog, instances })
      if (result.invalid) throw new Error(type.id + ' · ' + result.errors[0].message)
    })
    if (instances !== visible()) throw new Error('编译期间可用实例已改变，请刷新后重新编译。')
    return message
  }
}
