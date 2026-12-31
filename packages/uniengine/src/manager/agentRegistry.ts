import { createHash } from 'node:crypto'
import type { ManagerStore } from './store.js'
import { GatewayError, type UniGateway } from '../gateway/index.js'

const typeKind='manager.agent_type'
const instanceKind='manager.agent_instance'
const instanceAlias=(id:string)=>'agent://instance/'+id
const typeAlias=(id:string)=>'agent://type/'+id
const roles=['implementer','maintainer','reviewer','coordinator','observer']
const states=['active','paused','retired']
type Params=Record<string,unknown>
type Assignment={issueId:string;role:string}

function text(value:unknown) {
  if (typeof value!=='string' || !value.trim() || value.trim()!==value || value.length>160 || /[\x00-\x1f]/.test(value))
    throw GatewayError.invalidParams('身份字段无效')
  return value
}
function agentId(value:unknown) {
  const id=text(value)
  if (!/^[a-zA-Z0-9_-]{1,64}$/.test(id) || id==='local') throw GatewayError.invalidParams('无效的实例 ID')
  return id
}
function missing():never { throw GatewayError.notFound('未登记的类型、实例或任务') }

/** Owner-managed registry. Type/instance/assignment are graph facts, never credentials. */
export class AgentRegistry {
  constructor(private readonly store:ManagerStore) {}
  private get graph() { return this.store.kernels.pointer }
  private get db() { return this.store.kernels.db }

  registerType(p:Params) {
    const type={model:text(p.model),hardwareOwner:text(p.hardwareOwner),softwareOwner:text(p.softwareOwner)}
    const typeId='type_'+createHash('sha256').update(JSON.stringify(type)).digest('hex')
    const alias=typeAlias(typeId)
    const node=this.graph.resolve(alias) ?? this.graph.createAtom({kind:typeKind,label:type.model,props:type,alias})
    if (node.kind!==typeKind) throw GatewayError.conflict('类型标识已占用')
    return {typeId,type,pointerId:node.id}
  }

  registerInstance(p:Params) {
    const id=agentId(p.id)
    const typeId=text(p.typeId)
    const type=this.graph.resolve(typeAlias(typeId))
    if (type?.kind!==typeKind) missing()
    const alias=instanceAlias(id)
    if (this.graph.resolve(alias)) throw GatewayError.conflict('实例 ID 已登记，不可复用')
    const node=this.graph.createAtom({kind:instanceKind,label:id,alias,props:{id,typeId,status:'active'}})
    this.graph.link(node.id,type.id,'INSTANCE_OF')
    return this.get(id)
  }

  get(name:unknown) {
    const id=agentId(name)
    const node=this.graph.resolve(instanceAlias(id))
    if (!node || node.kind!==instanceKind || node.props.id!==id) missing()
    const typeId=text(node.props.typeId)
    const type=this.graph.resolve(typeAlias(typeId))
    if (!type || type.kind!==typeKind) missing()
    const assignments=this.db.sqlQuery<Assignment>(`SELECT i.id AS issueId, json_extract(e.props_json,'$.role') AS role
      FROM edges e JOIN manager_issues i ON i.pointer_id=e.src_id
      WHERE e.rel_type='ASSIGNED_TO' AND e.dst_id=? ORDER BY i.id`,[node.id])
    const {model,hardwareOwner,softwareOwner}=type.props
    return {id,pointerId:node.id,typeId,type:{model,hardwareOwner,softwareOwner},createdAt:node.createdAt,
      status:text(node.props.status),assignments}
  }

