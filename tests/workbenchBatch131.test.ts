import { describe, expect, it } from 'vitest'
import { randomUUID } from 'node:crypto'
import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { compileScript, compileTemplate, parse as parseSfc } from 'vue/compiler-sfc'
import { createEngineHost } from '../packages/engine-host/dist/index.js'
import { createGateway } from '../packages/unigateway/src/index.mjs'
import { createEngineKernels } from '../packages/uniengine/dist/kernels/index.js'
import { KernelDatasetStore, createTensorPlugin, tensorManifest } from '../packages/uniengine/dist/dataset/index.js'
import { createLabResultsPlugin, labResultsManifest } from '../packages/uniengine/dist/lab/index.js'
import { createFlowPlugin, flowManifest, javascriptFlow } from '../packages/uniflowengine/src/index.mjs'
import { createLabTasks } from '../packages/gateway-client/dist/index.js'
import { SubpluginError } from '../packages/subplugin-sdk/dist/index.js'
import { OfflineDocumentMirror, CrossWindowRevisionCoordinator } from '@/services/offlineMigration'
import { createWorkbenchBusinessSession, type StorageLike } from '@/services/workbenchSession'
import { createWorkbenchAdapterRuntime } from '../apps/unimap-desktop/desktop/adapters/standaloneHost'
import { createSdkBackedWorkbenchHost } from '../apps/unimap-desktop/desktop/adapters/sdkHostBridge'
import {
  ComputeModuleError,
  computeMilestoneHash,
  computeTaskHash,
  createUniLabRuntime,
  createUniManagerRuntime,
  createUniTimeRuntime,
  registerComputeBatchModules,
  type UniLabFlowEngineClient,
  type UniManagerGatewayClient,
  type UniManagerMilestone,
  type UniManagerTask,
  type UniTimeEntry,
  type UniTimeGatewayClient,
} from '../apps/unimap-desktop/desktop/modules/compute/index'

function createMemoryStorage(): StorageLike {
  const map = new Map<string, string>()
  return {
    getItem: key => map.get(key) ?? null,
    setItem: (key, value) => {
      map.set(key, String(value))
    },
    removeItem: key => {
      map.delete(key)
    },
  }
}

