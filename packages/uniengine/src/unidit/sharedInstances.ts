import { randomUUID } from 'node:crypto';
import { isDeepStrictEqual } from 'node:util';
import { isMindMapDocument, isUmDsl, parseUmFile, serializeUmFile,
  type MindMapDocument, type MindMapNode, type NodeData } from '@uni/unimap-engine';
import type { Medium } from '@uni/unidataset/medium';
import { computeSha256, TypedGraph, type EngineKernels } from '../kernels/index.js';
import { planClusterMigration } from './clusterMigration.js';
import { projectSharedPayload, sharedPayload, templateSharedPayload } from './sharedPayload.js';

type Link = NonNullable<NodeData['shared']>;
type Use = { node_id: string; doc_id: string; instance_id: string; pinned: string | null; snapshot: string; styled: number };
type Source = { file: string; resourceId: string; text: string };
type Resource = { resource_id: string; rel_path: string; identity: string };
const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;
const mapFile = /\.(um|olook)$/i;

function conflict(message: string): never {
  throw Object.assign(new Error(message), { code: 'CONFLICT' });
}

function nodes(doc: MindMapDocument): Map<string, MindMapNode> {
  const result = new Map<string, MindMapNode>();
  const queue = [doc.root];
  for (const node of queue) {
    if (!node.id || typeof node.id !== 'string' || result.has(node.id)) conflict('导图节点标识缺失或重复');
    result.set(node.id, node);
    queue.push(...node.children);
  }
  return result;
}

function checkLink(node: MindMapNode, link: Link) {
  if (!link || typeof link.id !== 'string' || !uuid.test(link.id) || node.data?.ref ||
      (link.mode === 'follow' ? link.revision !== undefined :
        link.mode !== 'pinned' || typeof link.revision !== 'string' || !uuid.test(link.revision)) ||
      (link.shareStyle !== undefined && link.shareStyle !== true) ||
      Object.keys(link).some(k => !['id','mode','revision','shareStyle'].includes(k))) {
    conflict('共享引用无效，不能与旧绑定混用');
  }
}

/** The physical snapshot is a cache. Never discard an out-of-band edit to a shared field. */
function fingerprint(node: MindMapNode, payload: Medium) {
  return computeSha256(JSON.stringify([payload, node.data?.shared, node.data?.ref]));
}

export class SharedInstances {
  private readonly graph: TypedGraph;
  private readonly workspace: string;
  constructor(private readonly kernels: EngineKernels) {
    this.graph = new TypedGraph(kernels.db);
    this.workspace = kernels.vault.vaultRoot;
  }

  private get db() { return this.kernels.db; }

  /** Legacy writers have no projection revision. They cannot replace a bound document. */
  protects(file: string) {
    if (!this.exists('unimap_shared_uses')) return false;
    const identity = this.kernels.vault.projectionIdentity(file);
    return !!identity && !!this.db.sqlQuery(`SELECT 1 FROM unimap_shared_uses u
      JOIN storage_vfs_resources r ON u.resource_id=r.resource_id
      WHERE u.workspace=? AND r.identity=? LIMIT 1`,[this.workspace,identity]).length;
  }

  static hasSnapshot(file: string, text: string) {
    if (!mapFile.test(file) || (!text.includes('shared') && !text.includes('\\u'))) return false;
    const {document} = parseUmFile(text,file);
    if (!isMindMapDocument(document)) return false;
    const queue = [document.root];
    for (const node of queue) {
      if (node.data?.shared !== undefined) return true;
      queue.push(...node.children);
    }
    return false;
  }
  private object(id: string) { return { workspace: this.workspace, id: 'unimap.shared/' + id }; }
  private exists(table: string) {
    return !!this.db.sqlQuery("SELECT 1 FROM sqlite_master WHERE type='table' AND name=?", [table]).length;
  }
  private ensure() {
    this.db.sqlExec(`CREATE TABLE IF NOT EXISTS unimap_shared_instances(
      workspace TEXT NOT NULL, id TEXT NOT NULL, styled INTEGER NOT NULL, PRIMARY KEY(workspace,id))`);
    this.db.sqlExec(`CREATE TABLE IF NOT EXISTS unimap_shared_uses(
      workspace TEXT NOT NULL, resource_id TEXT NOT NULL, doc_id TEXT NOT NULL, node_id TEXT NOT NULL,
      instance_id TEXT NOT NULL, pinned TEXT, snapshot TEXT NOT NULL, PRIMARY KEY(workspace,resource_id,node_id))`);
    this.db.sqlExec(`CREATE INDEX IF NOT EXISTS unimap_shared_reverse
      ON unimap_shared_uses(workspace,instance_id,pinned)`);
  }

