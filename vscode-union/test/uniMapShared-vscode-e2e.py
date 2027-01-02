"""Exercise shared-instance actions in an isolated VS Code profile and temporary vault."""
import argparse
import importlib.util
import json
import os
from pathlib import Path
import shutil
import subprocess
import tempfile
import time

assert __debug__
here = Path(__file__).resolve().parent
repo = here.parents[1]
spec = importlib.util.spec_from_file_location('e2e',repo/'vscode-union/test/uniMapQuery-vscode-e2e.py')
e = importlib.util.module_from_spec(spec)
spec.loader.exec_module(e)
assert '--use-mock-keychain' in e.run_workspace.__code__.co_consts
SEED = r"""
import {writeFileSync} from 'node:fs'
import {join} from 'node:path'
import {createMindMapNode,createMindMapDocument,serializeUmDsl} from './packages/unimap-engine/dist/index.js'
for(const name of ['alpha','beta']){
  const root=createMindMapNode({text:name==='alpha'?'QA-V0':'QA-BETA'})
  root.children.push(createMindMapNode({text:'LOCAL-'+name,parentId:root.id}))
  writeFileSync(join(process.env.QA_ROOT,'vault',name+'.um'),serializeUmDsl(createMindMapDocument({name,root})))
}
"""
# name, operation, incoming text, result text, expected binding, should write disk
e.cases = [
    ['alpha','publish','QA-V0','QA-V0','follow',True],
    ['beta','follow','QA-BETA','QA-V0','follow',True],
    ['beta','edit-b','QA-V0','QA-V1','follow',True],
    ['alpha','edit-a','QA-V1','QA-V2','follow',True],
    ['beta','pin','QA-V2','QA-V2','pinned',True],
    ['alpha','edit-a2','QA-V2','QA-V3','follow',True],
    ['beta','rejoin','QA-V2','QA-V3','follow',True],
    ['beta','detach','QA-V3','QA-V3','none',True],
    ['alpha','edit-a3','QA-V3','QA-V4','follow',True],
    ['beta','independent','QA-V3','QA-V3','none',False],
    ['alpha','verify','QA-V4','QA-V4','follow',False],
]
e.RUNNER = e.RUNNER.split("      await cmd('workbench.action.closeSidebar')")[0]+r"""
      await cmd('unimap.maps.focus')
      await wait(()=>host.isModuleActive('unimap'),'activation')
      await cmd('workbench.action.closeSidebar')
      let sharedId
      for(const [name,step,before,after,mode,writes] of JSON.parse(process.env.QUERY_CASES)){
        const items=await host.invokeContribution('view','unimap.maps')
        const item=items.find(x=>x.kind==='file'&&x.relPath===name+'.um')
        assert.ok(item?.command && item.resourceId,step+' missing '+JSON.stringify(items.map(i=>i.path)))
        const open=await cmd(item.command.command,...(item.command.arguments||[]))
        assert.ok(open?.ok && open.value?.ok!==false, JSON.stringify(open))
        const active=()=>vscode.window.tabGroups.activeTabGroup.activeTab?.input
        const current=()=>vscode.workspace.textDocuments.find(d=>d.uri.scheme==='unimap-vault' &&
            d.uri.toString()===active()?.uri?.toString())
        await wait(()=>active()?.viewType==='unimap.editor' && current()?.uri.path==='/'+name+'.um',step+' editor')
        const file=path.join(root,'../vault',name+'.um')
        const disk=()=>fs.readFileSync(file,'utf8')
        const doc=current()
        assert.ok(doc.getText().includes(before),step+' VFS read: '+doc.getText().slice(-780))
        fs.writeFileSync(path.join(root,step),'')
        await wait(()=>fs.existsSync(path.join(root,step+'.ok')),step)
        const expected=text=>text.includes(after) && (mode==='none'? !text.includes('"shared"'):
            text.includes('"shared"') && text.includes('"mode":"'+mode+'"'))
        try {
          await wait(()=>!doc.isDirty && expected(doc.getText()) && (!writes || expected(disk())),step+' saved')
        } catch(e) {throw Error(e.message+' dirty='+doc.isDirty+' disk='+disk().slice(-780)+' editor='+doc.getText().slice(-780))}
        await sleep(450)
        assert.equal(doc.isDirty,false,step+' dirty')
        assert.ok(expected(doc.getText()),step+' final content')
        assert.ok(doc.getText().includes('LOCAL-'+name))
        assert.ok(!doc.getText().includes('LOCAL-'+(name==='alpha'?'beta':'alpha')))
        if(mode!=='none'){
          const id=doc.getText().match(/"shared":\{[^}]*"id":"([^"]+)"/)?.[1]
          assert.ok(id,step+' shared id')
          if(!sharedId)sharedId=id
          assert.equal(id,sharedId)
        }
        await cmd('workbench.action.closeActiveEditor')
        await wait(()=>!active() && !current(),step+' close')
        report[step]=true
        await sleep(250)
      }
    } catch(e) { report.error=e.stack }
    finally {
      fs.writeFileSync(path.join(root,'result.json'),JSON.stringify(report))
      await vscode.commands.executeCommand('workbench.action.quit')
    }
  })
}
"""
e.INTERACT = e.INTERACT.split('  const mode=')[0].replace('async (site,phase)','async (name,step,before,after,mode)')+r"""
  const all=()=>[...document.querySelectorAll('.mindmap-canvas .node')]
  const node=s=>all().find(n=>n.textContent.includes(s))
  const until=async(cond,msg)=>{
    for(let i=0;i<115;i++){ if(cond())return; await delay(50) }
    throw Error(step+' '+msg+' / '+document.body.innerText.slice(0,750))
  }
  const mouse=(target,event,button=0)=>target.dispatchEvent(new MouseEvent(event,
      {button,bubbles:true,cancelable:true,clientX:98,clientY:84}))
  await until(()=>node('LOCAL-'+name)&&node(before),'expected '+before)
  await delay(280)
  const target=node(before)
  const badge=n=>n.querySelector('.node-share-badge')
  if(step==='rejoin')check(badge(target)?.classList.contains('pinned'),'lost pin on reopen')
  if(step.startsWith('edit-')){
    check(badge(target)&&!badge(target).classList.contains('pinned'),'missing follower')
    mouse(target,'dblclick')
    const textarea=await find('.node-editor textarea')
    check(textarea.value===before,'unexpected old edit text '+textarea.value)
    await fill('.node-editor textarea',after)
    await delay(90)
    textarea.dispatchEvent(new KeyboardEvent('keydown',{key:'s',code:'KeyS',ctrlKey:true,bubbles:true,cancelable:true}))
  }else if(!['verify','independent'].includes(step)){
    mouse(target,'contextmenu',2)
    await click('.shared-instances')
    await find('.si-dialog')
    if(step==='follow'){
      const item=await find('.si-item[data-id]')
      check(count('.si-item')===1&&item.textContent.includes('QA-V0'),'catalog content')
      await click('.si-item[data-id]')
    }
    await click('.si-'+step+':not(:disabled)')
    await until(()=>!get('.si-dialog'),'dialog did not close')
  }
  await until(()=>{
    const n=node(after)
    if(!n) return false
    const b=badge(n)
    return mode==='none' ? !b : !!b && b.classList.contains('pinned')===(mode==='pinned')
  },'wrong text / binding '+after+' '+mode)
  check(!!node('LOCAL-'+name),'missing local child')
  check(!node('LOCAL-'+(name==='alpha'?'beta':'alpha')),'imported foreign child')
  await delay(500)
  return true
}
"""

