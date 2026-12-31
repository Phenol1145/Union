"""Offline, single-volume migration of indexed UniMap files. See docs/guide/unistorage-vfs.md."""
import argparse
import contextlib
import hashlib
import json
import os
from pathlib import Path, PurePosixPath
import re
import shutil
import sqlite3
import subprocess
import tempfile
import unicodedata
import uuid

INDEX = '.unimap/map-objects.json'
DATABASE = '.unimap/kernels.db'
EXT = {'.um', '.mmd', '.olook', '.mermaid'}
TABLES = ['storage_vfs_entries', 'storage_vfs_views']
CONTROL = 'all-files'
SCOPE = "viewId NOT LIKE 'datasets:%'"

def require(condition, reason):
    if not condition:
        raise ValueError(reason)

def sha(data):
    return hashlib.sha256(data).hexdigest()

def contents(data):
    return (json.dumps(data, ensure_ascii=False, sort_keys=True, indent=2)+'\n').encode()

def save(path, data):
    with tempfile.NamedTemporaryFile(dir=path.parent, prefix='.migration-',delete=False) as f:
        tmp=Path(f.name)
        try:
            f.write(contents(data))
            f.flush()
            os.fsync(f.fileno())
            os.link(tmp,path)
        finally:
            tmp.unlink(missing_ok=True)

def fold(s):
    return unicodedata.normalize('NFC',s).casefold()

def valid(key):
    return isinstance(key,str) and key and not re.search(r'[\\:\x00-\x1f]|%(?:2e|2f|5c|00|25)',key,re.I) and all(
        x and x==x.strip() and not x.startswith('.') and x!='node_modules' for x in key.split('/'))

def disk(row):
    return 'UniMap/'+row['resourceId']+PurePosixPath(row['locator']).suffix

def identity(paths, links=None):
    # Use exactly the timestamp precision of VaultKernel on macOS and Windows.
    script = """const fs=require('node:fs');
const [paths,links]=JSON.parse(fs.readFileSync(0,'utf8'));
const ids=paths.map((p,i)=>{const st=fs.lstatSync(p,{bigint:true});
if(!st.isFile()||st.nlink!==BigInt(links?.[i]??1))throw Error('not an ordinary file');
return [st.dev,st.ino,st.birthtimeNs].join(':')});console.log(JSON.stringify(ids))"""
    return json.loads(subprocess.check_output(['node','-e',script],input=json.dumps([[str(x) for x in paths],links]),text=True))

def dbpath(root):
    path=root/DATABASE
    require(not path.parent.is_symlink() and path.is_file() and not path.is_symlink(),'invalid database')
    return path

def layout(db):
    return {t:[dict(r) for r in db.execute(f'SELECT * FROM {t} WHERE {SCOPE} ORDER BY viewId'+
            (',id' if t==TABLES[0] else ''))] for t in TABLES}

def files_on_disk(root):
    maps=set()
    dirs=[]
    for base, names, files in os.walk(root,followlinks=False,onerror=lambda e: (_ for _ in ()).throw(e)):
        parent=Path(base)
        names[:]=sorted(n for n in names if not n.startswith('.') and n!='node_modules')
        for n in names[:]:
            child=parent/n
            key=child.relative_to(root).as_posix()
            if key.startswith('UniMap/'):
                require(valid(key) and not child.is_symlink(),'unsafe map directory')
                dirs.append(dict(path=key,mode=child.stat().st_mode & 0o777))
            if child.is_symlink(): names.remove(n)
        for n in files:
            if n.startswith('.') or Path(n).suffix.lower() not in EXT: continue
            file=parent/n
            key=file.relative_to(root).as_posix()
            require(valid(key) and not file.is_symlink() and file.is_file(),'unsafe map source')
            maps.add(key)
    return maps,dirs

