import { schemaIds } from './model.js'
import type { EditorType } from '../unidit/sharedTypeValidation.js'
import type { UnionTypeSlot, UnionTypeMultiplicity } from '../unidit/types.js'

// Shared editor IDs are lowercase. Domain and Lean names stay independent.
export const algorithmTemplateIds = {
  Topic: schemaIds.topics,
  AlgorithmProblem: schemaIds.problems,
  Listing: schemaIds.listings,
  Progress: schemaIds.progress,
  Submission: schemaIds.submissions,
}

const ids = algorithmTemplateIds
const text = (role: string, label: string, multiplicity: UnionTypeMultiplicity = '1'): UnionTypeSlot =>
  ({ role, label, targetType: '*', valueType: 'text', multiplicity })
const ref = (role: string, label: string, targetType: string, multiplicity: UnionTypeMultiplicity = '1'): UnionTypeSlot =>
  ({ role, label, targetType, multiplicity })

function record(id: string, name: string, slots: UnionTypeSlot[], summary: string,
  ...extraViews: NonNullable<EditorType['entityViews']>): EditorType {
  return {
    id, name, slots,
    template: { version: 1, fields: slots.map(({ label, ...field }) => field) },
    component: { id: 'builtin.record', version: '1' },
    entityViews: [
      { id: 'summary', label: '摘要', kind: 'source', role: summary },
      { id: 'details', label: '详情', kind: 'table' },
      ...extraViews,
    ],
  }
}

// Save through editor.save in dependency order. Importing this module has no effects.
// The editor checks cardinality, basic values and reference types. The catalog must
// check IDs, membership, links, enum values, URLs, timestamps and difficulty at ingest.
export const algorithmTemplates = [
  record(ids.Topic, '算法主题', [
    text('id', '主题 ID'),
    text('name', '名称'),
  ], 'name'),
  record(ids.AlgorithmProblem, '算法题', [
    text('id', '题目 ID'),
    text('title', '标题'),
    text('statement', '题意', '?'),
    text('input', '输入', '?'),
    text('output', '输出', '?'),
    text('constraints', '约束', '*'),
    ref('topicIds', '算法主题', ids.Topic, '*'),
    ref('variantOf', '原题', ids.AlgorithmProblem, '?'),
  ], 'title', { id: 'statement', label: '题意', kind: 'markdown', role: 'statement' }),
  record(ids.Listing, '平台题目', [
    text('id', '条目 ID'),
    text('site', '平台（codeforces / leetcode / luogu）'),
    text('externalId', '平台题号'),
    ref('problemId', '算法题', ids.AlgorithmProblem),
    text('url', '原题链接'),
    // No union scalar yet. Preserve null, text and non-negative safe integers distinctly.
    { role: 'difficulty', label: '平台难度', targetType: '*', multiplicity: '?' },
    text('contest', '赛事', '?'),
  ], 'externalId'),
  record(ids.Progress, '做题进度', [
    text('accountId', '账号 ID'),
    ref('listingId', '平台题目', ids.Listing),
    text('state', '状态（unattempted / attempted / accepted）'),
    { role: 'review', label: '待复习', targetType: '*', valueType: 'boolean', multiplicity: '1' },
    text('notes', '笔记', '?'),
  ], 'state', { id: 'notes', label: '笔记', kind: 'markdown', role: 'notes' }),
  record(ids.Submission, '提交记录', [
    text('id', '提交 ID'),
    text('accountId', '账号 ID'),
    ref('listingId', '平台题目', ids.Listing),
    text('verdict', '评测结果'),
    text('submittedAt', '提交时间（ISO 8601）'),
    text('language', '语言', '?'),
    text('sourceRef', '源码引用', '?'),
  ], 'verdict'),
]