def side_by_side():
    e.cases = e.cases[:2]
    e.RUNNER = e.RUNNER.replace("let sharedId","let sharedId; const staged={}").replace(
        "const doc=current()", "const doc=current(); staged[name]=doc.uri").replace(
        "    } catch(e) { report.error=e.stack }", r"""
          const show=async(name,column)=>{
            const uri=staged[name]
            await cmd('vscode.openWith',uri,'unimap.editor',{preview:false,viewColumn:column})
            const doc=()=>vscode.workspace.textDocuments.find(d=>!d.isClosed && d.uri.toString()===uri.toString())
            await wait(()=>doc()?.getText().includes('QA-V0') && !doc()?.isDirty,name+' open')
            return doc()
          }
          const alpha=await show('alpha',vscode.ViewColumn.One)
          const beta=await show('beta',vscode.ViewColumn.Two)
          const sideBySide=()=>vscode.window.tabGroups.all.filter(group=>
            group.activeTab?.input?.viewType==='unimap.editor').length===2
          await wait(sideBySide,'two visible editor groups')
          const fingerprint=name=>{
            const file=path.join(root,'../vault',name+'.um')
            const {ino,mtimeNs}=fs.statSync(file,{bigint:true})
            return [String(ino),String(mtimeNs),fs.readFileSync(file,'utf8')]
          }
          const before=fingerprint('alpha')
          const version=alpha.version
          const dirty=[]
          const observed=vscode.workspace.onDidChangeTextDocument(({document})=>{
            if(document===alpha)dirty.push(document.isDirty)
          })
          fs.writeFileSync(path.join(root,'live'),'')
          await wait(()=>fs.existsSync(path.join(root,'live.ok')),'DOM passive update')
          await wait(()=>!alpha.isDirty && !beta.isDirty && alpha.version>version &&
            alpha.getText().includes('QA-V1') && beta.getText().includes('QA-V1') &&
            fingerprint('beta')[2].includes('QA-V1'),'both in-memory editors and beta physical file')
          await sleep(1700)
          observed.dispose()
          assert.ok(!alpha.isClosed && !beta.isClosed && sideBySide())
          assert.deepEqual(fingerprint('alpha'),before,'passive update wrote back into alpha')
          assert.ok(!alpha.isDirty && !beta.isDirty)
          for(const [name,doc] of Object.entries({alpha,beta})){
            const text=doc.getText()
            assert.ok(text.includes(sharedId) && text.includes('QA-V1') && text.includes('LOCAL-'+name))
            assert.ok(!text.includes('LOCAL-'+(name==='alpha'?'beta':'alpha')))
          }
          report.live={sideBySide:true,alphaPassive:true,alphaPhysicalUnchanged:true,betaSaved:true,
              alphaDirtySamples:dirty,alphaVersionDelta:alpha.version-version}
        } catch(e) { report.error=e.stack }""")
    assert 'report.live=' in e.RUNNER

