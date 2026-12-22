// VS Code 1.85 hosts extensions in Node 18. Bind Cordis' deferred promises
// inside this bundle only. Never modify Promise in the shared extension host.
function deferred() {
  let resolve, reject
  const promise = new Promise((accept, fail) => {
    resolve = accept
    reject = fail
  })
  return { promise, resolve, reject }
}

export { deferred as 'Promise.withResolvers' }

// Older Extension Hosts omit the Web Crypto globals even when Node provides them.
import { webcrypto } from 'node:crypto'
const { CryptoKey } = webcrypto
export { webcrypto as crypto, CryptoKey }
