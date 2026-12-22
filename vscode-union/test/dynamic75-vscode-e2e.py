"""Check signed dynamic packages using a disposable VSIX install and test key."""
import argparse
import json
import os
import importlib.util
import subprocess
import tempfile
from pathlib import Path

HERE = Path(__file__).resolve().parent
spec = importlib.util.spec_from_file_location('fixture', HERE / 'candidate96-vscode-e2e.py')
fixture = importlib.util.module_from_spec(spec)
spec.loader.exec_module(fixture)

# Build the catalog in Node outside VS Code. Never export the signing key.
PACK = r"""
const path = require('node:path')
const fs = require('node:fs')
const {execFileSync} = require('node:child_process')
const {generateKeyPairSync, sign} = require('node:crypto')
const {publicKey, privateKey} = generateKeyPairSync('ed25519')
const make = version => {
  const dir = path.join(process.argv[1], version)
  fs.cpSync('examples/dynamic-hello-view', dir, {recursive:true, filter: file => path.basename(file) !== 'dist'})
  const file = path.join(dir, 'manifest.json')
  const raw = JSON.parse(fs.readFileSync(file, 'utf8'))
  fs.writeFileSync(file, JSON.stringify({...raw, version}))
  fs.appendFileSync(path.join(dir, 'src', raw.entry), '\n// ' + version + '\n')
  execFileSync(process.execPath, ['build.mjs'], {cwd:dir})
  const manifest = JSON.parse(fs.readFileSync(path.join(dir, 'dist/manifest.json'), 'utf8'))
  const entry = fs.readFileSync(path.join(dir, 'dist', manifest.entry))
  const publisher = manifest.issuer
  const files = [{path:manifest.entry, size:entry.length, sha256:manifest.sha256}]
  const payload = JSON.stringify({version:1, packages:[{manifest, files}]})
  const signature = sign(null, Buffer.from(payload), privateKey).toString('base64')
  const trustedIssuers = {[publisher]:publicKey.export({type:'spki',format:'pem'}).toString()}
  const bundle = {catalog:{publisher,payload,signature}, files:{[manifest.sha256]:entry.toString('base64')}}
  return {id:manifest.id, catalog:{bundle, kind:'offline', trustedIssuers}}
}
const first = make('1.0.0')
process.stdout.write(JSON.stringify({id:first.id, first:first.catalog, second:make('1.1.0').catalog}))
"""

