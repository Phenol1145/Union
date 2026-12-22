import { after, describe, it } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { createRequire } from 'node:module'
import { fileURLToPath } from 'node:url'
import { build } from 'esbuild'

const projectRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'unitime-test-'))
const require = createRequire(import.meta.url)

await build({
    entryPoints: [
        path.join(projectRoot, 'src', 'helpers.ts'),
        path.join(projectRoot, 'src', 'workbenchHtml.ts'),
    ],
    bundle: true,
    platform: 'node',
    format: 'cjs',
    outdir: tempDir,
    logLevel: 'silent',
})

const helpers = require(path.join(tempDir, 'helpers.js'))
const workbenchHtml = require(path.join(tempDir, 'workbenchHtml.js'))

after(() => {
    fs.rmSync(tempDir, { recursive: true, force: true })
})

describe('helpers.formatDuration & formatTimerClock', () => {
    it('formats durations cleanly across units', () => {
        assert.equal(helpers.formatDuration(0), '0m')
        assert.equal(helpers.formatDuration(-10), '0m')
        assert.equal(helpers.formatDuration(Number.NaN), '0m')
        assert.equal(helpers.formatDuration(45), '45s')
        assert.equal(helpers.formatDuration(60), '1m')
        assert.equal(helpers.formatDuration(1500), '25m')
        assert.equal(helpers.formatDuration(3600), '1h')
        assert.equal(helpers.formatDuration(3660), '1h 1m')
        assert.equal(helpers.formatDuration(7500), '2h 5m')
    })

    it('formats timer clock in MM:SS and HH:MM:SS', () => {
        assert.equal(helpers.formatTimerClock(0), '00:00')
        assert.equal(helpers.formatTimerClock(-5), '00:00')
        assert.equal(helpers.formatTimerClock(65), '01:05')
        assert.equal(helpers.formatTimerClock(1500), '25:00')
        assert.equal(helpers.formatTimerClock(3661), '01:01:01')
    })
})

describe('helpers.computeLiveClockDisplay', () => {
    const baseActive = {
        mode: 'free',
        status: 'running',
        requestedActivityId: 'a1',
        requestedActivityName: 'Coding',
        resolvedActivityId: 'a1',
        resolvedActivityName: 'Coding',
        resolvedPathNames: ['Coding'],
        slotIndex: 0,
        startedAt: 1_000_000,
        segmentStartedAt: 1_000_000,
        lastResumedAt: 1_000_000,
        accumulatedSec: 120,
        elapsedSec: 120,
    }

    it('computes live elapsed time in free running mode', () => {
        const res = helpers.computeLiveClockDisplay(baseActive, 1_000_000 + 35_000)
        assert.equal(res.elapsedSec, 155)
        assert.equal(res.isSegmentComplete, false)
        assert.equal(res.displayText, '02:35')
    })

    it('freezes elapsed time when paused', () => {
        const paused = { ...baseActive, status: 'paused', accumulatedSec: 300, elapsedSec: 300 }
        const res = helpers.computeLiveClockDisplay(paused, 1_000_000 + 999_000)
        assert.equal(res.elapsedSec, 300)
        assert.equal(res.displayText, '05:00')
    })

    it('counts down remaining time in plan mode', () => {
        const planActive = {
            ...baseActive,
            mode: 'plan',
            accumulatedSec: 600,
            currentSegment: {
                id: 's1',
                title: '专注',
                kind: 'focus',
                durationSec: 1500,
            },
        }
        const res = helpers.computeLiveClockDisplay(planActive, 1_000_000 + 60_000)
        assert.equal(res.elapsedSec, 660)
        assert.equal(res.remainingSec, 840)
        assert.equal(res.overtimeSec, 0)
        assert.equal(res.isSegmentComplete, false)
        assert.equal(res.displayText, '14:00')
    })

    it('detects segment completion and formats overtime in plan mode', () => {
        const planActive = {
            ...baseActive,
            mode: 'plan',
            accumulatedSec: 1500,
            currentSegment: {
                id: 's1',
                title: '专注',
                kind: 'focus',
                durationSec: 1500,
            },
        }
        const exact = helpers.computeLiveClockDisplay(planActive, 1_000_000)
        assert.equal(exact.isSegmentComplete, true)
        assert.equal(exact.overtimeSec, 0)
        assert.equal(exact.displayText, '00:00')

        const over = helpers.computeLiveClockDisplay(planActive, 1_000_000 + 95_000)
        assert.equal(over.isSegmentComplete, true)
        assert.equal(over.remainingSec, 0)
        assert.equal(over.overtimeSec, 95)
        assert.equal(over.displayText, '+01:35')
    })
})

