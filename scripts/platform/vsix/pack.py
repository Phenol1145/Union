"""Build an offline VSIX set from the local lockfile, without installing extensions."""
import argparse
from hashlib import sha256
import json
import os
from pathlib import Path, PurePosixPath
import re
import shutil
import subprocess
import tempfile
from xml.etree import ElementTree
import zipfile
from notices import collect

ROOT = Path(__file__).resolve().parents[3]
PACK = {'unimap','unikeys','uniagents','unioffice','unistorage','unipapers','unidit','unimcp',
        'unianki','unilab','unidesign','unimanager','unisearch'}
SEPARATE = {'unichem','unidata','uniidentity','uniskills','unitime'}
VERSION = '2.0.0'
NAMES = PACK | SEPARATE | {'union'}
VSCE = ROOT / 'vscode-unipapers/node_modules/.bin/vsce'
SENSITIVE = re.compile(rb'-----BEGIN (?:[A-Z0-9 ]+ )?PRIVATE KEY-----|'
                       rb'\b(?:gh[pousr]_[a-zA-Z0-9]{32,}|github_pat_[a-zA-Z0-9_]{60,}|'
                       rb'AKIA[A-Z0-9]{16}|sk-(?:proj-)?[A-Za-z0-9_-]{36,})\b|'
                       rb'(?:/Users/|/home/)[^/\s]+/(?:\.union/|\.ssh/|Documents/Codex/)')
BLOCKED = {'.vscode','.git','node_modules','test','tests','scripts','__pycache__'}
EXCLUDE = {'.ts','.tsx','.map','.env','.py','.db','.pem','.lock','.sqlite','.key','.log','.vsix'}


def check(ok, label):
    if not ok:
        raise ValueError(label)


def read(path):
    return json.loads(path.read_text(encoding='utf-8'))


def command(argv, cwd, env):
    proc = subprocess.run(argv, cwd=cwd, env=env, stdout=subprocess.PIPE, stderr=subprocess.STDOUT,
                          timeout=300, text=True)
    if proc.returncode:
        raise RuntimeError(f'{cwd.name} ({argv[0]}) {proc.stdout[-1400:]}')
    return proc.stdout.strip()


def environment(tmp):
    return dict(PATH=os.environ['PATH'], HOME=str(tmp), TMPDIR=str(tmp), NODE_ENV='production',
                VSCE_STORE='file', npm_config_offline='true', npm_config_update_notifier='false',
                CI='1', LANG='en_US.UTF-8', XDG_CONFIG_HOME=str(tmp / '.config'))


def resources(manifest):
    files = set()
    if manifest.get('main'):
        files.add(manifest['main'].removeprefix('./'))
    if manifest.get('icon'):
        files.add(manifest['icon'].removeprefix('./'))
    files.update(re.findall(r'(?:media|syntaxes)/[\w/.-]+|[\w-]*language-configuration\.json',
                            json.dumps(manifest.get('contributes',{}))))
    if manifest['name']=='unimcp':
        files.add('bin/unimcp-mcp-server.js')
    if manifest['name']=='unikeys':
        files.add('media/editor.html')
    return files


def copyfile(src,dst):
    check(src.is_file() and not src.is_symlink(), 'Missing or linked input '+str(src))
    dst.parent.mkdir(exist_ok=True,parents=True)
    shutil.copyfile(src,dst)


def css_assets(css):
    for value in re.findall(r'url\(([^)]*)\)',css):
        asset=value.strip().strip('"\'')
        if asset.startswith(('data:','#')):
            continue
        check(re.fullmatch(r'(?:\./)?[\w-]+(?:/[\w-]+)*\.[\w-]+',asset),
              'Unexpected CSS resource '+asset[:100])
        yield asset.removeprefix('./')


