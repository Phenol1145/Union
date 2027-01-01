"""Exercise query nodes in an isolated single-host installation. Requires Python websockets 15+.

Run with a single-host VSIX and optionally --maps DIR containing the three named
blank .um maps. Inputs are copied to temporary storage and never opened in place.
"""
import argparse
import http.client
import importlib.util
import json
import os
from pathlib import Path
import secrets
import shutil
import subprocess
import sys
import tempfile
import time
from websockets.sync.client import connect

spec = importlib.util.spec_from_file_location('views', Path(__file__).with_name('uniMapViews-vscode-e2e.py'))
views = importlib.util.module_from_spec(spec)
spec.loader.exec_module(views)
fixture = views.fixture
sites = ['codeforces', 'leetcode', 'luogu']
cases = sites + ['inline', 'linked', 'network', 'newtable', 'newgraph']
token = secrets.token_hex(32)
isolated_env = fixture.make_isolated_env
fixture.make_isolated_env = lambda root, extra=None: isolated_env(root, extra or {'UNION_GATEWAY_TOKEN': token})

SEED = r"""
import { readFileSync, writeFileSync, existsSync } from 'node:fs'
import { join } from 'node:path'
import assert from 'node:assert/strict'
import { createMindMapNode, createMindMapDocument, serializeUmDsl, parseUmDsl } from './packages/unimap-engine/dist/index.js'
import { DbKernel } from './packages/uniengine/dist/kernels/index.js'
import { AlgorithmCatalog } from './packages/uniengine/dist/algorithms/index.js'
import { runAlgorithmDemo } from './scripts/workflow/algorithm-catalog.mjs'
const root = process.env.QA_ROOT
const vault = join(root,'vault')
const db = new DbKernel({path:join(vault,'.unimap','kernels.db')})
try {
  const {topics,problems,listings,progress,submissions} = runAlgorithmDemo(db).snapshot
  new AlgorithmCatalog(db,vault).apply({topics,problems,listings,progress,submissions},0)
} finally { db.close() }
for(const name of JSON.parse(process.env.QUERY_CASES)) {
  const path=join(vault,name+'.um')
  if (existsSync(path)) {
    const input = parseUmDsl(readFileSync(path,'utf8'),name+'.um').document
    assert.equal(input.root.text.toLowerCase(),name)
    assert.equal(input.root.children.length,0)
    continue
  }
  const table = {header:['Name','Value'],rows:[['Sample','42']]}
  const data = name==='inline' ? {table} :
    name==='linked' ? {table,tableView:{datasetId:'qa-table',rowIds:['r'],columnIds:['a','b']}} :
    name==='network' ? {graphView:{graphId:'qa-graph',nodeIds:['a','b'],edgeTypeIds:['e']}} : undefined
  const doc=createMindMapDocument({name,root:createMindMapNode({text:name,data})})
  writeFileSync(path,serializeUmDsl(doc))
}
"""

