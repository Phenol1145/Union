import { generateKeyPairSync,createPrivateKey,createPublicKey } from 'node:crypto'
import { dirname,join,basename,resolve,sep } from 'node:path'
import { fileURLToPath } from 'node:url'
import { lstatSync,realpathSync,readFileSync,writeFileSync } from 'node:fs'

function external(file) {
  const root=realpathSync(fileURLToPath(new URL('../../',import.meta.url)))
  const path=join(realpathSync(dirname(resolve(file))),basename(file))
  if (path.startsWith(root+sep)) throw Error('Keep the publisher outside the source tree')
  return path
}

export function createPublisher(file) {
  const {privateKey,publicKey}=generateKeyPairSync('ed25519')
  writeFileSync(external(file),privateKey.export({format:'pem',type:'pkcs8'}),{mode:0o600,flag:'wx'})
  return publicKey
}

export function readPublisher(file) {
  const path=external(file)
  const stat=lstatSync(path)
  if (!stat.isFile() || stat.nlink!==1 || (stat.mode & 0o077) || stat.uid!==process.getuid()) {
    throw Error('A private publisher file owned by the current user is required')
  }
  const privateKey=createPrivateKey(readFileSync(path))
  if (privateKey.asymmetricKeyType!=='ed25519') throw Error('Expected an Ed25519 publisher')
  return {privateKey,publicKey:createPublicKey(privateKey)}
}

if (import.meta.main) {
  if (!process.argv[2]) throw Error('New private publisher filepath required')
  createPublisher(process.argv[2])
}
