import * as fs from 'fs'
import * as path from 'path'
import { describe, expect, it } from 'vitest'
import {
    deriveUniqueSlotRole,
    deriveUniqueTypeId,
    normalizeUmtConfig,
    renderNodeTypesEditorHtml,
} from '../src/nodeTypesEditorHtml'
import type { UmtConfigFile } from '../src/volFs'

describe('UniMap 节点类型可视化编辑器（安全规范 / 归一化 / Slug / 命令声明）', () => {
    const sampleConfig: UmtConfigFile = {
        kind: 'unimap.types',
        version: 1,
        types: [
            {
                id: 'concept',
                name: '概念',
                description: '核心概念定义与例证',
                builtin: true,
                slots: [
                    { role: 'definition', label: '定义', targetType: '*', multiplicity: 'one' },
                    { role: 'example', label: '例子', targetType: '*', multiplicity: 'many' },
                ],
            },
            {
                id: 'argument',
                name: '论点',
                slots: [
                    { role: 'claim', label: '主张', targetType: 'concept', multiplicity: 'one' },
                ],
            },
        ],
    }

    it('renderNodeTypesEditorHtml：注入随机 nonce CSP、零内联 on* 事件、零彩色 Emoji、DOMContentLoaded 守卫', () => {
        const nonce = 'test-nonce-abc123XYZ'
        const html = renderNodeTypesEditorHtml({
            nonce,
            initialConfig: sampleConfig,
            filePath: 'UniMap/node-types.umt',
        })

        // 严格 CSP
        expect(html).toContain(
            `content="default-src 'none'; style-src 'nonce-${nonce}' 'unsafe-inline'; script-src 'nonce-${nonce}';"`,
        )
        expect(html).toContain(`<style nonce="${nonce}">`)
        expect(html).toContain(`<script nonce="${nonce}">`)

        // 零内联 on* HTML 事件处理器
        const markupOnly = html.replace(/<script\b[^>]*>[\s\S]*?<\/script>/gi, '')
        expect(markupOnly).not.toMatch(/\son[a-z]+\s*=/i)

        // 零彩色 Unicode Emoji
        expect(html).not.toMatch(/\p{Extended_Pictographic}/u)

        // DOMContentLoaded 就绪保护
        expect(html).toContain("if (document.readyState === 'loading')")
        expect(html).toContain("document.addEventListener('DOMContentLoaded', boot)")

        // 禁止使用 window.confirm
        expect(html).not.toMatch(/\bwindow\.confirm\s*\(|\bconfirm\s*\(/)

        // 关键按钮文案与工具栏存在
        expect(html).toContain('保存并同步画布')
        expect(html).toContain('从 UniDit 导入…')
        expect(html).toContain('提取到 UniDit (.ud)')
        expect(html).toContain('打开 .umt 源码')
        expect(html).toContain('新建类型')

        // 4 个规范 multiplicity 选项
        expect(html).toContain('任意多值 (*)')
        expect(html).toContain('必选单值 (1)')
        expect(html).toContain('可选单值 (?)')
        expect(html).toContain('至少一个 (+)')
    })

    it('renderNodeTypesEditorHtml：对内嵌 JSON 中的 </script> 进行安全转义，防 XSS 逃逸', () => {
        const evilConfig: UmtConfigFile = {
            kind: 'unimap.types',
            version: 1,
            types: [
                {
                    id: 'xss-test',
                    name: '</script><img src=x onerror=alert(1)>',
                    slots: [],
                },
            ],
        }
        const html = renderNodeTypesEditorHtml({
            nonce: 'nonce-xss',
            initialConfig: evilConfig,
        })
        expect(html).not.toContain('</script><img')
        expect(html).toContain('\\u003c/script\\u003e')
    })

    it('normalizeUmtConfig：清洗非法条目、去重 ID/role 并补齐默认字段', () => {
        const normalized = normalizeUmtConfig({
            kind: 'wrong-kind',
            version: 99,
            types: [
                null,
                { id: '', name: '' },
                {
                    id: '  concept  ',
                    name: ' 概念 ',
                    description: '  说明  ',
                    slots: [
                        { role: 'def', label: '定义', targetType: '', multiplicity: 'one' },
                        { role: 'def', label: '重复角色', targetType: 'concept', multiplicity: 'invalid' },
                        { role: '', label: '仅名称' },
                        { role: '', label: '' },
                    ],
                },
                {
                    id: 'concept',
                    name: '重复 ID 概念',
                    slots: [],
                },
            ],
        })

        expect(normalized.kind).toBe('unimap.types')
        expect(normalized.version).toBe(1)
        expect(normalized.types).toHaveLength(2)

        const first = normalized.types[0]
        expect(first.id).toBe('concept')
        expect(first.name).toBe('概念')
        expect(first.description).toBe('说明')
        expect(first.slots).toEqual([
            { role: 'def', label: '定义', targetType: '*', multiplicity: '1' },
            { role: 'def_2', label: '重复角色', targetType: 'concept', multiplicity: '*' },
            { role: 'slot', label: '仅名称', targetType: '*', multiplicity: '*' },
        ])

        const second = normalized.types[1]
        expect(second.id).toBe('concept-2')
        expect(second.name).toBe('重复 ID 概念')
    })

    it('normalizeUmtConfig：兼容旧版 one/many 并原样保留规范基数 1/?/*/+', () => {
        const normalized = normalizeUmtConfig({
            kind: 'unimap.types',
            version: 1,
            types: [
                {
                    id: 'card',
                    name: '卡片',
                    slots: [
                        { role: 'legacy_one', label: '旧单值', targetType: '*', multiplicity: 'one' },
                        { role: 'legacy_many', label: '旧多值', targetType: '*', multiplicity: 'many' },
                        { role: 'exact_one', label: '必选单值', targetType: '*', multiplicity: '1' },
                        { role: 'opt_one', label: '可选单值', targetType: '*', multiplicity: '?' },
                        { role: 'zero_or_more', label: '任意多值', targetType: '*', multiplicity: '*' },
                        { role: 'one_or_more', label: '至少一个', targetType: '*', multiplicity: '+' },
                        { role: 'fallback_default', label: '缺省回退', targetType: '*', multiplicity: 'unknown' },
                    ],
                },
            ],
        })

        expect(normalized.types[0].slots.map(s => [s.role, s.multiplicity])).toEqual([
            ['legacy_one', '1'],
            ['legacy_many', '*'],
            ['exact_one', '1'],
            ['opt_one', '?'],
            ['zero_or_more', '*'],
            ['one_or_more', '+'],
            ['fallback_default', '*'],
        ])
    })

    it('保留六种基本值约束，未指定的槽位不补默认类型', () => {
        const normalized = normalizeUmtConfig({
            types: [{ id: 'record', slots: [
                { role: 'title', label: '标题', valueType: 'text' },
                { role: 'count', label: '计数', valueType: 'integer' },
                { role: 'rate', label: '比率', valueType: 'number' },
                { role: 'ok', label: '核对', valueType: 'boolean' },
                { role: 'due', label: '截止', valueType: 'date', targetType: 'event', multiplicity: '?' },
                { role: 'nil', label: '显式空值', valueType: 'null' },
                { role: 'other', label: '其他' },
            ] }],
        })
        const slots = normalized.types[0].slots
        expect(slots.map(slot => slot.valueType)).toEqual(['text', 'integer', 'number', 'boolean', 'date', 'null', undefined])
        expect(slots[4]).toMatchObject({ targetType: 'event', multiplicity: '?' })
        expect(slots[6]).not.toHaveProperty('valueType')
    })

    it.each([
        { role: 'new', label: '数量错误', valueType: 'integer', multiplicity: '2x' },
        { role: 'new', label: '未知', valueType: 'float' },
        { role: 'new', label: '误填空值', valueType: null },
        { role: 'new', label: '' },
        { role: 'sorry', label: '保留角色' },
        { role: '', label: '无角色' },
        { role: 'due', label: '重复' },
    ])('已有约束的类型不能在保存时静默移除约束或改写角色 $label', (slot) => {
        expect(() => normalizeUmtConfig({
            types: [{ id: 'task', slots: [{ role: 'due', label: '截止', valueType: 'date' }, slot] }],
        })).toThrow()
    })

    it('deriveUniqueTypeId 与 deriveUniqueSlotRole：ASCII slug 化、中文回退与递增去重', () => {
        expect(deriveUniqueTypeId('Paper Note!', [])).toBe('paper-note')
        expect(deriveUniqueTypeId('Paper Note', ['paper-note', 'paper-note-2'])).toBe('paper-note-3')
        expect(deriveUniqueTypeId('中文类型', ['custom-type'])).toBe('custom-type-2')

        expect(deriveUniqueSlotRole('Related Concept', [])).toBe('related_concept')
        expect(deriveUniqueSlotRole('example', ['example', 'example_2'])).toBe('example_3')
        expect(deriveUniqueSlotRole('关联概念', ['slot'])).toBe('slot_2')
    })

    it('nodeTypesEditor.ts 严格在设置 webview.html 之前挂载 onDidReceiveMessage', () => {
        const src = fs.readFileSync(path.resolve(__dirname, '../src/nodeTypesEditor.ts'), 'utf8')
        const receiveIdx = src.indexOf('panel.webview.onDidReceiveMessage(')
        const htmlIdx = src.indexOf('panel.webview.html =')
        expect(receiveIdx).toBeGreaterThan(-1)
        expect(htmlIdx).toBeGreaterThan(receiveIdx)
        expect(src).not.toMatch(/\p{Extended_Pictographic}/u)
    })

    it('package.json 声明 unimap.editNodeTypes 命令、view/title 入口，版本号为 0.6.8', () => {
        const pkg = JSON.parse(
            fs.readFileSync(path.resolve(__dirname, '../package.json'), 'utf8'),
        )
        expect(pkg.version).toBe('0.6.8')

        const cmds = pkg.contributes.commands as Array<{ command: string; title: string; icon?: string }>
        const editCmd = cmds.find(c => c.command === 'unimap.editNodeTypes')
        expect(editCmd).toEqual({
            command: 'unimap.editNodeTypes',
            title: 'UniMap: 编辑节点类型',
            icon: '$(symbol-structure)',
        })

        const viewTitleMenus = pkg.contributes.menus['view/title'] as Array<{
            command?: string
            when?: string
            group?: string
        }>
        const menuEntry = viewTitleMenus.find(
            m => m.command === 'unimap.editNodeTypes' && m.when === 'view == unimap.maps',
        )
        expect(menuEntry).toBeDefined()
    })
})
