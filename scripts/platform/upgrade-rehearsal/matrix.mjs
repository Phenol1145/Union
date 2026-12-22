import assert from 'node:assert/strict'

export const BASELINE_TAG = 'v2.0.0'
export const BASELINE_COMMIT = 'eb591d9d827809bdcde2fe52616fee65a1194c87'
export const LEGACY_BASELINE_COMMIT = '6e747ee29338a608371e8521404b27ef6719c003'
export const TARGET_UPGRADE_VERSION = '2.1.0'

export const RESERVED_CLI_SHORTCUTS = Object.freeze([
  'uni',
  'ue',
  'unidataengine',
  'uniengine',
])

export const GATEWAY_ENTRYPOINTS = Object.freeze([
  'unigateway',
  'unigateway-console',
  'UniGateway.command',
])

export const SCENARIO_IDS = Object.freeze([
  'blank-machine',
  'single-engine-data',
  'single-engine-flow',
  'dual-engine',
  'legacy-shortcuts',
  'expired-temp-grants',
  'existing-workspace-data',
])

export const DISPOSITION_CATEGORIES = Object.freeze([
  'inherit',
  'confirm-required',
  'non-recoverable',
])

export const SCENARIO_SPECS = Object.freeze({
  'blank-machine': Object.freeze({
    id: 'blank-machine',
    title: '空机环境（无引擎、无快捷入口、无状态目录）',
    engines: Object.freeze([]),
    views: Object.freeze([]),
    hasReleaseDir: false,
    hasShortcuts: false,
    hasExpiredGrants: false,
    hasWorkspaceData: false,
  }),
  'single-engine-data': Object.freeze({
    id: 'single-engine-data',
    title: '单端已安装：仅 UniDataEngine 2.0.0',
    engines: Object.freeze(['unidataengine']),
    views: Object.freeze(['unistorage.cell-picker']),
    hasReleaseDir: true,
    hasShortcuts: false,
    hasExpiredGrants: false,
    hasWorkspaceData: false,
  }),
  'single-engine-flow': Object.freeze({
    id: 'single-engine-flow',
    title: '单端已安装：仅 UniFlowEngine 2.0.0',
    engines: Object.freeze(['uniflowengine']),
    views: Object.freeze([]),
    hasReleaseDir: true,
    hasShortcuts: false,
    hasExpiredGrants: false,
    hasWorkspaceData: false,
  }),
  'dual-engine': Object.freeze({
    id: 'dual-engine',
    title: '双端已安装：UniDataEngine + UniFlowEngine + 两项 2.0.0 业务视图',
    engines: Object.freeze(['unidataengine', 'uniflowengine']),
    views: Object.freeze(['unistorage.cell-picker', 'unimap.node-editor']),
    hasReleaseDir: true,
    hasShortcuts: false,
    hasExpiredGrants: false,
    hasWorkspaceData: false,
  }),
  'legacy-shortcuts': Object.freeze({
    id: 'legacy-shortcuts',
    title: '旧快捷入口共存：uni / ue / unidataengine / uniengine 与 unigateway-console',
    engines: Object.freeze(['unidataengine', 'uniflowengine']),
    views: Object.freeze([]),
    hasReleaseDir: true,
    hasShortcuts: true,
    hasExpiredGrants: false,
    hasWorkspaceData: false,
  }),
  'expired-temp-grants': Object.freeze({
    id: 'expired-temp-grants',
    title: '临时授权与会话过期：过期 grant / client 会话 / 启动链接 / 死亡 PID',
    engines: Object.freeze(['unidataengine', 'uniflowengine']),
    views: Object.freeze([]),
    hasReleaseDir: true,
    hasShortcuts: false,
    hasExpiredGrants: true,
    hasWorkspaceData: false,
  }),
  'existing-workspace-data': Object.freeze({
    id: 'existing-workspace-data',
    title: '工作区已有数据：文档、图/张量库、草稿、资源与任务回执',
    engines: Object.freeze(['unidataengine', 'uniflowengine']),
    views: Object.freeze(['unistorage.cell-picker', 'unimap.node-editor']),
    hasReleaseDir: true,
    hasShortcuts: true,
    hasExpiredGrants: true,
    hasWorkspaceData: true,
  }),
})