RUNNER = r"""
const vscode=require('vscode'), fs=require('node:fs'), path=require('node:path'), assert=require('node:assert/strict')
const {setTimeout:sleep}=require('node:timers/promises')
exports.activate=ctx=>{
  const root=process.env.UNION_E2E_ROOT
  assert.equal(ctx.extensionPath,path.join(root,'runner'))
  assert.equal(vscode.workspace.workspaceFolders[0].uri.fsPath,path.join(root,'workspace'))
  setImmediate(async()=>{
    const report={vscode:vscode.version}
    try {
      const cmd=vscode.commands.executeCommand
      const host=await vscode.extensions.getExtension('union.union').activate()
      assert.equal(host.hostKind,'single-host')
      assert.equal(vscode.workspace.getConfiguration('unimap').get('serverUrl'),process.env.UNI_SERVER_URL)
      const wait=async(cond,name)=>{
        for(let i=0;i<480;i++){ if(cond())return; await sleep(80) }
        throw new Error('timeout: '+name)
      }
      await cmd('workbench.action.closeSidebar')
      for(const name of JSON.parse(process.env.QUERY_CASES)){
        const file=path.join(root,'../vault',name+'.um')
        for(const phase of ['write','reopen']){
          const step=name+'-'+phase
          await cmd('vscode.openWith',vscode.Uri.file(file),'unimap.editor',{preview:false})
          await wait(()=>vscode.window.tabGroups.activeTabGroup.activeTab?.input?.viewType==='unimap.editor',step)
          fs.writeFileSync(path.join(root,step),'')
          await wait(()=>fs.existsSync(path.join(root,step+'.ok')),step)
          const text=()=>fs.readFileSync(file,'utf8')
          await wait(()=>text().includes('"query"') && text().includes('"view":"list"'),step+' save')
          // The filesystem write precedes the editor's save acknowledgement.
          const current=()=>vscode.workspace.textDocuments.find(d=>d.uri.fsPath===file)
          await wait(()=>current()?.isDirty===false,step+' saved')
          await sleep(320)
          assert.equal(current()?.isDirty,false,step+' dirty after save')
          assert.equal(current()?.getText(),text(),step+' saved content')
          if(['codeforces','leetcode','luogu'].includes(name)){
            assert.ok(text().includes('"site":"'+name+'"'))
            assert.doesNotMatch(text(),/Watermelon|Two Sum|demo-a|listingIds/)
          }
          if(name==='network')assert.ok(text().includes('"nodeIds":["a","b"]'))
          if(name==='newgraph')assert.ok(text().includes('"graphId":"qa-graph"'))
          if(name==='linked'||name==='newtable')assert.ok(text().includes('"datasetId":"qa-table"'))
          await cmd('workbench.action.closeActiveEditor')
          await wait(()=>!vscode.window.tabGroups.activeTabGroup.activeTab,step+' close')
        }
        report[name]=true
      }
    } catch(e) { report.error=e.stack }
    finally {
      fs.writeFileSync(path.join(root,'result.json'),JSON.stringify(report))
      await vscode.commands.executeCommand('workbench.action.quit')
    }
  })
}
"""

