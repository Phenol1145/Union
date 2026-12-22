import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync,rmSync,chmodSync,statSync,symlinkSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createPublisher,readPublisher } from './release-key.mjs'

test('only an explicit new file can establish the offline publisher and later builds retain that identity', t=>{
  const dir=mkdtempSync(join(tmpdir(),'union-publisher-'))
  t.after(()=>rmSync(dir,{recursive:true,force:true}))
  const path=join(dir,'publisher.pem')
  assert.throws(()=>readPublisher(path))
  const key=createPublisher(path)
  assert.equal(statSync(path).mode & 0o077,0)
  assert.throws(()=>createPublisher(path),{code:'EEXIST'})
  assert.equal(key.asymmetricKeyType,'ed25519')
  assert(key.equals(readPublisher(path).publicKey))
  symlinkSync(path,join(dir,'link'))
  assert.throws(()=>readPublisher(join(dir,'link')))
  chmodSync(path,0o644)
  assert.throws(()=>readPublisher(path))
})