describe('Wave 3 Issue #131 — Standalone Workbench Compute Batch (UniLab, UniTime, UniManager)', () => {
  describe('1. #127 Subplugin Adapter & Vue SFC Integration', () => {
    it('registers unilab, unitime, unimanager lazily across standalone and @uni/subplugin-sdk hosts, cleans up on disable, and blocks retired APIs', async () => {
      const storage = createMemoryStorage()

      for (const mode of ['standalone', 'sdk'] as const) {
        const runtime =
          mode === 'standalone'
            ? createWorkbenchAdapterRuntime()
            : createSdkBackedWorkbenchHost().runtime

        const registered = registerComputeBatchModules(runtime, {
          unilab: { storage, scope: { workspaceId: `ws-${mode}` } },
          unitime: { storage, scope: { workspaceId: `ws-${mode}` }, enableBroadcast: false },
          unimanager: { storage, scope: { workspaceId: `ws-${mode}` } },
        })
        expect(registered).toHaveLength(3)
        expect(runtime.host.listActive()).toHaveLength(0)

        const triggered = await runtime.trigger('command:unilab.open')
        expect(triggered).toEqual(['union.unilab'])
        expect(runtime.host.isActive('union.unilab')).toBe(true)
        expect(runtime.host.isActive('union.unitime')).toBe(false)

        const openLab = (await runtime.host.invokeContribution('command', 'unilab.open')) as {
          moduleId: string
          flowAvailable: boolean
        }
        expect(openLab.moduleId).toBe('unilab')
        expect(openLab.flowAvailable).toBe(false)

        // Local terminal bypass is ALWAYS blocked even through registered command
        await expect(runtime.host.invokeContribution('command', 'unilab.localTerminal', 'bash -c id')).rejects.toMatchObject({
          code: 'FORBIDDEN',
        })

        await runtime.trigger('command:unitime.open')
        await runtime.trigger('command:unimanager.open')
        expect(runtime.host.listActive()).toHaveLength(3)

        await runtime.disableModule('unilab')
        expect(runtime.host.isActive('union.unilab')).toBe(false)
        await expect(runtime.host.invokeContribution('command', 'unilab.open')).rejects.toThrow()

        await runtime.dispose()
      }
    })

    it('degrades optional gateway.client capability cleanly when withheld by host capability policy', async () => {
      const { runtime } = createSdkBackedWorkbenchHost({
        capabilityPolicy: ['view.render', 'command.register', 'storage.state'],
      })
      registerComputeBatchModules(runtime, {
        unilab: { storage: createMemoryStorage(), flowClient: null },
      })
      await runtime.activateModule('unilab')

      const stats = runtime.getModuleStats('unilab')
      expect(stats.state).toBe('active')
      expect(stats.degradedOptionalCapabilities).toContain('gateway.client')

      // Even if a caller invokes unilab.runCell, missing gateway.client blocks execution cleanly
      await expect(
        runtime.host.invokeContribution('command', 'unilab.runCell', {
          cell: {
            projectId: 'p',
            tensorId: 'book',
            elementId: 'e1',
            revision: 1,
            formatKind: 'code',
            language: 'javascript',
          },
        }),
      ).rejects.toMatchObject({ code: 'FLOW_ENGINE_UNAVAILABLE' })

      // Verify SubpluginError type compatibility
      expect(SubpluginError).toBeTypeOf('function')
      await runtime.dispose()
    })

    it('compiles ComputeWorkbenchPanel.vue cleanly with vue/compiler-sfc', () => {
      const sfcPath = resolve(__dirname, '../apps/unimap-desktop/desktop/modules/compute/ComputeWorkbenchPanel.vue')
      const source = readFileSync(sfcPath, 'utf8')
      const { descriptor, errors } = parseSfc(source, { filename: 'ComputeWorkbenchPanel.vue' })
      expect(errors).toEqual([])
      const script = compileScript(descriptor, { id: 'compute-panel-131' })
      expect(script.content).toContain('createUniLabRuntime')
      expect(script.content).toContain('createUniTimeRuntime')
      expect(script.content).toContain('createUniManagerRuntime')
      const template = compileTemplate({
        id: 'compute-panel-131',
        source: descriptor.template!.content,
        filename: 'ComputeWorkbenchPanel.vue',
        compilerOptions: { bindingMetadata: script.bindings },
      })
      expect(template.errors).toEqual([])
    })
  })

  describe('2. UniLab — Pinned-Revision FlowEngine Execution, Zero Shell Bypass & Reopen Reconciliation', () => {
    it('submits pinned code cell via real UniFlowEngine (QuickJS), reconciles after exit/reopen without duplicate execution, and preserves offline history', async () => {
      const root = mkdtempSync(join(tmpdir(), 'union-131-lab-'))
      const store = new KernelDatasetStore(createEngineKernels({ vaultRoot: root, dbPath: join(root, 'data.sqlite') }))
      store.save('tables', 'book', {
        id: 'book',
        name: 'Compute Cells',
        columns: [{ id: 'a', name: 'code' }],
        rows: [
          {
            id: 'r1',
            cells: { a: 'const x = 20\nconst y = 22\nconsole.log("sum", x + y)' },
            cellTypes: { a: { kind: 'code', language: 'javascript' } },
          },
          {
            id: 'r2',
            cells: { a: 'print("python_blocked")' },
            cellTypes: { a: { kind: 'code', language: 'python' } },
          },
        ],
      })

      const table = store.tensors.read('book')
      expect(table).toBeDefined()
      const jsCell = table!.at(0, 0)
      const pyCell = table!.at(1, 0)
      expect(jsCell).toBeDefined()
      expect(pyCell).toBeDefined()
      const jsRefRaw = table!.ref(jsCell!.id, 'pinned')
      const pyRefRaw = table!.ref(pyCell!.id, 'pinned')
      const jsRef = { ...jsRefRaw, revision: Number(jsRefRaw.revision), projectId: 'p' }
      const pyRef = { ...pyRefRaw, revision: Number(pyRefRaw.revision), projectId: 'p' }

      const actor = { userId: 'researcher', workspaceId: 'ws-lab-1', taskId: 'lab' }
      const approved = [flowManifest, tensorManifest, labResultsManifest]
      const audit: Array<{ operationId: string }> = []
      const createTypedGateway = createGateway as unknown as (options: {
        approved: typeof approved
        audit: (record: { operationId: string }) => void
        delegations: Record<string, string[]>
      }) => ReturnType<typeof createGateway>
      const gateway = createTypedGateway({
        approved,
        audit: record => {
          audit.push(record)
        },
        delegations: {
          'flow.runCell.v1': ['tensor.resolve.v1', 'lab.saveResult.v1'],
          'flow.reconcile.v1': ['lab.findResult.v1'],
        },
      })
      const dataEngine = createEngineHost({ gateway, approved, id: 'unidataengine' })
      const flowEngine = createEngineHost({ gateway, approved, id: 'uniflowengine' })

      try {
        const allow = ({ tensorId, userId, taskId }: { tensorId: string; userId: string; taskId?: string }) =>
          tensorId === 'book' && userId === actor.userId && taskId === actor.taskId
        await dataEngine.start([
          createTensorPlugin({ store, workspace: actor.workspaceId, authorize: allow }),
          createLabResultsPlugin({
            store,
            workspace: actor.workspaceId,
            authorize: req => req.projectId === 'p' && allow(req),
          }),
        ])
        await flowEngine.start([
          createFlowPlugin({
            dbPath: join(root, 'jobs.sqlite'),
            flows: { 'cell.book': javascriptFlow({ projectId: 'p', tensorId: 'book', timeoutMs: 1500 }) },
          }),
        ])
        for (const manifest of approved) {
          for (const op of manifest.operations) {
            gateway.grant({ ...actor, id: op.id, operationId: op.id, permissions: op.permissions })
          }
        }

        const viewSession = gateway.open({ ...actor, entry: 'vscode' })
        const workerSession = gateway.open({ ...actor, entry: 'workflow' })
        const tasks = createLabTasks(viewSession)

        let engineOnline = true
        let submitCalls = 0
        const realFlowClient: UniLabFlowEngineClient = {
          isAvailable: () => engineOnline,
          submit: async input => {
            submitCalls += 1
            return tasks.submit({
              projectId: input.projectId,
              tensorId: input.flowId.replace(/^cell\./, ''),
              elementId: input.inputRef,
              revision: Number(input.revision),
              operationId: input.operationId,
            })
          },
          runCell: async operationId => {
            return workerSession.call({ ns: 'flow', method: 'runCell', params: { operationId } }) as Promise<
              Awaited<ReturnType<UniLabFlowEngineClient['status']>>
            >
          },
          status: operationId => tasks.status(operationId),
          cancel: operationId => tasks.cancel(operationId),
          reconcile: operationId => tasks.reconcile(operationId),
          findResult: params => tasks.result(params),
        }

        const sharedStorage = createMemoryStorage()
        const sharedMirror = new OfflineDocumentMirror(sharedStorage)
        const lab1 = createUniLabRuntime({
          storage: sharedStorage,
          mirror: sharedMirror,
          scope: { instanceKey: 'http://127.0.0.1:47290', workspaceId: 'ws-lab-1', userId: 'researcher' },
          flowClient: realFlowClient,
          autoTriggerRunCell: true,
        })

        // 1. Preview never triggers execution
        const preview = lab1.previewCell({
          projectId: 'p',
          tensorId: 'book',
          elementId: jsRef.elementId,
          revision: jsRef.revision,
          formatKind: 'code',
          language: 'javascript',
          sourcePreview: 'const x = 20\nconst y = 22\nconsole.log("sum", x + y)',
        })
        expect(preview.executed).toBe(false)
        expect(preview.executableCandidate).toBe(true)
        expect(submitCalls).toBe(0)
        expect(audit.filter(e => e.operationId === 'tensor.resolve.v1')).toHaveLength(0)

        // 2. Negative: live / non-integer / non-code cells are rejected before submission
        await expect(
          lab1.submitCell({
            cell: {
              projectId: 'p',
              tensorId: 'book',
              elementId: jsRef.elementId,
              revision: 'live',
              formatKind: 'code',
              language: 'javascript',
            },
          }),
        ).rejects.toMatchObject({ code: 'PINNED_REVISION_REQUIRED' })
        await expect(
          lab1.submitCell({
            cell: {
              projectId: 'p',
              tensorId: 'book',
              elementId: jsRef.elementId,
              revision: 0,
              formatKind: 'code',
              language: 'javascript',
            },
          }),
        ).rejects.toMatchObject({ code: 'PINNED_REVISION_REQUIRED' })
        await expect(
          lab1.submitCell({
            cell: {
              projectId: 'p',
              tensorId: 'book',
              elementId: jsRef.elementId,
              revision: 1,
              formatKind: 'markdown',
            },
          }),
        ).rejects.toMatchObject({ code: 'INVALID_INPUT' })

        // 3. Submit pinned revision cell -> runs once in QuickJS FlowEngine
        const opId = randomUUID()
        const submitted = await lab1.submitCell({
          operationId: opId,
          cell: {
            projectId: 'p',
            tensorId: 'book',
            elementId: jsRef.elementId,
            revision: jsRef.revision,
            formatKind: 'code',
            language: 'javascript',
            sourcePreview: 'PRIVATE_SOURCE_SHOULD_NOT_BE_SENT',
          },
        })
        expect(submitted.deduplicated).toBe(false)
        expect(submitted.task.status).toBe('committed')
        expect(submitted.output?.stdout).toBe('sum 42\n')
        expect(submitted.record.receiptId).toBeTruthy()
        expect(submitCalls).toBe(1)
        expect(audit.filter(e => e.operationId === 'tensor.resolve.v1')).toHaveLength(1)

        // 4. Close/dispose workbench instance 1, reopen fresh instance 2, reconcile by operationId without duplicate execution
        lab1.dispose()
        const lab2 = createUniLabRuntime({
          storage: sharedStorage,
          mirror: sharedMirror,
          scope: { instanceKey: 'http://127.0.0.1:47290', workspaceId: 'ws-lab-1', userId: 'researcher' },
          flowClient: realFlowClient,
        })
        const reconciled = await lab2.reconcileOperation(opId)
        expect(reconciled.offline).toBe(false)
        expect(reconciled.source).toBe('flow-engine')
        expect(reconciled.task.status).toBe('committed')
        expect(reconciled.output?.stdout).toBe('sum 42\n')
        expect(reconciled.task.receiptId).toBe(submitted.task.receiptId)
        expect(submitCalls).toBe(1)
        expect(audit.filter(e => e.operationId === 'tensor.resolve.v1')).toHaveLength(1)

        // Re-submitting same operationId with same cell deduplicates cleanly
        const dedup = await lab2.submitCell({
          operationId: opId,
          cell: {
            projectId: 'p',
            tensorId: 'book',
            elementId: jsRef.elementId,
            revision: jsRef.revision,
            formatKind: 'code',
            language: 'javascript',
          },
        })
        expect(dedup.deduplicated).toBe(true)
        expect(submitCalls).toBe(1)

        // Negative: reusing operationId with different revision triggers OPERATION_CONFLICT
        await expect(
          lab2.submitCell({
            operationId: opId,
            cell: {
              projectId: 'p',
              tensorId: 'book',
              elementId: jsRef.elementId,
              revision: jsRef.revision + 1,
              formatKind: 'code',
              language: 'javascript',
            },
          }),
        ).rejects.toMatchObject({ code: 'OPERATION_CONFLICT' })

        // Negative: unsupported python cell is rejected by controlled FlowEngine with unsupported-language
        const pyOpId = randomUUID()
        const pyOutcome = await lab2.submitCell({
          operationId: pyOpId,
          triggerRunCell: true,
          cell: {
            projectId: 'p',
            tensorId: 'book',
            elementId: pyRef.elementId,
            revision: pyRef.revision,
            formatKind: 'code',
            language: 'python',
          },
        })
        expect(pyOutcome.task.status).toBe('rejected')
        expect(pyOutcome.task.reason).toBe('unsupported-language')

        // 4b. Queued cell cancellation receipt + source-changed rejection on real FlowEngine
        const cancelOpId = randomUUID()
        const queuedOutcome = await lab2.submitCell({
          operationId: cancelOpId,
          triggerRunCell: false,
          cell: {
            projectId: 'p',
            tensorId: 'book',
            elementId: jsRef.elementId,
            revision: jsRef.revision,
            formatKind: 'code',
            language: 'javascript',
          },
        })
        expect(queuedOutcome.task.status).toBe('queued')
        const cancelled = await lab2.cancelOperation(cancelOpId)
        expect(cancelled.task.status).toBe('cancelled')

        // Edit source table (bumps live revision to 2), then submit pinned rev 1 -> rejected as source-changed
        store.save('tables', 'book', {
          id: 'book',
          name: 'Compute Cells',
          columns: [{ id: 'a', name: 'code' }],
          rows: [
            {
              id: 'r1',
              cells: { a: 'console.log("mutated_v2")' },
              cellTypes: { a: { kind: 'code', language: 'javascript' } },
            },
          ],
        })
        const staleRevOpId = randomUUID()
        const staleOutcome = await lab2.submitCell({
          operationId: staleRevOpId,
          triggerRunCell: true,
          cell: {
            projectId: 'p',
            tensorId: 'book',
            elementId: jsRef.elementId,
            revision: 1,
            formatKind: 'code',
            language: 'javascript',
          },
        })
        expect(staleOutcome.task.status).toBe('rejected')
        expect(staleOutcome.task.reason).toBe('source-changed')

        // 5. FlowEngine goes offline -> zero local shell bypass, offline history still readable!
        engineOnline = false
        expect(() => lab2.executeLocalShellBypass('node -e "process.exit(1)"')).toThrowError(ComputeModuleError)
        try {
          lab2.executeLocalShellBypass('bash')
        } catch (err) {
          expect((err as ComputeModuleError).code).toBe('FORBIDDEN')
        }

        await expect(
          lab2.submitCell({
            cell: {
              projectId: 'p',
              tensorId: 'book',
              elementId: jsRef.elementId,
              revision: jsRef.revision,
              formatKind: 'code',
              language: 'javascript',
            },
          }),
        ).rejects.toMatchObject({ code: 'FLOW_ENGINE_UNAVAILABLE' })

        const offlineReconcile = await lab2.reopenAndReconcileAll()
        expect(offlineReconcile.offline).toBe(true)
        const cachedJs = await lab2.reconcileOperation(opId)
        expect(cachedJs.offline).toBe(true)
        expect(cachedJs.source).toBe('offline-mirror')
        expect(cachedJs.output?.stdout).toBe('sum 42\n')

        // Workspace isolation: ws-lab-2 sees zero history from ws-lab-1
        const otherWsLab = createUniLabRuntime({
          storage: sharedStorage,
          mirror: sharedMirror,
          scope: { instanceKey: 'http://127.0.0.1:47290', workspaceId: 'ws-lab-2', userId: 'researcher' },
          flowClient: null,
        })
        expect(otherWsLab.listHistory()).toHaveLength(0)

        // Session revocation blocks execution
        const session = createWorkbenchBusinessSession({ storage: createMemoryStorage() })
        session.configure({ url: 'http://127.0.0.1:47290', token: 'biz_valid_1234', workspaceId: 'ws-lab-1' })
        session.revoke('revoked-by-admin')
        const revokedLab = createUniLabRuntime({
          storage: sharedStorage,
          session,
          flowClient: { ...realFlowClient, isAvailable: () => true },
        })
        expect(revokedLab.isFlowEngineAvailable()).toBe(false)
        await expect(
          revokedLab.submitCell({
            cell: {
              projectId: 'p',
              tensorId: 'book',
              elementId: jsRef.elementId,
              revision: 1,
              formatKind: 'code',
              language: 'javascript',
            },
          }),
        ).rejects.toMatchObject({ code: 'FORBIDDEN' })

        lab2.dispose()
        otherWsLab.dispose()
        revokedLab.dispose()
        viewSession.close()
        workerSession.close()
      } finally {
        await flowEngine.stop()
        await dataEngine.stop()
        gateway.close()
        store.kernels.dispose()
        rmSync(root, { recursive: true, force: true })
      }
    })
  })

  describe('3. UniTime — Multi-Window Single-Settlement & Workspace Isolation', () => {
    it('guarantees settlementCount === 1 across 3 concurrent/reopened workbench windows without double-awarding', async () => {
      const storage = createMemoryStorage()
      const mirror = new OfflineDocumentMirror(storage)
      let currentNow = 1_700_000_000_000
      let gatewayOnline = true
      let backendSettleCalls = 0
      const backendEntries: UniTimeEntry[] = []
      const seenBackendKeys = new Map<string, UniTimeEntry>()

      const gatewayClient: UniTimeGatewayClient = {
        isConnected: () => gatewayOnline,
        settleSegment: async params => {
          backendSettleCalls += 1
          const existing = seenBackendKeys.get(params.idempotencyKey)
          if (existing) {
            return { active: null, finished: false, entry: existing }
          }
          const entry: UniTimeEntry = {
            id: `srv-entry-${backendEntries.length + 1}`,
            settlementId: params.settlementId,
            activityId: 'act-research',
            activityName: '科研工作',
            mode: 'plan',
            timetableId: 'classic-pomodoro',
            segmentId: 'focus-1',
            segmentTitle: '专注工作',
            slotIndex: params.slotIndex,
            startedAt: currentNow - params.elapsedSec * 1000,
            endedAt: currentNow,
            durationSec: Math.max(1, params.elapsedSec),
            synced: true,
            settledByWindowId: 'gateway',
            createdAt: currentNow,
          }
          seenBackendKeys.set(params.idempotencyKey, entry)
          backendEntries.push(entry)
          return {
            active: {
              sessionId: params.sessionId,
              mode: 'plan',
              status: 'running',
              requestedActivityId: 'act-research',
              resolvedActivityId: 'act-research',
              resolvedActivityName: '科研工作',
              timetableId: 'classic-pomodoro',
              timetableName: '经典番茄钟 (25m / 5m)',
              slotIndex: params.slotIndex + 1,
              totalSlots: 8,
              currentSegment: { id: 'break-1', title: '短休息', kind: 'break', durationSec: 300 },
              startedAt: currentNow - params.elapsedSec * 1000,
              segmentStartedAt: currentNow,
              lastResumedAt: currentNow,
              accumulatedSec: 0,
              elapsedSec: 0,
            },
            finished: false,
            entry,
          }
        },
      }

      const scopeA = { instanceKey: 'http://127.0.0.1:47290', workspaceId: 'ws-time-a', userId: 'u1' }
      const winA = createUniTimeRuntime({
        windowId: 'win-A',
        storage,
        mirror,
        scope: scopeA,
        gatewayClient,
        now: () => currentNow,
        enableBroadcast: false,
      })
      const winB = createUniTimeRuntime({
        windowId: 'win-B',
        storage,
        mirror,
        scope: scopeA,
        gatewayClient,
        now: () => currentNow,
        enableBroadcast: false,
      })
      const winC = createUniTimeRuntime({
        windowId: 'win-C',
        storage,
        mirror,
        scope: scopeA,
        gatewayClient,
        now: () => currentNow,
        enableBroadcast: false,
      })

      await winA.startTimer({
        mode: 'plan',
        activityId: 'act-research',
        timetableId: 'classic-pomodoro',
        sessionId: 'pomodoro-session-1',
      })

      // Advance 25 minutes (1500s) so segment completes across all 3 windows
      currentNow += 1_500_000

      // All 3 windows race to settle the same completed segment concurrently!
      const [rA, rB, rC] = await Promise.all([
        winA.autoAdvanceIfComplete(currentNow),
        winB.autoAdvanceIfComplete(currentNow),
        winC.settleSegment({ action: 'nextSegment' }),
      ])

      expect(rA).not.toBeNull()
      expect(rB).not.toBeNull()
      expect(rC).not.toBeNull()
      const outcomes = [rA!, rB!, rC!]
      expect(outcomes.filter(o => o.settled)).toHaveLength(1)
      expect(outcomes.filter(o => o.deduplicated)).toHaveLength(2)
      for (const o of outcomes) {
        expect(o.settlementCount).toBe(1)
        expect(o.entry?.id).toBe('srv-entry-1')
        expect(o.entry?.durationSec).toBe(1500)
      }
      expect(backendSettleCalls).toBe(1)
      expect(backendEntries).toHaveLength(1)
      expect(winA.listEntries()).toHaveLength(1)
      expect(winA.getSnapshot().stats.todayTotalSec).toBe(1500)

      // Reopen a 4th window and try settling the same settlementId again -> zero double-awarding
      const winD = createUniTimeRuntime({
        windowId: 'win-D',
        storage,
        mirror,
        scope: scopeA,
        gatewayClient,
        now: () => currentNow,
        enableBroadcast: false,
      })
      const rD = await winD.settleSegment({ settlementId: rA!.settlementId })
      expect(rD.settled).toBe(false)
      expect(rD.deduplicated).toBe(true)
      expect(rD.settlementCount).toBe(1)
      expect(backendSettleCalls).toBe(1)
      expect(backendEntries).toHaveLength(1)

      // Workspace isolation: ws-time-b is completely independent
      const winOtherWs = createUniTimeRuntime({
        windowId: 'win-other',
        storage,
        mirror,
        scope: { instanceKey: 'http://127.0.0.1:47290', workspaceId: 'ws-time-b', userId: 'u1' },
        gatewayClient,
        now: () => currentNow,
        enableBroadcast: false,
      })
      expect(winOtherWs.listEntries()).toHaveLength(0)
      expect(winOtherWs.getSnapshot().active).toBeNull()

      // Gateway disconnects -> offline history remains readable via OfflineDocumentMirror
      gatewayOnline = false
      const offlineSnap = winD.getSnapshot()
      expect(offlineSnap.connected).toBe(false)
      expect(offlineSnap.offlineReadOnly).toBe(true)
      expect(offlineSnap.entries).toHaveLength(1)
      expect(offlineSnap.stats.todayTotalSec).toBe(1500)

      winA.dispose()
      winB.dispose()
      winC.dispose()
      winD.dispose()
      winOtherWs.dispose()
    })
  })

  describe('4. UniManager — Task/Milestone Sync, Offline History & Stale Edit Conflict Detection', () => {
    it('syncs tasks and milestones, keeps history readable when disconnected, and blocks stale edits with preserved draft', async () => {
      const storage = createMemoryStorage()
      const mirror = new OfflineDocumentMirror(storage)
      let gatewayConnected = true
      let nowTs = 1_700_000_500_000

      const baseTask: Omit<UniManagerTask, 'canonicalHash'> = {
        id: 'task-1',
        projectId: 'proj_01JXYZ00000000000000000001',
        projectKey: 'UNION',
        identifier: 'UNION-1',
        title: '完成独立工作台计算模块',
        descriptionMd: '实现 UniLab / UniTime / UniManager',
        stateGroup: 'unstarted',
        stateName: 'Todo',
        priority: 'high',
        milestoneId: 'ms-1',
        version: 1,
        updatedAt: nowTs,
      }
      const remoteTasks = new Map<string, UniManagerTask>([
        ['task-1', { ...baseTask, canonicalHash: computeTaskHash(baseTask) }],
      ])

      const baseMs: Omit<UniManagerMilestone, 'canonicalHash'> = {
        id: 'ms-1',
        projectId: 'proj_01JXYZ00000000000000000001',
        projectKey: 'UNION',
        name: 'Union 2.1 Wave 3',
        description: 'Workbench compute batch',
        status: 'planned',
        targetDate: '2026-12-30',
        gateCriteria: 'All tests green',
        version: 1,
        updatedAt: nowTs,
      }
      const remoteMilestones = new Map<string, UniManagerMilestone>([
        ['ms-1', { ...baseMs, canonicalHash: computeMilestoneHash(baseMs) }],
      ])

      const createdOps = new Map<string, UniManagerTask>()
      let createCalls = 0

      const gatewayClient: UniManagerGatewayClient = {
        isConnected: () => gatewayConnected,
        syncSnapshot: async () => ({
          projectId: 'proj_01JXYZ00000000000000000001',
          projectKey: 'UNION',
          tasks: Array.from(remoteTasks.values()),
          milestones: Array.from(remoteMilestones.values()),
          syncedAt: nowTs,
        }),
        getTask: async id => remoteTasks.get(id) ?? null,
        getMilestone: async id => remoteMilestones.get(id) ?? null,
        updateTask: async ({ taskId, expectedVersion, patch }) => {
          const cur = remoteTasks.get(taskId)!
          if (cur.version !== expectedVersion) {
            throw new Error(`version mismatch: ${cur.version} != ${expectedVersion}`)
          }
          const nextWithoutHash: Omit<UniManagerTask, 'canonicalHash'> = {
            ...cur,
            ...patch,
            version: cur.version + 1,
            updatedAt: ++nowTs,
          }
          const updated: UniManagerTask = {
            ...nextWithoutHash,
            canonicalHash: computeTaskHash(nextWithoutHash),
          }
          remoteTasks.set(taskId, updated)
          return updated
        },
        updateMilestone: async ({ milestoneId, expectedVersion, patch }) => {
          const cur = remoteMilestones.get(milestoneId)!
          if (cur.version !== expectedVersion) {
            throw new Error(`version mismatch: ${cur.version} != ${expectedVersion}`)
          }
          const nextWithoutHash: Omit<UniManagerMilestone, 'canonicalHash'> = {
            ...cur,
            ...patch,
            version: cur.version + 1,
            updatedAt: ++nowTs,
          }
          const updated: UniManagerMilestone = {
            ...nextWithoutHash,
            canonicalHash: computeMilestoneHash(nextWithoutHash),
          }
          remoteMilestones.set(milestoneId, updated)
          return updated
        },
        createTask: async params => {
          const existing = createdOps.get(params.operationId)
          if (existing) {
            return { operationId: params.operationId, status: 'committed', task: existing, replayed: true }
          }
          createCalls += 1
          const nextNoHash: Omit<UniManagerTask, 'canonicalHash'> = {
            id: `task-${createCalls + 1}`,
            projectId: params.projectId,
            projectKey: params.projectKey,
            identifier: `UNION-${createCalls + 1}`,
            title: params.title,
            descriptionMd: '',
            stateGroup: 'backlog',
            stateName: 'Backlog',
            priority: 'medium',
            milestoneId: null,
            version: 1,
            updatedAt: ++nowTs,
          }
          const task: UniManagerTask = { ...nextNoHash, canonicalHash: computeTaskHash(nextNoHash) }
          createdOps.set(params.operationId, task)
          remoteTasks.set(task.id, task)
          return { operationId: params.operationId, status: 'committed', task }
        },
        getCreateTaskStatus: async opId => {
          const task = createdOps.get(opId)
          return task ? { operationId: opId, status: 'committed', task } : { operationId: opId, status: 'not_found' }
        },
      }

      const scope = { instanceKey: 'http://127.0.0.1:47290', workspaceId: 'ws-mgr-1', userId: 'u1' }
      const sharedRev = new CrossWindowRevisionCoordinator({ storage, windowId: 'shared', enableBroadcast: false })

      const winA = createUniManagerRuntime({
        windowId: 'mgr-win-A',
        storage,
        mirror,
        revisionCoordinator: sharedRev,
        scope,
        gatewayClient,
        now: () => nowTs,
      })
      const winB = createUniManagerRuntime({
        windowId: 'mgr-win-B',
        storage,
        mirror,
        revisionCoordinator: sharedRev,
        scope,
        gatewayClient,
        now: () => nowTs,
      })

      // 1. Both windows sync v1 tasks and milestones
      const snapA = await winA.syncState()
      const snapB = await winB.syncState()
      expect(snapA.tasks).toHaveLength(1)
      expect(snapA.milestones).toHaveLength(1)
      expect(snapB.tasks[0].version).toBe(1)

      // 2. Window B updates task & milestone -> advances both to v2
      const updatedTaskB = await winB.updateTaskState({
        taskId: 'task-1',
        patch: { stateGroup: 'started', stateName: 'In Progress' },
      })
      expect(updatedTaskB.version).toBe(2)

      const updatedMsB = await winB.updateMilestone({
        milestoneId: 'ms-1',
        patch: { status: 'in-progress' },
      })
      expect(updatedMsB.version).toBe(2)

      // 3. Window A attempts stale v1 edits -> blocked with STALE_EDIT_CONFLICT and draft preserved!
      await expect(
        winA.updateTaskState({
          taskId: 'task-1',
          patch: { stateGroup: 'completed', stateName: 'Done' },
        }),
      ).rejects.toMatchObject({
        code: 'STALE_EDIT_CONFLICT',
        details: {
          entityKind: 'task',
          entityId: 'task-1',
          baseVersion: 1,
          currentVersion: 2,
          preservedDraft: true,
        },
      })
      expect(remoteTasks.get('task-1')?.stateName).toBe('In Progress')
      expect(winA.getPreservedDraft('task', 'task-1')?.patch).toEqual({
        stateGroup: 'completed',
        stateName: 'Done',
      })

      await expect(
        winA.updateMilestone({
          milestoneId: 'ms-1',
          patch: { status: 'completed' },
        }),
      ).rejects.toMatchObject({
        code: 'STALE_EDIT_CONFLICT',
        details: {
          entityKind: 'milestone',
          entityId: 'ms-1',
          baseVersion: 1,
          currentVersion: 2,
          preservedDraft: true,
        },
      })
      expect(remoteMilestones.get('ms-1')?.status).toBe('in-progress')
      expect(winA.getPreservedDraft('milestone', 'ms-1')?.patch).toEqual({ status: 'completed' })

      // Explicit conflict resolution with current overwriteVersion=2 succeeds and clears draft ONLY after write
      const resolvedTask = await winA.updateTaskState({
        taskId: 'task-1',
        patch: { stateGroup: 'completed', stateName: 'Done' },
        overwriteVersion: 2,
      })
      expect(resolvedTask.version).toBe(3)
      expect(resolvedTask.stateName).toBe('Done')
      expect(winA.getPreservedDraft('task', 'task-1')).toBeNull()

      // 4. Gateway disconnects -> offline history, tasks, and milestones remain readable via OfflineDocumentMirror
      gatewayConnected = false
      const offlineSnap = await winA.syncState()
      expect(offlineSnap.connected).toBe(false)
      expect(offlineSnap.offlineReadOnly).toBe(true)
      expect(offlineSnap.tasks[0].stateName).toBe('Done')
      expect(offlineSnap.milestones[0].status).toBe('in-progress')
      expect(offlineSnap.history.length).toBeGreaterThanOrEqual(3)

      // Fresh offline window still reads cached history from OfflineDocumentMirror
      const offlineReopened = createUniManagerRuntime({
        windowId: 'mgr-offline',
        storage,
        mirror,
        scope,
        gatewayClient,
      })
      expect(offlineReopened.listTasks()[0].stateName).toBe('Done')
      expect(offlineReopened.listOfflineHistory().length).toBeGreaterThanOrEqual(3)

      // Offline writes are blocked and preserve draft
      await expect(
        offlineReopened.updateTaskState({
          taskId: 'task-1',
          patch: { priority: 'urgent' },
        }),
      ).rejects.toMatchObject({ code: 'OFFLINE_READ_ONLY' })
      expect(offlineReopened.getPreservedDraft('task', 'task-1')?.patch).toEqual({ priority: 'urgent' })

      // 5. Idempotent task creation + close/reopen reconcile
      gatewayConnected = true
      const createOpId = randomUUID()
      const created = await winB.createTaskIdempotent({
        operationId: createOpId,
        projectId: 'proj_01JXYZ00000000000000000001',
        projectKey: 'UNION',
        title: '验证离线历史可查',
        targetVersion: 'v1',
      })
      expect(created.status).toBe('committed')
      expect(created.task?.identifier).toBe('UNION-2')
      expect(createCalls).toBe(1)

      winB.dispose()
      const reconciledCreate = await winA.reconcileOperation(createOpId)
      expect(reconciledCreate.status).toBe('succeeded')
      expect(createCalls).toBe(1)

      winA.dispose()
      offlineReopened.dispose()
    })
  })
})
