#!/usr/bin/env python3
"""
Real isolated VS Code 1.151.1 single-host cross-module roundtrip E2E test (#91, #73).

Verifies UniStorage <-> UniMap <-> UniDit <-> Unique roundtrip inside a real
offline-installed `union.union` VSIX host connected to an isolated UniGateway
(`startUniEngineServer`), followed by Gateway shutdown, source deletion, and
network-blocked offline Unique artifact reopen (.um, .html, .svg).

Usage:
  python3 -I -B vscode-union/test/roundtrip91-vscode-e2e.py
  python3 -I -B vscode-union/test/roundtrip91-vscode-e2e.py vscode-union/dist/union.union-2.1.0.vsix
"""
import argparse
import json
import os
from pathlib import Path
import shutil
import subprocess
import sys
import tempfile

DEFAULT_CODE = '/Applications/Visual Studio Code.app/Contents/MacOS/Code'
DEFAULT_CLI = shutil.which('code') or '/Applications/Visual Studio Code.app/Contents/Resources/app/bin/code'
REPO_ROOT = Path(__file__).resolve().parents[2]
DEFAULT_VSIX = REPO_ROOT / 'vscode-union' / 'dist' / 'union.union-2.1.0.vsix'

GATEWAY_HELPER_JS = r"""
import assert from 'node:assert/strict'
import fs from 'node:fs'
import { createServer } from 'node:http'
import { once } from 'node:events'
import path from 'node:path'
import { pathToFileURL } from 'node:url'

const repoRoot = process.env.UNION_REPO_ROOT
const root = process.env.UNION_E2E_ROOT
const gwDir = path.join(root, 'gateway-data')
const workspaceRoot = path.join(gwDir, 'workspace')
fs.mkdirSync(workspaceRoot, { recursive: true })

const { startUniEngineServer } = await import(
  pathToFileURL(path.join(repoRoot, 'packages', 'uniengine', 'dist', 'gateway', 'server.js')).href
)
const { compileUnique } = await import(
  pathToFileURL(path.join(repoRoot, 'packages', 'uniengine', 'dist', 'abstract', 'unique', 'index.js')).href
)

const running = await startUniEngineServer({
  isolated: true,
  host: '127.0.0.1',
  port: 0,
  vaultRoot: workspaceRoot,
  workspaceRoot,
  materialsRoot: path.join(gwDir, 'materials'),
  productRoot: path.join(gwDir, 'products'),
  kernelsDbPath: path.join(gwDir, 'kernels.sqlite'),
  registryPath: path.join(gwDir, 'registry.json'),
})

const codeSource = 'function checked() {\n\treturn "<mark>literal</mark>";\n}\n'
const matrixSource = String.raw`\begin{pmatrix}1&2\\3&4\end{pmatrix}`
const initialTable = {
  id: 'tab-rt-91',
  name: 'E2ERoundtrip91',
  columns: [
    { id: 'c_code', name: 'CodeCol' },
    { id: 'c_math', name: 'MathCol' },
    { id: 'c_str', name: 'StrCol', type: 'text' },
    { id: 'c_int', name: 'IntCol', type: 'integer' },
    { id: 'c_real', name: 'RealCol', type: 'number' },
    { id: 'c_bool', name: 'BoolCol', type: 'boolean' },
    { id: 'c_date', name: 'DateCol', type: 'date' },
    { id: 'c_null', name: 'NullCol', type: 'null' },
  ],
  rows: [
    {
      id: 'r1',
      cells: {
        c_code: codeSource,
        c_math: matrixSource,
        c_str: '007',
        c_int: 42,
        c_real: 0.95,
        c_bool: true,
        c_date: '2026-12-22',
        c_null: null,
      },
      cellTypes: {
        c_code: { kind: 'code', language: 'typescript' },
        c_math: { kind: 'formula' },
      },
    },
    {
      id: 'r2',
      cells: {
        c_code: 'const row2 = 2;\n',
        c_math: '$x^2$',
        c_str: 'alpha',
        c_int: 7,
        c_real: 3.14,
        c_bool: false,
        c_date: '2026-01-15',
        c_null: null,
      },
      cellTypes: {
        c_code: { kind: 'code', language: 'typescript' },
        c_math: { kind: 'formula' },
      },
    },
  ],
}

const seed = await running.gateway.handle({
  ns: 'dataset',
  method: 'save',
  params: { category: 'tables', id: initialTable.id, data: initialTable, includeTensor: true },
})
assert.equal(seed.ok, true)

// Seed a separate snapshot table for Unique export (tab-rt-91 gets mutated/deleted in earlier phases)
const uniqueTable = { ...initialTable, id: 'tab-unique-91', name: 'UniqueSource91' }
const seedUnique = await running.gateway.handle({
  ns: 'dataset',
  method: 'save',
  params: { category: 'tables', id: uniqueTable.id, data: uniqueTable, includeTensor: true },
})
assert.equal(seedUnique.ok, true)

let gwClosed = false
const ctrlServer = createServer(async (req, res) => {
  res.setHeader('Content-Type', 'application/json')
  if (req.method === 'POST' && req.url === '/compile-unique') {
    const store = running.gateway.services.datasetStore
    const tensor = store.tensors.read(uniqueTable.id)
    const cells = [0, 1, 2, 3, 4, 5, 6, 7].map(i => tensor.ref(tensor.at(0, i).id, i === 0 ? 'live' : 'pinned'))
    let authorized = true
    const actor = { userId: 'local-user', workspaceId: workspaceRoot, taskId: 'e2e-91' }
    const host = {
      workspace: workspaceRoot,
      actor,
      authorize: r => authorized && r.userId === actor.userId && r.workspaceId === workspaceRoot,
      resolveCell: (_a, c) => store.tensors.resolve(c),
      authorizeGraph: r => authorized && r.userId === actor.userId,
      resolveGraph: (_a, p) => ({ pin: p, content: running.gateway.services.kernels.pointer.typed.read(p) }),
    }
    let lossBlocked = false
    try {
      compileUnique({ target: 'html', cells }, host)
    } catch (e) {
      lossBlocked = e?.code === 'LOSS_NOT_CONFIRMED'
    }
    let authBlocked = false
    authorized = false
    try {
      compileUnique({ target: 'um', cells }, host)
    } catch (e) {
      authBlocked = e?.code === 'EXPORT_DENIED'
    }
    authorized = true

    const outDir = path.join(root, 'unique-out')
    fs.mkdirSync(outDir, { recursive: true })
    const um = compileUnique({ target: 'um', cells, includeSource: true }, host)
    const html = compileUnique({ target: 'html', cells, acceptedLosses: ['formula.source'] }, host)
    const svg = compileUnique({ target: 'svg', cells, acceptedLosses: ['formula.source', 'code.layout'] }, host)
    fs.writeFileSync(path.join(outDir, 'roundtrip.um'), um.content)
    fs.writeFileSync(path.join(outDir, 'roundtrip.html'), html.content)
    fs.writeFileSync(path.join(outDir, 'roundtrip.svg'), svg.content)
    res.end(JSON.stringify({
      ok: true,
      lossBlocked,
      authBlocked,
      digests: { um: um.digest, html: html.digest, svg: svg.digest },
      outDir,
    }))
    return
  }
  if (req.method === 'POST' && req.url === '/disconnect-gateway') {
    if (!gwClosed) {
      gwClosed = true
      await running.dispose()
      await running.gateway.dispose()
      fs.rmSync(gwDir, { recursive: true, force: true })
    }
    res.end(JSON.stringify({ ok: true, gwClosed: true, sourceDeleted: !fs.existsSync(gwDir) }))
    return
  }
  res.writeHead(404).end()
})
ctrlServer.listen(0, '127.0.0.1')
await once(ctrlServer, 'listening')

const ctrlPort = ctrlServer.address().port
process.stdout.write(JSON.stringify({
  gwUrl: `http://${running.host}:${running.port}`,
  ctrlUrl: `http://127.0.0.1:${ctrlPort}`,
  workspaceRoot,
}) + '\n')

process.stdin.resume()
await once(process.stdin, 'end')
if (!gwClosed) {
  await running.dispose()
  await running.gateway.dispose()
}
ctrlServer.close()
"""