def notice(directory,stage,name):
    licenses = sorted(p for p in directory.iterdir() if re.fullmatch(r'LICEN[SC]E(?:\.(?:md|txt|markdown))?',p.name,re.I))
    check(licenses,'No license for '+name)
    copyfile(licenses[0],stage/'notices'/(name+'-LICENSE.txt'))
    if (directory/'NOTICE').is_file():
        copyfile(directory/'NOTICE',stage/'notices'/(name+'-NOTICE.txt'))


def build(source,stage,tmp,env,meta):
    # Only the temporary compiler tree has dependency links. Package from a
    # separate, empty directory using explicit runtime paths.
    name = meta['name']
    root = source.parent
    generated = tmp/source.name
    generated.mkdir()
    for sub in ['src','node_modules','scripts','webview']:
        if (source/sub).is_dir():
            (generated/sub).symlink_to(source/sub,target_is_directory=True)
    if name=='unikeys':
        command(['node','--input-type=module','-e',
                 "import {build} from 'esbuild';await build({entryPoints:['src/extension.ts'],"
                 "platform:'node',target:'node18',format:'cjs',bundle:true,external:['vscode'],"
                 "minify:true,outfile:process.argv[1]})",meta['main']],generated,env)
    elif name!='union':
        copyfile(source/'esbuild.mjs',generated/'esbuild.mjs')
        command(['node','esbuild.mjs'],generated,env)
    if name=='unimap':
        check(not any(root.glob('.env*')), 'Refuse ambient Vite settings')
        webview = generated/'media/webview'
        command(['node',root/'node_modules/vite/bin/vite.js','build','--base=./','--outDir',webview],
                root,{**env,'UNIMAP_SIDEBAR':'1'})
        # External fonts provide no functionality in an offline VS Code webview.
        for page in webview.glob('*.html'):
            html=page.read_text()
            page.write_text(re.sub(r'<link\b[^>]*href="https://fonts\.(?:googleapis|gstatic)\.com/?.*?"[^>]*>','',html))
        shutil.copytree(generated/'media',stage/'media')
        copyfile(root/'THIRD_PARTY_NOTICES/kityminder-LICENSE',stage/'notices/kityminder-LICENSE.txt')
        libraries=['dexie','highlight.js','jszip','katex','lucide-vue-next','marked','mermaid',
                   'pinia','shiki','uuid','vue','yaml']
        collect(root,stage,[root/'node_modules'/dep for dep in libraries]+[
            root/'packages/presentation/node_modules/jsonc-parser'])
    if name=='unipapers':
        shutil.copytree(generated/'dist/pdfjs',stage/'dist/pdfjs')
        for item in css_assets((generated/'dist/pdfjs/pdf_viewer.css').read_text()):
            copyfile(source/'node_modules/pdfjs-dist/web'/item,stage/'dist/pdfjs'/item)
        notice(source/'node_modules/pdfjs-dist',stage,'pdfjs-dist')
    if name=='unistorage':
        collect(root,stage,[root/'node_modules'/dep for dep in ['highlight.js','katex']])
    for item in resources(meta):
        origin = generated if item==meta.get('main','').removeprefix('./') else source
        copyfile(origin/item,stage/item)
        if origin==generated:
            bundle=stage/item
            bundle.write_bytes(re.sub(rb'\n//# sourceMappingURL=[^\n]+\.map\n?$',b'\n',bundle.read_bytes()))
    license_file = source/'LICENSE' if (source/'LICENSE').exists() else root/'LICENSE'
    check('MIT License' in license_file.read_text(), 'MIT license missing for '+name)
    copyfile(license_file,stage/'LICENSE')
    if meta['version']==VERSION and name=='union':
        copyfile(Path(__file__).with_name('INSTALL.md'),stage/'README.md')
    else:
        copyfile(source/'README.md',stage/'README.md')
    # All runtime JS, including PDF.js, is bundled. Never ship dev commands,
    # workspace dependencies, TypeScript output trees or editor settings.
    packaged = {k:v for k,v in meta.items() if k not in {
        'scripts','devDependencies','dependencies','packageManager','__metadata'}}
    (stage/'package.json').write_text(json.dumps(packaged,ensure_ascii=False,indent=2)+'\n')
    return packaged


