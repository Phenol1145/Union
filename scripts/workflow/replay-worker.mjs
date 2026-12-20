// Separate process and SQLite connection. Only used by recovery.test.mjs.
import { createEngineKernels } from '../../packages/uniengine/dist/kernels/index.js'
import { WorkflowConflict } from '../../packages/uniengine/dist/manager/workflow.js'
import { ManagerSubengine } from '../../packages/uniengine/dist/manager/index.js'

process.once('message', ({ vaultRoot, kernelsDbPath }) => {
  const kernels = createEngineKernels({ vaultRoot, dbPath: kernelsDbPath })
  const manager = new ManagerSubengine({ kernels })
  process.once('message', ({ input, query }) => {
    let result
    try {
      result = query === 'status' ? manager.workflow.status(input) : manager.workflow.create(input)
    } catch (error) {
      if (!(error instanceof WorkflowConflict)) throw error
      result = { error: error.reason }
    } finally { kernels.dispose() }
    process.send(result, () => process.disconnect())
  })
  process.send('ready')
})
