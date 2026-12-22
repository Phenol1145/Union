"""Exercise a reversible switch between two VSIX trees, entirely in a new temporary root."""
import argparse
from hashlib import sha256
import json
import os
from pathlib import Path
import shutil
import subprocess
import sys
import tempfile
from zipfile import ZipFile

from pack import NAMES, PACK, VERSION, check, read, inspect

CODE = '/Applications/Visual Studio Code.app/Contents/MacOS/Code'
ENTRIES = ['uniidentity', 'uniskills', 'uniagents', 'unimcp']


def validate_bundle(source):
    dest=source/'release'
    archive=source/f'Union-VSIX-{VERSION}.zip'
    old=read(source/'baseline.json')
    new=read(dest/'extensions.json')
    check(set(old)==set(new)==NAMES,'Unexpected identity set')
    expected={'extensions.json','SHA256SUMS','INSTALL.md'}|{f'union.{name}-{VERSION}.vsix' for name in NAMES}
    with ZipFile(archive) as z:
        check(set(z.namelist())==expected and len(z.namelist())==len(expected),'Unexpected downloads')
        for name in expected:
            check((dest/name).read_bytes()==z.read(name),'Download mismatch '+name)
    sums=''.join(item['sha256']+'  '+item['file']+'\n' for item in new.values())
    check((dest/'SHA256SUMS').read_text()==sums, 'Digest manifest mismatch')
    for name,item in new.items():
        check(item['version']==VERSION and old[name]['version']==item['previousVersion'] and
              item['id']==old[name]['id']=='union.'+name, 'Invalid upgrade '+name)
        check(item['group']==('pack' if name=='union' else 'member' if name in PACK else 'separate'),
              'Invalid pack membership '+name)
    print(archive.name,sha256(archive.read_bytes()).hexdigest(),flush=True)
    return old,new


def unpack(records,source,tree):
    for name,item in records.items():
        key=item['id']+'-'+item['version']
        check(key==Path(key).name and key+'.vsix'==item['file'],'Unexpected filename')
        path=source/item['file']
        check(sha256(path.read_bytes()).hexdigest()==item['sha256'],'Digest mismatch '+name)
        manifest=inspect(path)
        check(manifest['name']==name and manifest['version']==item['version'] and
              manifest.get('main')==item['main'],'Unexpected extension '+name)
        folder=tree/key
        with ZipFile(path) as z:
            for entry in z.namelist():
                if entry.startswith('extension/'):
                    output=folder/entry.removeprefix('extension/')
                    output.parent.mkdir(exist_ok=True,parents=True)
                    with output.open('xb') as f:
                        f.write(z.read(entry))
    return fingerprint(tree)


def fingerprint(tree):
    return {str(p.relative_to(tree)):sha256(p.read_bytes()).hexdigest() for p in tree.rglob('*') if p.is_file()}


def install(cli,home,source,old,new):
    # No inherited VS Code IPC route, user configuration, accounts or extension folders.
    home.mkdir()
    profile=home/'profile'
    (profile/'User').mkdir(parents=True)
    (profile/'User/settings.json').write_text(json.dumps({
        'extensions.autoUpdate':False,'extensions.autoCheckUpdates':False,
        'telemetry.telemetryLevel':'off','update.mode':'none',
    }))
    env=dict(PATH=os.environ['PATH'],LANG='en_US.UTF-8',HOME=str(home),CFFIXED_USER_HOME=str(home),
             TMPDIR=str(home),SHELL='/bin/sh',HTTP_PROXY='http://127.0.0.1:1',HTTPS_PROXY='http://127.0.0.1:1')
    args=[cli,'--user-data-dir='+str(profile),'--extensions-dir='+str(home/'extensions'),
          '--disable-telemetry','--disable-updates','--use-inmemory-secretstorage']
    if sys.platform=='darwin':
        args.append('--use-mock-keychain')

    def run(*command):
        proc=subprocess.run([*args,*command],cwd=home,env=env,timeout=90,capture_output=True,text=True)
        check(proc.returncode==0,'VS Code CLI failure '+(proc.stdout+proc.stderr)[-1200:])
        return set(proc.stdout.splitlines())

    check(not run('--list-extensions','--show-versions'),'The temporary profile must start empty')
    for folder,items in [('baseline',old),('release',new),('baseline',old)]:
        files=[]
        for name in sorted(items,key=lambda name:(name=='union',name)):
            files.extend(['--install-extension',source/folder/items[name]['file']])
        run('--force','--do-not-include-pack-dependencies',*files)
        actual=run('--list-extensions','--show-versions')
        expected={entry['id']+'@'+entry['version'] for entry in items.values()}
        check(actual==expected,'Unexpected CLI versions '+str(actual^expected))
        print('CLI',folder,len(expected),'versions confirmed',flush=True)


