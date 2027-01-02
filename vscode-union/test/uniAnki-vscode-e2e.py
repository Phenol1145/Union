"""Exercise the packaged UniAnki UI against a disposable loopback Gateway.

Run python3 -I -B uniAnki-vscode-e2e.py <VSIX> [--server <uniengine-server.mjs>].
Requires Node 24, VS Code and Python websockets 15+. Uses a new profile,
temporary home, instance token and vault. No existing library is opened.
"""
import argparse
import http.client
import importlib.util
import json
import os
from pathlib import Path
import shutil
import subprocess
import sys
import tempfile
import time

from websockets.sync.client import connect

spec = importlib.util.spec_from_file_location('query', Path(__file__).with_name('uniMapQuery-vscode-e2e.py'))
query = importlib.util.module_from_spec(spec)
spec.loader.exec_module(query)
fixture = query.fixture
views = query.views

# A synthetic lecture created through the service must be actionable in the
# sidebar. Drive its own command, just as clicking its tree item does.
RUNNER = r"""
const vscode = require('vscode'), fs = require('node:fs'), path = require('node:path')
const assert = require('node:assert/strict')
const {setTimeout:sleep} = require('node:timers/promises')

exports.activate = ctx => {
  const root = process.env.UNION_E2E_ROOT
  assert.equal(ctx.extensionPath,path.join(root,'runner'))
  assert.equal(vscode.workspace.workspaceFolders[0].uri.fsPath,path.join(root,'workspace'))
  setImmediate(async () => {
    const cmd = vscode.commands.executeCommand
    const report = {vscode:vscode.version}
    const until = async (fn,name) => {
      for (let i=0;i<400;i++) { if (fn()) return; await sleep(60) }
      throw Error('Timeout: '+name)
    }
    try {
      const host = await vscode.extensions.getExtension('union.union').activate()
      assert.equal(host.hostKind,'single-host')
      assert.equal(vscode.workspace.getConfiguration('unianki').get('serverUrl'),process.env.UNI_SERVER_URL)
      await cmd('unianki.decks.focus')
      await until(()=>host.isModuleActive('unianki'),'activation')
      const entries = await host.invokeContribution('view','unianki.decks')
      const item = entries.find(row=>row.deck?.name==='QA Lecture')
      assert.ok(item,'Missing Gateway lecture. Sidebar entries: '+JSON.stringify(entries.map(row=>[row.label,row.command?.command,row.deck?.name])))
      assert.equal(item.command?.command,'unianki.reviewDeck')
      assert.equal(item.command.arguments[0].deck.id,item.deck.id)
      report.sidebar = true
      await cmd('workbench.action.closeSidebar')
      const actions = {
        create: () => cmd('unianki.newNote',item),
        browse: () => cmd('unianki.openBrowser'),
        review: () => cmd(item.command.command,...item.command.arguments),
        stats: () => cmd('unianki.openStats'),
        template: () => cmd('unianki.templates.create'),
      }
      for (const [step,run] of Object.entries(actions)) {
        const result = await run()
        assert.equal(result?.ok,true,step+' command')
        fs.writeFileSync(path.join(root,step),'')
        await until(()=>fs.existsSync(path.join(root,step+'.ok')),step)
        await cmd('workbench.action.focusActiveEditorGroup')
        await cmd('workbench.action.closeActiveEditor')
        await until(()=>!vscode.window.tabGroups.activeTabGroup.activeTab,step+' close')
        report[step] = true
      }
    } catch(error) {
      report.error = error.stack
    } finally {
      fs.writeFileSync(path.join(root,'result.json'),JSON.stringify(report))
      await cmd('workbench.action.quit')
    }
  })
}
"""