RUNNER_JS = r"""
const assert = require('node:assert/strict')
const fs = require('node:fs')
const path = require('node:path')
const vscode = require('vscode')
const { setTimeout: delay } = require('node:timers/promises')

async function waitForActiveWebviewTab(titleFragment) {
  for (let i = 0; i < 120; i++) {
    await delay(50)
    const tabs = vscode.window.tabGroups.all.flatMap((g) => g.tabs)
    const hit = tabs.find(
      (t) =>
        t.isActive &&
        t.label.includes(titleFragment) &&
        (t.input instanceof vscode.TabInputCustom || t.input instanceof vscode.TabInputWebview),
    )
    if (hit) return hit
  }
  return undefined
}

exports.run = async function () {
  const root = fs.realpathSync(process.env.UNION_E2E_ROOT)
  const gwUrl = process.env.UNION_E2E_GW_URL
  const ctrlUrl = process.env.UNION_E2E_CTRL_URL
  const report = {
    vscode: vscode.version,
    extensionId: 'union.union',
    phases: {},
  }

  try {
    const unionExts = vscode.extensions.all.filter((e) => e.id.toLowerCase().startsWith('union.'))
    assert.deepEqual(
      unionExts.map((e) => e.id.toLowerCase()),
      ['union.union'],
      'Expected ONLY union.union installed',
    )

    const ext = vscode.extensions.getExtension('union.union')
    assert.ok(ext, 'union.union must be installed')
    const api = await ext.activate()
    assert.equal(api.hostKind, 'single-host')

    // Phase 1: Empty startup -> 0 modules loaded
    const startupDiag = api.getDiagnostics()
    assert.deepEqual(startupDiag.activatedModules, [], 'Empty window must load 0 modules')
    assert.equal(startupDiag.totalLoadCount, 0)
    assert.equal(startupDiag.totalSetupCount, 0)
    assert.equal(startupDiag.startupSecretProbeCount, 0)
    report.phases.emptyStartup = { ok: true, totalLoadCount: startupDiag.totalLoadCount }

    // Phase 2: UniStorage -> UniMap node pointers -> UniDit shared type editor
    const stOpen = await vscode.commands.executeCommand('unistorage.openDataset', {
      category: 'tables',
      id: 'tab-rt-91',
      serverUrl: gwUrl,
      autoLoad: true,
    })
    assert.equal(stOpen.ok, true)
    assert.equal(stOpen.value.moduleId, 'unistorage')
    const stSid = stOpen.value.sessionId
    assert.equal(stOpen.value.snapshot.binding.revision, 1)
    const elCodeBefore = stOpen.value.snapshot.binding.elements.find((e) => e.rowId === 'r1' && e.columnId === 'c_code').elementId

    const renderedCode = await api.invokeContribution('event', 'unistorage.session', {
      action: 'renderCell',
      sessionId: stSid,
      rowId: 'r1',
      colId: 'c_code',
    })
    assert.equal(renderedCode.kind, 'code')
    assert.equal(renderedCode.language, 'typescript')
    assert.match(renderedCode.html, /hljs-keyword/)
    assert.ok(renderedCode.html.includes('&lt;mark&gt;'))

    const renderedMath = await api.invokeContribution('event', 'unistorage.session', {
      action: 'renderCell',
      sessionId: stSid,
      rowId: 'r1',
      colId: 'c_math',
    })
    assert.equal(renderedMath.kind, 'formula')
    assert.match(renderedMath.html, /katex-display/)
    assert.match(renderedMath.html, /mtable/)

    const liveCodeRef = await api.invokeContribution('event', 'unistorage.session', {
      action: 'copyRevisionCellRef',
      sessionId: stSid,
      rowId: 'r1',
      colId: 'c_code',
      mode: 'live',
    })
    const frozenCodeRef = await api.invokeContribution('event', 'unistorage.session', {
      action: 'copyRevisionCellRef',
      sessionId: stSid,
      rowId: 'r1',
      colId: 'c_code',
      mode: 'frozen',
      revision: 1,
    })
    const row2LiveRef = await api.invokeContribution('event', 'unistorage.session', {
      action: 'copyRevisionCellRef',
      sessionId: stSid,
      rowId: 'r2',
      colId: 'c_str',
      mode: 'live',
    })

    // Lazily activate UniMap and mount pointers
    const mapOpen = await vscode.commands.executeCommand('unimap.open')
    assert.equal(mapOpen.ok, true)
    assert.equal(api.getLoadStats('unimap').loadCount, 1)
    const mapTab = await waitForActiveWebviewTab('UniMap')
    assert.ok(mapTab)

    const mLive = await api.invokeContribution('event', 'unimap.cellSession', {
      action: 'mountCellPointer',
      docId: 'e2e-map-91',
      nodeId: 'n-live',
      pointerUri: liveCodeRef.revisionUri,
      serverUrl: gwUrl,
    })
    assert.equal(mLive.ok, true)
    assert.deepEqual(mLive.table.cellTypes, [[{ kind: 'code', language: 'typescript' }]])

    const mFrozen = await api.invokeContribution('event', 'unimap.cellSession', {
      action: 'mountCellPointer',
      docId: 'e2e-map-91',
      nodeId: 'n-frozen',
      pointerUri: frozenCodeRef.revisionUri,
      serverUrl: gwUrl,
    })
    assert.equal(mFrozen.ok, true)
    assert.equal(mFrozen.tableView.revision, 1)

    const mRow2 = await api.invokeContribution('event', 'unimap.cellSession', {
      action: 'mountCellPointer',
      docId: 'e2e-map-91',
      nodeId: 'n-row2',
      pointerUri: row2LiveRef.revisionUri,
      serverUrl: gwUrl,
    })
    assert.equal(mRow2.ok, true)

    // Open Shared Type Editor via UniMap, then focus via UniDit -> single shared panel
    const typeMapOpen = await vscode.commands.executeCommand('unimap.editNodeTypes', { typeId: 'e2e-node' })
    assert.equal(typeMapOpen.ok, true)
    assert.equal(typeMapOpen.value.reused, false)
    const typeDitOpen = await vscode.commands.executeCommand('unidit.types.edit', { id: 'e2e-node' })
    assert.equal(typeDitOpen.ok, true)
    assert.equal(typeDitOpen.value.reused, true)
    assert.equal(typeDitOpen.value.delegatedTo, 'union.unimap')
    assert.equal(api.getLoadStats('unidit').loadCount, 1)

    // Validate negative coercion & positive typed roundtrip (str, int, real, bool, date, explicit-null, pointer)
    const badVal = await api.invokeContribution('event', 'unidit.typeSession', {
      action: 'validateEntry',
      entry: {
        id: 'e2e-node',
        name: 'BadE2E',
        slots: [
          { role: 'i', label: 'Int', targetType: '*', valueType: 'integer', input: { kind: 'value', value: '007' } },
          { role: 'b', label: 'Bool', targetType: '*', valueType: 'boolean', input: { kind: 'value', value: '1' } },
          { role: 'n', label: 'Null', targetType: '*', valueType: 'null', input: { kind: 'value', value: '' } },
        ],
      },
    })
    assert.equal(badVal.invalid, true)

    const richEntry = {
      id: 'e2e-node',
      name: 'E2E跨模块类型',
      component: { id: 'builtin.report', version: '1' },
      slots: [
        { role: 'str_val', label: '文本', targetType: '*', valueType: 'text', multiplicity: '1', input: { kind: 'value', value: '007' } },
        { role: 'int_val', label: '整数', targetType: '*', valueType: 'integer', multiplicity: '1', input: { kind: 'value', value: '42' } },
        { role: 'real_val', label: '实数', targetType: '*', valueType: 'number', multiplicity: '1', input: { kind: 'value', value: '0.95' } },
        { role: 'bool_val', label: '布尔', targetType: '*', valueType: 'boolean', multiplicity: '1', input: { kind: 'value', value: 'true' } },
        { role: 'date_val', label: '日期', targetType: '*', valueType: 'date', multiplicity: '1', input: { kind: 'value', value: '2026-12-22' } },
        { role: 'null_val', label: '显式空', targetType: '*', valueType: 'null', multiplicity: '?', input: { kind: 'value', value: 'null' } },
        { role: 'cell_ptr', label: '指针', targetType: 'code', multiplicity: '1', input: { kind: 'ref', pointerId: liveCodeRef.uri } },
      ],
    }
    const staged = await api.invokeContribution('event', 'unimap.typeSession', {
      action: 'stageDraft',
      typeId: 'e2e-node',
      version: 1,
      entry: richEntry,
    })
    assert.equal(staged.ok, true)
    const savedType = await api.invokeContribution('event', 'unimap.typeSession', {
      action: 'saveType',
      typeId: 'e2e-node',
    })
    assert.equal(savedType.ok, true)
    assert.equal(savedType.receipt.status, 'saved')
    const ditCat = await vscode.commands.executeCommand('unidit.types.refresh')
    const foundType = ditCat.value.types.find((t) => t.id === 'e2e-node')
    assert.ok(foundType)
    assert.equal(foundType.slots[0].input.value, '007')
    assert.deepEqual(foundType.slots[6].input, { kind: 'ref', pointerId: liveCodeRef.uri })

    report.phases.storageToMapToDit = { ok: true, elCodeBefore, typeSaved: foundType.id }

    // Phase 3: Reorder + source update + writeback cancel/conflict/commit
    await api.invokeContribution('event', 'unistorage.session', { action: 'setCursor', sessionId: stSid, rowIndex: 0, colIndex: 0 })
    await api.invokeContribution('event', 'unistorage.session', { action: 'dispatchKey', sessionId: stSid, press: { key: 'ArrowRight', shift: true } })
    await api.invokeContribution('event', 'unistorage.session', { action: 'dispatchKey', sessionId: stSid, press: { key: 'ArrowDown', shift: true } })
    const saveReordered = await api.invokeContribution('event', 'unistorage.session', {
      action: 'saveToGateway',
      sessionId: stSid,
      serverUrl: gwUrl,
    })
    assert.equal(saveReordered.binding.revision, 2)
    assert.equal(saveReordered.binding.elements.find((e) => e.rowId === 'r1' && e.columnId === 'c_code').elementId, elCodeBefore)

    const syncReordered = await api.invokeContribution('event', 'unimap.cellSession', {
      action: 'syncMapViews',
      docId: 'e2e-map-91',
      serverUrl: gwUrl,
    })
    assert.equal(syncReordered.ok, true)
    assert.deepEqual(syncReordered.warnings, [])

    const updatedV3 = 'function checkedV3() {\n\treturn "<mark>e2e-v3</mark>";\n}\n'
    await api.invokeContribution('event', 'unistorage.session', {
      action: 'setCellValue',
      sessionId: stSid,
      rowId: 'r1',
      colId: 'c_code',
      value: updatedV3,
    })
    await api.invokeContribution('event', 'unistorage.session', {
      action: 'saveToGateway',
      sessionId: stSid,
      serverUrl: gwUrl,
    })
    const syncUpdated = await api.invokeContribution('event', 'unimap.cellSession', {
      action: 'syncMapViews',
      docId: 'e2e-map-91',
      serverUrl: gwUrl,
    })
    assert.equal(syncUpdated.nodes.find((n) => n.nodeId === 'n-live').cachedValue, updatedV3)
    assert.equal(syncUpdated.nodes.find((n) => n.nodeId === 'n-frozen').cachedValue, 'function checked() {\n\treturn "<mark>literal</mark>";\n}\n')
    assert.equal(syncUpdated.nodes.find((n) => n.nodeId === 'n-frozen').stale, true)

    // Writeback cancel -> zero writes + draft preserved
    const wbPrep = await api.invokeContribution('event', 'unimap.cellSession', {
      action: 'prepareWriteback',
      docId: 'e2e-map-91',
      nodeId: 'n-live',
      editedText: 'function wbCancelled() {}',
      serverUrl: gwUrl,
    })
    assert.equal(wbPrep.ok, true)
    const wbCancel = await api.invokeContribution('event', 'unimap.cellSession', {
      action: 'cancelWriteback',
      operationId: wbPrep.preview.operationId,
    })
    assert.equal(wbCancel.cancelled, true)
    assert.equal(wbCancel.targetUnchanged, true)
    assert.equal(wbCancel.draftPreserved, true)

    // Verify Gateway dataset remained at rev 3 with updatedV3
    const gwReadAfterCancel = await fetch(`${gwUrl}/rpc`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ ns: 'dataset', method: 'read', params: { category: 'tables', id: 'tab-rt-91', includeTensor: true }, id: 'chk' }),
    }).then((r) => r.json())
    assert.equal(gwReadAfterCancel.result.tensorBinding.revision, 3)
    assert.equal(gwReadAfterCancel.result.rows.find((r) => r.id === 'r1').cells.c_code, updatedV3)

    report.phases.reorderUpdateWriteback = { ok: true, liveUpdated: true, frozenPreserved: true, cancelZeroWrite: true }

    // Phase 4: Row/dataset deletion -> MISSING_SOURCE; disable UniDit & UniStorage -> explicit fallback
    await api.invokeContribution('event', 'unistorage.session', {
      action: 'deleteRow',
      sessionId: stSid,
      rowId: 'r2',
      serverUrl: gwUrl,
    })
    const syncAfterRowDel = await api.invokeContribution('event', 'unimap.cellSession', {
      action: 'syncMapViews',
      docId: 'e2e-map-91',
      serverUrl: gwUrl,
    })
    assert.equal(syncAfterRowDel.warnings.length, 1)
    assert.equal(syncAfterRowDel.warnings[0].code, 'MISSING_SOURCE')
    assert.equal(syncAfterRowDel.warnings[0].preservedCache, true)

    await vscode.commands.executeCommand('union.host.setModuleEnabled', 'unidit', false)
    const blockedDit = await vscode.commands.executeCommand('unidit.types.edit', { id: 'e2e-node' })
    assert.equal(blockedDit.ok, false)
    assert.equal(blockedDit.reason, 'MODULE_DISABLED')
    const mapFallbackDit = await vscode.commands.executeCommand('unimap.editNodeTypes', { typeId: 'e2e-node' })
    assert.equal(mapFallbackDit.value.providerMode, 'local-fallback')
    assert.equal(mapFallbackDit.value.fallbackReason, 'UNIDIT_DISABLED')
    await vscode.commands.executeCommand('union.host.setModuleEnabled', 'unidit', true)

    await vscode.commands.executeCommand('union.host.setModuleEnabled', 'unistorage', false)
    const blockedSt = await vscode.commands.executeCommand('unistorage.openDataset', { id: 'tab-rt-91' })
    assert.equal(blockedSt.ok, false)
    assert.equal(blockedSt.reason, 'MODULE_DISABLED')
    const syncStorageOff = await api.invokeContribution('event', 'unimap.cellSession', {
      action: 'syncMapViews',
      docId: 'e2e-map-91',
      serverUrl: gwUrl,
    })
    assert.equal(syncStorageOff.ok, false)
    assert.equal(syncStorageOff.reason, 'UNISTORAGE_DISABLED')
    await vscode.commands.executeCommand('union.host.setModuleEnabled', 'unistorage', true)

    const delDs = await vscode.commands.executeCommand('unistorage.deleteDatasetItem', {
      category: 'tables',
      id: 'tab-rt-91',
      serverUrl: gwUrl,
    })
    assert.equal(delDs.value.deleted, true)
    const syncAfterDsDel = await api.invokeContribution('event', 'unimap.cellSession', {
      action: 'syncMapViews',
      docId: 'e2e-map-91',
      serverUrl: gwUrl,
    })
    assert.equal(syncAfterDsDel.warnings.length, 3)
    assert.ok(syncAfterDsDel.warnings.every((w) => w.code === 'MISSING_SOURCE'))

    report.phases.deletionAndDisableFallback = { ok: true, missingSourceDetected: true, uniditFallback: true, unistorageFallback: true }

    // Phase 5: Compile Unique (.um, .html, .svg), disconnect & delete Gateway, and reopen offline in VS Code!
    const compiled = await fetch(`${ctrlUrl}/compile-unique`, { method: 'POST' }).then((r) => r.json())
    assert.equal(compiled.ok, true)
    assert.equal(compiled.lossBlocked, true)
    assert.equal(compiled.authBlocked, true)

    const disconnected = await fetch(`${ctrlUrl}/disconnect-gateway`, { method: 'POST' }).then((r) => r.json())
    assert.equal(disconnected.ok, true)
    assert.equal(disconnected.sourceDeleted, true)

    // Confirm Gateway is now unreachable
    let gwUnreachable = false
    try {
      await fetch(`${gwUrl}/health`)
    } catch {
      gwUnreachable = true
    }
    assert.equal(gwUnreachable, true, 'Expected UniGateway to be disconnected')

    // Reopen compiled .um offline inside real VS Code host!
    const umBytes = fs.readFileSync(path.join(compiled.outDir, 'roundtrip.um'), 'utf8')
    const offlineUm = await api.invokeContribution('event', 'unimap.cellSession', {
      action: 'openOfflineUm',
      content: umBytes,
    })
    assert.equal(offlineUm.ok, true)
    assert.equal(offlineUm.offlineVerified, true)
    assert.equal(offlineUm.nodes.length, 8)
    assert.equal(offlineUm.nodes[0].kind, 'code')
    assert.equal(offlineUm.nodes[1].kind, 'formula')
    assert.equal(offlineUm.nodes[2].text, '007')
    assert.equal(offlineUm.nodes[3].text, '42')

    report.phases.uniqueOfflineReopenInHost = {
      ok: true,
      gwUnreachable,
      nodeCount: offlineUm.nodes.length,
      digests: compiled.digests,
    }
  } catch (err) {
    report.error = err && err.stack ? err.stack : String(err)
    throw err
  } finally {
    fs.writeFileSync(path.join(root, 'result.json'), JSON.stringify(report, null, 2))
  }
}
"""

