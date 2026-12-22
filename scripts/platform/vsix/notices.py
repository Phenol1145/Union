"""Collect the locked runtime dependency closure without querying npm or a personal cache."""
import json
from pathlib import Path
import re


def packages(root, seeds):
    root=root.resolve()
    seen=set()
    queue=list(seeds)
    while queue:
        folder=queue.pop().resolve()
        if folder in seen:
            continue
        if not folder.is_relative_to(root):
            raise ValueError('Dependency outside build root')
        seen.add(folder)
        manifest=json.loads((folder/'package.json').read_text())
        yield folder,manifest
        for name in manifest.get('dependencies',{}):
            if name.startswith('@types/'):
                continue
            # Match Node resolution, including pnpm symlinks and scoped packages.
            for parent in (folder,*folder.parents):
                if not parent.is_relative_to(root):
                    break
                child=parent/'node_modules'/name
                if (child/'package.json').is_file():
                    queue.append(child)
                    break
            else:
                raise ValueError('Missing runtime dependency '+name)


def texts(folder, key):
    found=[]
    for file in sorted(folder.iterdir()):
        if re.fullmatch(r'(?:licen[cs]e|notice|copying)(?:\..+)?',file.name,re.I):
            found.append(file.read_text())
    if key=='@vue/devtools-api@6.6.4' and not found:
        # npm 6.6.4 omits the license file present at this exact upstream tag.
        found.append('https://github.com/vuejs/devtools-v6/blob/v6.6.4/LICENSE\n'+
                     Path(__file__).with_name('vue-devtools-v6-LICENSE.txt').read_text())
    if key=='isarray@1.0.0' and not found:
        found.append((folder/'README.md').read_text().split('## License\n',1)[1])
    if key=='pako@1.0.11':
        source=(folder/'lib/zlib/deflate.js').read_text()
        found.append(source[source.index('// (C)'):source.index('var utils')])
    if not found:
        raise ValueError('Missing license for '+key)
    if key=='elkjs@0.12.1':
        found.insert(0,'EPL-2.0\nSource and build instructions for elkjs 0.12.1\n'
                     'https://github.com/kieler/elkjs/tree/0.12.1\n'
                     'https://github.com/eclipse/elk\n')
    return '\n'.join(found).strip()


def collect(root, stage, seeds):
    records={}
    for folder,manifest in packages(root,seeds):
        name=manifest['name']
        key=name+'@'+manifest['version']
        repo=manifest.get('repository','')
        if isinstance(repo,dict):
            repo=repo.get('url','')
        repo=repo.removeprefix('git+').replace('git://','https://')
        if re.fullmatch(r'[\w.-]+/[\w.-]+',repo):
            repo='https://github.com/'+repo
        origin=f"https://www.npmjs.com/package/{name}/v/{manifest['version']}"
        entry='\n'.join([key,origin,repo,'',texts(folder,key)])
        if records.setdefault(key,entry)!=entry:
            raise ValueError('Conflicting notices for '+key)
    heading=('Runtime dependency notices\n\n'
             'This includes the locked dependency closure, including parts omitted by the bundler.\n'
             'The packages may be bundled, minified or split into chunks.\n')
    document=heading+''.join('\n'+'='*72+'\n'+records[key]+'\n' for key in sorted(records))
    (stage/'notices').mkdir(exist_ok=True)
    (stage/'notices/DEPENDENCIES.txt').write_text(document,encoding='utf-8')
    return len(records)
