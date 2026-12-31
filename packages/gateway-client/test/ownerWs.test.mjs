import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { once } from 'node:events'
import { createServer } from 'node:http'
import test from 'node:test'
import { GatewayRemoteClient, defaultWsFactory } from '../dist/index.js'

const owner = 'local-fixture-only'
async function server(t, hostname, upgrade) {
  const http = createServer()
  const sockets = new Set()
  http.on('upgrade',(request,socket) => {
    sockets.add(socket)
    socket.on('error',() => {})
    socket.on('close',() => sockets.delete(socket))
    upgrade(request,socket)
  })
  http.listen(0,hostname)
  try {
    await once(http,'listening')
  } catch (e) {
    if (hostname === '::1' && ['EADDRNOTAVAIL','EAFNOSUPPORT'].includes(e.code)) {
      t.skip('IPv6 loopback unavailable')
      return
    }
    throw e
  }
  t.after(() => {
    for (const socket of sockets) socket.destroy()
    http.close()
  })
  return http.address().port
}

function hello(req,socket) {
  const accept = createHash('sha1').update(req.headers['sec-websocket-key'] +
    '258EAFA5-E914-47DA-95CA-C5AB0DC85B11').digest('base64')
  const header = 'HTTP/1.1 101 Switching Protocols\r\n' +
    'Upgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Accept: ' + accept + '\r\n\r\n'
  // UniEngine can send the greeting in the same packet as the HTTP upgrade.
  const frame = Buffer.from('{"type":"hello"}')
  socket.write(Buffer.concat([Buffer.from(header),Buffer.from([0x81,frame.length]),frame]))
}

for (const host of ['127.0.0.1','localhost','[::1]']) {
  test('owner uses only the loopback handshake header and sees the first event: '+host, {timeout:3000},async t=>{
    const observed = Promise.withResolvers()
    const port = await server(t,host==='[::1]'?'::1':'127.0.0.1',(req,socket)=>{
      observed.resolve({url:req.url,auth:req.headers.authorization})
      hello(req,socket)
    })
    if (!port) return
    const client = new GatewayRemoteClient({serverUrl:'http://'+host+':'+port,token:owner})
    t.after(()=>client.dispose())
    const first = Promise.withResolvers()
    client.onEvent(first.resolve)
    assert.deepEqual(await observed.promise,{url:'/ws',auth:'Bearer '+owner})
    assert.deepEqual(await first.promise,{type:'hello'})
  })
}

test('a refused upgrade closes promptly without following a redirect', {timeout:3000},async t=>{
  let hits=0
  const port = await server(t,'127.0.0.1',(req,socket)=>{
    hits++
    if (req.url!=='/ws') return socket.destroy()
    socket.end('HTTP/1.1 307 Temporary Redirect\r\nLocation: /other\r\nConnection: close\r\n\r\n')
  })
  const closed=Promise.withResolvers()
  const channel=defaultWsFactory(owner)('ws://127.0.0.1:'+port+'/ws',{
    onClose: code=>closed.resolve(code),
  })
  t.after(()=>channel.close())
  assert.equal(await closed.promise,1008)
  assert.equal(hits,1)
})

test('remote, anonymous and scoped operation channels retain their existing WebSocket transport',t=>{
  const captured=[]
  const original=globalThis.WebSocket
  globalThis.WebSocket=class {
    constructor(...args){ captured.push(args) }
    addEventListener(){}
    close(){}
  }
  t.after(()=>{globalThis.WebSocket=original})
  for(const [url,config] of [
    ['http://127.0.0.1:12345',{}],
    ['http://127.0.0.1:12345',{token:'session',eventOperationId:'op'}],
    ['https://example.invalid',{token:owner}],
    ['http://127.0.0.1.example.invalid',{token:owner}],
    ['http://localhost.example.invalid',{token:owner}],
    ['http://127.0.0.1:12345/other',{token:owner}],
  ]){
    const client=new GatewayRemoteClient({serverUrl:url,...config})
    client.onEvent(()=>{})
    client.dispose()
    assert.deepEqual(captured.pop(),[url.replace(/^http/,'ws')+'/ws'])
  }
})
