import { closeSync, constants, fstatSync, lstatSync, openSync, readFileSync } from 'node:fs'
import { dirname, isAbsolute, join, normalize } from 'node:path'

function check(ok: unknown): asserts ok {
  if (!ok) throw new Error('受管实例配置或权限无效，拒绝匿名启动')
}

function privateDir(path:string, optional=false) {
  const st=lstatSync(path,{throwIfNoEntry:false})
  if (!st && optional) return false
  check(st?.isDirectory() && (process.platform==='win32' ||
    (st.uid===process.getuid?.() && !(st.mode & 0o077))))
  return true
}

function read(path:string,max:number) {
  const st=lstatSync(path)
  check(st.isFile())
  const fd=openSync(path,constants.O_RDONLY|(constants.O_NOFOLLOW??0)|(constants.O_NONBLOCK??0))
  try {
    const f=fstatSync(fd)
    check(f.isFile() && f.nlink===1 && st.dev===f.dev && st.ino===f.ino && f.size<=max &&
      (process.platform==='win32'||(f.uid===process.getuid?.() && !(f.mode&0o077))))
    return readFileSync(fd,'utf8')
  } finally { closeSync(fd) }
}

/** The port directory itself opts in. Missing or damaged files must not disable protection. */
export function managedProfile(stateDir:string,host:string,port:number) {
  try {
    const base=join(stateDir,'managed'), dir=join(base,String(port))
    if (!privateDir(base,true) || !privateDir(dir,true)) return
    privateDir(stateDir)
    const profile=JSON.parse(read(join(dir,'profile.json'),65536))
    check(Object.keys(profile).sort().join(',')==='grantsFile,host,ownerFile,port,version' &&
      profile.version===1 && profile.host===host && host==='127.0.0.1' && profile.port===port &&
      Number.isInteger(port) && port>0 && port<=65535)
    const {ownerFile,grantsFile}=profile
    for (const file of [ownerFile,grantsFile]) {
      check(isAbsolute(file) && normalize(file)===file)
      privateDir(dirname(file))
    }
    check(dirname(ownerFile)===dir && ownerFile!==grantsFile)
    const token=read(ownerFile,258).replace(/\r?\n$/,'')
    check(/^[A-Za-z0-9_-]{32,256}$/.test(token))
    const grants=JSON.parse(read(grantsFile,1024*1024))
    check(grants.version===1 && isAbsolute(grants.vaultRoot) && Array.isArray(grants.agents))
    return {token,grantsFile:grantsFile as string}
  } catch { throw new Error('受管实例配置或权限无效，拒绝匿名启动') }
}
