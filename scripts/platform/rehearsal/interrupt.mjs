// Only run as a child of the synthetic rehearsal. Exit inside an uncommitted SQLite write.
import { openWorkspace } from './workspace.mjs'
import { join } from 'node:path'
import { readFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { resolve } from 'node:path'

if (process.send) {
  process.once('message', ({ root, nonce }) => {
    if (resolve(root) === resolve(tmpdir()) || !nonce || readFileSync(join(root, 'nonce'), 'utf8') !== nonce) {
      throw Error('NOT_ISOLATED')
    }
    const { kernels, store } = openWorkspace(join(root, 'candidate'))
    kernels.db.transaction(() => {
      store.save('tables', 'study', { id: 'study', name: 'partial', columns: [], rows: [] }, { skipFileMirror: true })
      kernels.db.sqlExec("UPDATE typed_heads SET revision='r1' WHERE object_id='source'")
      process.exit(74)
    })
  })
}
