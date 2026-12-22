import { ViewHost } from '@uni/view-sdk'
import { ContractError, validateParams } from '@uni/platform-contracts'

function forbidden() {
  return new ContractError('FORBIDDEN', 'operation', '宿主未批准此操作')
}

// This module runs in the trusted workbench. The guest receives only labels and selection IDs.
export function createOperationViews() {
  const host = new ViewHost()
  async function mount(target, { manifest, source, approval, entry, actions, confirm, onResult, onError }) {
    if (entry?.entry !== 'vscode') throw forbidden()
    if (!entry.connected || !entry.operations.length) {
      const notice = document.createElement('output')
      notice.textContent = '业务能力不可用，请先连接已授权的后端。'
      target.append(notice)
      return { async dispose() { notice.remove() } }
    }
    const requests = new Map()
    const items = actions.map(({ id, label, params }) => {
      const op = entry.operations.find(operation => operation.id === id)
      if (!op || requests.has(id)) throw forbidden()
      requests.set(id, { op, params: validateParams(op, params) })
      return { id, label }
    })
    let active = true
    let busy = false
    async function onSelection({ id }) {
      if (!active || busy) return
      busy = true
      try {
        const { op, params } = requests.get(id)
        if (op.permissions.some(p => p !== 'read') && (await confirm?.(op, params)) !== true) throw forbidden()
        if (!active || !target.isConnected) return
        const result = await entry.invoke(id, params)
        if (active) onResult?.(id, result)
      } catch (error) {
        if (active) onError?.(error)
      } finally {
        busy = false
      }
    }
    const view = await host.mount(target, {
      manifest, source, approval, input: { title: '可用操作', items }, onSelection,
      onError(error) { active = false; onError?.(error) },
    })
    return { id: view.id, dispose() { active = false; return view.dispose() } }
  }
  return { mount }
}
