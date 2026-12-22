import { after, describe, it } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { createRequire } from 'node:module'
import { fileURLToPath } from 'node:url'
import { build } from 'esbuild'

const projectRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'unimanager-helpers-'))
const require = createRequire(import.meta.url)

await build({
  entryPoints: [path.join(projectRoot, 'src', 'managerHelpers.ts')],
  bundle: true,
  platform: 'node',
  format: 'cjs',
  outfile: path.join(tempDir, 'managerHelpers.js'),
  logLevel: 'silent',
})

const {
  groupIssuesByWorkflowState,
  filterIssues,
  buildBulkUpdatePatch,
  normalizeIssueType,
  sortParentCandidates,
  buildBurndownChartSvg,
  buildRoadmapGanttSvg,
  normalizeWorkspaceFolderRefs,
  buildWorkspaceFolderCandidates,
  formatProfileFileName,
  buildSubfolderLinkPayload,
  isUniStorageInstalled,
  buildFolderMountModeItems,
  resolveUniStorageHostAvailability,
  normalizeProjectClosureSummaries,
  aggregateProjectClosures,
  matchProjectByWorkspaceDir,
} = require(path.join(tempDir, 'managerHelpers.js'))

function makeIssue(overrides = {}) {
  return {
    id: 'iss-1',
    projectId: 'proj-1',
    projectKey: 'UNI',
    sequenceId: 1,
    identifier: 'UNI-1',
    title: 'Sample issue',
    descriptionMd: '',
    stateGroup: 'backlog',
    stateName: 'Backlog',
    priority: 'medium',
    issueType: 'task',
    labels: [],
    assigneeRefs: [],
    estimatePoints: 3,
    startDate: null,
    dueDate: null,
    parentIssueId: null,
    cycleId: null,
    moduleId: null,
    milestoneId: null,
    sortOrder: 0,
    planeIssueId: null,
    pointerId: 'ptr:iss-1',
    canonicalHash: 'hash',
    completedAt: null,
    createdAt: 1,
    updatedAt: 1,
    ...overrides,
  }
}

