import { after, describe, it } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { createRequire } from 'node:module'
import { fileURLToPath } from 'node:url'

const projectRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const distExtension = path.join(projectRoot, 'dist', 'extension.js')

const MOCK_VSCODE_SOURCE = [
  "'use strict'",
  'const registeredCommands = new Map()',
  'const registeredWebviewProviders = []',
  'const createdPanels = []',
  'const shownStatusBars = []',
  'class Disposable { constructor(fn) { this.fn = fn } dispose() { if (typeof this.fn === "function") this.fn() } }',
  'class ThemeColor { constructor(id) { this.id = id } }',
  'const commands = {',
  '  registerCommand: (id, cb) => { registeredCommands.set(id, cb); return new Disposable(() => registeredCommands.delete(id)) },',
  '  executeCommand: async () => undefined,',
  '  getCommands: async () => Array.from(registeredCommands.keys()),',
  '}',
  'const window = {',
  '  registerWebviewViewProvider: (id, provider, opts) => { registeredWebviewProviders.push({ id, provider, opts }); return new Disposable() },',
  '  createStatusBarItem: () => ({ name: "", text: "", tooltip: "", command: undefined, backgroundColor: undefined, show() { shownStatusBars.push(this) }, hide() {}, dispose() {} }),',
  '  createWebviewPanel: (viewType, title, col, opts) => {',
  '    const panel = { viewType, title, col, opts, webview: { cspSource: "vscode-webview://panel", html: "", postMessage: async () => true, onDidReceiveMessage: () => new Disposable() }, reveal() {}, onDidDispose: () => new Disposable() }',
  '    createdPanels.push(panel)',
  '    return panel',
  '  },',
  '  showInformationMessage: async () => undefined,',
  '  showWarningMessage: async () => undefined,',
  '  showErrorMessage: async () => undefined,',
  '  showQuickPick: async () => undefined,',
  '  showInputBox: async () => undefined,',
  '  withProgress: async (_opts, task) => task({}),',
  '}',
  'const workspace = {',
  '  workspaceFolders: [],',
  '  getConfiguration: () => ({ get: (_k, d) => d, inspect: () => undefined, update: async () => undefined }),',
  '  onDidChangeConfiguration: () => new Disposable(),',
  '  onDidChangeWorkspaceFolders: () => new Disposable(),',
  '}',
  'module.exports = {',
  '  Disposable, ThemeColor,',
  '  StatusBarAlignment: { Left: 1, Right: 2 },',
  '  ConfigurationTarget: { Global: 1, Workspace: 2 },',
  '  ProgressLocation: { Notification: 15 },',
  '  ViewColumn: { One: 1 },',
  '  commands, window, workspace,',
  '  __hooks: { registeredCommands, registeredWebviewProviders, createdPanels, shownStatusBars },',
  '}',
].join('\n')

describe('UniManager bundle activation smoke test', () => {
  const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'unimanager-bundle-'))
  const nodeRequire = createRequire(import.meta.url)
  const moduleApi = nodeRequire('node:module')
  const originalResolveFilename = moduleApi._resolveFilename

  it('dist/extension.js exists and has zero external @uni/* imports', () => {
    assert.ok(fs.existsSync(distExtension), 'dist/extension.js missing')
    const bundleSrc = fs.readFileSync(distExtension, 'utf8')
    assert.ok(!/require\((['"])@uni\//.test(bundleSrc), 'bundle still contains require("@uni/...")')
  })

  it('activates cleanly, registers commands, resolves sidebar webview, and opens workbench panel', async () => {
    const isolatedExt = path.join(tempDir, 'extension.js')
    const mockVscodePath = path.join(tempDir, 'mockVscode.cjs')
    fs.copyFileSync(distExtension, isolatedExt)
    fs.writeFileSync(mockVscodePath, MOCK_VSCODE_SOURCE)
    const mockVscodeReal = fs.realpathSync(mockVscodePath)

    moduleApi._resolveFilename = function patchedResolve(request, ...rest) {
      if (request === 'vscode') return mockVscodeReal
      if (request === '@uni/gateway-client' || request.startsWith('@uni/')) {
        throw Object.assign(new Error(`Cannot find module '${request}'`), { code: 'MODULE_NOT_FOUND' })
      }
      return originalResolveFilename.apply(this, [request, ...rest])
    }

    const reqFromTemp = createRequire(path.join(tempDir, 'anchor.js'))
    const ext = reqFromTemp('./extension.js')
    assert.equal(typeof ext.activate, 'function')
    assert.equal(typeof ext.deactivate, 'function')

    const subscriptions = []
    ext.activate({ subscriptions })

    const hooks = reqFromTemp('./mockVscode.cjs').__hooks
    const pkg = JSON.parse(fs.readFileSync(path.join(projectRoot, 'package.json'), 'utf8'))
    const declared = pkg.contributes.commands.map((c) => c.command)

    const missing = declared.filter((id) => !hooks.registeredCommands.has(id))
    assert.deepEqual(missing, [], `missing commands: ${missing.join(', ')}`)

    assert.equal(hooks.registeredWebviewProviders.length, 1)
    const sbReg = hooks.registeredWebviewProviders[0]
    assert.equal(sbReg.id, 'unimanager.sidebar')
    assert.equal(sbReg.opts?.webviewOptions?.retainContextWhenHidden, true)

    const mockWebviewView = {
      webview: {
        cspSource: 'vscode-webview://sidebar',
        options: {},
        html: '',
        postMessage: async () => true,
        onDidReceiveMessage: () => ({ dispose() {} }),
      },
      onDidDispose: () => ({ dispose() {} }),
    }
    sbReg.provider.resolveWebviewView(mockWebviewView, {}, {})
    assert.ok(mockWebviewView.webview.html.includes('Content-Security-Policy'))
    assert.ok(mockWebviewView.webview.html.includes('vscode-webview://sidebar'))

    await hooks.registeredCommands.get('unimanager.openWorkbench')('cycles')
    assert.equal(hooks.createdPanels.length, 1)
    assert.equal(hooks.createdPanels[0].viewType, 'unimanager.workbench')
    assert.ok(hooks.createdPanels[0].webview.html.includes('Content-Security-Policy'))
    assert.ok(hooks.createdPanels[0].webview.html.includes('vscode-webview://panel'))

    assert.equal(hooks.shownStatusBars.length, 1)

    await new Promise((r) => setTimeout(r, 30))
    ext.deactivate()
    for (const s of subscriptions) {
      if (s && typeof s.dispose === 'function') s.dispose()
    }
  })

  after(() => {
    moduleApi._resolveFilename = originalResolveFilename
    fs.rmSync(tempDir, { recursive: true, force: true })
  })
})