def plan(root,db):
    require(not os.path.lexists(root/INDEX),'map object index already exists')
    found,dirs=files_on_disk(root)
    state=layout(db)
    entries=[r for r in state[TABLES[0]] if r['viewId']==CONTROL]
    registry={i:(p,s) for i,p,s in db.execute('SELECT resource_id,rel_path,identity FROM storage_vfs_resources')}
    files=[]
    for e in entries:
        key=e['relPath']
        if key is None or e['resourceId'] is None: continue
        rid=e['resourceId']
        require(rid in registry and str(uuid.UUID(rid))==rid and registry[rid][0]==key and
                e['physicalId']=='workspace://'+key and key in found,'locator or resource mismatch')
        file=root/key
        require(file.stat().st_dev==(root/'UniMap').stat().st_dev,'cross-volume migration is unsupported')
        row=dict(locator=key,resourceId=rid,sha256=sha(file.read_bytes()),identity=registry[rid][1])
        require(key==disk(row) or not os.path.lexists(root/disk(row)),'destination occupied')
        files.append(row)
    files.sort(key=lambda x:x['locator'])
    require(files and len(files)==len(found)==len({fold(x['locator']) for x in files}) and
            len(files)==len({fold(disk(x)) for x in files}),'all-files must contain exactly the physical maps')
    require(identity([root/x['locator'] for x in files])==[x['identity'] for x in files],'resource fingerprint changed')
    # Materialize empty source folders in the canonical tree. Never reset an existing parent, alias or tombstone.
    origins={e['sourceDir']:e['id'] for e in entries if e['sourceDir']}
    names={(e['parentId'],fold(e['name'])):e for e in entries if not e['hidden']}
    additions=[]
    parents=[{'path':'UniMap'}]+dirs
    for folder in parents:
        key=folder['path']
        if key in origins: continue
        parent,_,name=key.rpartition('/')
        parentid=origins.get(parent)
        slot=(parentid,fold(name))
        if slot in names:
            existing=names[slot]
            require(existing and not existing['resourceId'] and not existing['sourceDir'] and
                    existing['manual'] and existing['name']==name,'logical directory collision')
            origins[key]=existing['id']
            continue
        names[slot]=None
        eid=str(uuid.uuid5(uuid.NAMESPACE_URL,'union:original-dir:'+str(root)+'/'+key))
        origins[key]=eid
        additions.append([CONTROL,eid,parentid,name,key])
    return dict(version=1,root=str(root),files=files,dirs=dirs,before=state,additions=additions)

def publish_index(root,record):
    return dict(version=1,files=[dict(locator=x['locator'],resourceId=x['resourceId']) for x in record['files'] if x['locator']!=disk(x)],
                directories=[d['path'] for d in record['dirs']])

def check_stopped(root):
    home=Path.home()/'.union'
    for p in [home/'active-server.json',*(home/'instances').glob('*.json')]:
        if not p.exists(): continue
        data=json.loads(p.read_bytes())
        if str(root) not in (data.get('vaultRoot'),data.get('workspaceRoot')): continue
        pid=data.get('pid')
        if not isinstance(pid,int) or pid<=0: continue
        try: os.kill(pid,0)
        except ProcessLookupError: continue
        raise ValueError('a server for this workspace is still running')

def move(src,dst):
    # Exclusive creation. A crash between these operations leaves two names for one inode.
    os.link(src,dst,follow_symlinks=False)
    try: src.unlink()
    except BaseException:
        dst.unlink()
        raise

def verify(root,db,record):
    require((root/INDEX).read_bytes()==contents(publish_index(root,record)), 'object index changed')
    files=record['files']
    require(identity([root/disk(x) for x in files])==[x['identity'] for x in files],'changed disk identities')
    for x in files:
        require((x['locator']==disk(x) or not os.path.lexists(root/x['locator'])) and
                sha((root/disk(x)).read_bytes())==x['sha256'],'map changed')
    require(db.execute('PRAGMA quick_check').fetchone()[0]=='ok','database integrity check failed')
    entries={r['id']:dict(r) for r in db.execute('SELECT * FROM storage_vfs_entries WHERE viewId=?',(CONTROL,))}
    original=[e for e in record['before'][TABLES[0]] if e['viewId']==CONTROL]
    require(all(entries.get(e['id'])==e for e in original),'logical entries changed')
    require(all(eid in entries for _,eid,*_ in record['additions']),'missing directories')

def protect(record,root):
    require(record['root']==str(root) and record['version']==1,'wrong migration record')
    for x in record['files']:
        require(valid(x['locator']) and PurePosixPath(x['locator']).suffix.lower() in EXT and
                str(uuid.UUID(x['resourceId']))==x['resourceId'],'invalid migration record')
    for d in record['dirs']:
        require(valid(d['path']) and d['path'].startswith('UniMap/'),'invalid directory')
    for key in [d['path'] for d in record['dirs']]+[r['locator'] for r in record['files']]:
        p=root
        for part in key.split('/'):
            p=p/part
            require(not p.is_symlink(),'unexpected link')

def revert_files(root,record):
    index=root/INDEX
    if os.path.lexists(index):
        require(not index.is_symlink() and index.read_bytes()==contents(publish_index(root,record)), 'index conflict')
    paths,links=[],[]
    for x in record['files']:
        old,new=root/x['locator'],root/disk(x)
        require(not old.is_symlink() and not new.is_symlink() and (old.exists() or new.exists()),'missing or linked object')
        linked=old!=new and old.exists() and new.exists()
        if linked: require(old.samefile(new),'rollback would overwrite a file')
        paths.append(new if new.exists() else old)
        links.append(2 if linked else 1)
        require(sha(paths[-1].read_bytes())==x['sha256'],'rollback would discard new edits')
    require(identity(paths,links)==[x['identity'] for x in record['files']],'rollback identity mismatch')
    # Validate every file before reverting even one name.
    for d in record['dirs']:
        p=root/d['path']
        if not p.exists():
            p.mkdir(mode=d['mode'])
            p.chmod(d['mode'])
    for x in record['files']:
        old,new=root/x['locator'],root/disk(x)
        if old!=new and new.exists():
            if old.exists(): new.unlink()
            else: move(new,old)
    if index.exists(): index.unlink()