export const MIGRATION_MATRIX = Object.freeze([
  // 1. INHERIT
  Object.freeze({
    ruleId: 'INHERIT_PACKAGE_REGISTRY',
    disposition: 'inherit',
    artifactClass: 'installed-registry-and-slots',
    paths: Object.freeze([
      'state/packages/installed.sqlite',
      'state/packages/objects/<slot>/',
    ]),
    reversible: true,
    requiresBackup: true,
    description: '已验证的 v2.0.0 引擎与前端槽位清单（含 previous 回退槽与 pinned 标记）可作为升级基线继承',
  }),
  Object.freeze({
    ruleId: 'INHERIT_ENGINE_DATA_ROOTS',
    disposition: 'inherit',
    artifactClass: 'engine-sqlite-and-receipts',
    paths: Object.freeze([
      'state/data/unidataengine/data.sqlite',
      'state/data/unidataengine/resources/',
      'state/data/uniflowengine/jobs.sqlite',
    ]),
    reversible: true,
    requiresBackup: true,
    description: '数据端资源快照/索引/收据（storage_resource_receipts）与执行端任务历史/回执（flow_jobs, flow_audit）完整继承，升级期间禁止覆盖',
  }),
  Object.freeze({
    ruleId: 'INHERIT_WORKSPACE_DOCS_AND_KERNELS',
    disposition: 'inherit',
    artifactClass: 'workspace-documents-and-drafts',
    paths: Object.freeze([
      'workspace/.unimap/kernels.db',
      'workspace/*.um',
      'workspace/*.md',
      'workspace/products/*.um',
      'workspace/profile/local-draft.json',
      'config-home/unimap/vaults.json',
    ]),
    reversible: true,
    requiresBackup: true,
    description: '工作区文档、图/张量版本、局部草稿、Vault 注册表与交付制品原字节继承，不修改原文件格式与行尾',
  }),
  Object.freeze({
    ruleId: 'INHERIT_TRUST_AND_ENGINE_CONFIG',
    disposition: 'inherit',
    artifactClass: 'gateway-config-keys-and-profiles',
    paths: Object.freeze([
      'release/config.json#keys',
      'release/config.json#engines',
      'release/config.json#profiles',
      'release/config.json#delegations',
    ]),
    reversible: true,
    requiresBackup: true,
    description: '受信任发布者 Ed25519 公钥、引擎白名单配置、Profile 与委托白名单在校验后继承',
  }),
  Object.freeze({
    ruleId: 'INHERIT_LEGACY_CLI_SHORTCUTS',
    disposition: 'inherit',
    artifactClass: 'reserved-cli-shortcuts-and-discovery',
    paths: Object.freeze([
      'shortcuts/bin/uni',
      'shortcuts/bin/ue',
      'shortcuts/bin/unidataengine',
      'shortcuts/bin/uniengine',
      'shortcuts/bin/unigateway-console',
      'uni-state/active-server.json',
      'uni-state/instances/<live-pid>.json',
    ]),
    reversible: true,
    requiresBackup: false,
    description: 'UniDataEngine 独占快捷命令（uni/ue/unidataengine/uniengine）、~/.union 发现文件与 unigateway-console 兼容别名按归属原样继承，严禁冲突抢占',
  }),
  Object.freeze({
    ruleId: 'INHERIT_TRACE_AUDIT_RING',
    disposition: 'inherit',
    artifactClass: 'diagnostic-trace-ring',
    paths: Object.freeze(['state/trace/recent.json']),
    reversible: true,
    requiresBackup: false,
    description: '加盐脱敏近期调用链诊断记录（最多 256 条）保留原有 0700/0600 权限继承',
  }),

  // 2. CONFIRM-REQUIRED
  Object.freeze({
    ruleId: 'CONFIRM_RUNTIME_OR_SPLIT_UPGRADE',
    disposition: 'confirm-required',
    artifactClass: 'runtime-version-and-split-ui-install',
    paths: Object.freeze([
      'state/packages/installed.sqlite',
      'release/offline.json',
    ]),
    reversible: true,
    requiresBackup: true,
    description: '将 2.0.0 一体包或引擎升至 2.1.0、或安装可选管理 UI / Union 独立工作台分包，必须预览变更计划、核对 SHA-256 摘要与签名并显式确认',
  }),
  Object.freeze({
    ruleId: 'CONFIRM_V2_BUSINESS_VIEWS_REPLACEMENT',
    disposition: 'confirm-required',
    artifactClass: 'v2-optional-business-views',
    paths: Object.freeze([
      'state/packages/objects/<slot>/view.js',
      'state/packages/objects/<slot>/manifest.json',
    ]),
    reversible: true,
    requiresBackup: true,
    description: 'v2.0.0 的 unistorage.cell-picker 与 unimap.node-editor 仅是受限业务视图（不代表完整管理 UI 或独立工作台）；替换、停用或迁移须用户确认',
  }),
  Object.freeze({
    ruleId: 'CONFIRM_REMOTE_AND_NEW_GRANTS',
    disposition: 'confirm-required',
    artifactClass: 'remote-endpoints-and-new-permissions',
    paths: Object.freeze([
      'release/config.json#remote',
      'state/grants',
    ]),
    reversible: true,
    requiresBackup: true,
    description: '远端实例连接与 2.1 新增管理 UI / 工作台业务权限须用户逐项确认授权，升级过程不得自动扩大权限',
  }),
  Object.freeze({
    ruleId: 'CONFIRM_SQLITE_SCHEMA_MIGRATION',
    disposition: 'confirm-required',
    artifactClass: 'workspace-sqlite-user-version',
    paths: Object.freeze([
      'workspace/.unimap/kernels.db',
      'state/data/unidataengine/data.sqlite',
    ]),
    reversible: true,
    requiresBackup: true,
    description: '涉及 SQLite PRAGMA user_version 升级的迁移必须先停写并备份 before.sqlite，且须传入独立确认标识（confirmMigration）',
  }),
  Object.freeze({
    ruleId: 'CONFIRM_ROLLBACK_TO_V2_BASELINE',
    disposition: 'confirm-required',
    artifactClass: 'baseline-rollback-with-retention',
    paths: Object.freeze([
      'baseline/',
      'retained/',
      'restored/',
    ]),
    reversible: true,
    requiresBackup: true,
    description: '回退至 v2.0.0 基线前必须先停止写入、将升级后新增数据独立归档到 retained/，并在全新目标目录执行核验还原，禁止直接覆盖现网数据目录',
  }),

  // 3. NON-RECOVERABLE
  Object.freeze({
    ruleId: 'NON_RECOVERABLE_EXPIRED_TEMP_GRANTS',
    disposition: 'non-recoverable',
    artifactClass: 'expired-or-ephemeral-grants',
    paths: Object.freeze([
      'state/sessions/temp-grants.json',
    ]),
    reversible: false,
    requiresBackup: false,
    description: 'v2.0.0 进程内临时授权（重启不保留）及已过期的临时授权记录不可恢复、禁止迁移继承，升级后必须按需重新签发',
  }),
  Object.freeze({
    ruleId: 'NON_RECOVERABLE_EXPIRED_SESSIONS_AND_LINKS',
    disposition: 'non-recoverable',
    artifactClass: 'expired-bearer-sessions-and-nonces',
    paths: Object.freeze([
      'state/sessions/*.json',
      'state/sessions/launch-links.json',
      'state/console.json',
    ]),
    reversible: false,
    requiresBackup: false,
    description: '已过期的客户端会话令牌、120s 一次性 UI 启动链接（/#nonce）及旧守护进程密钥不可恢复，升级或重启后自动失效',
  }),
  Object.freeze({
    ruleId: 'NON_RECOVERABLE_STALE_PIDS_AND_SOCKETS',
    disposition: 'non-recoverable',
    artifactClass: 'dead-pid-discovery-records',
    paths: Object.freeze([
      'uni-state/instances/<dead-pid>.json',
      'state/console.json#stale',
    ]),
    reversible: false,
    requiresBackup: false,
    description: '已退出进程的 PID 注册文件与陈旧回环端口指针不可恢复，发现与健康检查时必须清理而非重连',
  }),
  Object.freeze({
    ruleId: 'NON_RECOVERABLE_SIDECARS_OR_CORRUPT_SLOTS',
    disposition: 'non-recoverable',
    artifactClass: 'uncommitted-wal-or-tampered-artifacts',
    paths: Object.freeze([
      '**/*.sqlite-wal',
      '**/*.sqlite-shm',
      '**/*.sqlite-journal',
      'state/packages/objects/<tampered-slot>/',
    ]),
    reversible: false,
    requiresBackup: false,
    description: '未收尾 SQLite WAL/SHM/Journal 旁文件及 SHA-256 / Ed25519 校验失败的篡改槽位不可恢复继承，必须拦截切换并要求离线修复',
  }),
])