  private uses(resourceId: string) {
    if (!this.exists('unimap_shared_uses')) return [];
    return this.db.sqlQuery<Use>(`SELECT u.*,i.styled FROM unimap_shared_uses u
      LEFT JOIN unimap_shared_instances i ON i.workspace=u.workspace AND i.id=u.instance_id
      WHERE u.workspace=? AND u.resource_id=? ORDER BY u.node_id`, [this.workspace, resourceId]);
  }

  private resolve(id: string, revision?: string) {
    const object = this.object(id);
    const pin = revision ? {...object,revision} : this.graph.head(object);
    const content = pin && this.graph.read(pin);
    if (!pin || !content) conflict('共享实例或版本缺失，请检查资料库');
    return { revision: pin.revision, content };
  }

  list() {
    if (!this.exists('unimap_shared_instances')) return {items: []};
    const rows = this.db.sqlQuery<{ id: string; styled: number }>(
      'SELECT id,styled FROM unimap_shared_instances WHERE workspace=? ORDER BY id',[this.workspace]);
    return {items: rows.map(({id,styled}) => {
      const {revision,content} = this.resolve(id);
      return {id, revision, shareStyle: !!styled, node: templateSharedPayload(content, !!styled)};
    })};
  }

  project({file,resourceId,text}: Source) {
    const uses = mapFile.test(file) ? this.uses(resourceId) : [];
    if (!uses.length) {
      if (SharedInstances.hasSnapshot(file,text)) conflict('缺少此导图的共享登记，请恢复原资料库或将快照另存为独立副本');
      return {file, text, hash: computeSha256(text)};
    }
    const wrapper = parseUmFile(text,file);
    const doc = wrapper.document;
    if (!isMindMapDocument(doc)) conflict('共享节点原件已改变');
    const index = nodes(doc);
    const registered = new Set(uses.map(row=>row.node_id));
    for (const [id,node] of index) {
      if (node.data?.shared !== undefined && !registered.has(id)) conflict('共享节点缺少原有登记');
    }
    const vector = uses.map(row => {
      const node = index.get(row.node_id);
      const styled = !!row.styled;
      if (!node || row.doc_id !== doc.id || row.styled == null ||
          fingerprint(node, sharedPayload(node, this.workspace, styled)) !== row.snapshot) {
        conflict('原件中的共享节点已在其他位置改变，请保留原件并核对');
      }
      const {revision,content} = this.resolve(row.instance_id,row.pinned ?? undefined);
      projectSharedPayload(node,content,styled);
      node.data ??= {};
      delete node.data.ref;
      node.data.shared = {id:row.instance_id, ...(row.pinned ? {mode:'pinned',revision} : {mode:'follow'}),
        ...(styled ? {shareStyle:true} : {})};
      return [row.node_id,row.instance_id,row.pinned,revision];
    });
    const projected = isUmDsl(text) ? serializeUmFile(doc,{app:wrapper.app === 'OneLook' ? 'OneLook' : 'Unimap',
      modified:wrapper.modified,version:wrapper.version}) : JSON.stringify(wrapper);
    return {file, text:projected, hash:computeSha256(JSON.stringify([computeSha256(text),vector]))};
  }

  private record(resourceId: string, docId: string, node: MindMapNode, link: Link, payload: Medium) {
    this.db.sqlExec(`INSERT INTO unimap_shared_uses
      (workspace,resource_id,doc_id,node_id,instance_id,pinned,snapshot) VALUES(?,?,?,?,?,?,?)`,
      [this.workspace,resourceId,docId,node.id,link.id,link.revision ?? null,fingerprint(node,payload)]);
  }