# VS Code hosts the editor in a separate renderer. Attach only to the webviews
# of this test profile, then drive public DOM events (no store or RPC injection).
INTERACT = r"""
async (site,phase) => {
  const get = q=>document.querySelector(q)
  const count = q=>document.querySelectorAll(q).length
  const delay=ms=>new Promise(r=>setTimeout(r,ms))
  const find=async q=>{
    const start=performance.now()
    while(performance.now()-start<6500){
      const e=get(q)
      if(e?.getClientRects().length)return e
      await delay(45)
    }
    throw new Error('Missing '+q+' / '+document.body.innerText.slice(0,300))
  }
  const check=(value,description)=>{if(!value)throw new Error(description)}
  const click=async q=>{
    const e=await find(q)
    if(e instanceof HTMLElement)e.click()
    else e.dispatchEvent(new MouseEvent('click',{button:0,bubbles:true,cancelable:true}))
    await delay(50)
  }
  const fill=async(q,v)=>{
    const e=await find(q)
    e.value=v
    for(const type of ['input','change'])e.dispatchEvent(new Event(type,{bubbles:true}))
  }
  const mode=v=>click('[data-query-view='+v+']')
  const problem=['codeforces','leetcode','luogu'].includes(site)
  if(phase==='write'){
    const insert=site==='newtable'||site==='newgraph'
    if(problem||insert){
      // The custom editor mounts a placeholder root before the async document arrives.
      for(let i=0;i<80 && !get('.mindmap-canvas .node.root')?.textContent.toLowerCase().includes(site);i++)await delay(50)
      await delay(250)
      const root=await find('.mindmap-canvas .node.root')
      check(root.textContent.toLowerCase().includes(site),'unexpected placeholder root: '+root.textContent)
      root.dispatchEvent(new MouseEvent('contextmenu',{button:2,bubbles:true,cancelable:true,clientX:95,clientY:75}))
      await click('.insert-query')
    }
    if(insert){
      const isGraph=site==='newgraph'
      await fill('.qp-source',isGraph?'graph':'table')
      await mode('list')
      await click('.qp-confirm')
      await click(isGraph?'.gvp-item input':'.tvp-dataset input')
      await click(isGraph?'.gvp-confirm:not(:disabled)':'.tvp-confirm:not(:disabled)')
      await find('.qr-list')
      await mode(isGraph?'table':'graph')
      await find(isGraph?'.query-result tbody tr':'.qr-graph')
      if(isGraph)check(count('.query-result tbody tr')===3,'expected unfiltered graph')
      else check(count('[data-edge-id]')===2,'expected row values')
    }else if(problem){
      await fill('.qp-site',site)
      await click('.qp-confirm')
      await find('.query-panel table')
      if(site==='codeforces'){
        await click('.query-refresh')
        await find('.query-panel table')
        await click('.query-edit')
        await fill('.qp-site','')
        await click('.qp-confirm')
        await find('.query-panel table')
        check(count('.query-result tbody tr')===2,'deduplicated multi-site result')
        check(count('.query-result tbody a')===3,'all three listings')
        await click('.query-edit')
        await fill('.qp-site',site)
        await fill('.qp-topic','no-such-tag')
        await click('.qp-confirm')
        await find('.qr-empty')
        await click('.query-edit')
        await fill('.qp-topic','')
        await click('.qp-confirm')
        await find('.query-panel table')
      }
      await mode('graph')
      await find('.qr-graph')
      check(count('[data-edge-id]')===3,'expected 2 topic edges and 1 listing edge')
    }else{
      const native=site==='network'?'.gv-canvas':site==='linked'?'.linked-table':'.tn-table'
      await find(native)
      await click('.mindmap-canvas .node.root')
      await mode(site==='network'?'table':'graph')
      await find('.query-result')
      if(site==='network')check(count('.query-result tbody tr')===2,'graph selection')
      else check(count('[data-edge-id]')===2,'table relations')
      await mode(site==='network'?'graph':'table')
      await find(native)
    }
    await mode('list')
  }
  const list=await find('.qr-list')
  if(phase==='reopen' && site==='codeforces'){
    // Reverting to the saved view before autosave must also clear the VS Code dirty flag.
    await mode('table')
    await find('.query-result table')
    await mode('graph')
    await find('.qr-graph')
    await mode('list')
    await find('.qr-list')
  }
  if(problem){
    check(get('.qr-list').innerText.includes(site==='leetcode'?'Two Sum':'Watermelon'),'title')
    check(get('.query-panel a')?.href.includes(site),'source link')
    check(count('.qr-list>li')===1,'listing count')
    if(phase==='reopen' && site==='luogu'){
      // Demo topics are intentionally unqualified. None proves a specific method.
      const node=label=>[...document.querySelectorAll('.mindmap-canvas .node')].find(
        el=>!el.querySelector('.query-panel')&&el.textContent.includes(label))
      const expand=async label=>{
        const button=node(label)?.querySelector('.expand-btn')
        check(button,'missing folded group '+label)
        button.dispatchEvent(new MouseEvent('click',{bubbles:true,cancelable:true}))
        await delay(120)
      }
      await click('.query-outline')
      check(!get('.query-panel') && node('全部题目 · 1') && node('基础算法问题 · 0'),'outline')
      await expand('待分类 · 1')
      await expand('其他线索 · 1')
      await find('.qr-list')
      check(get('.qr-list').innerText.includes('待分类'),'classification')
      await click('.query-edit')
      check(get('.qp-category').value==='unclassified' && get('.qp-group').value==='other','branch filter')
      await click('.qp-confirm')
      await find('.qr-branch')
    }
  }else if(site==='network')check(list.innerText.includes('Alpha')&&!list.innerText.includes('Excluded'),'lost filter')
  else if(site==='newgraph')check(count('.qr-list>li')===3&&list.innerText.includes('Alpha'),'lost graph')
  else check(list.innerText.includes('Sample'),'lost table')
  return true
}
"""

