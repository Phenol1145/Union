export { LinuxTargetError, checkLinux, failLinux } from './errors.mjs'
export {
  assertLinuxPrivateFile,
  assertNonRootUserPath,
  assertSafeUserDirPath,
  ensureLinuxPrivateDir,
  resolveLinuxUserDirs,
  verifyLinuxUserDirReuse,
} from './xdg.mjs'
export {
  detectLinuxDisplayEnvironment,
  findExecutableInPath,
  inspectExecutableFile,
  normalizeLinuxKernelVersion,
  parseExecutableBinaryHeader,
  parseGlibcVersion,
  parseOsRelease,
  probeLinuxRuntime,
} from './runtime.mjs'
export {
  buildDesktopEntryContent,
  installDesktopEntry,
  openDesktopUrl,
  parseDesktopEntryContent,
  parseDesktopExecLine,
  quoteDesktopExecArg,
  rollbackDesktopInstall,
  validateDesktopEntry,
} from './desktop.mjs'
export {
  createSyntheticSignedBundle,
  launchOrReuseDaemon,
  verifyLinuxTarget,
} from './lifecycle.mjs'
