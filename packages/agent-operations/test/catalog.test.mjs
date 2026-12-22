import test from 'node:test'
import assert from 'node:assert/strict'
import * as agents from '@uni/agent-operations'
import { materials, spec } from './support.mjs'

test('legacy identity, skill and base prompt match the composer, retaining reusable pinned revisions', t => {
  const { options, write } = materials(t)
  const catalog = agents.createCatalog(options)
  const original = structuredClone(spec)
  const first = catalog.importSession('reviewer',spec)
  assert.deepEqual(first, { profileId:'reviewer', revision:1 })
  assert.deepEqual(catalog.importSession('reviewer',spec),first)
  const before = options.composeSessionSystemPrompt({
    ...options.roots, identityId:'editor', skills:['check'], baseSystemPrompt:spec.systemPrompt,
  })
  assert.equal(catalog.resolve(first).sections.join('\n\n'),before.systemPrompt)
  assert.deepEqual(catalog.describe(first), {
    ...first, model:spec.model, identityId:'editor', skills:['check'], systemPrompt:spec.systemPrompt,
  })
  write('Skills/check/SKILL.md','new skill')
  const next = catalog.importSession('reviewer', spec)
  assert.equal(next.revision,2)
  const reopened = agents.createCatalog(options)
  assert.equal(reopened.resolve(first).sections.join('\n\n'),before.systemPrompt)
  assert.match(reopened.resolve(next).sections[1],/new skill/)
  assert.doesNotMatch(JSON.stringify(reopened.resolve(first)),/union-persona|hidden identity|unknown|exec|network/)
  assert.deepEqual(spec,original)
  assert.throws(() => reopened.resolve({...first,revision:999}), {code:'NOT_FOUND'})
  const other = agents.createCatalog({...options,workspaceId:'other'})
  assert.throws(() => other.resolve(first), {code:'NOT_FOUND'})
})

test('versioning accepts only literal profile names, valid model specs and immutable prompt data', t => {
  const { options } = materials(t)
  const catalog = agents.createCatalog(options)
  for (const invalid of [{}, {...spec,model:{}}, {...spec,env:{skills:['../x']}}, {...spec,env:{identityId:1}}]) {
    assert.throws(() => catalog.importSession('reviewer', invalid), { code:'INVALID_PARAMS' })
  }
  assert.throws(() => catalog.importSession('../path',spec), { code:'INVALID_PARAMS' })
  const ref = catalog.importSession('reader',spec)
  const value = catalog.resolve(ref)
  assert.throws(() => { value.sections[0]='tampered' },TypeError)
  assert.equal(catalog.resolve(ref).sections[0], 'editor instructions')
})

test('provider-qualified model IDs and an empty legacy identity remain valid', t => {
  const { options } = materials(t)
  const catalog = agents.createCatalog(options)
  const model = { provider:'local', modelId:'local/reviewer' }
  const ref = catalog.importSession('reader',{ model,env:{identityId:'',skills:[]} })
  assert.deepEqual(catalog.resolve(ref),{model,sections:[]})
})