class Webviews:
    def __init__(self, socket):
        self.socket = socket
        self.seq = 0
        self.sessions = {}
        self.contexts = {}

    def call(self, method, session=None, **params):
        self.seq += 1
        request = dict(id=self.seq, method=method, params=params)
        if session:
            request['sessionId'] = session
        self.socket.send(json.dumps(request))
        while True:
            reply = json.loads(self.socket.recv(timeout=18))
            if reply.get('id') == self.seq:
                if 'error' in reply:
                    raise RuntimeError(reply['error']['message'])
                return reply.get('result', {})
            if reply.get('method') == 'Runtime.executionContextCreated':
                context = reply['params']['context']
                if context.get('auxData',{}).get('isDefault'):
                    self.contexts.setdefault(reply['sessionId'],[]).append(context['id'])

    def editor(self):
        for _ in range(120):
            for target in self.call('Target.getTargets')['targetInfos']:
                if target['type'] != 'iframe' or not target['url'].startswith('vscode-webview://'):
                    continue
                tid = target['targetId']
                try:
                    if tid not in self.sessions:
                        self.sessions[tid] = self.call('Target.attachToTarget',targetId=tid,flatten=True)['sessionId']
                        self.call('Runtime.enable',self.sessions[tid])
                    session = self.sessions[tid]
                    for ctx in reversed(self.contexts.get(session,[])):
                        expr = "!!document.querySelector('.mindmap-canvas .node.root')"
                        if self.call('Runtime.evaluate',session,contextId=ctx,expression=expr)['result'].get('value'):
                            return session,ctx
                except RuntimeError:
                    continue  # The previous webview is being destroyed.
            time.sleep(.07)
        raise TimeoutError('UniMap webview')

def drive(root, app):
    debug = root/'profile/DevToolsActivePort'
    result = root/'result.json'

    def wait(step):
        for _ in range(360):
            if result.exists():
                raise RuntimeError(json.loads(result.read_text()))
            if debug.exists() and (root/step).exists():
                return
            if app.poll() is not None:
                raise RuntimeError((root/'code.log').read_text(errors='replace')[-900:])
            time.sleep(.06)
        raise TimeoutError(step)

    wait('codeforces-write')
    port, endpoint = debug.read_text().splitlines()[:2]
    assert endpoint.startswith('/devtools/browser/')
    with connect(f'ws://127.0.0.1:{int(port)}{endpoint}',proxy=None,open_timeout=8,max_size=8000000) as socket:
        frames = Webviews(socket)
        for site in cases:
            for phase in ['write','reopen']:
                step = site + '-' + phase
                wait(step)
                print(step,flush=True)
                session,ctx = frames.editor()
                expr = '(' + INTERACT + ')(...'+json.dumps([site,phase])+')'
                reply = frames.call('Runtime.evaluate',session,contextId=ctx,expression=expr,
                                    awaitPromise=True,returnByValue=True,userGesture=True)
                if 'exceptionDetails' in reply:
                    raise RuntimeError(reply['exceptionDetails'].get('exception',{}).get('description','DOM failure'))
                assert reply['result']['value'] is True
                (root/(step+'.ok')).touch()
                time.sleep(.12)