def inspect(archive, expected=None, stage=None):
    with zipfile.ZipFile(archive) as z:
        names = z.namelist()
        check(len({n.casefold() for n in names})==len(names) and z.testzip() is None,
              'Damaged ZIP or duplicate path')
        for item in z.infolist():
            path = PurePosixPath(item.filename)
            check(path.as_posix()==item.filename and ':' not in item.filename and
                  not path.is_absolute() and '..' not in path.parts and '\\' not in item.filename and
                  (item.external_attr>>16)&0o170000 != 0o120000, 'Unsafe ZIP path')
            if item.filename in ('[Content_Types].xml','extension.vsixmanifest'):
                continue
            check(path.parts[0]=='extension' and not any(p.startswith('.') for p in path.parts) and
                  not set(path.parts)&BLOCKED and path.suffix not in EXCLUDE and
                  path.name not in ['package-lock.json','pnpm-lock.yaml','tsconfig.json','esbuild.mjs'],
                  'Unrelated file '+item.filename)
            if SENSITIVE.search(z.read(item)):
                raise ValueError('Possible credential or private path in '+item.filename)
            if path.suffix=='.css':
                for resource in css_assets(z.read(item).decode()):
                    check(str(path.parent/resource) in names,'Missing CSS resource '+resource)
        meta = json.loads(z.read('extension/package.json'))
        if expected is not None:
            check(meta==expected, 'Packaged metadata changed')
        check(meta['name'] in NAMES and meta['publisher']=='union','Unrecognized identity')
        check(meta['engines']['vscode']=='^1.85.0','Unexpected VS Code compatibility range')
        identity = ElementTree.fromstring(z.read('extension.vsixmanifest')).find('.//{*}Identity')
        check(identity is not None and all(identity.get(a)==meta[k] for a,k in [
            ('Id','name'),('Publisher','publisher'),('Version','version')]),'VSIX identity mismatch')
        check(any(n.lower() in ('extension/license.txt','extension/license') and
                  b'MIT License' in z.read(n) for n in names),'Missing license')
        check('extension/readme.md' in [n.lower() for n in names],'Missing README')
        for path in resources(meta):
            check('extension/'+path in names and z.getinfo('extension/'+path).file_size>0,'Missing resource '+path)
        if stage:
            for f in stage.rglob('*'):
                if f.is_file() and f.name not in ['README.md','LICENSE','package.json']:
                    key = 'extension/'+f.relative_to(stage).as_posix()
                    check(z.read(key)==f.read_bytes(), 'Content mismatch '+key)
        if meta['name']=='unimap':
            notices=z.read('extension/notices/DEPENDENCIES.txt')
            for marker in [b'Eclipse Public License',b'Copyright',b'Cytoscape Consortium',
                           b'Mike Bostock',b'Vitaly Puzrin',b'elkjs/tree/0.12.1']:
                check(marker in notices,'Missing dependency notice '+marker.decode())
            for path in ['mermaid.min.js','LICENSE']:
                check('extension/media/mermaid/'+path in names,'Missing Mermaid resource '+path)
            for page in ['index','sidebar']:
                html = z.read('extension/media/webview/'+page+'.html').decode()
                for value in re.findall(r'(?:src|href)="\./([^"]+)"',html):
                    check('extension/media/webview/'+value in names,'Missing web asset '+value)
        if meta['name']=='unipapers':
            for path in ['pdf.worker.bundle.js','pdfViewerApp.js','pdf_viewer.css','cmaps/LICENSE',
                         'standard_fonts/LICENSE_FOXIT','standard_fonts/LICENSE_LIBERATION']:
                check('extension/dist/pdfjs/'+path in names,'Missing PDF resource '+path)
        if meta['name']=='union':
            check(set(meta['extensionPack'])=={'union.'+p for p in PACK} and
                  len(meta['extensionPack'])==len(PACK) and not meta.get('main'),'Invalid pack')
        return meta


