import * as assert from 'node:assert'
import { describe, it } from 'node:test'
import { GhostTextEngine } from '../src/ghost/ghostPredictor'
import {
    listAllMacros,
    MacroRegistry,
    normalizeMacroPrefix,
    removeCustomMacroKey,
} from '../src/ghost/macroRegistry'

describe('Module 2: Ghost Text & Smart Macro Expansion', () => {
    describe('MacroRegistry', () => {
        const registry = new MacroRegistry()

        it('should contain all standard preset macros', () => {
            assert.ok(registry.get(';;abs'))
            assert.ok(registry.get(';;task'))
            assert.ok(registry.get(';;ref'))
            assert.ok(registry.get(';;code'))
            assert.ok(registry.get(';;meta'))
            assert.ok(registry.get(';;table'))
            assert.ok(registry.get(';;box'))
        })

        it('should match macro at line suffix', () => {
            const line = 'Here is the summary: ;;abs'
            const match = registry.matchMacro(line)
            assert.ok(match)
            assert.strictEqual(match.macro.prefix, ';;abs')
            assert.strictEqual(match.triggerLength, 5)
            assert.match(match.macro.template, /### Abstract/)
        })

        it('should allow custom macro overrides and additions', () => {
            const custom = new MacroRegistry({
                custom_todo: '- [ ] Priority: Urgent\n- [ ] Context: Unidoc',
            })
            const match = custom.matchMacro(';;custom_todo')
            assert.ok(match)
            assert.match(match.macro.template, /Priority: Urgent/)
        })

        it('lists default + custom macros with source flags and removes custom keys cleanly', () => {
            assert.strictEqual(normalizeMacroPrefix('my_note'), ';;my_note')
            assert.strictEqual(normalizeMacroPrefix(';;my_note'), ';;my_note')

            const customMap = {
                my_note: '> [!NOTE]\n> ',
                ';;abs': 'Custom Abstract Override',
            }
            const all = listAllMacros(customMap)
            const myNote = all.find(m => m.prefix === ';;my_note')
            assert.ok(myNote)
            assert.strictEqual(myNote.isCustom, true)
            assert.strictEqual(myNote.rawKey, 'my_note')

            const abs = all.find(m => m.prefix === ';;abs')
            assert.ok(abs)
            assert.strictEqual(abs.isCustom, true)
            assert.strictEqual(abs.template, 'Custom Abstract Override')

            const task = all.find(m => m.prefix === ';;task')
            assert.ok(task)
            assert.strictEqual(task.isCustom, false)

            const removed = removeCustomMacroKey(customMap, ';;my_note')
            assert.deepStrictEqual(removed, { ';;abs': 'Custom Abstract Override' })
            assert.strictEqual('my_note' in customMap, true)
        })
    })

    describe('GhostTextEngine Inline Prediction', () => {
        const engine = new GhostTextEngine()

        it('should predict complete template when typing ;;task', () => {
            const line = ';;task'
            const pred = engine.predict(line, line.length)
            assert.ok(pred)
            assert.strictEqual(pred.source, 'macro')
            assert.match(pred.text, /Task[\s\S]*Assignee/)
            assert.deepStrictEqual(pred.replaceRange, { startColumn: 0, endColumn: 6 })
        })

        it('should predict partial macro prefix like ;;a', () => {
            const line = ';;a'
            const pred = engine.predict(line, line.length)
            assert.ok(pred)
            assert.strictEqual(pred.source, 'macro')
            assert.match(pred.text, /### Abstract/)
            assert.deepStrictEqual(pred.replaceRange, { startColumn: 0, endColumn: 3 })
        })

        it('should predict section headings for scientific paper drafting', () => {
            const introPred = engine.predict('## Intro', 8)
            assert.ok(introPred)
            assert.strictEqual(introPred.text, 'duction & Problem Formulation')

            const methPred = engine.predict('## Meth', 7)
            assert.ok(methPred)
            assert.strictEqual(methPred.text, 'odology & Theoretical Framework')

            const evalPred = engine.predict('## Eval', 7)
            assert.ok(evalPred)
            assert.strictEqual(evalPred.text, 'erimental Evaluation & Benchmark')
        })

        it('should predict math formula block when typing $$', () => {
            const mathPred = engine.predict('$$', 2)
            assert.ok(mathPred)
            assert.strictEqual(mathPred.source, 'ai_predict')
            assert.match(mathPred.text, /\\begin\{aligned\}/)
        })

        it('should predict code block when typing ```ts', () => {
            const codePred = engine.predict('```ts', 5)
            assert.ok(codePred)
            assert.strictEqual(codePred.source, 'ai_predict')
            assert.match(codePred.text, /export interface/)
        })

        it('should predict analytical continuations after discourse markers', () => {
            const discourse1 = 'In contrast to '
            const pred1 = engine.predict(discourse1, discourse1.length)
            assert.ok(pred1)
            assert.match(pred1.text, /standalone IDE approaches/)

            const discourse2 = 'Specifically, '
            const pred2 = engine.predict(discourse2, discourse2.length)
            assert.ok(pred2)
            assert.match(pred2.text, /indexes all graph and literature entities/)
        })
    })
})