describe('helpers.resolveDefaultLeafHint & flattenActivityTree & isReadOnlyRpcMethod', () => {
    it('resolves defaultChild chain with cycle protection', () => {
        const flat = [
            { id: 'p1', parentId: null, name: '科研', defaultChildId: 'c1', createdAt: 1, updatedAt: 1 },
            { id: 'c1', parentId: 'p1', name: '常规', isDefaultBucket: true, createdAt: 1, updatedAt: 1 },
            { id: 'cyc1', parentId: null, name: 'A', defaultChildId: 'cyc2', createdAt: 1, updatedAt: 1 },
            { id: 'cyc2', parentId: 'cyc1', name: 'B', defaultChildId: 'cyc1', createdAt: 1, updatedAt: 1 },
        ]
        const res = helpers.resolveDefaultLeafHint(flat, 'p1')
        assert.equal(res.isRedirected, true)
        assert.equal(res.targetId, 'c1')
        assert.equal(res.targetName, '常规')

        const leaf = helpers.resolveDefaultLeafHint(flat, 'c1')
        assert.equal(leaf.isRedirected, false)
        assert.equal(leaf.targetId, 'c1')

        const cyc = helpers.resolveDefaultLeafHint(flat, 'cyc1')
        assert.equal(cyc.targetId, 'cyc2')
    })

    it('flattens tree preserving depth and pathNames', () => {
        const tree = [
            {
                id: 'r1',
                parentId: null,
                name: '工程',
                ownTotalSec: 0,
                ownTodaySec: 0,
                totalSec: 120,
                todaySec: 60,
                sessionCount: 2,
                createdAt: 1,
                updatedAt: 1,
                children: [
                    {
                        id: 'c1',
                        parentId: 'r1',
                        name: 'UniTime',
                        ownTotalSec: 120,
                        ownTodaySec: 60,
                        totalSec: 120,
                        todaySec: 60,
                        sessionCount: 2,
                        createdAt: 1,
                        updatedAt: 1,
                        children: [],
                    },
                ],
            },
        ]
        const flat = helpers.flattenActivityTree(tree)
        assert.equal(flat.length, 2)
        assert.equal(flat[0].depth, 0)
        assert.deepEqual(flat[0].pathNames, ['工程'])
        assert.equal(flat[1].depth, 1)
        assert.deepEqual(flat[1].pathNames, ['工程', 'UniTime'])
    })

    it('distinguishes read-only vs mutating RPC methods', () => {
        assert.equal(helpers.isReadOnlyRpcMethod('activities.tree'), true)
        assert.equal(helpers.isReadOnlyRpcMethod('timetables.list'), true)
        assert.equal(helpers.isReadOnlyRpcMethod('clock.status'), true)
        assert.equal(helpers.isReadOnlyRpcMethod('stats.summary'), true)
        assert.equal(helpers.isReadOnlyRpcMethod('clock.start'), false)
        assert.equal(helpers.isReadOnlyRpcMethod('activities.create'), false)
        assert.equal(helpers.isReadOnlyRpcMethod('entries.delete'), false)
    })
})