class Editors(e.Webviews):
    """Select the webview by a synthetic local child, never by order of appearance."""
    name = None
    def call(self, method, session=None, **params):
        if method=='Runtime.evaluate' and params.get('expression')=="!!document.querySelector('.mindmap-canvas .node.root')":
            params['expression']=("document.visibilityState==='visible' && "
                "!!document.querySelector('.mindmap-canvas .node.root') && "
                "document.querySelector('.mindmap-canvas').textContent.includes("+json.dumps('LOCAL-'+self.name)+")")
        return super().call(method,session,**params)
    def for_name(self,name):
        self.name=name
        return self.editor()
    def interact(self,target,case):
        expr='('+e.INTERACT+')(...'+json.dumps(case)+')'
        response=self.call('Runtime.evaluate',target[0],contextId=target[1],expression=expr,
                           awaitPromise=True,returnByValue=True,userGesture=True)
        if 'exceptionDetails' in response:
            raise RuntimeError(response['exceptionDetails'].get('exception',{}).get('description','DOM failure'))
        assert response['result']['value'] is True

def drive(root,app):
    debug = root/'profile/DevToolsActivePort'
    result = root/'result.json'
    def wait(step):
        for _ in range(730):
            if result.exists():
                raise RuntimeError(json.loads(result.read_text()))
            if debug.exists() and (root/step).exists():
                return
            if app.poll() is not None:
                raise RuntimeError((root/'code.log').read_text(errors='replace')[-1000:])
            time.sleep(.06)
        raise TimeoutError(step)
    wait('publish')
    port, endpoint = debug.read_text().splitlines()[:2]
    assert endpoint.startswith('/devtools/browser/')
    with e.connect(f'ws://127.0.0.1:{int(port)}{endpoint}',proxy=None,open_timeout=8,max_size=8000000) as socket:
        frames = Editors(socket)
        for case in e.cases:
            step=case[1]
            wait(step)
            print(step,flush=True)
            frames.interact(frames.for_name(case[0]),case)
            (root/(step+'.ok')).touch()
            time.sleep(.12)
        if not args.live:
            return
        wait('live')
        alpha,beta=frames.for_name('alpha'),frames.for_name('beta')
        assert alpha!=beta
        print('two visible VFS maps',flush=True)
        frames.interact(alpha,['alpha','verify','QA-V0','QA-V0','follow'])
        frames.interact(beta,['beta','edit-b','QA-V0','QA-V1','follow'])
        print('beta edited, checking passive alpha in original renderer',flush=True)
        frames.interact(alpha,['alpha','verify','QA-V1','QA-V1','follow'])
        (root/'live.ok').touch()

if __name__=='__main__':
    parser = argparse.ArgumentParser()
    parser.add_argument('server',type=Path,nargs='?',default=e.views.vault_test.SERVER)
    parser.add_argument('--vsix',type=Path,required=True)
    parser.add_argument('--live',action='store_true',help='Keep both maps visible and test passive updates')
    args = parser.parse_args()
    if args.live:
        side_by_side()
    args.node = shutil.which('node')
    args.vsix = args.vsix.resolve(strict=True)
    e.views.vault_test.SERVER = args.server.resolve(strict=True)
    os.umask(0o077)
    # VS Code's Unix socket must also fit below the macOS path length limit.
    with tempfile.TemporaryDirectory(prefix='union-shared-',dir='/tmp' if os.name=='posix' else None) as tmp:
        root = Path(tmp).resolve()
        (root/'vault/.unimap').mkdir(parents=True)
        subprocess.run([args.node,'--input-type=module','-e',SEED],check=True,cwd=repo,
                       env=e.isolated_env(root,{'QA_ROOT':str(root)}))
        e.drive = drive
        e.views.run_workspace = e.run_workspace
        print(json.dumps(e.views.boot(args,root,0)))