INTERACT = r"""
async step => {
  const get = q=>document.querySelector(q)
  const wait = async (fn,name)=>{
    for(let i=0;i<135;i++) {
      const result=fn()
      if (result) return result
      await new Promise(resolve=>setTimeout(resolve,45))
    }
    throw Error('Missing '+name+' / '+document.body.innerText.slice(0,250))
  }
  const visible = q=>wait(()=>get(q)?.getClientRects().length && get(q),q)
  const click = async q=>(await visible(q+':not(:disabled)')).click()
  const check = (condition,name)=>{if(!condition)throw Error(name)}
  if (step==='create') {
    const front=await visible('#ucField-Front')
    const back=await visible('#ucField-Back')
    check(front.value==='' && back.value==='','New note should be empty')
    check(get('#ucLecturePicker [aria-pressed=true]')?.title==='QA Lecture','Lost lecture binding')
    for(const [field,text] of [[front,'QA Question'],[back,'QA Answer']]) {
      field.value=text
      field.dispatchEvent(new Event('input',{bubbles:true}))
    }
    await click('#ucSaveBtn')
    await wait(()=>get('#ucTBody')?.textContent.includes('QA Question'),'saved row')
  } else if(step==='browse') {
    await wait(()=>get('#ucTBody')?.textContent.includes('QA Question'),'persisted note')
    if (!get('#ucTableWrap').getClientRects().length) await click('#ucToggleTableBtn')
    const row=await visible('#ucTBody tr')
    check(row.innerText.includes('QA Question') && row.innerText.includes('QA Lecture'),'wrong note')
  } else if (step==='stats') {
    await wait(()=>get('#ucTotal').innerText==='1' && get('#ucRetention').innerText==='100.0%','review statistics')
  } else if (step==='template') {
    await visible('#tsTplName')
    await visible('#tsTplSaveBtn')
  } else {
    await click('#ucStartBtn')
    check((await visible('#ucFront')).innerText.includes('QA Question'),'question')
    check(!get('#ucBackFace').getClientRects().length,'answer visible before flipping')
    await click('#ucFlipBtn')
    check((await visible('#ucBackFace')).innerText.includes('QA Answer'),'answer')
    await click('button[data-rate="4"]')
    await visible('#ucFinished')
  }
  return true
}
"""


def rpc(endpoint, method, **params):
    assert endpoint.startswith('http://127.0.0.1:') and int(endpoint.rsplit(':', 1)[1]) != 47290
    conn = http.client.HTTPConnection('127.0.0.1', int(endpoint.rsplit(':', 1)[1]), timeout=10)
    try:
        body = dict(id='fixture', client='qa', ns='cards', method=method, params=params, auth=dict(token=query.token))
        conn.request('POST', '/rpc', json.dumps(body),
                     {'Content-Type': 'application/json', 'Authorization': 'Bearer '+query.token})
        reply = json.load(conn.getresponse())
        assert reply['ok'], (method, reply.get('error', {}).get('code'))
        return reply['result']
    finally:
        conn.close()


def frame(frames, selector, previous):
    # Only inspect webviews hosted by this extension-development process.
    for _ in range(125):
        for target in frames.call('Target.getTargets')['targetInfos']:
            if target['type'] != 'iframe' or not target['url'].startswith('vscode-webview://'):
                continue
            tid = target['targetId']
            try:
                if tid not in frames.sessions:
                    frames.sessions[tid] = frames.call('Target.attachToTarget', targetId=tid, flatten=True)['sessionId']
                    frames.call('Runtime.enable', frames.sessions[tid])
                session = frames.sessions[tid]
                for ctx in reversed(frames.contexts.get(session, [])):
                    if (session, ctx) in previous:
                        continue
                    expr = '!!document.querySelector('+json.dumps(selector)+')'
                    if frames.call('Runtime.evaluate', session, contextId=ctx, expression=expr)['result'].get('value'):
                        return session, ctx
            except RuntimeError:
                continue  # Previous webview closing.
        time.sleep(.06)
    raise TimeoutError('Missing UniAnki webview '+selector)


def drive(root, app):
    debug = root/'profile/DevToolsActivePort'
    result = root/'result.json'

    def wait(step):
        for _ in range(350):
            if result.exists():
                raise RuntimeError(json.loads(result.read_text()))
            if debug.exists() and (root/step).exists():
                return
            if app.poll() is not None:
                raise RuntimeError('Unexpected exit of isolated VS Code')
            time.sleep(.06)
        raise TimeoutError(step)

    wait('create')
    port, endpoint = debug.read_text().splitlines()[:2]
    assert endpoint.startswith('/devtools/browser/')
    with connect(f'ws://127.0.0.1:{int(port)}{endpoint}', proxy=None, open_timeout=8) as socket:
        frames = query.Webviews(socket)
        previous = set()
        selectors = dict(create='#ucTBody', browse='#ucTBody', review='#ucStage', stats='#ucTotal', template='#tsHeader')
        for step, selector in selectors.items():
            wait(step)
            session, ctx = frame(frames, selector, previous)
            previous.add((session, ctx))
            expr = '(' + INTERACT + ')('+json.dumps(step)+')'
            reply = frames.call('Runtime.evaluate', session, contextId=ctx, expression=expr,
                                awaitPromise=True, returnByValue=True, userGesture=True)
            if 'exceptionDetails' in reply:
                raise RuntimeError(reply['exceptionDetails'].get('exception', {}).get('description', 'DOM failure'))
            assert reply['result']['value'] is True
            (root/(step+'.ok')).touch()
            print(step, flush=True)


