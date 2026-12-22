import * as assert from 'node:assert'
import * as fs from 'node:fs'
import * as http from 'node:http'
import * as path from 'node:path'
import { describe, it } from 'node:test'
import {
    applyTypeMetadataEdit,
    buildSlotTooltip,
    buildTypeTooltip,
    deriveSlotRole,
    deriveTypeSlug,
    formatSlotDescription,
    formatTypeDescription,
    formatTypeSourceRelPath,
    IMPLICIT_SORRY_DESCRIPTION,
    IMPLICIT_SORRY_LABEL,
    IMPLICIT_SORRY_TOOLTIP,
    inferArtifactSourceFromPath,
    isBuiltInType,
    isSlotTargetTypeDefined,
    normalizeSlotMultiplicity,
    parseSlotSpecs,
    removeSlotFromList,
    renderTypeMarkdownTemplate,
    resolveSlotIconColorId,
    updateSlotInList,
    validateSlotInput,
    type UnionTypeSchema,
} from '../src/types/typeHelpers'
import { buildTypesTreeNodes } from '../src/types/typesTreeView'
import {
    deleteType,
    disposeGatewayClient,
    exportClusterUdc,
    extractTypeFromArtifact,
    getType,
    listTypes,
    normalizeUniditServerEvent,
    projectType,
    resetBuiltinTypes,
    setServerUrl,
    configureSharedGateway,
    upsertType,
} from '../src/gateway'