def run_workspace(args, root, endpoint, phase):
    assert endpoint.startswith('http://127.0.0.1:') and int(endpoint.split(':')[-1]) != 47290
    graph = dict(id='qa-graph', name='Demo',nodeTypes=[dict(id='t',name='Item',color='#2563eb')],
        edgeTypes=[dict(id='e',name='Link',directed=True,accelSplit=.5,params=dict(linkRadius=90,linkStrength=.4))],
        nodes=[dict(id=i,label=n,typeIds=['t'],props={}) for i,n in zip('abc',['Alpha','Beta','Excluded'])],
        edges=[{'id':'ab','from':'a','to':'b','typeId':'e'}],bgMatrix={},bgRadius=140)
    table = dict(id='qa-table',name='Table',columns=[dict(id='a',name='Name'),dict(id='b',name='Value')],
        rows=[dict(id='r',cells=dict(a='Sample',b='42'))])
    for category, data in [('tables',table),('graphs',graph)]:
        conn = http.client.HTTPConnection('127.0.0.1',int(endpoint.split(':')[-1]),timeout=6)
        params = dict(category=category,id=data['id'],data=data)
        body = dict(id='fixture',client='qa',ns='dataset',method='save',params=params,auth=dict(token=token))
        conn.request('POST','/rpc',json.dumps(body),headers={'Content-Type':'application/json','Authorization':'Bearer '+token})
        assert json.load(conn.getresponse())['ok']
        conn.close()
    profile, ext, workspace, runner, state = [root/x for x in ['profile','extensions','workspace','runner','state']]
    for folder in [ext,workspace,runner,state]:
        folder.mkdir(mode=0o700)
    fixture.write_offline_settings(profile,workspace)
    settings = profile/'User/settings.json'
    settings.write_text(json.dumps({**json.loads(settings.read_text()),'unimap.serverUrl':endpoint,'unistorage.serverUrl':endpoint}))
    env = isolated_env(root, {'UNION_E2E_ROOT':str(root),'UNI_SERVER_URL':endpoint,'QUERY_CASES':json.dumps(cases)})
    (state/'active-server.json').write_text(json.dumps(dict(serverUrl=endpoint, token=token)))
    cli = (Path(fixture.DEFAULT_CLI).resolve(),profile,ext,root,env)
    fixture.run_cli(*cli,'--install-extension',str(args.vsix.resolve()),'--force')
    assert fixture.run_cli(*cli,'--list-extensions','--show-versions') == 'union.union@2.1.0'
    (runner/'package.json').write_text(json.dumps(dict(name='query-test',publisher='local',version='0.0.1',
        engines={'vscode':'^1.85.0'},activationEvents=['onStartupFinished'],main='./runner.cjs')))
    (runner/'runner.cjs').write_text(RUNNER)
    command = [fixture.DEFAULT_CODE,'--user-data-dir='+str(profile),'--extensions-dir='+str(ext),
        '--extensionDevelopmentPath='+str(runner),'--use-inmemory-secretstorage','--disable-updates',
        '--disable-telemetry','--disable-background-timer-throttling','--disable-background-networking','--proxy-server=http://127.0.0.1:1',
        '--skip-welcome','--skip-release-notes','--disable-workspace-trust','--locale=en','--new-window',
        '--remote-debugging-address=127.0.0.1','--remote-debugging-port=0',str(workspace)]
    if sys.platform == 'darwin':
        command.insert(1,'--use-mock-keychain')
    with (root/'code.log').open('wb') as log:
        app = subprocess.Popen(command,cwd=root,env=env,stdout=log,stderr=log)
    try:
        drive(root,app)
        assert app.wait(timeout=15) == 0
        result = json.loads((root/'result.json').read_text())
        assert 'error' not in result, result
        return result
    finally:
        if app.poll() is None:
            app.terminate()
            try: app.wait(timeout=8)
            except subprocess.TimeoutExpired:
                app.kill()
                app.wait()

if __name__ == '__main__':
    assert __debug__
    os.umask(0o077)
    cli = argparse.ArgumentParser()
    cli.add_argument('vsix',type=Path)
    cli.add_argument('--maps',type=Path)
    args = cli.parse_args()
    args.node = shutil.which('node')
    # Keep local IPC socket paths under the macOS limit even in long checkout paths.
    with tempfile.TemporaryDirectory(prefix='union-query-',dir='/tmp' if sys.platform=='darwin' else None) as tmp:
        root = Path(tmp).resolve()
        vault = root/'vault'
        (vault/'.unimap').mkdir(parents=True)
        if args.maps:
            for site in sites:
                shutil.copyfile(args.maps/(site+'.um'),vault/(site+'.um'))
        subprocess.run([args.node,'--input-type=module','-e',SEED],check=True,cwd=fixture.REPO_ROOT,
                       env=isolated_env(root,{'QA_ROOT':str(root),'QUERY_CASES':json.dumps(cases)}))
        views.run_workspace = run_workspace
        print(json.dumps(views.boot(args,root,0)))