describe('UniManager helper functions', () => {
  it('groups issues into ordered workflowStates columns with points tally', () => {
    const project = {
      workflowStates: [
        { id: 'done', name: 'Done', group: 'completed', sequence: 4000 },
        { id: 'backlog', name: 'Backlog', group: 'backlog', sequence: 1000 },
        { id: 'prog', name: 'In Progress', group: 'started', sequence: 3000 },
      ],
    }
    const issues = [
      makeIssue({ identifier: 'UNI-2', sequenceId: 2, stateGroup: 'started', stateName: 'In Progress', estimatePoints: 5, sortOrder: 2 }),
      makeIssue({ identifier: 'UNI-1', sequenceId: 1, stateGroup: 'backlog', stateName: 'Backlog', estimatePoints: 2, sortOrder: 1 }),
      makeIssue({ identifier: 'UNI-3', sequenceId: 3, stateGroup: 'started', stateName: 'Custom Started', estimatePoints: 3, sortOrder: 1 }),
    ]
    const cols = groupIssuesByWorkflowState(project, issues)
    assert.equal(cols.length, 3)
    assert.equal(cols[0].state.id, 'backlog')
    assert.equal(cols[0].issues.map((i) => i.identifier).join(','), 'UNI-1')
    assert.equal(cols[1].state.id, 'prog')
    assert.equal(cols[1].issues.map((i) => i.identifier).join(','), 'UNI-3,UNI-2')
    assert.equal(cols[1].totalPoints, 8)
    assert.equal(cols[2].issues.length, 0)
  })

  it('filters issues by stateGroup, priority, assigneeRef, cycleId, moduleId, and search', () => {
    const issues = [
      makeIssue({ identifier: 'UNI-1', title: 'Auth login', stateGroup: 'started', priority: 'urgent', assigneeRefs: ['agent:coder'], cycleId: 'c1', moduleId: 'm1', labels: ['security'] }),
      makeIssue({ identifier: 'UNI-2', title: 'UI polish', stateGroup: 'backlog', priority: 'low', assigneeRefs: [], cycleId: 'c2', moduleId: 'm2', labels: ['ui'] }),
    ]
    assert.equal(filterIssues(issues, { stateGroup: 'started', priority: 'urgent' }).length, 1)
    assert.equal(filterIssues(issues, { assigneeRef: '__unassigned__' }).map((i) => i.identifier).join(','), 'UNI-2')
    assert.equal(filterIssues(issues, { search: 'security' }).map((i) => i.identifier).join(','), 'UNI-1')
    assert.equal(filterIssues(issues, { cycleId: 'c2', moduleId: 'm2' }).length, 1)
  })

  it('normalizes bulk update patches cleanly', () => {
    const patch = buildBulkUpdatePatch({
      stateGroup: 'completed',
      stateName: 'Done',
      priority: 'high',
      cycleId: '__none__',
      moduleId: 'mod-9',
      addLabels: ['release', '  '],
    })
    assert.deepEqual(patch, {
      stateGroup: 'completed',
      stateName: 'Done',
      priority: 'high',
      cycleId: null,
      moduleId: 'mod-9',
      addLabels: ['release'],
    })
  })

  it('renders pure inline SVG burndown chart and roadmap Gantt timeline', () => {
    const burndownSvg = buildBurndownChartSvg({
      cycle: { id: 'c1', name: 'Sprint 1' },
      totalPoints: 10,
      completedPoints: 4,
      remainingPoints: 6,
      totalCount: 4,
      completedCount: 1,
      series: [
        { date: '2026-11-01', idealRemainingPoints: 10, actualRemainingPoints: 10, completedPoints: 0, completedCount: 0 },
        { date: '2026-11-05', idealRemainingPoints: 5, actualRemainingPoints: 6, completedPoints: 4, completedCount: 1 },
      ],
    })
    assert.ok(burndownSvg.startsWith('<svg '))
    assert.ok(burndownSvg.includes('<polyline'))
    assert.ok(burndownSvg.includes('Actual Remaining (6/10 pts)'))

    const ganttSvg = buildRoadmapGanttSvg(
      [{ id: 'm1', name: 'Core Gateway', status: 'in-progress', startDate: '2026-11-01', targetDate: '2026-11-20' }],
      [{ id: 'ms1', name: 'Beta Gate', status: 'planned', targetDate: '2026-11-25' }],
    )
    assert.ok(ganttSvg.startsWith('<svg '))
    assert.ok(ganttSvg.includes('Core Gateway'))
    assert.ok(ganttSvg.includes('<polygon'))
  })

  it('normalizes linked UniStorage Workspace folder references and deduplicates by physicalId', () => {
    const refs = normalizeWorkspaceFolderRefs([
      { physicalId: 'mount:ws-1', label: 'Core Repo', absPath: '/tmp/ws/core', mountId: 'ws-1' },
      { physicalId: 'mount:ws-1', label: 'Duplicate' },
      { physicalId: 'workspace:UniNotes', absPath: '/tmp/ws/UniNotes', relPath: 'UniNotes' },
      { physicalId: '  ', label: 'Invalid' },
      null,
    ])
    assert.equal(refs.length, 2)
    assert.deepEqual(refs[0], {
      physicalId: 'mount:ws-1',
      label: 'Core Repo',
      absPath: '/tmp/ws/core',
      mountId: 'ws-1',
    })
    assert.deepEqual(refs[1], {
      physicalId: 'workspace:UniNotes',
      label: 'UniNotes',
      absPath: '/tmp/ws/UniNotes',
      relPath: 'UniNotes',
    })
  })

  it('builds Workspace folder candidates from UniStorage mounts and zones with linked state', () => {
    const candidates = buildWorkspaceFolderCandidates(
      [
        { id: 'm1', label: 'Research Mount', absPath: '/data/research', role: 'workspace' },
        { mountId: 'm2', physicalId: 'mount:m2', path: '/data/code' },
      ],
      [
        { slug: 'unimanager', name: 'UniManager', label: 'UniManager Zone', relPath: 'UniManager', absPath: '/ws/UniManager' },
        { slug: 'dup', physicalId: 'mount:m2', label: 'Duplicate' },
      ],
      ['mount:m1'],
    )
    assert.equal(candidates.length, 3)
    assert.equal(candidates[0].physicalId, 'mount:m1')
    assert.equal(candidates[0].kind, 'mount')
    assert.equal(candidates[0].alreadyLinked, true)
    assert.equal(candidates[1].label, 'code')
    assert.equal(candidates[1].alreadyLinked, false)
    assert.equal(candidates[2].physicalId, 'workspace:UniManager')
    assert.equal(candidates[2].kind, 'zone')
  })

  it('formats .umpp profile display names and builds subfolder link payloads', () => {
    assert.equal(formatProfileFileName('/ws/UniManager/UNI.umpp', 'UNI'), 'UNI.umpp')
    assert.equal(formatProfileFileName(null, 'ALPHA'), 'ALPHA.umpp')
    assert.equal(formatProfileFileName('', ''), '.umpp 档案')

    const sub = buildSubfolderLinkPayload(
      { physicalId: 'mount:m1', absPath: '/data/ws', mountId: 'm1', relPath: '' },
      '/data/ws/experiments/run-1',
    )
    assert.deepEqual(sub, {
      physicalId: 'mount:m1:experiments/run-1',
      label: 'run-1',
      absPath: '/data/ws/experiments/run-1',
      mountId: 'm1',
      relPath: 'experiments/run-1',
    })
  })

  it('detects UniStorage installation and builds folder mount mode items accordingly', () => {
    assert.equal(isUniStorageInstalled((id) => (id === 'union.unistorage' ? {} : undefined)), true)
    assert.equal(isUniStorageInstalled((id) => (id === 'union.unimaterials' ? {} : undefined)), true)
    assert.equal(isUniStorageInstalled(() => undefined), false)

    const withUniStorage = buildFolderMountModeItems(true)
    assert.equal(withUniStorage.length, 2)
    assert.equal(withUniStorage[0].mode, 'unistorage')
    assert.equal(withUniStorage[0].label, '挂载 UniStorage 受管文件夹')
    assert.equal(withUniStorage[1].mode, 'external')
    assert.equal(withUniStorage[1].label, '挂载外部文件夹')

    const withoutUniStorage = buildFolderMountModeItems(false)
    assert.equal(withoutUniStorage.length, 1)
    assert.equal(withoutUniStorage[0].mode, 'external')
    assert.equal(withoutUniStorage[0].label, '挂载外部文件夹')
    assert.equal(withoutUniStorage.some((item) => item.mode === 'unistorage'), false)

    const hostEnabled = resolveUniStorageHostAvailability({
      hasModule: (id) => id === 'union.unistorage',
      isModuleEnabled: () => true,
      hasCapability: () => true,
    })
    assert.equal(hostEnabled.available, true)
    assert.equal(hostEnabled.reasonCode, 'ok')
    assert.equal(hostEnabled.mountModes.length, 2)

    const hostDisabled = resolveUniStorageHostAvailability({
      hasModule: (id) => id === 'union.unistorage',
      isModuleEnabled: () => false,
      hasCapability: () => true,
    })
    assert.equal(hostDisabled.available, false)
    assert.equal(hostDisabled.reasonCode, 'unistorage-disabled')
    assert.match(hostDisabled.prompt, /UniStorage/)
    assert.equal(hostDisabled.mountModes.length, 1)
    assert.equal(hostDisabled.mountModes[0].mode, 'external')

    const hostMissing = resolveUniStorageHostAvailability({
      hasModule: () => false,
    })
    assert.equal(hostMissing.available, false)
    assert.equal(hostMissing.reasonCode, 'unistorage-missing')
    assert.match(hostMissing.prompt, /UniStorage/)
  })

  it('normalizes issueType, filters by issueType, builds issueType bulk patches, and sorts Epics first for parent picker', () => {
    assert.equal(normalizeIssueType('epic'), 'epic')
    assert.equal(normalizeIssueType('story'), 'story')
    assert.equal(normalizeIssueType('bug'), 'bug')
    assert.equal(normalizeIssueType('unknown'), 'task')
    assert.equal(normalizeIssueType(undefined), 'task')

    const issues = [
      makeIssue({ id: 'iss-1', identifier: 'UNI-1', sequenceId: 1, title: 'Task A', issueType: 'task' }),
      makeIssue({ id: 'iss-2', identifier: 'UNI-2', sequenceId: 2, title: 'Epic Core', issueType: 'epic' }),
      makeIssue({ id: 'iss-3', identifier: 'UNI-3', sequenceId: 3, title: 'Bug Fix', issueType: 'bug' }),
      makeIssue({ id: 'iss-4', identifier: 'UNI-4', sequenceId: 4, title: 'Epic UI', issueType: 'epic' }),
    ]

    assert.deepEqual(
      filterIssues(issues, { issueType: 'epic' }).map((i) => i.identifier),
      ['UNI-2', 'UNI-4'],
    )
    assert.deepEqual(
      filterIssues(issues, { issueType: 'bug' }).map((i) => i.identifier),
      ['UNI-3'],
    )

    assert.deepEqual(
      buildBulkUpdatePatch({ issueType: 'story', priority: 'high' }),
      { issueType: 'story', priority: 'high' },
    )
    assert.deepEqual(
      buildBulkUpdatePatch({ issueType: 'invalid_type' }),
      {},
    )

    const parents = sortParentCandidates(issues, 'iss-1')
    assert.deepEqual(
      parents.map((i) => i.identifier),
      ['UNI-2', 'UNI-4', 'UNI-3'],
    )
  })

  it('matches active VSCode workspace folder against linked project folders (exact, child, parent, boundary-safe)', () => {
    const projects = [
      { id: 'p1', key: 'CORE' },
      { id: 'p2', key: 'SUB' },
      { id: 'p3', key: 'OTHER' },
    ]
    const profiles = [
      {
        projectId: 'p1',
        key: 'CORE',
        workspaceFolders: [{ physicalId: 'ext:1', label: 'repo', absPath: '/ws/repo/' }],
      },
      {
        projectId: 'p2',
        identifier: 'SUB',
        workspaceFolders: [{ physicalId: 'ext:2', label: 'app', absPath: '/ws/repo/packages/app' }],
      },
      {
        projectId: 'p3',
        key: 'OTHER',
        workspaceFolders: [{ physicalId: 'ext:3', label: 'repo-2', absPath: '/ws/repo-2' }],
      },
      {
        projectId: 'stale-id',
        key: 'STALE',
        workspaceFolders: [{ physicalId: 'ext:4', label: 'stale', absPath: '/ws/stale' }],
      },
    ]

    // Exact match wins over parent match
    const exactSub = matchProjectByWorkspaceDir(projects, profiles, '/ws/repo/packages/app')
    assert.equal(exactSub?.projectKey, 'SUB')
    assert.equal(exactSub?.matchKind, 'exact')

    // Child of linked folder (deepest ancestor wins)
    const childOfSub = matchProjectByWorkspaceDir(projects, profiles, '/ws/repo/packages/app/src')
    assert.equal(childOfSub?.projectKey, 'SUB')
    assert.equal(childOfSub?.matchKind, 'child')

    // Child of CORE but not SUB
    const childOfCore = matchProjectByWorkspaceDir(projects, profiles, '/ws/repo/docs')
    assert.equal(childOfCore?.projectKey, 'CORE')
    assert.equal(childOfCore?.matchKind, 'child')

    // Parent of linked folder (nearest descendant wins)
    const parentMatch = matchProjectByWorkspaceDir(projects, profiles, '/ws')
    assert.equal(parentMatch?.projectKey, 'CORE')
    assert.equal(parentMatch?.matchKind, 'parent')

    // Path boundary safety: /ws/repo-2 should match OTHER, not CORE
    const siblingMatch = matchProjectByWorkspaceDir(projects, profiles, '/ws/repo-2/lib')
    assert.equal(siblingMatch?.projectKey, 'OTHER')
    assert.equal(siblingMatch?.matchKind, 'child')

    // Stale profile not in projects list should not match
    assert.equal(matchProjectByWorkspaceDir(projects, profiles, '/ws/stale'), null)
    assert.equal(matchProjectByWorkspaceDir(projects, profiles, '/completely/unrelated'), null)
  })

  it('normalizes and aggregates .union/*.usv project closure summaries across folders with deduplication', () => {
    const single = normalizeProjectClosureSummaries('/ws/demo/', {
      closures: [
        {
          plugin: 'unimap',
          viewPath: '.union/unimap.usv',
          writableFiles: [
            { relPath: 'notes/arch.md', label: 'arch.md' },
            '/ws/demo/notes/plan.md',
          ],
          readonlyRefs: [
            { absPath: '/vault/papers/ref1.pdf', label: 'ref1.pdf', kind: 'paper' },
          ],
        },
      ],
    })
    assert.equal(single.length, 1)
    assert.equal(single[0].name, 'UniMap')
    assert.equal(single[0].viewPath, '/ws/demo/.union/unimap.usv')
    assert.equal(single[0].writableCount, 2)
    assert.equal(single[0].readonlyCount, 1)
    assert.equal(single[0].writableFiles[0].absPath, '/ws/demo/notes/arch.md')
    assert.equal(single[0].writableFiles[1].absPath, '/ws/demo/notes/plan.md')
    assert.equal(single[0].readonlyRefs[0].absPath, '/vault/papers/ref1.pdf')

    const aggregated = aggregateProjectClosures([
      {
        projectDir: '/ws/demo',
        payload: {
          closures: [
            { plugin: 'unimap', writableCount: 3, readonlyCount: 2, writableFiles: ['a.md'], readonlyRefs: [] },
          ],
        },
      },
      // Duplicate inspection for same dir/plugin should be deduplicated
      {
        projectDir: '/ws/demo/',
        payload: {
          closures: [
            { plugin: 'unimap', writableCount: 3, readonlyCount: 2, writableFiles: ['a.md'], readonlyRefs: [] },
          ],
        },
      },
      // Null payload (e.g. engine not restarted yet) should be ignored gracefully
      { projectDir: '/ws/empty', payload: null },
      // Second folder with another plugin
      {
        projectDir: '/ws/notes',
        payload: {
          views: [{ plugin: 'uninotes', writableFiles: [{ path: 'README.md' }], readonlyRefs: [] }],
        },
      },
    ])
    assert.equal(aggregated.length, 2)
    assert.equal(aggregated[0].plugin, 'unimap')
    assert.equal(aggregated[0].writableCount, 3)
    assert.equal(aggregated[0].readonlyCount, 2)
    assert.equal(aggregated[1].plugin, 'uninotes')
    assert.equal(aggregated[1].name, 'UniNotes')
    assert.equal(aggregated[1].writableFiles[0].absPath, '/ws/notes/README.md')
  })

  after(() => {
    fs.rmSync(tempDir, { recursive: true, force: true })
  })
})
