export {
  assertMacosUserPathAndPermissions,
  extractThinMachOSlice,
  inspectMachOBinary,
  inspectMacosSigningAndGatekeeper,
  probeMacosHost,
  probeMacosRuntimeArch,
  sha256File,
  verifyMacosBinaryProvenance,
} from './runtime-probe.mjs'

export {
  createIsolatedMacosInstall,
  rehearseArchMatrixAndRosetta,
  rehearseDualInstanceAndCrashRecovery,
  rehearseInterruptedUpgradeAndRollback,
  rehearseNoLeanDegradation,
  rehearseSleepWakeReconnect,
  rehearseUserInstallAndNoTerminalReopen,
  runMacosFullRehearsal,
} from './rehearsal.mjs'