  list() {
    const types=this.db.sqlQuery(`SELECT n.id AS pointerId,n.label AS model,substr(a.alias_uri,14) AS typeId,
      json_extract(n.props_json,'$.hardwareOwner') AS hardwareOwner,
      json_extract(n.props_json,'$.softwareOwner') AS softwareOwner
      FROM nodes n JOIN pointer_aliases a ON a.pointer_id=n.id
      WHERE n.kind=? AND a.alias_uri LIKE 'agent://type/%' ORDER BY n.created_at,n.id`,[typeKind])
    const instances=this.db.sqlQuery<{id:string}>(
      "SELECT json_extract(props_json,'$.id') AS id FROM nodes WHERE kind=? ORDER BY created_at,id",[instanceKind])
      .map(row=>this.get(row.id))
    return {types,instances}
  }

  setStatus(p:Params) {
    const entry=this.get(p.id)
    const status=text(p.status)
    if (!states.includes(status)) throw GatewayError.invalidParams('无效的实例状态')
    if (entry.status==='retired') throw GatewayError.conflict('已退役的身份不能重新启用')
    this.graph.updateNode(entry.pointerId,{props:{status}})
    return this.get(entry.id)
  }

  assign(p:Params) {
    const agent=this.get(p.id)
    if (agent.status!=='active') throw GatewayError.conflict('实例未启用')
    const issue=this.store.getIssue(text(p.issueId))
    if (!issue) missing()
    const role=text(p.role)
    if (!roles.includes(role)) throw GatewayError.invalidParams('无效的协作角色')
    const existing=agent.assignments.find(item=>item.issueId===issue.id)
    if (existing && existing.role!==role) throw GatewayError.conflict('同一实例在同一议题只能承担一个角色')
    if (!existing) this.graph.link(issue.pointerId,agent.pointerId,'ASSIGNED_TO',{role})
    return this.get(agent.id)
  }

  /** Read-only projection. UniManager's existing CONTAINS edges are the only hierarchy. */
  project(p:Params) {
    const issue=this.store.getIssue(text(p.issueId))
    if (!issue) missing()
    const nodes=this.db.sqlQuery<{id:string;label:string;category:string}>(`WITH RECURSIVE scoped(id) AS (
      SELECT ? UNION SELECT e.dst_id FROM scoped s JOIN edges e ON e.src_id=s.id
      JOIN manager_issues i ON i.pointer_id=e.dst_id WHERE e.rel_type='CONTAINS'
    ), linked(id) AS (
      SELECT id FROM scoped UNION SELECT dst_id FROM edges WHERE src_id IN scoped AND rel_type IN ('ASSIGNED_TO','DERIVED_FROM')
    )
    SELECT id,label,kind AS category FROM nodes WHERE id IN linked OR id IN (
      SELECT dst_id FROM edges WHERE src_id IN linked AND rel_type='INSTANCE_OF'
    ) ORDER BY id`,[issue.pointerId])
    const ids=JSON.stringify(nodes.map(n=>n.id))
    const edges=this.db.sqlQuery(`SELECT id,src_id AS source,dst_id AS target,rel_type AS label,
      json_extract(props_json,'$.role') AS role FROM edges
      WHERE src_id IN (SELECT value FROM json_each(?)) AND dst_id IN (SELECT value FROM json_each(?))
      AND rel_type IN ('CONTAINS','ASSIGNED_TO','INSTANCE_OF','DERIVED_FROM','BLOCKS') ORDER BY id`,[ids,ids])
    return {id:issue.id,name:issue.title,nodes,edges}
  }
}

export function mountAgentRegistry(gateway:UniGateway) {
  const use=(run:(registry:AgentRegistry,p:Params)=>unknown)=>(p:Params)=>{
    const store=gateway.services.manager?.store
    if (!store) missing()
    return store.kernels.db.transaction(()=>run(new AgentRegistry(store),p))
  }
  gateway.registerNamespace('manager.agents',{
    registerType:use((r,p)=>r.registerType(p)),
    registerInstance:use((r,p)=>r.registerInstance(p)),
    get:use((r,p)=>r.get(p.id)),
    list:use(r=>r.list()),
    setStatus:use((r,p)=>r.setStatus(p)),
    assign:use((r,p)=>r.assign(p)),
    graph:use((r,p)=>r.project(p)),
  })
}