def package(root,out,old,env,tmp):
    owner = 'baseline' if old else 'release'
    project = tmp/owner
    project.mkdir()
    (project/'node_modules').symlink_to(root/'node_modules',target_is_directory=True)
    records = {}
    dest = out/owner
    dest.mkdir()
    for manifest in sorted(root.glob('vscode-uni*/package.json')):
        source = manifest.parent
        meta=read(manifest)
        name = meta['name']
        check(name not in records and name in NAMES,'Repeated or unrecognized extension')
        check(old or (meta['version']==VERSION and meta.get('license')=='MIT'),'Check version and license '+name)
        if not old and (source/'package-lock.json').exists():
            lock=read(source/'package-lock.json')
            for pkg in [lock,lock['packages']['']]:
                check(pkg['name']==name and pkg['version']==VERSION,'Stale package-lock '+name)
        stage = project/('stage-'+name)
        stage.mkdir()
        packaged = build(source,stage,project,env,meta)
        filename = f"union.{name}-{meta['version']}.vsix"
        archive=dest/filename
        ref = '6e747ee' if old else 'v'+VERSION
        content = 'https://github.com/Phenol1145/Union/blob/'+ref+'/'+source.name+'/'
        images = 'https://raw.githubusercontent.com/Phenol1145/Union/'+ref+'/'+source.name+'/'
        command([VSCE,'package','--no-dependencies','--allow-missing-repository',
                 '--baseContentUrl',content,'--baseImagesUrl',images,'--out',archive],stage,env)
        inspect(archive,packaged,stage)
        records[name] = dict(id='union.'+name,file=filename,version=meta['version'],source=source.name,
                             sha256=sha256(archive.read_bytes()).hexdigest(),
                             group='pack' if name=='union' else 'member' if name in PACK else 'separate',
                             vscode=meta['engines']['vscode'],main=meta.get('main'))
        print(owner,filename,'verified',flush=True)
    check(set(records)==NAMES,'Expected 18 extensions plus the aggregate')
    return records


def main():
    parser=argparse.ArgumentParser()
    parser.add_argument('--baseline',type=Path,required=True)
    parser.add_argument('--out',type=Path,required=True)
    opts=parser.parse_args()
    out=opts.out.resolve()
    out.parent.mkdir(parents=True,exist_ok=True)
    check(not out.exists(), 'Use a new output directory')
    with tempfile.TemporaryDirectory(dir=out.parent,prefix='.vsix-') as work:
        tmp=Path(work)
        env=environment(tmp)
        check(command([VSCE,'--version'],tmp,env)=='3.9.2','Use locked VSCE 3.9.2')
        results=tmp/'result'
        results.mkdir()
        release=package(ROOT,results,False,env,tmp)
        baseline=package(opts.baseline.resolve(),results,True,env,tmp)
        for name,item in release.items():
            old=baseline[name]
            check(item['source']==old['source'] and item['id']==old['id'] and
                  item['vscode']==old['vscode'] and tuple(map(int,old['version'].split('.'))) < (2,0,0),
                  'Upgrade identity or version changed unexpectedly')
            item['previousVersion']=old['version']
        (results/'baseline.json').write_text(json.dumps(baseline,indent=2)+'\n')
        directory=results/'release'
        (directory/'extensions.json').write_text(json.dumps(release,indent=2)+'\n')
        (directory/'SHA256SUMS').write_text(''.join(
            item['sha256']+'  '+item['file']+'\n' for item in release.values()))
        copyfile(Path(__file__).with_name('INSTALL.md'),directory/'INSTALL.md')
        with zipfile.ZipFile(results/f'Union-VSIX-{VERSION}.zip','w') as bundle:
            for item in sorted(directory.iterdir()):
                bundle.write(item,item.name)
        results.rename(out)


if __name__=='__main__':
    main()