  private create(id: string, styled: boolean, content: Medium) {
    this.db.sqlExec('INSERT INTO unimap_shared_instances(workspace,id,styled) VALUES(?,?,?)',
      [this.workspace,id,Number(styled)]);
    this.graph.compose({pin:{...this.object(id),revision:randomUUID()},expectedHead:null,content});
  }

  /** Called in the same immediate transaction as the verified VFS write, after checking the projection hash. */
  stage({file,resourceId,text}: Source) {
    if (!mapFile.test(file)) return [];
    const doc = parseUmFile(text,file).document;
    const previous = new Map(this.uses(resourceId).map(row => [row.node_id,row]));
    if (!isMindMapDocument(doc)) {
      if (previous.size) conflict('不能更换共享导图的格式');
      return [];
    }
    if (!previous.size && !SharedInstances.hasSnapshot(file,text)) return [];
    const index = nodes(doc);
    const links = [...index.values()].filter(node => node.data?.shared !== undefined);
    if (!previous.size && !links.length) return [];
    if ([...previous.values()].some(row => row.doc_id !== doc.id)) conflict('共享导图标识已改变');
    this.ensure();
    const writes = new Map<string, {content:Medium; revision:string}>();
    const follows = new Map<string, Medium>();
    this.db.sqlExec('DELETE FROM unimap_shared_uses WHERE workspace=? AND resource_id=?',[this.workspace,resourceId]);
    for (const node of links) {
      const link = node.data!.shared!;
      checkLink(node,link);
      const {id,revision} = link;
      const styled = !!link.shareStyle;
      const prior = previous.get(node.id);
      if (!prior && this.exists('unidit_bindings') && this.db.sqlQuery(
        "SELECT 1 FROM unidit_bindings WHERE instr(id,?)=1 AND status<>'detached' LIMIT 1",
        ['umref:'+doc.id+':'+node.id+'::']).length) {
        conflict('此节点仍有旧引用，请先核对并整体迁移原 Cluster');
      }
      const payload = sharedPayload(node,this.workspace,styled);
      const instance = this.db.sqlQuery<{styled:number}>(
        'SELECT styled FROM unimap_shared_instances WHERE workspace=? AND id=?',[this.workspace,id])[0];
      if (!instance) {
        if (revision || prior?.instance_id === id) conflict('未找到要固定的实例');
        this.create(id,styled,payload);
      } else {
        if (!!instance.styled !== styled) conflict('共享样式策略不匹配');
        const current = this.resolve(id,revision);
        if (!isDeepStrictEqual(current.content,payload)) {
          if (revision) conflict('固定版本只读，请先解除关联或恢复跟随');
          if (prior?.instance_id !== id || prior.pinned) conflict('共享实例已更新，请重新选择');
          const base = templateSharedPayload(current.content,styled);
          if (base.data?.typeId !== node.data?.typeId || base.data?.valueType !== node.data?.valueType) {
            conflict('不能直接更改共享实例的类型，请先解除关联');
          }
          writes.set(id,{content:payload,revision:current.revision});
        }
      }
      if (!revision) {
        if (follows.has(id) && !isDeepStrictEqual(follows.get(id),payload)) {
          conflict('同一共享实例在导图中出现不同内容，请核对后重试');
        }
        follows.set(id,payload);
      }
      this.record(resourceId,doc.id,node,link,payload);
    }
    const peers = new Set<string>();
    for (const [id,{content,revision}] of writes) {
      this.graph.compose({pin:{...this.object(id),revision:randomUUID()},expectedHead:revision,content});
      for (const row of this.db.sqlQuery<{rel_path:string}>(`SELECT DISTINCT r.rel_path
        FROM unimap_shared_uses u JOIN storage_vfs_resources r ON u.resource_id=r.resource_id
        WHERE u.workspace=? AND u.instance_id=? AND u.pinned IS NULL AND u.resource_id<>?`,
        [this.workspace,id,resourceId])) peers.add(row.rel_path);
    }
    return [...peers];
  }