RUNNER = r"""
const fs = require('node:fs')
const vscode = require('vscode')
const path = require('node:path')
const assert = require('node:assert/strict')
exports.run = async () => {
  const root = fs.realpathSync(process.env.UNION_E2E_ROOT)
  const {first, second, id} = __PACKAGES__
  const report = {vscode:vscode.version, phases:[]}
  const cmd = vscode.commands.executeCommand
  const call = (name, params) => cmd('union.dynamicViews.' + name, params)
  const check = async expected => {
    const {summary, modules} = await cmd('union.manager.getStatus')
    const view = modules.find(x => x.id === id || x.moduleId === id)
    report.phases.push([summary.dynamicCount, view?.version ?? null])
    assert.equal(summary.builtinCount + summary.standaloneCount, 18)
    assert.equal(summary.dynamicCount, expected === null ? 0 : 1)
    assert.equal(view?.version ?? null, expected)
  }
  try {
    const ext = vscode.extensions.getExtension('union.union')
    await ext.activate()
    const install = () => call('installOffline', {catalog:first, install:{packageId:id, onConsent:()=>true}})
    const dir = path.join(root, 'profile', 'User', 'globalStorage', 'union.union', 'dynamic-views')
    const launch = Number(process.env.UNION_TEST_LAUNCH)
    if (launch === 0) assert.equal(fs.existsSync(dir), false, 'Fresh activation created a dynamic registry')
    if (__EXPECT_UNAVAILABLE__) {
      const unavailable = error => {
        report.message = String(error.message)
        return /DYNAMIC_RUNTIME_UNAVAILABLE/.test(report.message) && /node:sqlite/.test(report.message)
      }
      for (let attempt = 0; attempt < 4; attempt++) {
        await assert.rejects(install, unavailable)
        assert.equal(fs.existsSync(dir), false)
        assert.deepEqual(await call('list'), [])
        await check(null)
      }
      // An existing directory must never be mistaken for an empty registry.
      fs.mkdirSync(dir, {recursive:true})
      const sentinel = path.join(dir, 'installed.sqlite')
      fs.writeFileSync(sentinel, 'keep', {flag:'wx'})
      for (const action of [() => call('list'), install, () => call('list')]) {
        await assert.rejects(action, unavailable)
        assert.deepEqual(fs.readdirSync(dir), ['installed.sqlite'])
        assert.equal(fs.readFileSync(sentinel, 'utf8'), 'keep')
      }
    } else if (launch === 0) {
      await assert.rejects(() => call('installOffline', {catalog:first,install:{packageId:id,onConsent:()=>false}}))
      await check(null)
      await install()
      assert.ok(fs.existsSync(path.join(dir, 'installed.sqlite')))
      await check('1.0.0')
      await call('updateOffline', {catalog:second, update:{packageId:id, onConsent:()=>true}})
      await check('1.1.0')
    } else if (launch === 1) {
      await check('1.1.0')
      const view = await call('mount', {packageId:id, selectionTitle:'Test', selectionItems:[],
        onEditProposal:()=>{}, observeTask:()=>()=>{}, onGuestTask:()=>{}})
      assert.equal(view.viewId,id)
      await call('unmount',id)
      await call('rollback', id)
      await check('1.0.0')
    } else if (launch === 2) {
      await check('1.0.0')
      await call('uninstall', id)
      await check(null)
    } else {
      await check(null)
      assert.deepEqual(await call('list'), [])
    }
  } catch(e) {
    report.error = String(e.message) + ' ' + JSON.stringify(report)
  } finally {
    fs.writeFileSync(path.join(root, 'result.json'), JSON.stringify(report))
  }
}
"""


def run():
    parser = argparse.ArgumentParser()
    parser.add_argument('--expect-unavailable', action='store_true')
    parser.add_argument('--gateway', type=Path, help='Verified unpacked UniGateway CLI with bundled Node')
    parser.add_argument('--vsix', type=Path, default=fixture.DEFAULT_VSIX)
    parser.add_argument('--cli', type=Path, default=Path(os.getenv('VSCODE_CLI', fixture.DEFAULT_CLI)))
    parser.add_argument('--code', type=Path, default=Path(os.getenv('VSCODE_EXECUTABLE', fixture.DEFAULT_CODE)))
    args = parser.parse_args()
    with tempfile.TemporaryDirectory() as tmp:
        pair = subprocess.check_output(['node', '-e', PACK, tmp], cwd=fixture.REPO_ROOT, text=True)
    runner = RUNNER.replace('__EXPECT_UNAVAILABLE__', json.dumps(args.expect_unavailable))
    fixture.E2E_RUNNER_JS = runner.replace('__PACKAGES__', pair)
    def setup(root, env):
        if args.gateway:
            cmd = [str(args.gateway.resolve()), 'link-vscode', '--json']
            preview = subprocess.check_output([*cmd, '--dry-run'], env=env, cwd=root, text=True)
            assert json.loads(preview)['preview']
            link = root / '.union-vscode-gateway' / 'link.json'
            assert not link.exists()
            result = subprocess.check_output([*cmd, '--yes'], env=env, cwd=root, text=True)
            assert json.loads(result)['linked'] and link.is_file()
    report = fixture.run_single_host_e2e(args.vsix.resolve(), args.cli, args.code,
                                         setup=setup, launches=1 if args.expect_unavailable else 4)
    print(json.dumps(report, ensure_ascii=False, indent=2))


if __name__ == '__main__':
    run()
