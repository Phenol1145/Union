import * as assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import type { QuickPickItem } from 'vscode'
import { configureSlots } from '../src/types/slotEditor'
import { parseSlotSpecs, type UnionTypeSlot } from '../src/types/typeHelpers'

// Drive the same picks as the command palette without loading the VS Code host.
function prompts(...steps: (string | RegExp | undefined)[]) {
    return {
        async showQuickPick<T extends QuickPickItem>(items: readonly T[]) {
            assert.ok(steps.length, 'Unexpected prompt')
            const step = steps.shift()
            if (step === undefined) return undefined
            const item = items.find(i => typeof step === 'string' ? i.label === step : step.test(i.label))
            assert.ok(item, `Missing option ${step} among ${items.map(i => i.label).join(', ')}`)
            return item
        },
        async showInputBox() {
            const input = steps.shift()
            return typeof input === 'string' ? input : undefined
        },
    }
}

describe('Slot settings', () => {
    const types = [{ id: 'date', name: '纪念日', slots: [] }]
    const original: UnionTypeSlot = {
        role: 'note', label: '备注', targetType: 'unknown', valueType: 'text', multiplicity: '1', ankiField: 'Back',
    }

    for (const [label, valueType] of [
        ['文本', 'text'], ['整数', 'integer'], ['实数', 'number'],
        ['布尔值', 'boolean'], ['日期', 'date'], ['显式空值', 'null'],
    ]) {
        it(`assigns ${valueType} independently of a domain named date`, async () => {
            const ui = prompts('基本值类型', label, '目标领域类型', '纪念日', '重数', /恰好/, /^保存/)
            assert.deepEqual(await configureSlots(ui, parseSlotSpecs('Day'), types), [
                { role: 'day', label: 'Day', targetType: 'date', valueType, multiplicity: '1' },
            ])
        })
    }

    it('clears a constraint without losing an unknown target, order or Anki field', async () => {
        const ui = prompts('基本值类型', '不限', /^保存/)
        const before = parseSlotSpecs('Title')
        assert.deepEqual(await configureSlots(ui, [...before, original], types, 'note'), [
            { role: 'title', label: 'Title' },
            { role: 'note', label: '备注', targetType: 'unknown', multiplicity: '1', ankiField: 'Back' },
        ])
        assert.equal(original.valueType, 'text')
    })

    it('renames a legacy slot without assigning a basic type or an implicit multiplicity', async () => {
        const ui = prompts('槽位名称', '  Due date  ', /^保存/)
        assert.deepEqual(await configureSlots(ui, parseSlotSpecs('Day:date'), types), [
            { role: 'day', label: 'Due date', targetType: 'date' },
        ])
    })

    it('does not request a write after reverting an existing slot to its original settings', async () => {
        const ui = prompts('基本值类型', '整数', '基本值类型', '文本', /^保存/)
        assert.equal(await configureSlots(ui, [original], types, 'note'), undefined)
    })

    it('can remove the domain and count constraints without clearing the chosen value type', async () => {
        const ui = prompts('目标领域类型', '不限', '重数', '不限', /^保存/)
        assert.deepEqual(await configureSlots(ui, [original], types, 'note'), [
            { role: 'note', label: '备注', valueType: 'text', ankiField: 'Back' },
        ])
    })

    it('keeps only the changes made to selected slots in a batch', async () => {
        const ui = prompts('Day', '基本值类型', '日期', /^完成/, /^保存/)
        assert.deepEqual(await configureSlots(ui, parseSlotSpecs('Title，Day:date:?'), types), [
            { role: 'title', label: 'Title' },
            { role: 'day', label: 'Day', targetType: 'date', multiplicity: '?', valueType: 'date' },
        ])
    })

    it('does not expose partial changes if Esc cancels any of the fields', async () => {
        for (const field of ['基本值类型', '目标领域类型', '重数', '槽位名称']) {
            const ui = prompts('基本值类型', '日期', field, undefined)
            assert.equal(await configureSlots(ui, [original], types), undefined)
            assert.equal(original.valueType, 'text')
        }
    })

    it('cancelling the batch after editing one slot leaves all drafts untouched', async () => {
        const ui = prompts('备注', '基本值类型', '整数', /^完成/, undefined)
        assert.equal(await configureSlots(ui, [...parseSlotSpecs('Title'), original], types), undefined)
        assert.equal(original.valueType, 'text')
    })

    it('allows an empty new type without prompting for a slot', async () => {
        assert.deepEqual(await configureSlots(prompts(), [], types), [])
    })
})