def apply(root,job,record,db):
    require(record==plan(root,db),'stale plan, rescan before applying')
    backup=job/'backup'
    backup.mkdir()
    # Store a consistent WAL-aware database snapshot and exact source bytes before moving anything.
    with contextlib.closing(sqlite3.connect(dbpath(root).as_uri()+'?mode=ro',uri=True)) as src, \
            contextlib.closing(sqlite3.connect(backup/'kernels.db')) as dst:
        src.backup(dst)
        require(dst.execute('pragma integrity_check').fetchone()==('ok',),'database backup incomplete')
    for x in record['files']:
        copy=backup/disk(x)
        copy.parent.mkdir(exist_ok=True)
        shutil.copy2(root/x['locator'],copy)
        require(sha(copy.read_bytes())==x['sha256'],'backup mismatch')
    require(record==plan(root,db),'sources changed during backup')
    save(job/'prepared.json',dict(plan=sha(contents(record)),database=sha((backup/'kernels.db').read_bytes())))
    try:
        for x in record['files']:
            if x['locator']!=disk(x): move(root/x['locator'],root/disk(x))
        for d in reversed(record['dirs']):
            p=root/d['path']
            if not any(p.iterdir()): p.rmdir()
        save(root/INDEX,publish_index(root,record))
        for t in TABLES:
            db.execute(f'DELETE FROM {t} WHERE {SCOPE} AND viewId!=?',(CONTROL,))
        db.executemany('INSERT INTO storage_vfs_entries(viewId,id,parentId,name,sourceDir,hidden,manual) VALUES (?,?,?,?,?,0,1)',record['additions'])
        db.execute('UPDATE storage_vfs_views SET revision=revision+1 WHERE viewId=?',(CONTROL,))
        verify(root,db,record)
        save(job/'after.json',layout(db))
        db.commit()
    except BaseException:
        db.rollback()
        revert_files(root,record)
        raise

def rollback(root,job,record,db):
    prepared=json.loads((job/'prepared.json').read_bytes())
    require(prepared['plan']==sha(contents(record)) and prepared['database']==sha((job/'backup/kernels.db').read_bytes()),'invalid recovery record')
    current=layout(db)
    if current!=record['before']:
        require(current==json.loads((job/'after.json').read_bytes()),'directory changed since migration')
        verify(root,db,record)
        for table in TABLES:
            db.execute(f'DELETE FROM {table} WHERE {SCOPE}')
            cols=[row[1] for row in db.execute('pragma table_info('+table+')')]
            db.executemany('INSERT INTO '+table+' VALUES ('+','.join(['?']*len(cols))+')',
                           [[r[k] for k in cols] for r in record['before'][table]])
    revert_files(root,record)
    require(plan(root,db)==record,'inverse check failed')
    db.commit()

def main():
    os.umask(0o077)
    parser=argparse.ArgumentParser()
    parser.add_argument('op',choices=['plan','apply','verify','rollback'])
    parser.add_argument('root',type=Path)
    parser.add_argument('job',type=Path)
    parser.add_argument('--expect')
    parser.add_argument('--stopped',action='store_true')
    args=parser.parse_args()
    root=args.root.resolve(strict=True)
    job=args.job.resolve()
    require(root!=job and root not in job.parents,'keep migration records outside the workspace')
    require((root/'UniMap').is_dir() and not (root/'UniMap').is_symlink(),'invalid UniMap directory')
    write=args.op in ('apply','rollback')
    if write:
        require(args.stopped,'stop all writers before proceeding')
        check_stopped(root)
    with contextlib.closing(sqlite3.connect(dbpath(root).as_uri()+('?mode=rw' if write else '?mode=ro'),uri=True,timeout=3)) as db:
        db.row_factory=sqlite3.Row
        db.execute('BEGIN IMMEDIATE' if write else 'BEGIN')
        if args.op=='plan':
            record=plan(root,db)
            job.mkdir(mode=0o700)
            save(job/'plan.json',record)
        else:
            data=(job/'plan.json').read_bytes()
            if write: require(sha(data)==args.expect,'plan digest required')
            record=json.loads(data)
            protect(record,root)
            if args.op=='verify': verify(root,db,record)
            if args.op=='apply': apply(root,job,record,db)
            if args.op=='rollback': rollback(root,job,record,db)
        print(json.dumps(dict(operation=args.op,maps=len(record['files']),directories=len(record['dirs']),
                              preservedEmpty=len(record['additions']),plan=sha(contents(record)))))
if __name__=='__main__':
    main()