describe('Wave 1: UniDit Union Type & Template Hub', () => {
    describe('deriveTypeSlug & deriveSlotRole', () => {
        const ASCII_SLUG_RE = /^[a-z0-9][a-z0-9-]*$/

        it('converts ASCII display names to kebab-case slugs', () => {
            assert.strictEqual(deriveTypeSlug('Concept'), 'concept')
            assert.strictEqual(deriveTypeSlug('Research Paper'), 'research-paper')
            assert.strictEqual(deriveTypeSlug('  Theorem_01 (Core)  '), 'theorem-01-core')
            assert.strictEqual(deriveTypeSlug('Linear 方程组'), 'linear')
        })

        it('derives deterministic ASCII slugs for pure CJK names and falls back cleanly on empty/punctuation input', () => {
            const eqSlug = deriveTypeSlug('方程组')
            const matSlug = deriveTypeSlug('矩阵')
            const defRole = deriveSlotRole('定义')

            assert.match(eqSlug, ASCII_SLUG_RE)
            assert.match(eqSlug, /^type-[a-z0-9]{6}$/)
            assert.strictEqual(deriveTypeSlug('方程组'), eqSlug)
            assert.match(matSlug, ASCII_SLUG_RE)
            assert.notStrictEqual(eqSlug, matSlug)

            assert.match(defRole, ASCII_SLUG_RE)
            assert.match(defRole, /^slot-[a-z0-9]{6}$/)
            assert.strictEqual(deriveSlotRole('定义'), defRole)

            assert.strictEqual(deriveTypeSlug('---'), 'type')
            assert.strictEqual(deriveTypeSlug('   '), 'type')
            assert.strictEqual(deriveSlotRole('   '), 'slot')
        })

        it('deduplicates against existing IDs case-insensitively', () => {
            assert.strictEqual(deriveTypeSlug('Concept', ['concept']), 'concept-2')
            assert.strictEqual(deriveTypeSlug('Concept', ['CONCEPT', 'concept-2']), 'concept-3')

            const eqBase = deriveTypeSlug('方程组')
            assert.strictEqual(deriveTypeSlug('方程组', [eqBase]), `${eqBase}-2`)
            assert.strictEqual(deriveTypeSlug('方程组', [eqBase.toUpperCase(), `${eqBase}-2`]), `${eqBase}-3`)

            const exBase = deriveSlotRole('例子')
            assert.strictEqual(deriveSlotRole('例子', [exBase, `${exBase}-2`]), `${exBase}-3`)
        })
    })

    describe('parseSlotSpecs', () => {
        it('parses comma-separated label[:targetType[:multiplicity]] specs with English and Chinese punctuation', () => {
            const slots = parseSlotSpecs('定义, 例子:concept, 反例：concept：0..*')
            assert.deepStrictEqual(slots, [
                { role: deriveSlotRole('定义'), label: '定义' },
                { role: deriveSlotRole('例子'), label: '例子', targetType: 'concept' },
                { role: deriveSlotRole('反例'), label: '反例', targetType: 'concept', multiplicity: '0..*' },
            ])
            for (const slot of slots) {
                assert.match(slot.role, /^[a-z0-9][a-z0-9-]*$/)
            }
            assert.strictEqual(new Set(slots.map(s => s.role)).size, 3)
        })

        it('ignores empty entries and deduplicates repeated slot roles', () => {
            const defBase = deriveSlotRole('定义')
            const slots = parseSlotSpecs('定义, , 定义:concept, ', [defBase])
            assert.deepStrictEqual(slots, [
                { role: `${defBase}-2`, label: '定义' },
                { role: `${defBase}-3`, label: '定义', targetType: 'concept' },
            ])
        })

        it('returns an empty array for blank input', () => {
            assert.deepStrictEqual(parseSlotSpecs('   '), [])
        })

        it('flags an invalid inline count before saving, while allowing legacy aliases and empty new types', () => {
            assert.match(validateSlotInput('Title,Day:date:2') ?? '', /Day.*2/)
            assert.equal(validateSlotInput('Title::one,Day:date:many'), undefined)
            assert.equal(validateSlotInput('', true), undefined)
            assert.ok(validateSlotInput('，'))
        })
    })

    describe('renderTypeMarkdownTemplate', () => {
        it('renders a structured Markdown outline for slots with optional targetType & multiplicity', () => {
            const schema: UnionTypeSchema = {
                id: 'concept',
                name: '概念',
                slots: [
                    { role: 'definition', label: '定义' },
                    { role: 'example', label: '例子', targetType: 'concept', multiplicity: '0..*' },
                    { role: 'counterexample', label: '反例' },
                ],
            }

            const md = renderTypeMarkdownTemplate(schema)
            assert.strictEqual(
                md,
                [
                    '## 概念',
                    '',
                    '- **定义**：',
                    '- **例子** (concept · 0..*)：',
                    '- **反例**：',
                ].join('\n'),
            )
        })

        it('renders a clean empty bullet when the type has zero slots', () => {
            const md = renderTypeMarkdownTemplate({ id: 'note', name: '随记', slots: [] })
            assert.strictEqual(md, '## 随记\n\n- ')
        })
    })

    describe('formatting, tooltips, and buildTypesTreeNodes', () => {
        const builtInConcept: UnionTypeSchema = {
            id: 'concept',
            name: '概念',
            description: '领域中的核心抽象定义',
            builtIn: true,
            slots: [
                { role: 'def', label: '定义', ankiField: 'Back' },
                { role: 'ex', label: '例子', targetType: 'concept', multiplicity: '0..*' },
            ],
        }

        const customEmpty: UnionTypeSchema = {
            id: 'scratch',
            name: '草稿',
            slots: [],
        }

        it('formats type & slot descriptions without redundant zero counts', () => {
            assert.strictEqual(formatTypeDescription(builtInConcept), '2 槽位')
            assert.strictEqual(formatTypeDescription(customEmpty), undefined)
            assert.strictEqual(
                formatSlotDescription(builtInConcept.slots[1]),
                'concept · 0..*',
            )
            assert.strictEqual(formatSlotDescription(builtInConcept.slots[0]), undefined)
            assert.strictEqual(isBuiltInType(builtInConcept), true)
            assert.strictEqual(isBuiltInType(customEmpty), false)
        })

        it('includes neutral description, slots, Sorry note, and .ud path in tooltips without Anki clutter', () => {
            const typeTip = buildTypeTooltip(builtInConcept)
            assert.match(typeTip, /概念（内置类型）/)
            assert.match(typeTip, /领域中的核心抽象定义/)
            assert.match(typeTip, /例子（concept · 0\.\.\*）/)
            assert.match(typeTip, /Sorry/)
            assert.match(typeTip, /UniDit\/types\/concept\.ud/)
            assert.doesNotMatch(typeTip, /Anki/)

            const explicitPathTip = buildTypeTooltip({
                ...customEmpty,
                filePath: 'UniDit/types/custom-scratch.ud',
            })
            assert.match(explicitPathTip, /源文件：UniDit\/types\/custom-scratch\.ud/)

            // Even when legacy ankiField metadata is present on a slot, neutral tooltip stays pure
            const slotTip = buildSlotTooltip(builtInConcept.slots[0])
            assert.match(slotTip, /角色：def/)
            assert.match(slotTip, /目标类型：任意/)
            assert.doesNotMatch(slotTip, /Anki/)
        })

        it('resolves .ud source paths and infers .uat / .umt artifact sources cleanly', () => {
            assert.strictEqual(formatTypeSourceRelPath({ id: 'theorem' }), 'UniDit/types/theorem.ud')
            assert.strictEqual(
                formatTypeSourceRelPath({ id: 'theorem', filePath: '/abs/UniDit/types/theorem.ud' }),
                '/abs/UniDit/types/theorem.ud',
            )
            assert.strictEqual(inferArtifactSourceFromPath('templates/concept.uat'), 'uat')
            assert.strictEqual(inferArtifactSourceFromPath('UNIMAP/CONCEPT.UMT'), 'umt')
            assert.strictEqual(inferArtifactSourceFromPath('UniDit/types/concept.ud'), null)
        })

        it('builds top-level type nodes with slot children plus implicit Sorry node', () => {
            const nodes = buildTypesTreeNodes([builtInConcept, customEmpty], 'online')
            assert.strictEqual(nodes.length, 2)

            const first = nodes[0]
            assert.strictEqual(first.kind, 'type')
            if (first.kind === 'type') {
                assert.strictEqual(first.label, '概念')
                assert.strictEqual(first.description, '2 槽位')
                assert.strictEqual(first.contextValue, 'type:builtin')
                assert.strictEqual(first.children.length, 3)

                assert.strictEqual(first.children[0].kind, 'slot')
                assert.strictEqual(first.children[0].label, '定义')
                assert.strictEqual(first.children[0].contextValue, 'typeSlot')

                assert.strictEqual(first.children[1].kind, 'slot')
                assert.strictEqual(first.children[1].label, '例子')
                assert.strictEqual(first.children[1].description, 'concept · 0..*')

                const sorry = first.children[2]
                assert.strictEqual(sorry.kind, 'sorry')
                assert.strictEqual(sorry.label, IMPLICIT_SORRY_LABEL)
                assert.strictEqual(sorry.description, IMPLICIT_SORRY_DESCRIPTION)
                assert.strictEqual(sorry.tooltip, IMPLICIT_SORRY_TOOLTIP)
                assert.strictEqual(sorry.contextValue, 'typeSlot:sorry')
            }

            const second = nodes[1]
            assert.strictEqual(second.kind, 'type')
            if (second.kind === 'type') {
                assert.strictEqual(second.label, '草稿')
                assert.strictEqual(second.description, undefined)
                assert.strictEqual(second.contextValue, 'type:custom')
                // Even 0-slot types still expose the implicit Sorry escape edge
                assert.strictEqual(second.children.length, 1)
                assert.strictEqual(second.children[0].kind, 'sorry')
            }
        })

        it('renders clean placeholders for offline and empty states', () => {
            const offline = buildTypesTreeNodes([], 'offline', 'Method not found')
            assert.strictEqual(offline.length, 1)
            assert.strictEqual(offline[0].kind, 'placeholder')
            assert.strictEqual(offline[0].label, '未连接 UniGateway')

            const empty = buildTypesTreeNodes([], 'online')
            assert.strictEqual(empty.length, 1)
            assert.strictEqual(empty[0].kind, 'placeholder')
            assert.strictEqual(empty[0].label, '暂无类型定义')
        })

        it('colors slot icons blue (charts.blue) for defined targetType and gray (disabledForeground) otherwise', () => {
            const conceptType: UnionTypeSchema = {
                id: 'concept',
                name: '概念',
                slots: [
                    { role: 'prerequisite', label: '前置概念', targetType: 'concept' },
                    { role: 'definition', label: '定义' },
                    { role: 'related', label: '相关', targetType: '*' },
                    { role: 'raw', label: '无目标', targetType: 'none' },
                    { role: 'source', label: '出处论文', targetType: 'paper' },
                ],
            }
            const taskType: UnionTypeSchema = {
                id: 'task',
                name: '任务',
                slots: [
                    { role: 'subtask', label: '子任务', targetType: 'task', multiplicity: '0..*' },
                    { role: 'about', label: '关联概念', targetType: 'concept' },
                ],
            }

            const definedIds = new Set(['concept', 'task'])
            assert.strictEqual(isSlotTargetTypeDefined(conceptType.slots[0], definedIds), true)
            assert.strictEqual(resolveSlotIconColorId(conceptType.slots[0], definedIds), 'charts.blue')
            assert.strictEqual(isSlotTargetTypeDefined(conceptType.slots[1], definedIds), false)
            assert.strictEqual(resolveSlotIconColorId(conceptType.slots[1], definedIds), 'disabledForeground')
            assert.strictEqual(resolveSlotIconColorId(conceptType.slots[2], definedIds), 'disabledForeground')
            assert.strictEqual(resolveSlotIconColorId(conceptType.slots[3], definedIds), 'disabledForeground')
            assert.strictEqual(resolveSlotIconColorId(conceptType.slots[4], definedIds), 'disabledForeground')

            const nodes = buildTypesTreeNodes([conceptType, taskType], 'online')
            const conceptNode = nodes[0]
            assert.strictEqual(conceptNode.kind, 'type')
            if (conceptNode.kind === 'type') {
                const [prereq, defSlot, wildcard, noneSlot, unknownTarget, sorry] = conceptNode.children
                assert.strictEqual(prereq.kind, 'slot')
                if (prereq.kind === 'slot') {
                    assert.strictEqual(prereq.targetTypeDefined, true)
                    assert.strictEqual(prereq.iconColorId, 'charts.blue')
                    assert.match(prereq.tooltip, /目标类型：concept（已定义）/)
                }

                assert.strictEqual(defSlot.kind, 'slot')
                if (defSlot.kind === 'slot') {
                    assert.strictEqual(defSlot.targetTypeDefined, false)
                    assert.strictEqual(defSlot.iconColorId, 'disabledForeground')
                    assert.match(defSlot.tooltip, /未定义目标类型/)
                }

                assert.strictEqual(wildcard.kind, 'slot')
                if (wildcard.kind === 'slot') {
                    assert.strictEqual(wildcard.targetTypeDefined, false)
                    assert.strictEqual(wildcard.iconColorId, 'disabledForeground')
                    assert.match(wildcard.tooltip, /任意类型/)
                }

                assert.strictEqual(noneSlot.kind, 'slot')
                if (noneSlot.kind === 'slot') {
                    assert.strictEqual(noneSlot.targetTypeDefined, false)
                    assert.strictEqual(noneSlot.iconColorId, 'disabledForeground')
                    assert.match(noneSlot.tooltip, /未定义目标类型/)
                }

                assert.strictEqual(unknownTarget.kind, 'slot')
                if (unknownTarget.kind === 'slot') {
                    assert.strictEqual(unknownTarget.targetTypeDefined, false)
                    assert.strictEqual(unknownTarget.iconColorId, 'disabledForeground')
                    assert.match(unknownTarget.tooltip, /目标类型：paper（未定义目标类型）/)
                }

                assert.strictEqual(sorry.kind, 'sorry')
            }

            const taskNode = nodes[1]
            assert.strictEqual(taskNode.kind, 'type')
            if (taskNode.kind === 'type') {
                const [subtask, about] = taskNode.children
                assert.strictEqual(subtask.kind, 'slot')
                if (subtask.kind === 'slot') {
                    assert.strictEqual(subtask.targetTypeDefined, true)
                    assert.strictEqual(subtask.iconColorId, 'charts.blue')
                    assert.match(subtask.tooltip, /目标类型：task（已定义）/)
                }
                assert.strictEqual(about.kind, 'slot')
                if (about.kind === 'slot') {
                    assert.strictEqual(about.targetTypeDefined, true)
                    assert.strictEqual(about.iconColorId, 'charts.blue')
                    assert.match(about.tooltip, /目标类型：concept（已定义）/)
                }
            }
        })
    })

    describe('gateway.ts unidit.types.* RPCs & event normalization', () => {
        it('uses the shared token only at the same configured endpoint and clears it after switching', async () => {
            const received: Array<string | undefined> = []
            const server = http.createServer((req, res) => {
                received.push(req.headers.authorization)
                let body = ''
                req.on('data', chunk => { body += chunk })
                req.on('end', () => {
                    const { id, ns, method } = JSON.parse(body)
                    res.end(JSON.stringify({ id, ns, method, ok: true, result: { types: [] } }))
                })
            })
            await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve))
            const addr = server.address()
            assert.ok(addr && typeof addr === 'object')
            const url = 'http://127.0.0.1:' + addr.port
            try {
                configureSharedGateway('', url, 'sample')
                await listTypes({})
                configureSharedGateway(url, url, 'sample')
                await listTypes({})
                configureSharedGateway(url, 'http://127.0.0.1:1', 'sample')
                await listTypes({})
                assert.deepStrictEqual(received, ['Bearer sample', 'Bearer sample', undefined])
            } finally {
                setServerUrl('')
                server.close()
            }
        })

        it('routes types.list, types.get, types.upsert, and types.delete via generic call()', async () => {
            const calls: Array<{ ns: string; method: string; params: Record<string, unknown> | undefined }> = []
            const sampleType: UnionTypeSchema = {
                id: 'concept',
                name: '概念',
                slots: [{ role: 'def', label: '定义', valueType: 'text' }],
            }

            const server = http.createServer((req, res) => {
                if (req.method === 'POST' && req.url === '/rpc') {
                    let body = ''
                    req.on('data', chunk => {
                        body += chunk
                    })
                    req.on('end', () => {
                        const parsed = JSON.parse(body) as {
                            id: string
                            ns: string
                            method: string
                            params?: Record<string, unknown>
                        }
                        calls.push({ ns: parsed.ns, method: parsed.method, params: parsed.params })

                        let result: unknown = null
                        if (parsed.method === 'types.list') {
                            result = { types: [sampleType] }
                        } else if (parsed.method === 'types.get') {
                            result = { type: sampleType }
                        } else if (parsed.method === 'types.upsert') {
                            result = { type: sampleType }
                        } else if (parsed.method === 'types.delete') {
                            result = { ok: true, id: 'concept' }
                        }

                        res.writeHead(200, { 'Content-Type': 'application/json' })
                        res.end(JSON.stringify({ id: parsed.id, ns: parsed.ns, method: parsed.method, ok: true, result }))
                    })
                    return
                }
                res.writeHead(404)
                res.end()
            })

            await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve))
            const addr = server.address()
            assert.ok(addr && typeof addr === 'object')
            setServerUrl(`http://127.0.0.1:${addr.port}`)

            try {
                const listed = await listTypes({ query: '概' })
                assert.strictEqual(listed.types.length, 1)
                assert.strictEqual(listed.types[0].id, 'concept')

                const got = await getType({ id: 'concept' })
                assert.strictEqual(got.type?.name, '概念')

                const upserted = await upsertType({ type: sampleType })
                assert.strictEqual(upserted.type.id, 'concept')
                assert.deepStrictEqual(calls[2].params?.type, sampleType)

                const deleted = await deleteType({ id: 'concept' })
                assert.deepStrictEqual(deleted, { ok: true, id: 'concept' })

                assert.deepStrictEqual(
                    calls.map(c => `${c.ns}.${c.method}`),
                    [
                        'unidit.types.list',
                        'unidit.types.get',
                        'unidit.types.upsert',
                        'unidit.types.delete',
                    ],
                )
            } finally {
                disposeGatewayClient()
                await new Promise<void>(resolve => server.close(() => resolve()))
            }
        })

        it('normalizes unidit types.upsert / types.delete / types.extract RPC events into unidit.types.updated', () => {
            const ev = normalizeUniditServerEvent({
                type: 'rpc',
                ns: 'unidit',
                method: 'types.upsert',
                ok: true,
                ts: 12345,
                client: 'other',
            })
            assert.deepStrictEqual(ev, {
                type: 'unidit.types.updated',
                ts: 12345,
                client: 'other',
            })

            const extractEv = normalizeUniditServerEvent({
                type: 'rpc',
                ns: 'unidit',
                method: 'types.extract',
                ok: true,
                ts: 67890,
                client: 'other',
            })
            assert.deepStrictEqual(extractEv, {
                type: 'unidit.types.updated',
                ts: 67890,
                client: 'other',
            })
        })

        it('routes types.project, types.extract, and clusters.exportUdc via generic call()', async () => {
            const calls: Array<{ ns: string; method: string; params: Record<string, unknown> | undefined }> = []
            const extractedType: UnionTypeSchema = {
                id: 'concept',
                name: '概念',
                slots: [{ role: 'def', label: '定义' }],
                filePath: 'UniDit/types/concept.ud',
            }

            const server = http.createServer((req, res) => {
                if (req.method === 'POST' && req.url === '/rpc') {
                    let body = ''
                    req.on('data', chunk => {
                        body += chunk
                    })
                    req.on('end', () => {
                        const parsed = JSON.parse(body) as {
                            id: string
                            ns: string
                            method: string
                            params?: Record<string, unknown>
                        }
                        calls.push({ ns: parsed.ns, method: parsed.method, params: parsed.params })

                        let result: unknown = null
                        if (parsed.method === 'types.project') {
                            const target = parsed.params?.target === 'umt' ? 'umt' : 'uat'
                            result = {
                                target,
                                artifact: { id: parsed.params?.typeId, target },
                                filePath: `UniDit/projections/concept.${target}`,
                            }
                        } else if (parsed.method === 'types.extract') {
                            result = {
                                type: extractedType,
                                filePath: 'UniDit/types/concept.ud',
                            }
                        } else if (parsed.method === 'clusters.exportUdc') {
                            result = {
                                filePath: `UniDit/clusters/${String(parsed.params?.clusterId)}.udc`,
                            }
                        }

                        res.writeHead(200, { 'Content-Type': 'application/json' })
                        res.end(JSON.stringify({ id: parsed.id, ns: parsed.ns, method: parsed.method, ok: true, result }))
                    })
                    return
                }
                res.writeHead(404)
                res.end()
            })

            await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve))
            const addr = server.address()
            assert.ok(addr && typeof addr === 'object')
            setServerUrl(`http://127.0.0.1:${addr.port}`)

            try {
                const uatProj = await projectType({ typeId: 'concept', target: 'uat', writeToWorkspace: true })
                assert.strictEqual(uatProj.target, 'uat')
                assert.strictEqual(uatProj.filePath, 'UniDit/projections/concept.uat')

                const umtProj = await projectType({ typeId: 'concept', target: 'umt' })
                assert.strictEqual(umtProj.target, 'umt')
                assert.strictEqual(umtProj.filePath, 'UniDit/projections/concept.umt')

                const extracted = await extractTypeFromArtifact({
                    source: 'uat',
                    filePath: '/tmp/concept.uat',
                    save: true,
                })
                assert.strictEqual(extracted.type.id, 'concept')
                assert.strictEqual(extracted.filePath, 'UniDit/types/concept.ud')

                const exportedUdc = await exportClusterUdc({ clusterId: 'cluster-alpha' })
                assert.strictEqual(exportedUdc.filePath, 'UniDit/clusters/cluster-alpha.udc')

                assert.deepStrictEqual(
                    calls.map(c => ({ rpc: `${c.ns}.${c.method}`, params: c.params })),
                    [
                        {
                            rpc: 'unidit.types.project',
                            params: { typeId: 'concept', target: 'uat', writeToWorkspace: true },
                        },
                        {
                            rpc: 'unidit.types.project',
                            params: { typeId: 'concept', target: 'umt', writeToWorkspace: true },
                        },
                        {
                            rpc: 'unidit.types.extract',
                            params: { source: 'uat', filePath: '/tmp/concept.uat', save: true },
                        },
                        {
                            rpc: 'unidit.clusters.exportUdc',
                            params: { clusterId: 'cluster-alpha' },
                        },
                    ],
                )
            } finally {
                disposeGatewayClient()
                await new Promise<void>(resolve => server.close(() => resolve()))
            }
        })

        it('routes types.resetBuiltins via generic call() and normalizes its RPC event', async () => {
            const calls: Array<{ ns: string; method: string }> = []
            const server = http.createServer((req, res) => {
                if (req.method === 'POST' && req.url === '/rpc') {
                    let body = ''
                    req.on('data', chunk => {
                        body += chunk
                    })
                    req.on('end', () => {
                        const parsed = JSON.parse(body) as {
                            id: string
                            ns: string
                            method: string
                        }
                        calls.push({ ns: parsed.ns, method: parsed.method })
                        res.writeHead(200, { 'Content-Type': 'application/json' })
                        res.end(
                            JSON.stringify({
                                id: parsed.id,
                                ns: parsed.ns,
                                method: parsed.method,
                                ok: true,
                                result: { ok: true, restored: 4 },
                            }),
                        )
                    })
                    return
                }
                res.writeHead(404)
                res.end()
            })

            await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve))
            const addr = server.address()
            assert.ok(addr && typeof addr === 'object')
            setServerUrl(`http://127.0.0.1:${addr.port}`)

            try {
                const res = await resetBuiltinTypes()
                assert.deepStrictEqual(res, { ok: true, restored: 4 })
                assert.deepStrictEqual(calls, [{ ns: 'unidit', method: 'types.resetBuiltins' }])

                const ev = normalizeUniditServerEvent({
                    type: 'rpc',
                    ns: 'unidit',
                    method: 'types.resetBuiltins',
                    ok: true,
                    ts: 99999,
                    client: 'other',
                })
                assert.deepStrictEqual(ev, {
                    type: 'unidit.types.updated',
                    ts: 99999,
                    client: 'other',
                })
            } finally {
                disposeGatewayClient()
                await new Promise<void>(resolve => server.close(() => resolve()))
            }
        })
    })

    describe('Full CRUD helpers & package.json manifest menu bindings', () => {
        it('edits type metadata immutably via applyTypeMetadataEdit', () => {
            const orig: UnionTypeSchema = {
                id: 'concept',
                name: '概念',
                description: '旧描述',
                builtIn: true,
                slots: [{ role: 'def', label: '定义' }],
                ankiProjection: { modelName: 'ConceptModel' },
            }

            const updated = applyTypeMetadataEdit(orig, {
                name: '  核心概念  ',
                description: '  新的核心定义  ',
            })
            assert.deepStrictEqual(updated, {
                id: 'concept',
                name: '核心概念',
                description: '新的核心定义',
                slots: [{ role: 'def', label: '定义' }],
                ankiProjection: { modelName: 'ConceptModel' },
            })

            const clearedDesc = applyTypeMetadataEdit(orig, {
                name: '概念',
                description: '   ',
            })
            assert.strictEqual('description' in clearedDesc, false)
            assert.strictEqual(orig.name, '概念')
        })

        it('normalizes canonical and legacy slot multiplicities strictly to 1 / ? / * / +', () => {
            const valid = new Set(['1', '?', '*', '+'])

            assert.strictEqual(normalizeSlotMultiplicity('1'), '1')
            assert.strictEqual(normalizeSlotMultiplicity('?'), '?')
            assert.strictEqual(normalizeSlotMultiplicity('*'), '*')
            assert.strictEqual(normalizeSlotMultiplicity('+'), '+')
            assert.strictEqual(normalizeSlotMultiplicity('  *  '), '*')

            assert.strictEqual(normalizeSlotMultiplicity('one'), '1')
            assert.strictEqual(normalizeSlotMultiplicity('ONE'), '1')
            assert.strictEqual(normalizeSlotMultiplicity('many'), '*')
            assert.strictEqual(normalizeSlotMultiplicity('MANY'), '*')

            assert.strictEqual(normalizeSlotMultiplicity(undefined), undefined)
            assert.strictEqual(normalizeSlotMultiplicity(''), undefined)
            assert.strictEqual(normalizeSlotMultiplicity('   '), undefined)
            assert.strictEqual(normalizeSlotMultiplicity('0..*'), undefined)
            assert.strictEqual(normalizeSlotMultiplicity('invalid'), undefined)

            for (const input of ['1', '?', '*', '+', 'one', 'many']) {
                const normalized = normalizeSlotMultiplicity(input)
                assert.ok(normalized && valid.has(normalized))
                assert.notStrictEqual(normalized, 'many')
                assert.notStrictEqual(normalized, 'one')
            }
        })

        it('keeps the basic value constraint visible when editing a domain target', () => {
            const slot = { role: 'reading', label: '读数', targetType: 'concept', valueType: 'number' as const }
            const [edited] = updateSlotInList([slot], 'reading', {
                label: '温度读数',
                targetType: 'temperature',
                multiplicity: '+',
            })
            assert.deepStrictEqual(edited, {
                role: 'reading', label: '温度读数', targetType: 'temperature', valueType: 'number', multiplicity: '+',
            })
            assert.match(formatSlotDescription(edited) ?? '', /number/)
            assert.match(buildSlotTooltip(edited), /number/)
        })

        it('distinguishes a domain named date from a date value in the tree and tooltip', () => {
            const target = { label: '时间', role: 'time', targetType: 'date' }
            const basic = { label: '时间', role: 'time', valueType: 'date' as const }
            assert.notStrictEqual(formatSlotDescription(target), formatSlotDescription(basic))
            assert.match(formatSlotDescription(basic) ?? '', /日期/)
            assert.match(buildSlotTooltip({ ...target, ...basic }), /基本值类型.*日期.*date/)
        })

        it('can require explicit null and then clear only the basic value constraint', () => {
            const slot = { role: 'note', label: '备注', targetType: 'concept', multiplicity: '1', ankiField: 'Back' }
            const requireNull = { ...slot, valueType: 'null' as const }
            const [edited] = updateSlotInList([slot], 'note', requireNull)
            assert.deepStrictEqual(edited, {
                role: 'note', label: '备注', targetType: 'concept', valueType: 'null', multiplicity: '1', ankiField: 'Back',
            })

            const clear = { ...edited, valueType: undefined }
            assert.deepStrictEqual(updateSlotInList([edited], 'note', clear), [slot])
            assert.strictEqual(edited.valueType, 'null')
        })

        it('updates and removes slots in-place while preserving order and metadata', () => {
            const valid = new Set(['1', '?', '*', '+'])
            const slots = [
                { role: 'def', label: '定义', ankiField: 'Back' },
                { role: 'ex', label: '例子', targetType: 'concept', multiplicity: '*' },
                { role: 'ce', label: '反例', targetType: 'concept', multiplicity: '1' },
            ]

            const edited = updateSlotInList(slots, 'ex', {
                label: '典型案例',
                targetType: 'theorem',
                multiplicity: 'one',
            })
            assert.deepStrictEqual(
                edited.map(s => s.role),
                ['def', 'ex', 'ce'],
            )
            assert.deepStrictEqual(edited[1], {
                role: 'ex',
                label: '典型案例',
                targetType: 'theorem',
                multiplicity: '1',
            })

            const clearedTarget = updateSlotInList(slots, 'ex', {
                label: '例子',
                targetType: undefined,
                multiplicity: 'many',
            })
            assert.strictEqual('targetType' in clearedTarget[1], false)
            assert.strictEqual(clearedTarget[1].multiplicity, '*')

            const optionalSlot = updateSlotInList(slots, 'ex', {
                label: '可选例子',
                multiplicity: '?',
            })
            assert.strictEqual(optionalSlot[1].multiplicity, '?')

            const atLeastOneSlot = updateSlotInList(slots, 'ex', {
                label: '必有例子',
                multiplicity: '+',
            })
            assert.strictEqual(atLeastOneSlot[1].multiplicity, '+')

            const invalidMultSlot = updateSlotInList(slots, 'ex', {
                label: '非法重数',
                multiplicity: 'invalid',
            })
            assert.strictEqual('multiplicity' in invalidMultSlot[1], false)

            for (const result of [edited[1], clearedTarget[1], optionalSlot[1], atLeastOneSlot[1]]) {
                assert.ok(result.multiplicity && valid.has(result.multiplicity))
                assert.notStrictEqual(result.multiplicity, 'many')
                assert.notStrictEqual(result.multiplicity, 'one')
            }

            const editedWithAnki = updateSlotInList(slots, 'def', {
                label: '精确定义',
                multiplicity: '1',
            })
            assert.strictEqual(editedWithAnki[0].ankiField, 'Back')
            assert.strictEqual(editedWithAnki[0].multiplicity, '1')

            const afterRemove = removeSlotFromList(slots, 'ex')
            assert.deepStrictEqual(
                afterRemove.map(s => s.role),
                ['def', 'ce'],
            )
            assert.strictEqual(slots.length, 3)
        })

        it('exposes full CRUD commands and menu bindings in package.json for builtin & custom types, slots, shelf, and macros', () => {
            const pkgPath = path.resolve(__dirname, '..', '..', 'package.json')
            const pkg = JSON.parse(fs.readFileSync(pkgPath, 'utf8')) as {
                version: string
                contributes: {
                    commands: Array<{ command: string; title: string; icon?: string }>
                    menus: {
                        'view/title': Array<{ command: string; when: string; group?: string }>
                        'view/item/context': Array<{ command: string; when: string; group?: string }>
                    }
                }
            }

            assert.strictEqual(pkg.version, '0.5.2')

            const cmdById = new Map(pkg.contributes.commands.map(c => [c.command, c]))
            assert.strictEqual(cmdById.get('unidit.types.edit')?.title, 'UniDit: 编辑类型')
            assert.strictEqual(cmdById.get('unidit.types.edit')?.icon, '$(edit)')
            assert.strictEqual(cmdById.get('unidit.types.editSlot')?.title, 'UniDit: 编辑槽位')
            assert.strictEqual(cmdById.get('unidit.types.editSlot')?.icon, '$(edit)')
            assert.strictEqual(cmdById.get('unidit.types.resetBuiltins')?.title, 'UniDit: 恢复默认内置类型')
            assert.strictEqual(cmdById.get('unidit.types.resetBuiltins')?.icon, '$(history)')
            assert.strictEqual(cmdById.get('unidit.clearShelf')?.title, 'UniDit: 清空缓存')
            assert.strictEqual(cmdById.get('unidit.clearShelf')?.icon, '$(clear-all)')
            assert.ok(cmdById.get('unidit.macros.add'))
            assert.ok(cmdById.get('unidit.macros.delete'))

            const viewTitle = pkg.contributes.menus['view/title']
            assert.ok(
                viewTitle.some(
                    m =>
                        m.command === 'unidit.types.resetBuiltins' &&
                        m.when === 'view == unidit.types' &&
                        m.group === 'secondary@1',
                ),
            )
            assert.ok(
                viewTitle.some(
                    m =>
                        m.command === 'unidit.clearShelf' &&
                        m.when === 'view == unidit.pinnedShelf' &&
                        m.group === 'secondary@1',
                ),
            )
            assert.ok(
                viewTitle.some(
                    m => m.command === 'unidit.macros.add' && m.when === 'view == unidit.macros',
                ),
            )

            const itemCtx = pkg.contributes.menus['view/item/context']
            const bothTypesWhen = 'view == unidit.types && viewItem =~ /^type:(builtin|custom)$/'
            const slotWhen = 'view == unidit.types && viewItem == typeSlot'

            // Delete type works on BOTH builtin and custom (inline + context menu)
            assert.ok(
                itemCtx.some(
                    m =>
                        m.command === 'unidit.types.delete' &&
                        m.when === bothTypesWhen &&
                        m.group?.startsWith('inline@'),
                ),
            )
            assert.ok(
                itemCtx.some(
                    m =>
                        m.command === 'unidit.types.delete' &&
                        m.when === bothTypesWhen &&
                        !m.group?.startsWith('inline@'),
                ),
            )
            assert.strictEqual(
                itemCtx.some(
                    m => m.command === 'unidit.types.delete' && m.when.includes('viewItem == type:custom'),
                ),
                false,
            )

            // Edit type on BOTH builtin and custom (inline + context menu)
            assert.ok(
                itemCtx.some(
                    m =>
                        m.command === 'unidit.types.edit' &&
                        m.when === bothTypesWhen &&
                        m.group?.startsWith('inline@'),
                ),
            )
            assert.ok(
                itemCtx.some(
                    m =>
                        m.command === 'unidit.types.edit' &&
                        m.when === bothTypesWhen &&
                        !m.group?.startsWith('inline@'),
                ),
            )

            // Edit slot on typeSlot (inline + context menu)
            assert.ok(
                itemCtx.some(
                    m =>
                        m.command === 'unidit.types.editSlot' &&
                        m.when === slotWhen &&
                        m.group?.startsWith('inline@'),
                ),
            )
            assert.ok(
                itemCtx.some(
                    m =>
                        m.command === 'unidit.types.editSlot' &&
                        m.when === slotWhen &&
                        !m.group?.startsWith('inline@'),
                ),
            )

            // Remove slot on typeSlot (inline) AND on type:(builtin|custom) (context menu)
            assert.ok(
                itemCtx.some(
                    m =>
                        m.command === 'unidit.types.removeSlot' &&
                        m.when === slotWhen &&
                        m.group?.startsWith('inline@'),
                ),
            )
            assert.ok(
                itemCtx.some(
                    m =>
                        m.command === 'unidit.types.removeSlot' &&
                        m.when === bothTypesWhen &&
                        !m.group?.startsWith('inline@'),
                ),
            )

            // Delete custom macro
            assert.ok(
                itemCtx.some(
                    m =>
                        m.command === 'unidit.macros.delete' &&
                        m.when === 'view == unidit.macros && viewItem == macro:custom' &&
                        m.group?.startsWith('inline@'),
                ),
            )
        })
    })
})