def run_workspace(args, root, endpoint, phase):
    if phase == 1:
        lectures = rpc(endpoint, 'listLectures')
        lec = next(item for item in lectures if item['name'] == 'QA Lecture')
        rows = rpc(endpoint, 'listCards', lectureId=lec['id'])
        assert len(rows) == 1 and rows[0]['note']['fields'] == {'Front': 'QA Question', 'Back': 'QA Answer'}
        assert rows[0]['card']['state'] != 'new'
        stats = rpc(endpoint, 'stats', lectureId=lec['id'])
        assert stats['breakdown']['total'] == 1
        assert sum(day['count'] for day in stats['heatmap']) == 1
        return {'after_restart': True}
    rpc(endpoint, 'upsertLecture', name='QA Lecture')
    assert any(item['name'] == 'QA Lecture' for item in rpc(endpoint, 'listLectures'))
    profile, ext, workspace, runner, state = [root/x for x in ['profile', 'extensions', 'workspace', 'runner', 'state']]
    for folder in [ext, workspace, runner, state]:
        folder.mkdir(mode=0o700)
    fixture.write_offline_settings(profile, workspace)
    settings = profile/'User/settings.json'
    settings.write_text(json.dumps({**json.loads(settings.read_text()), 'unianki.serverUrl': endpoint}))
    env = query.isolated_env(root, {'UNION_E2E_ROOT': str(root), 'UNI_SERVER_URL': endpoint})
    (state/'active-server.json').write_text(json.dumps(dict(serverUrl=endpoint, token=query.token)))
    cli = (Path(fixture.DEFAULT_CLI).resolve(), profile, ext, root, env)
    fixture.run_cli(*cli, '--install-extension', str(args.vsix.resolve()), '--force')
    assert fixture.run_cli(*cli, '--list-extensions').strip() == 'union.union'
    (runner/'package.json').write_text(json.dumps(dict(name='anki-test', publisher='local', version='0.0.1',
        engines={'vscode': '^1.85.0'}, activationEvents=['onStartupFinished'], main='./runner.cjs')))
    (runner/'runner.cjs').write_text(RUNNER)
    command = [fixture.DEFAULT_CODE, '--user-data-dir='+str(profile), '--extensions-dir='+str(ext),
        '--extensionDevelopmentPath='+str(runner), '--use-inmemory-secretstorage', '--disable-updates',
        '--disable-telemetry', '--disable-background-timer-throttling', '--disable-background-networking',
        '--proxy-server=http://127.0.0.1:1', '--skip-welcome', '--skip-release-notes', '--disable-workspace-trust',
        '--locale=en', '--new-window', '--remote-debugging-address=127.0.0.1', '--remote-debugging-port=0', str(workspace)]
    if sys.platform == 'darwin':
        command.insert(1, '--use-mock-keychain')
    with (root/'code.log').open('wb') as log:
        app = subprocess.Popen(command, cwd=root, env=env, stdout=log, stderr=log)
    try:
        drive(root, app)
        assert app.wait(timeout=15) == 0
        result = json.loads((root/'result.json').read_text())
        assert 'error' not in result, result
        return result
    finally:
        if app.poll() is None:
            app.terminate()
            try:
                app.wait(timeout=8)
            except subprocess.TimeoutExpired:
                app.kill()
                app.wait()


if __name__ == '__main__':
    assert __debug__
    os.umask(0o077)
    cli = argparse.ArgumentParser()
    cli.add_argument('vsix', type=Path)
    cli.add_argument('--server', type=Path, default=views.vault_test.SERVER)
    args = cli.parse_args()
    args.node = shutil.which('node')
    with tempfile.TemporaryDirectory(prefix='union-anki-', dir='/tmp' if sys.platform == 'darwin' else None) as tmp:
        root = Path(tmp).resolve()
        (root/'vault').mkdir()
        views.vault_test.SERVER = args.server.resolve(strict=True)
        views.run_workspace = run_workspace
        fixture.make_isolated_env = lambda root: query.isolated_env(root, {
            'UNION_GATEWAY_TOKEN': query.token, 'UNI_ANKI_BACKEND': 'ts'})
        print(json.dumps({**views.boot(args, root, 0), **views.boot(args, root, 1)}))
