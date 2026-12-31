import * as assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import {
  createSampleSeedCatalog,
  isValidPointerRef,
  parseBasicTypedLiteral,
  roundtripTypeEntry,
  validatePointerInput,
  validateSharedTypeEntry,
  validateTypedNativeValue,
  type SharedTypeInstance,
  type SharedTypeSchema,
} from '../src/types/sharedTypeModel'

describe('Shared Type Model: basic values, explicit-null, pointer, composite & no-coercion', () => {
  it('keeps ordered display choices separate from semantic slots and rejects ambiguous or invalid views', () => {
    const entry = {
      id: 'lens', name: '透镜', slots: [{ role: 'f', label: '焦距', valueType: 'number' as const }],
      component: { id: 'builtin.record', version: '1' },
    }
    const math = { id: 'focal', kind: 'math' as const, label: '公式', role: 'f' }
    const views = [math, { id: 'raw', kind: 'source' as const, label: '原文' },
      { id: 'grid', kind: 'table' as const, label: '表格' },
      { id: 'script', kind: 'code' as const, label: '代码', language: 'C++' }]
    const full = { ...entry, entityViews: views }
    assert.equal(validateSharedTypeEntry(full).valid, true)
    assert.deepEqual(roundtripTypeEntry(full), full)
    assert.deepEqual(roundtripTypeEntry({ ...entry, entityViews: [] }).entityViews, [])
    assert.equal(validateSharedTypeEntry({ ...entry, entityViews: Array.from({ length: 16 }, (_, i) =>
      ({ ...math, id: 'v-' + i, label: '名称' + i })) }).valid, true)
    for (const entityViews of [
      null, {}, [null], [math, { ...math, id: 'other' }], [math, { ...math, label: '替代公式' }],
      [{ ...math, label: '' }], [{ ...math, label: ' 公式' }], [{ ...math, label: 'a'.repeat(49) }],
      [{ ...math, role: '' }], [{ ...math, role: 'missing' }], [{ ...math, role: 'sorry' }],
      [{ ...math, kind: 'script' }], [{ ...math, id: 'BAD' }], [{ ...math, id: 'a'.repeat(49) }],
      [{ ...math, language: 'js' }], [{ ...math, kind: 'code', language: 'a b' }],
      [{ ...math, kind: 'code', language: 'a'.repeat(33) }],
      Array.from({ length: 17 }, (_, i) => ({ ...math, id: 'v-' + i, label: '名称' + i })),
    ]) {
      const check = validateSharedTypeEntry({ ...entry, entityViews } as unknown as SharedTypeSchema)
      assert.equal(check.valid, false, JSON.stringify(entityViews))
      assert.ok(check.errors.some(error => error.path.startsWith('entityViews')))
    }
  })

  it('parses all 6 basic value types strictly without silent type coercion', () => {
    // text (string)
    assert.deepEqual(parseBasicTypedLiteral('text', '42'), {
      ok: true,
      valueType: 'text',
      typedValue: '42',
      canonicalText: '42',
    })
    assert.deepEqual(parseBasicTypedLiteral('text', 'true'), {
      ok: true,
      valueType: 'text',
      typedValue: 'true',
      canonicalText: 'true',
    })
    assert.equal(parseBasicTypedLiteral('text', 42).ok, false)

    // integer (int)
    assert.deepEqual(parseBasicTypedLiteral('integer', '0'), {
      ok: true,
      valueType: 'integer',
      typedValue: 0,
      canonicalText: '0',
    })
    assert.deepEqual(parseBasicTypedLiteral('integer', '-42'), {
      ok: true,
      valueType: 'integer',
      typedValue: -42,
      canonicalText: '-42',
    })
    for (const badInt of ['007', '1.5', 'true', '', 'null', '9007199254740992']) {
      assert.equal(parseBasicTypedLiteral('integer', badInt).ok, false, `Should reject integer ${badInt}`)
    }
    assert.equal(validateTypedNativeValue('integer', '42').ok, false)
    assert.equal(validateTypedNativeValue('integer', 1.5).ok, false)

    // number (real)
    assert.deepEqual(parseBasicTypedLiteral('number', '-3.14e2'), {
      ok: true,
      valueType: 'number',
      typedValue: -314,
      canonicalText: '-3.14e2',
    })
    for (const badReal of ['00.5', 'NaN', 'Infinity', '1e-400', '']) {
      assert.equal(parseBasicTypedLiteral('number', badReal).ok, false, `Should reject real ${badReal}`)
    }
    assert.equal(validateTypedNativeValue('number', '3.14').ok, false)

    // boolean (bool)
    assert.deepEqual(parseBasicTypedLiteral('boolean', 'true'), {
      ok: true,
      valueType: 'boolean',
      typedValue: true,
      canonicalText: 'true',
    })
    assert.deepEqual(parseBasicTypedLiteral('boolean', 'false'), {
      ok: true,
      valueType: 'boolean',
      typedValue: false,
      canonicalText: 'false',
    })
    for (const badBool of ['1', '0', 'yes', 'TRUE', '']) {
      assert.equal(parseBasicTypedLiteral('boolean', badBool).ok, false, `Should reject boolean ${badBool}`)
    }
    assert.equal(validateTypedNativeValue('boolean', 1).ok, false)

    // date
    assert.deepEqual(parseBasicTypedLiteral('date', '2026-12-22'), {
      ok: true,
      valueType: 'date',
      typedValue: '2026-12-22',
      canonicalText: '2026-12-22',
    })
    for (const badDate of ['2026-02-30', '0000-01-01', '2026/12/22', '2026-12-22T00:00:00Z']) {
      assert.equal(parseBasicTypedLiteral('date', badDate).ok, false, `Should reject date ${badDate}`)
    }

    // explicit-null
    assert.deepEqual(parseBasicTypedLiteral('null', 'null'), {
      ok: true,
      valueType: 'null',
      typedValue: null,
      canonicalText: 'null',
    })
    for (const badNull of ['', 'undefined', 'nil', 'NULL']) {
      assert.equal(parseBasicTypedLiteral('null', badNull).ok, false, `Should reject null ${badNull}`)
    }
    assert.equal(validateTypedNativeValue('null', undefined).ok, false)
    assert.equal(validateTypedNativeValue('null', '').ok, false)
    assert.deepEqual(validateTypedNativeValue('null', null), { ok: true, value: null })
  })

  it('validates standalone pointers and authorized instance reuse without target/valueType mismatch', () => {
    assert.equal(isValidPointerRef('ptr:vault/concept-1'), true)
    assert.equal(isValidPointerRef('unimap://doc/a.um?node=n1'), true)
    assert.equal(isValidPointerRef('unidataset://tables/t1#cell:r1:c1'), true)
    assert.equal(isValidPointerRef('M1@1'), true)
    assert.equal(isValidPointerRef('../escape'), false)
    assert.equal(isValidPointerRef('  '), false)

    const instances: SharedTypeInstance[] = [
      {
        id: 'M1@1',
        typeId: 'Torsion',
        valueType: 'integer',
        label: 'Torsion M1',
        reason: '已授权的 Torsion @1',
        preview: '{"angle":-4500}',
        pointerId: 'ptr:torsion/M1',
      },
    ]

    assert.equal(
      validatePointerInput({ kind: 'ref', instanceId: 'M1@1' }, { targetType: 'Torsion', valueType: 'integer' }, instances).ok,
      true,
    )
    assert.equal(
      validatePointerInput({ kind: 'ref', instanceId: 'M1@1' }, { targetType: 'Concept', valueType: 'integer' }, instances).ok,
      false,
    )
    assert.equal(
      validatePointerInput({ kind: 'ref', instanceId: 'M1@1' }, { targetType: 'Torsion', valueType: 'text' }, instances).ok,
      false,
    )
    assert.equal(
      validatePointerInput({ kind: 'ref', instanceId: 'M1@1', value: 'hack' }, { targetType: 'Torsion' }, instances).ok,
      false,
    )
  })

  it('validates composite types, error localization, domain date vs scalar date, and lossless roundtrip', () => {
    const [concept, observation] = createSampleSeedCatalog()
    const composite: SharedTypeSchema = {
      ...observation,
      component: { id: 'builtin.report', version: '1' },
      badgeColor: '#3b82f6',
      edgeStyle: 'dashed',
      slots: [
        ...observation.slots,
        { role: 'anniversary', label: '纪念日', targetType: 'date', multiplicity: '?' },
      ],
      template: {
        version: 1,
        fields: [
          ...observation.slots.map(s => ({
            role: s.role,
            targetType: s.targetType ?? '*',
            multiplicity: s.multiplicity ?? '*',
            ...(s.valueType !== undefined ? { valueType: s.valueType } : {}),
            ...(s.input !== undefined ? { input: s.input } : {}),
          })),
          { role: 'anniversary', targetType: 'date', multiplicity: '?' },
        ],
      },
    }

    const okRes = validateSharedTypeEntry(composite, { catalog: [concept, observation] })
    assert.equal(okRes.valid, true)
    assert.equal(okRes.invalid, false)

    const roundtripped = roundtripTypeEntry(composite, { normalizeMultiplicities: true })
    assert.deepEqual(roundtripped, composite)
    // Domain named "date" retains valueType: undefined (no silent coercion to scalar date)
    const anniv = roundtripped.slots.find(s => s.role === 'anniversary')
    assert.equal(anniv?.targetType, 'date')
    assert.equal(anniv?.valueType, undefined)
    // Explicit-null retains valueType: 'null'
    const nullable = roundtripped.slots.find(s => s.role === 'nullable_note')
    assert.equal(nullable?.valueType, 'null')
    assert.deepEqual(nullable?.input, { kind: 'value', value: 'null' })

    // Localized error check: reserved role 'sorry' and invalid integer literal on separate slots
    const broken: SharedTypeSchema = {
      id: 'broken',
      name: '错误示例',
      slots: [
        { role: 'sorry', label: '保留名', targetType: '*' },
        { role: 'num', label: '计数', valueType: 'integer', input: { kind: 'value', value: '1.5' } },
      ],
      component: { id: 'builtin.table', version: '1' },
    }
    const errRes = validateSharedTypeEntry(broken, { catalog: [concept] })
    assert.equal(errRes.valid, false)
    assert.match(errRes.slots[0], /sorry/)
    assert.match(errRes.slots[1], /整数/)
    assert.match(errRes.component, /组件与当前字段不匹配/)
  })
})
