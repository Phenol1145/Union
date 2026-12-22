import { ContractError } from '@uni/platform-contracts'
import { isAbsolute } from 'node:path'

function invalid(field) {
  throw new ContractError('INVALID_PARAMS', field, '会话配置无效')
}
function name(value, field) {
  if (typeof value !== 'string' || !value || value.trim() !== value ||
    /[\\/\0]/.test(value) || ['.', '..'].includes(value)) invalid(field)
  return value
}

function normalize(spec) {
  const { model, env, systemPrompt = '' } = spec ?? {}
  if (!env || !Array.isArray(env.skills) || typeof systemPrompt !== 'string') invalid('env')
  const identityId = env.identityId == null || env.identityId === '' ? '' : name(env.identityId,'identityId')
  const skills = [...new Set(env.skills.map(id => name(id,'skills')))]
  if (typeof model?.modelId !== 'string' || !model.modelId.trim() || model.modelId.includes('\0')) invalid('modelId')
  const selected = { provider:name(model.provider,'provider'), modelId:model.modelId }
  if (model.thinking !== undefined) {
    if (!['off','low','medium','high'].includes(model.thinking)) invalid('thinking')
    selected.thinking = model.thinking
  }
  return { model:selected, identityId, skills, systemPrompt }
}

// Only the data host receives the trusted roots and the existing UniDataEngine composer.
// Prompt fragments are stored once and referenced by immutable profile revisions.
export function createCatalog({ db, workspaceId, composeSessionSystemPrompt, roots }) {
  if (!workspaceId || ![roots.materialsRoot, roots.workspaceRoot, roots.homeDir].every(p => p && isAbsolute(p))) {
    invalid('workspace')
  }
  const { materialsRoot, workspaceRoot, homeDir } = roots
  db.sqlExec(`CREATE TABLE IF NOT EXISTS agent_fragments (
    id INTEGER PRIMARY KEY, workspace TEXT NOT NULL, kind TEXT NOT NULL, name TEXT NOT NULL, body TEXT NOT NULL,
    UNIQUE(workspace,kind,name,body))`)
  db.sqlExec(`CREATE TABLE IF NOT EXISTS agent_profiles (
    workspace TEXT NOT NULL, profile TEXT NOT NULL, revision INTEGER NOT NULL, config TEXT NOT NULL, fragments TEXT NOT NULL,
    PRIMARY KEY(workspace,profile,revision))`)

  function importSession(profileId,spec) {
    name(profileId,'profileId')
    const normalized = normalize(spec)
    const config = JSON.stringify(normalized)
    const { systemPrompt, sources } = composeSessionSystemPrompt({
      materialsRoot, workspaceRoot, homeDir, identityId:normalized.identityId, skills:normalized.skills,
      baseSystemPrompt:normalized.systemPrompt,
    })
    return db.transaction(() => {
      let offset = 0
      const fragments = JSON.stringify(sources.map(({kind,id,chars}) => {
        const body = systemPrompt.slice(offset, offset + chars)
        offset += chars + 2 // promptComposer separates sections with two newlines.
        const values = [workspaceId,kind,id,body]
        db.sqlExec('INSERT OR IGNORE INTO agent_fragments(workspace,kind,name,body) VALUES (?,?,?,?)', values)
        return db.sqlQuery('SELECT id FROM agent_fragments WHERE workspace=? AND kind=? AND name=? AND body=?', values)[0].id
      }))
      if (sources.length && offset !== systemPrompt.length + 2) invalid('composer')
      const last = db.sqlQuery(`SELECT revision,config,fragments FROM agent_profiles
        WHERE workspace=? AND profile=? ORDER BY revision DESC LIMIT 1`, [workspaceId,profileId])[0]
      if (last?.config === config && last.fragments === fragments) return { profileId, revision:last.revision }
      const revision = (last?.revision ?? 0) + 1
      db.sqlExec('INSERT INTO agent_profiles(workspace,profile,revision,config,fragments) VALUES (?,?,?,?,?)',
        [workspaceId,profileId,revision,config,fragments])
      return { profileId, revision }
    })
  }

  function read({profileId,revision}) {
    name(profileId,'profileId')
    if (!Number.isSafeInteger(revision) || revision < 1) invalid('revision')
    const row = db.sqlQuery('SELECT config,fragments FROM agent_profiles WHERE workspace=? AND profile=? AND revision=?',
      [workspaceId,profileId,revision])[0]
    if (!row) throw new ContractError('NOT_FOUND','revision','未找到该版本')
    return row
  }
  function describe({profileId,revision}) {
    return { profileId, revision, ...JSON.parse(read({profileId,revision}).config) }
  }
  function resolve(ref) {
    const row = read(ref)
    const { model } = JSON.parse(row.config)
    const sections = JSON.parse(row.fragments).map(id =>
      db.sqlQuery('SELECT body FROM agent_fragments WHERE workspace=? AND id=?',[workspaceId,id])[0].body)
    return Object.freeze({ model:Object.freeze(model), sections:Object.freeze(sections) })
  }
  return Object.freeze({ workspaceId, importSession, describe, resolve })
}
