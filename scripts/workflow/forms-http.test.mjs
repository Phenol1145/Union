import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { startPilot } from './forms-http.mjs'

test('the workbench confines requests to the pilot origin and keeps worker callbacks private', async t => {
  const directory = mkdtempSync(join(tmpdir(),'pilot-web-'))
  t.after(() => rmSync(directory,{recursive:true,force:true}))
  writeFileSync(join(directory,'index.html'),'<head></head><body>Workbench</body>')
  writeFileSync(join(directory,'logo.svg'),'<svg/>')
  const app = await startPilot({web:directory})
  t.after(() => app.close())
  const get = path => fetch(app.origin + path)
  const post = (path,body,headers={}) => fetch(app.origin + path,{
    method:'POST',headers:{'Content-Type':'application/json',...headers},body:JSON.stringify(body),
  })
  assert.match(await (await get('/')).text(),/name="union-workflow" content="pilot"/)
  assert.equal((await get('/logo.svg')).status,200)
  assert.equal((await get('/source.sqlite')).status,404)
  assert.equal((await post('/rpc',{})).status,404)
  assert.equal((await post('/v1/forms/produce',{job:'test'})).status,404)
  assert.equal((await post('/workflow/search',{query:''},{Origin:'null'})).status,403)
  assert.equal((await post('/workflow/search',{query:''},{Origin:'https://not-local.test'})).status,403)
  assert.equal((await post('/workflow/search',{query:''},{'Content-Type':'text/plain'})).status,415)
  const search = await post('/workflow/search',{query:'光合'},{Origin:app.origin})
  assert.equal(search.status,200)
  const [{id,version}] = await search.json()
  const result = await post('/workflow/ingest',{id,version})
  assert.equal(result.status,200)
  assert.doesNotMatch(await result.text(),/隐藏备注|细胞呼吸|sqlite/)
  const missing = await post('/workflow/ingest',{id:'missing',version})
  assert.equal(missing.status,404)
  assert.deepEqual(await missing.json(),{error:'NOT_FOUND'})
})

test('each independent Activepieces template routes to exactly one preselected action', async () => {
  const { formsTemplate } = await import('../../deploy/activepieces/flow-api.mjs')
  assert.equal(typeof formsTemplate,'function','No importable forms workflows')
  for (const direction of ['ingest','produce']) {
    const flow = await formsTemplate(direction)
    const action = flow.trigger.nextAction
    assert.equal(action.settings.input.url,'http://adapter:8787/v1/forms/' + direction)
    assert.deepEqual(action.settings.input.body,{data:'{{trigger.body}}'})
    assert.equal(action.settings.input.followRedirects,false)
    assert.equal(action.nextAction.settings.input.fields.body,'{{step_1.body}}')
    assert.equal(action.nextAction.nextAction,undefined)
  }
  await assert.rejects(formsTemplate('../rpc'))
})