def host(home,active,records):
    workspace=home/'workspace'
    workspace.mkdir(parents=True)
    profile=home/'profile'
    (profile/'User').mkdir(parents=True)
    settings={
        'workbench.startupEditor':'none', 'git.enabled':False, 'chat.disableAIFeatures':True,
        'telemetry.telemetryLevel':'off', 'update.mode':'none', 'extensions.autoUpdate':False,
        'extensions.autoCheckUpdates':False, 'unimcp.enableCompanion':False, 'unimcp.enableIpcServer':False,
        'unidit.enableGhostText':False,'unidit.enableTurboCompletion':False,'unidit.vaultPath':str(workspace),
        'unidoc.vaultPath':str(workspace),'unidoc.libreofficeBackend':'off','unidoc.liveBlockSync':False,
        'unimap.unikeys.autoReload':False,'unipapers.zoteroDataDir':str(home/'empty'),
        'unidataset.autoSync':False,'workbench.enableExperiments':False,'window.restoreWindows':'none',
    }
    for name in ['uniidentity','uniskills']:
        folder=workspace/'fixtures'/name
        folder.mkdir(parents=True)
        settings[name+'.rootOverride']=str(folder)
    endpoint='http://127.0.0.1:1'
    settings['unipapers.apiBaseUrl']=endpoint
    names=sorted(NAMES-{'union'}) if home.name=='upgrade' else ENTRIES
    settings.update({name+'.serverUrl':endpoint for name in [*names,'unimap','unimaterials','unidataset','unidoc']})
    (profile/'User/settings.json').write_text(json.dumps(settings))
    cases={name:{**records[name],'directory':str(active/Path(records[name]['file']).stem)} for name in names}
    (home/'entries.json').write_text(json.dumps(cases))
    shutil.copyfile(Path(__file__).with_name('runner.cjs'),home/'runner.cjs')
    env={k:os.environ[k] for k in ['PATH','LANG','DISPLAY','XDG_RUNTIME_DIR'] if k in os.environ}
    env.update(HOME=str(home),CFFIXED_USER_HOME=str(home),TMPDIR=str(home),SHELL='/bin/sh',
               UNI_STATE_DIR=str(home/'state'),UNI_SERVER_URL=endpoint)
    args=[os.getenv('VSCODE_EXECUTABLE',CODE),'--use-inmemory-secretstorage','--disable-extensions',
          '--user-data-dir='+str(profile),'--extensions-dir='+str(home/'extensions'),
          *['--extensionDevelopmentPath='+case['directory'] for case in cases.values()],
          '--extensionTestsPath='+str(home/'runner.cjs'),'--disable-telemetry','--disable-updates',
          '--disable-background-networking','--proxy-server=http://127.0.0.1:1','--skip-welcome',
          '--skip-release-notes','--disable-workspace-trust','--locale=en','--new-window',str(workspace)]
    if sys.platform=='darwin':
        args.insert(1,'--use-mock-keychain')
    result=subprocess.run(args,cwd=home,env=env,capture_output=True,text=True,timeout=90)
    check((home/'result.json').is_file(),'No host report '+(result.stdout+result.stderr)[-1000:])
    report=read(home/'result.json')
    print(home.name,json.dumps(report,ensure_ascii=False),flush=True)
    check(result.returncode==0 and len(report['entries'])==len(ENTRIES) and 'error' not in report and
          set(report['active'])==set(names),
          'Desktop activation failed')


def main():
    parser=argparse.ArgumentParser()
    parser.add_argument('source',type=Path)
    parser.add_argument('--cli',type=Path,help='Optional local VS Code CLI for isolated installation')
    parser.add_argument('--files-only',action='store_true')
    opts=parser.parse_args()
    source=opts.source.resolve()
    old,new=validate_bundle(source)
    # macOS has a short AF_UNIX path limit for the editor's profile socket.
    with tempfile.TemporaryDirectory(prefix='union-vsix-',dir='/tmp' if sys.platform=='darwin' else None) as workspace:
        root=Path(workspace).resolve()
        active=root/'active'
        staged=root/'candidate'
        backup=root/'backup'
        original=unpack(old,source/'baseline',active)
        release=unpack(new,source/'release',staged)
        if opts.cli:
            install(opts.cli.resolve(),root/'cli',source,old,new)
        active.rename(backup)
        staged.rename(active)
        check(fingerprint(active)==release,'Upgrade failed')
        if not opts.files_only:
            host(root/'upgrade',active,new)
        check(fingerprint(active)==release,'Unexpected write to extension files')
        broken=active/Path(new['uniagents']['file']).stem/new['uniagents']['main']
        broken.rename(root/'removed.js')
        check(fingerprint(active)!=release,'Missed missing entrypoint')
        active.rename(root/'quarantine')
        backup.rename(active)
        check(fingerprint(active)==original,'Restore failed')
        if not opts.files_only:
            host(root/'rollback',active,old)
        check(fingerprint(active)==original,'Baseline changed')
        print('13 members + 5 separate + 1 pack, upgraded, detected missing entrypoint, restored all files')


if __name__=='__main__':
    main()