describe('helpers.formatWallClock & COMMON_TIMEZONES', () => {
    it('exports curated COMMON_TIMEZONES including local system and major IANA zones', () => {
        assert.ok(Array.isArray(helpers.COMMON_TIMEZONES))
        const values = helpers.COMMON_TIMEZONES.map((z) => z.value)
        for (const expected of [
            '',
            'Asia/Shanghai',
            'Asia/Tokyo',
            'Asia/Singapore',
            'America/Los_Angeles',
            'America/New_York',
            'Europe/London',
            'Europe/Berlin',
            'Australia/Sydney',
            'UTC',
        ]) {
            assert.ok(values.includes(expected), `Missing timezone preset: ${expected}`)
        }
        assert.equal(helpers.isValidTimeZone(''), true)
        assert.equal(helpers.isValidTimeZone('Asia/Shanghai'), true)
        assert.equal(helpers.isValidTimeZone('UTC'), true)
        assert.equal(helpers.isValidTimeZone('Invalid/Not_A_Zone'), false)
        assert.equal(helpers.shortTimeZoneLabel('Asia/Shanghai'), 'CST')
        assert.equal(helpers.shortTimeZoneLabel('UTC'), 'UTC')
        assert.equal(helpers.shortTimeZoneLabel('Asia/Seoul'), 'Seoul')
    })

    it('formats wall clock accurately in UTC and Asia/Shanghai', () => {
        // 2025-01-15T16:30:45.000Z
        const fixedMs = Date.UTC(2025, 0, 15, 16, 30, 45)

        const utc = helpers.formatWallClock(fixedMs, 'UTC')
        assert.equal(utc.timeStr, '16:30:45')
        assert.equal(utc.shortTimeStr, '16:30')
        assert.equal(utc.dateStr, '2025-01-15')
        assert.equal(utc.offsetLabel, 'UTC+00:00')
        assert.equal(utc.resolvedTimeZone, 'UTC')
        assert.equal(utc.isCustom, true)
        assert.ok(utc.weekdayStr.length > 0)

        const sh = helpers.formatWallClock(fixedMs, 'Asia/Shanghai')
        assert.equal(sh.timeStr, '00:30:45')
        assert.equal(sh.shortTimeStr, '00:30')
        assert.equal(sh.dateStr, '2025-01-16')
        assert.equal(sh.offsetLabel, 'UTC+08:00')
        assert.equal(sh.resolvedTimeZone, 'Asia/Shanghai')
        assert.equal(sh.isCustom, true)

        const la = helpers.formatWallClock(fixedMs, 'America/Los_Angeles')
        assert.equal(la.timeStr, '08:30:45')
        assert.equal(la.dateStr, '2025-01-15')
        assert.equal(la.offsetLabel, 'UTC-08:00')
        assert.equal(la.resolvedTimeZone, 'America/Los_Angeles')
        assert.equal(la.isCustom, true)
    })

    it('falls back safely to system timezone on invalid or empty timezone input', () => {
        const fixedMs = Date.UTC(2025, 5, 1, 12, 0, 0)
        const fallback = helpers.formatWallClock(fixedMs, 'Mars/Olympus_Mons')
        assert.equal(fallback.isCustom, false)
        assert.match(fallback.timeStr, /^\d{2}:\d{2}:\d{2}$/)
        assert.match(fallback.shortTimeStr, /^\d{2}:\d{2}$/)
        assert.match(fallback.dateStr, /^\d{4}-\d{2}-\d{2}$/)
        assert.match(fallback.offsetLabel, /^UTC[+-]\d{2}:\d{2}$/)
        assert.ok(fallback.resolvedTimeZone.length > 0)

        const local = helpers.formatWallClock(fixedMs, '')
        assert.equal(local.isCustom, false)
        assert.equal(local.timeStr, fallback.timeStr)
        assert.equal(local.resolvedTimeZone, fallback.resolvedTimeZone)
    })

    it('never throws across common, fractional-offset, and edge timezone inputs', () => {
        const edgeZones = [
            '',
            'UTC',
            'Asia/Shanghai',
            'Asia/Tokyo',
            'Asia/Kathmandu',
            'Asia/Kolkata',
            'America/St_Johns',
            'Pacific/Chatham',
            'Etc/GMT+12',
            'Etc/GMT-14',
            'Invalid/Not_A_Zone',
            '   ',
            undefined,
        ]
        const timestamps = [Date.UTC(2025, 0, 15, 0, 0, 0), Date.UTC(2025, 6, 15, 23, 59, 59), Number.NaN]
        for (const tz of edgeZones) {
            for (const ts of timestamps) {
                const wc = helpers.formatWallClock(ts, tz)
                assert.match(wc.timeStr, /^\d{2}:\d{2}:\d{2}$/)
                assert.match(wc.shortTimeStr, /^\d{2}:\d{2}$/)
                assert.match(wc.dateStr, /^\d{4}-\d{2}-\d{2}$/)
                assert.match(wc.offsetLabel, /^UTC[+-]\d{2}:\d{2}$/)
                assert.ok(wc.resolvedTimeZone.length > 0)
            }
        }
    })
})

