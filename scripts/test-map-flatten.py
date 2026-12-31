"""Offline fixture for the catalog migration. No installed VS Code or server needed."""
import hashlib
import json
import os
from pathlib import Path
import shutil
import sqlite3
import subprocess
import sys
import tempfile

SCRIPT = Path(__file__).with_name('migrate-unimap-flat.py').resolve()
def run(root, job, operation, ok=True):
    args = [sys.executable, '-I', '-B', str(SCRIPT), operation, str(root), str(job)]
    if operation in ['apply','rollback']:
        args.extend(['--stopped','--expect',hashlib.sha256((job/'plan.json').read_bytes()).hexdigest()])
    result = subprocess.run(args, text=True, capture_output=True)
    assert (result.returncode==0) == ok, (result.stdout,result.stderr)
    if ok: print(result.stdout.strip())

def seed(root):
    (root/'.unimap').mkdir(parents=True)
    (root/'UniMap/Empty').mkdir(parents=True)
    paths = ['UniMap/A/note.um','UniMap/B/note.um','graph.mmd','UniMap/10000000-0000-4000-8000-000000000003.um']
    file = root/'.unimap/kernels.db'
    with sqlite3.connect(file) as db:
        db.executescript("""
        CREATE TABLE storage_vfs_resources(resource_id TEXT PRIMARY KEY, rel_path TEXT NOT NULL, identity TEXT UNIQUE);
        CREATE TABLE storage_vfs_views(viewId TEXT PRIMARY KEY,revision INTEGER);
        CREATE TABLE storage_vfs_entries(viewId TEXT,id TEXT,parentId TEXT,name TEXT,resourceId TEXT,physicalId TEXT,relPath TEXT,hidden INTEGER,sourceDir TEXT,manual INTEGER,PRIMARY KEY(viewId,id));
        INSERT INTO storage_vfs_views VALUES ('all-files',5), ('custom',1), ('datasets:custom',7);
        INSERT INTO storage_vfs_entries VALUES ('all-files','uni',null,'UniMap',null,null,null,0,'UniMap',0),
          ('all-files','A','uni','A',null,null,null,0,'UniMap/A',0),
          ('all-files','B','uni','B',null,null,null,0,'UniMap/B',0);
        """)
        for i,name in enumerate(paths):
            p=root/name
            p.parent.mkdir(parents=True,exist_ok=True)
            p.write_text('shared content')
            rid=f'10000000-0000-4000-8000-{i:012d}'
            identity=subprocess.check_output(['node','-e',"""const s=require('fs').lstatSync(process.argv[1],{bigint:true})
console.log([s.dev,s.ino,s.birthtimeNs].join(':'))""",str(p)],text=True).strip()
            db.execute('insert into storage_vfs_resources values (?,?,?)',(rid,name,identity))
            db.execute('insert into storage_vfs_entries values (?,?,?,?,?,?,?,0,null,0)',
                       ('all-files',str(i),'B' if i!=2 else None,'alias.um' if not i else p.name,rid,'workspace://'+name,name))
    return paths

def main():
    with tempfile.TemporaryDirectory() as tmp:
        base=Path(tmp).resolve()
        root=base/'vault'
        job=base/'job'
        paths=seed(root)
        def stamp():
            return [(p.stat().st_ino,p.read_bytes()) for p in map(lambda k:root/k,paths)]
        old=stamp()
        run(root,job,'plan')
        collision=root/'UniMap/10000000-0000-4000-8000-000000000001.um'
        collision.write_text('keep')
        run(root,job,'apply',False)
        assert collision.read_text()=='keep' and stamp()==old
        collision.unlink()
        run(root,job,'apply')
        run(root,job,'verify')
        assert not any((root/k).exists() for k in paths[:-1])
        assert (root/paths[-1]).stat().st_ino==old[-1][0]
        assert not (root/'UniMap/Empty').exists()
        with sqlite3.connect(root/'.unimap/kernels.db') as c:
            assert c.execute("select count(*) from storage_vfs_entries where name='Empty'").fetchone()==(1,)
            assert c.execute("select count(*) from storage_vfs_views where viewId='datasets:custom'").fetchone()==(1,)
        before=collision.read_bytes()
        collision.write_text('new content')
        run(root,job,'rollback',False)
        assert collision.read_text()=='new content'
        collision.write_bytes(before)
        run(root,job,'rollback')
        assert (root/'UniMap/Empty').is_dir() and stamp()==old
        assert not (root/'.unimap/map-objects.json').exists()
        assert not collision.exists()
        # Simulate interrupted publication before SQL commit, both before and after unlink.
        other=base/'retry'
        run(root,other,'plan')
        shutil.copytree(job/'backup',other/'backup')
        shutil.copy2(job/'prepared.json',other/'prepared.json')
        original=root/paths[1]
        os.link(original,collision)
        run(root,other,'rollback')
        assert stamp()==old and not collision.exists()
        original.rename(base/'away')
        collision.write_bytes(before)
        run(root,other,'rollback',False)
        assert collision.exists() and not original.exists()

if __name__=='__main__': main()