export function getMatrixByDisposition(disposition) {
  if (!DISPOSITION_CATEGORIES.includes(disposition)) {
    throw Object.assign(new Error(`Unknown disposition: ${disposition}`), { code: 'INVALID_DISPOSITION' })
  }
  return MIGRATION_MATRIX.filter(rule => rule.disposition === disposition)
}

export function classifyRule(ruleId) {
  const rule = MIGRATION_MATRIX.find(entry => entry.ruleId === ruleId)
  if (!rule) {
    throw Object.assign(new Error(`Unknown matrix rule: ${ruleId}`), { code: 'UNKNOWN_RULE' })
  }
  return rule
}

export function validateMatrix() {
  const seen = new Set()
  for (const rule of MIGRATION_MATRIX) {
    assert.ok(typeof rule.ruleId === 'string' && rule.ruleId.length > 0)
    assert.ok(!seen.has(rule.ruleId), `Duplicate ruleId: ${rule.ruleId}`)
    seen.add(rule.ruleId)
    assert.ok(DISPOSITION_CATEGORIES.includes(rule.disposition), `Invalid disposition for ${rule.ruleId}`)
    assert.ok(Array.isArray(rule.paths) && rule.paths.length > 0, `Empty paths for ${rule.ruleId}`)
    assert.equal(typeof rule.reversible, 'boolean')
    assert.equal(typeof rule.requiresBackup, 'boolean')
    assert.ok(typeof rule.description === 'string' && rule.description.length > 0)
  }
  for (const category of DISPOSITION_CATEGORIES) {
    assert.ok(getMatrixByDisposition(category).length > 0, `Missing rules for ${category}`)
  }
  return {
    totalRules: MIGRATION_MATRIX.length,
    inheritCount: getMatrixByDisposition('inherit').length,
    confirmRequiredCount: getMatrixByDisposition('confirm-required').length,
    nonRecoverableCount: getMatrixByDisposition('non-recoverable').length,
  }
}
