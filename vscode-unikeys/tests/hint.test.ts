import * as assert from 'node:assert'
import { describe, it } from 'node:test'
import { assignHintCodes, generate2LetterCodes, HintStateMachine, scanVisibleAnchors } from '../src/hint/hintEngine'

describe('Hint Jump Navigation (2-Letter Homerow Jump, migrated from Unidit)', () => {
    describe('generate2LetterCodes', () => {
        it('should generate 2-letter codes with 100% uniqueness and zero collision', () => {
            const codes = generate2LetterCodes()
            assert.strictEqual(codes.length >= 676, true, `Generated ${codes.length} codes, expected >= 676`)

            const set = new Set<string>()
            for (const c of codes) {
                assert.strictEqual(c.length, 2, `Code "${c}" must be exactly 2 characters`)
                assert.match(c, /^[a-z]{2}$/, `Code "${c}" must consist of two lowercase letters`)
                assert.strictEqual(set.has(c), false, `Collision detected: duplicate code "${c}"`)
                set.add(c)
            }
        })

        it('should prioritize homerow pairs first for frictionless typing', () => {
            const codes = generate2LetterCodes()
            const homerowLetters = new Set(['a', 's', 'd', 'f', 'j', 'k', 'l', 'g', 'h'])

            // 前 20 个飞梭编码应当全由双手主行键构成
            for (let i = 0; i < 20; i++) {
                const [c1, c2] = codes[i].split('')
                assert.ok(homerowLetters.has(c1), `First letter of code "${codes[i]}" is not in homerow`)
                assert.ok(homerowLetters.has(c2), `Second letter of code "${codes[i]}" is not in homerow`)
            }
        })
    })

    describe('scanVisibleAnchors & assignHintCodes', () => {
        it('should extract word boundaries, camelCase transitions and symbols from lines', () => {
            const sampleLines = [
                { line: 0, text: 'const attentionWeight = calculateMatrix(vectorA, vectorB);' },
                { line: 1, text: 'See [[unidataset://graphs/transformer#node=root]] for details.' },
            ]

            const anchors = scanVisibleAnchors(sampleLines, { line: 0, character: 0 })
            assert.ok(anchors.length >= 8, `Found ${anchors.length} anchors, expected >= 8`)

            // 检查 anchors 是否按距离递增排序
            for (let i = 1; i < anchors.length; i++) {
                assert.ok(anchors[i].weight >= anchors[i - 1].weight)
            }

            const assigned = assignHintCodes(anchors)
            assert.strictEqual(assigned.length, anchors.length)

            const codeSet = new Set(assigned.map(t => t.code))
            assert.strictEqual(codeSet.size, assigned.length, 'Assigned hint codes must be completely unique')
        })
    })

    describe('HintStateMachine keystroke state machine', () => {
        it('should handle two-stroke key feed sequence seamlessly', () => {
            const targets = [
                { line: 1, character: 5, weight: 10, code: 'as' },
                { line: 2, character: 12, weight: 20, code: 'ad' },
                { line: 3, character: 8, weight: 30, code: 'jk' },
            ]
            const sm = new HintStateMachine(targets)

            // 第 1 击：输入 'a'
            const step1 = sm.feed('a')
            assert.strictEqual(step1.status, 'pending')
            assert.strictEqual(step1.buffer, 'a')
            assert.strictEqual(step1.candidates.length, 2)
            assert.deepStrictEqual(step1.candidates.map(c => c.code), ['as', 'ad'])

            // 第 2 击：输入 'd'，全匹配 'ad'
            const step2 = sm.feed('d')
            assert.strictEqual(step2.status, 'matched')
            assert.strictEqual(step2.buffer, 'ad')
            assert.ok(step2.target)
            assert.strictEqual(step2.target.line, 2)
            assert.strictEqual(step2.target.character, 12)
        })

        it('should return miss when first key does not match any code', () => {
            const targets = [
                { line: 1, character: 5, weight: 10, code: 'as' },
            ]
            const sm = new HintStateMachine(targets)
            const result = sm.feed('z')
            assert.strictEqual(result.status, 'miss')
            assert.strictEqual(result.candidates.length, 0)
        })

        it('should return miss when second key diverges from available candidates', () => {
            const targets = [
                { line: 1, character: 5, weight: 10, code: 'as' },
            ]
            const sm = new HintStateMachine(targets)

            const step1 = sm.feed('a')
            assert.strictEqual(step1.status, 'pending')

            const step2 = sm.feed('k')
            assert.strictEqual(step2.status, 'miss')
        })
    })
})