  private scan() {
    const {vault,db} = this.kernels;
    const sources = db.sqlQuery<Resource>(
      'SELECT resource_id,rel_path,identity FROM storage_vfs_resources ORDER BY resource_id');
    const policies = this.exists('unidit_bindings') ? db.sqlQuery<{id:string;policy:string;status:string}>(
      "SELECT id,policy,status FROM unidit_bindings WHERE id LIKE 'umref:%' ORDER BY id") : [];
    const inputs: Array<{resourceId:string;document:MindMapDocument}> = [];
    const stamps: string[][] = [];
    let retired = 0;
    for (const {resource_id:resourceId,rel_path:file,identity} of sources) {
      if (!mapFile.test(file)) continue;
      const managed = vault.mapObjects.idFor(file);
      if (vault.projectionIdentity(file) !== identity) {
        // VFS retains old identities after a replacement. Never adopt an unverified file.
        if (!managed && !this.uses(resourceId).length && this.exists('storage_vfs_entries') &&
            !db.sqlQuery('SELECT 1 FROM storage_vfs_entries WHERE resourceId=?',[resourceId]).length) {
          retired++;
          continue;
        }
        conflict('VFS 导图清单与原件不一致，请先核对');
      }
      const data = vault.readProjectionText(file);
      if (data === null || (managed && managed !== resourceId)) {
        conflict('VFS 导图清单与原件不一致，请先核对');
      }
      const view = this.project({file,resourceId,text:data});
      const {document} = parseUmFile(view.text,file);
      if (isMindMapDocument(document)) inputs.push({resourceId,document});
      stamps.push([resourceId,file,identity,view.hash]);
    }
    const groups = planClusterMigration(inputs,policies);
    const digest = computeSha256(JSON.stringify([this.workspace,stamps,policies,groups]));
    const active = new Set([...groups.ready,...groups.review].flatMap(group => group.bindingIds));
    const inactivePolicies = policies.filter(row => !active.has(row.id)).length;
    return { plan:{...groups,digest,documents:inputs.length,policies:policies.length,inactivePolicies,retired}, inputs };
  }

  plan() { return this.scan().plan; }

  /** Local maintenance only. Never re-index refs here: doing so would invent default write policies. */
  migrate(expectedDigest: string) {
    return this.db.transaction(() => {
      const {plan,inputs} = this.scan();
      if (plan.digest !== expectedDigest) conflict('预检后资料库已改变，请重新生成迁移计划');
      if (!plan.ready.length) return {migrated:0,uses:0};
      this.ensure();
      const docs = new Map(inputs.map(d => [d.resourceId,d.document]));
      let uses = 0;
      for (const group of plan.ready) {
        const id = randomUUID();
        let first: Medium | undefined;
        for (const {resourceId,docId,nodeId} of group.members) {
          const node = nodes(docs.get(resourceId)!).get(nodeId)!;
          const content = sharedPayload(node,this.workspace,true);
          if (!first) {
            this.create(id,true,content);
            first = content;
          } else if (!isDeepStrictEqual(first,content)) conflict('组内存在不同的逻辑值');
          this.record(resourceId,docId,node,{id,mode:'follow',shareStyle:true},content);
          uses++;
        }
      }
      // Validate the projection through the real decoder before committing the sidecar.
      const check = new Map(this.scan().inputs.map(d=>[d.resourceId,d.document]));
      for (const group of plan.ready) {
        const ids = new Set<string>();
        for (const {resourceId,nodeId} of group.members) {
          const node = nodes(check.get(resourceId)!).get(nodeId);
          const original = nodes(docs.get(resourceId)!).get(nodeId)!;
          if (!node || node.data?.shared?.mode !== 'follow' || node.data.ref ||
              !isDeepStrictEqual(sharedPayload(node,this.workspace,true),sharedPayload(original,this.workspace,true))) {
            conflict('导图无法无损显示迁移结果，已取消本次迁移');
          }
          ids.add(node.data.shared.id);
        }
        if (ids.size !== 1) conflict('共享节点未绑定到同一实例');
      }
      return {migrated:plan.ready.length,uses};
    });
  }
}