describe('extension.ts resilient timezone persistence', () => {
    it('persists timezone via context.globalState and guards settings.json updates with try/catch', () => {
        const src = fs.readFileSync(path.join(projectRoot, 'src', 'extension.ts'), 'utf8')
        assert.match(src, /context\.globalState\.get<string>\(/, 'Must read timezone from context.globalState')
        assert.match(src, /context\.globalState\.update\(/, 'Must persist timezone to context.globalState')
        assert.match(
            src,
            /try\s*\{[\s\S]*?getConfiguration\('unitime'\)[\s\S]*?\.update\('timeZone',\s*cleaned,\s*vscode\.ConfigurationTarget\.Global\)[\s\S]*?\}\s*catch/,
            'Must wrap workspace configuration update in try/catch so settings.json restrictions cannot break timezone switching',
        )
    })
})

describe('workbenchHtml.renderWorkbenchHtml security & structure', () => {
    const sampleSnapshot = {
        connected: true,
        serverUrl: 'http://127.0.0.1:47290/<script>alert(1)</script>',
        serverNow: 1_700_000_000_000,
        timeZone: 'Asia/Shanghai',
        active: null,
        tree: [
            {
                id: 'a1',
                parentId: null,
                name: '</script><img src=x onerror=alert(1)>',
                ownTotalSec: 0,
                ownTodaySec: 0,
                totalSec: 600,
                todaySec: 300,
                sessionCount: 1,
                createdAt: 1,
                updatedAt: 1,
                children: [],
            },
        ],
        flat: [
            {
                id: 'a1',
                parentId: null,
                name: '</script><img src=x onerror=alert(1)>',
                createdAt: 1,
                updatedAt: 1,
            },
        ],
        timetables: [
            {
                id: 'tt1',
                name: '番茄钟',
                builtin: true,
                repeatCount: 4,
                segments: [
                    { id: 's1', title: '专注', kind: 'focus', durationSec: 1500 },
                    { id: 's2', title: '短休', kind: 'break', durationSec: 300 },
                ],
                createdAt: 1,
                updatedAt: 1,
            },
        ],
        entries: [],
        stats: { todayTotalSec: 300, allTimeTotalSec: 600, todaySessionCount: 1 },
    }

    it('emits per-render random nonce CSP and zero inline on* handlers', () => {
        const html1 = workbenchHtml.renderWorkbenchHtml({ snapshot: sampleSnapshot })
        const html2 = workbenchHtml.renderWorkbenchHtml({ snapshot: sampleSnapshot })

        const cspMatch1 = html1.match(/style-src 'nonce-([^']+)' 'unsafe-inline'; script-src 'nonce-([^']+)';/)
        const cspMatch2 = html2.match(/style-src 'nonce-([^']+)' 'unsafe-inline'; script-src 'nonce-([^']+)';/)
        assert.ok(cspMatch1, 'CSP nonce must be present')
        assert.ok(cspMatch2, 'CSP nonce must be present on second render')
        assert.equal(cspMatch1[1], cspMatch1[2], 'style and script nonces must match')
        assert.notEqual(cspMatch1[1], cspMatch2[1], 'nonce must be randomized per render')
        assert.match(html1, /default-src 'none';/)

        // Strip script body before checking HTML attributes for inline on* handlers
        const htmlWithoutScripts = html1.replace(/<script\b[^>]*>[\s\S]*?<\/script>/gi, '')
        assert.doesNotMatch(
            htmlWithoutScripts,
            /\son[a-z]+\s*=/i,
            'HTML must contain zero inline on* event handlers',
        )
    })

    it('contains zero colored Unicode emojis and no window.confirm/window.prompt', () => {
        const html = workbenchHtml.renderWorkbenchHtml({ snapshot: sampleSnapshot })
        assert.doesNotMatch(
            html,
            /\p{Extended_Pictographic}/u,
            'Webview HTML must not contain colored Unicode emojis',
        )
        assert.doesNotMatch(html, /\bwindow\.(confirm|prompt)\b/, 'Must not use window.confirm or window.prompt')
        assert.match(html, /DOMContentLoaded/, 'Must include DOMContentLoaded boot guard')
    })

    it('escapes XSS payloads in both HTML attributes and embedded JSON script', () => {
        const html = workbenchHtml.renderWorkbenchHtml({ snapshot: sampleSnapshot })
        assert.doesNotMatch(html, /title="[^"]*<script>/i, 'serverUrl in HTML attribute must be escaped')
        assert.doesNotMatch(
            html,
            /<\/script><img src=x onerror=alert\(1\)>/i,
            'script closing tag in JSON payload must be escaped as \\u003c',
        )
        assert.match(html, /\\u003c\/script\\u003e/, 'safeJsonForScript must escape </script>')
    })

    it('includes world clock bar, timezone selector, and .uti/.utp open actions', () => {
        const html = workbenchHtml.renderWorkbenchHtml({ snapshot: sampleSnapshot })
        assert.match(html, /ut-worldclock-bar/, 'Must render world clock bar')
        assert.match(html, /ut-wc-tz-select/, 'Must include target timezone selector')
        assert.match(html, /data-action="act-open-uti"/, 'Must include open .uti action')
        assert.match(html, /data-action="tt-open-utp"/, 'Must include open .utp action')
    })
})

describe('package.json manifest declarations', () => {
    it('declares expected metadata, languages, grammars, views, commands, and configuration', () => {
        const pkg = JSON.parse(fs.readFileSync(path.join(projectRoot, 'package.json'), 'utf8'))
        assert.equal(pkg.name, 'unitime')
        assert.equal(pkg.publisher, 'union')
        assert.equal(pkg.version, '2.0.0')
        assert.equal(pkg.main, './dist/extension.js')

        const langs = pkg.contributes.languages
        const utiLang = langs.find((l) => l.id === 'unitime-issue')
        const utpLang = langs.find((l) => l.id === 'unitime-plan')
        assert.ok(utiLang, 'Must declare unitime-issue language')
        assert.deepEqual(utiLang.extensions, ['.uti'])
        assert.ok(utpLang, 'Must declare unitime-plan language')
        assert.deepEqual(utpLang.extensions, ['.utp'])

        const grammars = pkg.contributes.grammars
        assert.ok(grammars.some((g) => g.language === 'unitime-issue'))
        assert.ok(grammars.some((g) => g.language === 'unitime-plan'))
        assert.ok(fs.existsSync(path.join(projectRoot, 'syntaxes', 'unitime-json.tmLanguage.json')))
        assert.ok(fs.existsSync(path.join(projectRoot, 'language-configuration.json')))
        assert.doesNotThrow(() =>
            JSON.parse(fs.readFileSync(path.join(projectRoot, 'syntaxes', 'unitime-json.tmLanguage.json'), 'utf8')),
        )

        const views = pkg.contributes.views['unitime-sidebar'].map((v) => v.id)
        assert.deepEqual(views, ['unitime.activities', 'unitime.timetables'])

        const commands = pkg.contributes.commands.map((c) => c.command)
        const expectedCommands = [
            'unitime.openWorkbench',
            'unitime.quickStartFree',
            'unitime.quickStartPlan',
            'unitime.clockAction',
            'unitime.activities.createRoot',
            'unitime.activities.createChild',
            'unitime.activities.rename',
            'unitime.activities.setDefaultChild',
            'unitime.activities.delete',
            'unitime.refresh',
            'unitime.selectTimeZone',
            'unitime.openUtiFile',
            'unitime.openUtpFile',
        ]
        for (const cmd of expectedCommands) {
            assert.ok(commands.includes(cmd), `Missing command declaration: ${cmd}`)
        }

        const viewTitleMenus = pkg.contributes.menus['view/title']
        assert.ok(
            viewTitleMenus.some(
                (m) =>
                    m.command === 'unitime.selectTimeZone' &&
                    m.when === 'view == unitime.activities' &&
                    m.group === 'navigation@2',
            ),
            'unitime.selectTimeZone must be wired to view/title navigation@2 on unitime.activities',
        )

        const ctxMenus = pkg.contributes.menus['view/item/context']
        assert.ok(
            ctxMenus.some((m) => m.command === 'unitime.openUtiFile' && m.when.includes('unitime.activities')),
            'unitime.openUtiFile must be wired to unitime.activities context menu',
        )
        assert.ok(
            ctxMenus.some((m) => m.command === 'unitime.openUtpFile' && m.when.includes('unitime.timetables')),
            'unitime.openUtpFile must be wired to unitime.timetables context menu',
        )

        assert.ok(pkg.contributes.configuration.properties['unitime.serverUrl'])
        assert.ok(pkg.contributes.configuration.properties['unitime.timeZone'])
        assert.equal(pkg.contributes.configuration.properties['unitime.timeZone'].default, '')
    })
})

describe('helpers.buildTimerSettlementId', () => {
    it('produces deterministic cross-window settlement IDs and rejects empty sessionId', () => {
        const s1 = helpers.buildTimerSettlementId({
            workspaceId: 'ws-1',
            sessionId: 'pom-42',
            slotIndex: 0,
            segmentId: 'pom-f1',
            action: 'nextSegment',
        })
        const s2 = helpers.buildTimerSettlementId({
            workspaceId: 'ws-1',
            sessionId: 'pom-42',
            slotIndex: 0,
            segmentId: 'pom-f1',
            action: 'nextSegment',
        })
        assert.equal(s1, s2)
        assert.equal(s1, 'settle:ws-1:pom-42:0:pom-f1:nextSegment')
        assert.throws(() =>
            helpers.buildTimerSettlementId({ workspaceId: 'ws-1', sessionId: '  ', slotIndex: 0 }),
        )
    })
})