OFFLINE_VERIFY_JS = r"""
import assert from 'node:assert/strict'
import fs from 'node:fs'
import { Socket } from 'node:net'
import path from 'node:path'
import { pathToFileURL } from 'node:url'

const repoRoot = process.env.UNION_REPO_ROOT
const outDir = process.argv[2]
const { openUnique } = await import(
  pathToFileURL(path.join(repoRoot, 'packages', 'uniengine', 'dist', 'abstract', 'unique', 'index.js')).href
)

let netCalls = 0
globalThis.fetch = () => { netCalls++; throw new Error('NETWORK_BLOCKED') }
Socket.prototype.connect = () => { netCalls++; throw new Error('NETWORK_BLOCKED') }

const um = openUnique({ target: 'um', content: fs.readFileSync(path.join(outDir, 'roundtrip.um')) })
assert.equal(um.values.length, 8)
assert.equal(um.values[0][0], 'code')
assert.ok(um.values[0][1].includes('<mark>literal</mark>'))
assert.equal(um.values[1][0], 'formula')
assert.ok(um.values[1][1].includes(String.raw`\begin{pmatrix}`))
assert.deepEqual(um.values.slice(2), [
  ['text', '007'],
  ['integer', '42'],
  ['number', '0.95'],
  ['boolean', 'true'],
  ['date', '2026-12-22'],
  ['null', 'null'],
])

const html = openUnique({ target: 'html', content: fs.readFileSync(path.join(outDir, 'roundtrip.html')) })
assert.ok(html.values.some(([, v]) => v.includes('checked()')))
assert.ok(html.values.some(([, v]) => v.includes(String.raw`\begin{pmatrix}`)))

const svg = openUnique({ target: 'svg', content: fs.readFileSync(path.join(outDir, 'roundtrip.svg')) })
assert.ok(svg.values.some(([, v]) => v.includes('42')))
assert.ok(svg.values.some(([, v]) => v.includes(String.raw`\begin{pmatrix}`)))
assert.equal(netCalls, 0)
console.log(JSON.stringify({ ok: true, umCount: um.values.length, htmlCount: html.values.length, svgCount: svg.values.length, netCalls }))
"""


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument('vsix', nargs='?', type=Path, default=DEFAULT_VSIX)
    parser.add_argument('--cli', type=Path, default=Path(os.getenv('VSCODE_CLI', DEFAULT_CLI)))
    parser.add_argument('--code', type=Path, default=Path(os.getenv('VSCODE_EXECUTABLE', DEFAULT_CODE)))
    parser.add_argument('--trace-out', type=Path, default=None)
    opts = parser.parse_args()

    vsix_path = opts.vsix.resolve()
    if not vsix_path.is_file():
        raise FileNotFoundError(f'VSIX not found: {vsix_path}')
    if not opts.cli.exists():
        raise FileNotFoundError(f'VS Code CLI not found: {opts.cli}')
    if not opts.code.exists():
        raise FileNotFoundError(f'VS Code executable not found: {opts.code}')

    with tempfile.TemporaryDirectory(prefix='union-91-e2e-', dir='/tmp' if sys.platform == 'darwin' else None) as tmp:
        root = Path(tmp).resolve()
        profile = root / 'profile'
        ext_dir = root / 'extensions'
        workspace = root / 'workspace'
        (profile / 'User').mkdir(parents=True)
        ext_dir.mkdir(parents=True)
        workspace.mkdir(parents=True)

        env = {
            k: os.environ[k]
            for k in ['PATH', 'LANG', 'DISPLAY', 'XDG_RUNTIME_DIR', 'WAYLAND_DISPLAY']
            if k in os.environ
        }
        trace_file = opts.trace_out.resolve() if opts.trace_out else (root / 'host-trace.jsonl')
        env.update(
            HOME=str(root),
            CFFIXED_USER_HOME=str(root),
            TMPDIR=str(root),
            SHELL='/bin/sh',
            HTTP_PROXY='http://127.0.0.1:1',
            HTTPS_PROXY='http://127.0.0.1:1',
            NO_PROXY='127.0.0.1,localhost',
            UNI_STATE_DIR=str(root / 'state'),
            UNION_REPO_ROOT=str(REPO_ROOT),
            UNION_E2E_ROOT=str(root),
            UNION_E2E_EXT_DIR=str(ext_dir),
            UNION_HOST_TRACE_FILE=str(trace_file),
        )

        # Start isolated UniGateway + Unique compiler helper
        gw_helper = root / 'gateway-helper.mjs'
        gw_helper.write_text(GATEWAY_HELPER_JS, encoding='utf-8')
        gw_proc = subprocess.Popen(
            ['node', str(gw_helper)],
            cwd=root,
            env=env,
            stdin=subprocess.PIPE,
            stdout=subprocess.PIPE,
            stderr=subprocess.PIPE,
            text=True,
        )
        try:
            init_line = gw_proc.stdout.readline().strip()
            if not init_line:
                stderr_txt = gw_proc.stderr.read() if gw_proc.stderr else ''
                raise RuntimeError(f'Gateway helper failed to start: {stderr_txt}')
            gw_info = json.loads(init_line)
            gw_url = gw_info['gwUrl']
            ctrl_url = gw_info['ctrlUrl']
            env['UNION_E2E_GW_URL'] = gw_url
            env['UNION_E2E_CTRL_URL'] = ctrl_url

            (profile / 'User' / 'settings.json').write_text(
                json.dumps({
                    'workbench.startupEditor': 'none',
                    'git.enabled': False,
                    'chat.disableAIFeatures': True,
                    'telemetry.telemetryLevel': 'off',
                    'update.mode': 'none',
                    'extensions.autoUpdate': False,
                    'extensions.autoCheckUpdates': False,
                    'workbench.enableExperiments': False,
                    'window.restoreWindows': 'none',
                    'security.workspace.trust.enabled': False,
                    'unistorage.serverUrl': gw_url,
                    'unidata.serverUrl': gw_url,
                    'unidataset.serverUrl': gw_url,
                    'unimap.serverUrl': gw_url,
                }),
                encoding='utf-8',
            )

            common_flags = [
                f'--user-data-dir={profile}',
                f'--extensions-dir={ext_dir}',
                '--disable-telemetry',
                '--disable-updates',
                '--use-inmemory-secretstorage',
            ]
            if sys.platform == 'darwin':
                common_flags.append('--use-mock-keychain')

            def run_cli(*cli_args):
                proc = subprocess.run(
                    [str(opts.cli), *common_flags, *cli_args],
                    cwd=root,
                    env=env,
                    timeout=90,
                    capture_output=True,
                    text=True,
                )
                if proc.returncode != 0:
                    raise RuntimeError(f'VS Code CLI failed ({cli_args}):\n{proc.stdout}\n{proc.stderr}')
                return proc.stdout.strip()

            initial_list = [x for x in run_cli('--list-extensions').splitlines() if x.strip()]
            assert initial_list == [], f'Expected empty extensions dir, got {initial_list}'

            run_cli('--install-extension', str(vsix_path), '--force')
            installed = [x for x in run_cli('--list-extensions', '--show-versions').splitlines() if x.strip()]
            assert len(installed) == 1 and installed[0].startswith('union.union@'), (
                f'Expected ONLY union.union installed, got: {installed}'
            )
            print('CLI offline install confirmed:', installed, flush=True)

            installed_dirs = [p for p in ext_dir.iterdir() if p.is_dir() and p.name.startswith('union.union-')]
            assert len(installed_dirs) == 1, f'Expected 1 installed union.union dir in {ext_dir}, got {installed_dirs}'
            installed_ext_dir = installed_dirs[0]

            runner_dst = root / 'runner.cjs'
            runner_dst.write_text(RUNNER_JS, encoding='utf-8')

            host_args = [
                str(opts.code),
                *common_flags,
                f'--extensionDevelopmentPath={installed_ext_dir}',
                f'--extensionTestsPath={runner_dst}',
                '--disable-background-networking',
                '--proxy-server=http://127.0.0.1:1',
                '--skip-welcome',
                '--skip-release-notes',
                '--disable-workspace-trust',
                '--locale=en',
                '--new-window',
                str(workspace),
            ]
            proc = subprocess.run(host_args, cwd=root, env=env, capture_output=True, text=True, timeout=120)

            result_path = root / 'result.json'
            if not result_path.is_file():
                raise RuntimeError(
                    f'Missing result.json from VS Code host (rc={proc.returncode}):\n'
                    f'STDOUT:\n{proc.stdout[-1500:]}\nSTDERR:\n{proc.stderr[-1500:]}'
                )
            report = json.loads(result_path.read_text(encoding='utf-8'))
            print(json.dumps(report, indent=2, ensure_ascii=False), flush=True)

            if proc.returncode != 0 or 'error' in report:
                raise RuntimeError(f'VS Code roundtrip E2E failed (rc={proc.returncode}): {report.get("error")}')

            # Verify standalone offline openUnique for .um, .html, .svg with network blocked & Gateway stopped
            offline_script = root / 'offline-verify.mjs'
            offline_script.write_text(OFFLINE_VERIFY_JS, encoding='utf-8')
            off_proc = subprocess.run(
                ['node', str(offline_script), str(root / 'unique-out')],
                cwd=root,
                env=env,
                capture_output=True,
                text=True,
                timeout=30,
            )
            if off_proc.returncode != 0:
                raise RuntimeError(f'Offline Unique verification failed:\n{off_proc.stdout}\n{off_proc.stderr}')
            print('Offline Unique openUnique verified:', off_proc.stdout.strip(), flush=True)
        finally:
            if gw_proc.stdin:
                try:
                    gw_proc.stdin.close()
                except Exception:
                    pass
            gw_proc.wait(timeout=10)


if __name__ == '__main__':
    main()
