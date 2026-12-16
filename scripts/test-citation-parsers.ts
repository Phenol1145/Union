/**
 * 解析层自检测试：node scripts/test-citation-parsers.ts
 * 纯本地、无网络（在线抓取只测纯解析函数，不测 fetch）。
 */
import { parseBibtex, bibtexToSource, looksLikeBibtex, stripTex, parseAuthor } from '../src/services/citation/bibtex'
import { parseRis, risToSource, looksLikeRis } from '../src/services/citation/ris'
import { parseCslJson, cslToSource, looksLikeCslJson } from '../src/services/citation/csl'
import { parseCrossRefWork, parseArxivFeed, extractDoi, normalizeDoi, normalizeArxivId } from '../src/services/citation/fetch'
import { shortCitation } from '../src/services/citation/types'

let failures = 0
function check(name: string, ok: boolean, detail = '') {
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${detail ? '  — ' + detail : ''}`)
  if (!ok) failures++
}
function eq(name: string, actual: unknown, expected: unknown) {
  const ok = JSON.stringify(actual) === JSON.stringify(expected)
  check(name, ok, ok ? '' : `expected=${JSON.stringify(expected)} actual=${JSON.stringify(actual)}`)
}

let seq = 0
const makeId = () => `test-${++seq}`

// ---------- BibTeX ----------

const BIB = `
@comment{ignored}
@string{J = "Some Journal"}
@article{rudin1976,
  author  = {Rudin, Walter},
  title   = {Principles of Mathematical {Analysis}},
  journal = {McGraw--Hill},
  year    = {1976},
  doi     = {10.1000/xyz123},
  note    = {3rd ed.}
}
@inproceedings{attention2017,
  author = {Vaswani, Ashish and Shazeer, Noam and Parmar, Niki},
  title  = {Attention Is All You Need},
  booktitle = {NeurIPS},
  year   = {2017}
}
@misc{knuthwebsite,
  author = {Knuth, Donald E.},
  title  = {{\\TeX} jokes and $\\alpha$--stuff},
  howpublished = {\\\\url{https://example.com}},
  year   = {2020}
}
@book{doe2021, title="Quoted {Title} Book", author={Jane Doe and John Smith}, publisher="PUB", year=2021}
`

const bibEntries = parseBibtex(BIB)
check('bibtex: 解析 4 条（comment/string 忽略）', bibEntries.length === 4, `got ${bibEntries.length}`)
const rudin = bibtexToSource(bibEntries[0], makeId)
eq('bibtex: article 类型映射', rudin.type, 'article')
eq('bibtex: title 剥壳', rudin.title, 'Principles of Mathematical Analysis')
eq('bibtex: author 逗号式', rudin.authors[0], { family: 'Rudin', given: 'Walter', full: 'Rudin, Walter' })
eq('bibtex: year', rudin.year, 1976)
eq('bibtex: doi', rudin.doi, '10.1000/xyz123')
eq('bibtex: 连接号 -- → –', rudin.venue, 'McGraw–Hill')

const attn = bibtexToSource(bibEntries[1], makeId)
eq('bibtex: conference 映射', attn.type, 'conference')
eq('bibtex: 三位作者 and 分割', attn.authors.length, 3)
eq('bibtex: 第二作者', attn.authors[1].family, 'Shazeer')

const knuth = bibtexToSource(bibEntries[2], makeId)
check('bibtex: TeX 符号剥壳', knuth.title.includes('jokes'), knuth.title)
check('bibtex: α 保留', knuth.title.includes('α'), knuth.title)
eq('bibtex: 连接号在 title', knuth.title.includes('–stuff'), true)

const doe = bibtexToSource(bibEntries[3], makeId)
eq('bibtex: 引号取值+剥壳', doe.title, 'Quoted Title Book')
eq('bibtex: 两位作者', doe.authors.length, 2)
eq('bibtex: book 映射', doe.type, 'book')
eq('bibtex: 裸数字 year', doe.year, 2021)

eq('stripTex: 花括号+空格规范化', stripTex('{Hello}   World'), 'Hello World')
// 音符输出是组合字符序列（e + U+0301），统一 NFC 后比较
check('stripTex: 音符', stripTex("{\\'e}t{\\'e}").normalize('NFC') === 'été', stripTex("{\\'e}t{\\'e}"))
eq('parseAuthor: 非逗号式取末词为姓', parseAuthor('Donald E. Knuth').family, 'Knuth')
eq('looksLikeBibtex', looksLikeBibtex(BIB), true)

// ---------- RIS ----------

const RIS = `TY  - JOUR
AU  - Rudin, Walter
AU  - Doe, Jane
TI  - Real and Complex Analysis
JF  - McGraw-Hill
PY  - 1987
DO  - 10.1000/abc999
UR  - https://example.org/rudin
N2  - A classic.
ER  -
TY  - THES
AU  - Zhang San
T1  - Some Thesis
PB  - USTC
Y1  - 2024//
ER  -
TY  - CHAP
AU  - Wang Wu
T2  - Handbook of Things
TI  - A Chapter
PY  - 2019
ER  -
`

const risRecords = parseRis(RIS)
check('ris: 3 条记录', risRecords.length === 3, `got ${risRecords.length}`)
const r1 = risToSource(risRecords[0], makeId)
eq('ris: 类型映射 JOUR→article', r1.type, 'article')
eq('ris: 两位作者', r1.authors.length, 2)
eq('ris: author 结构', r1.authors[0].family, 'Rudin')
eq('ris: year', r1.year, 1987)
eq('ris: doi 去前缀', normalizeDoi(r1.doi), '10.1000/abc999')
const r2 = risToSource(risRecords[1], makeId)
eq('ris: THES→thesis', r2.type, 'thesis')
eq('ris: Y1 带斜杠取年份', r2.year, 2024)
const r3 = risToSource(risRecords[2], makeId)
eq('ris: CHAP→chapter', r3.type, 'chapter')
eq('ris: T2 作 venue', r3.venue, 'Handbook of Things')
eq('looksLikeRis', looksLikeRis(RIS), true)

// ---------- CSL-JSON ----------

const CSL = JSON.stringify([
  {
    id: 'item1',
    type: 'article-journal',
    title: 'A CSL Article',
    author: [{ family: 'Lovelace', given: 'Ada' }, { literal: 'Grace Hopper' }],
    issued: { 'date-parts': [[1843]] },
    'container-title': 'Scientific Memoirs',
    DOI: '10.0000/lovelace',
    URL: 'https://example.net/a',
  },
])

const cslItems = parseCslJson(CSL)
const c1 = cslToSource(cslItems[0], makeId)
eq('csl: 类型映射', c1.type, 'article')
eq('csl: family/given 作者', c1.authors[0].family, 'Lovelace')
eq('csl: literal 作者', c1.authors[1].full, 'Grace Hopper')
eq('csl: year', c1.year, 1843)
eq('csl: venue', c1.venue, 'Scientific Memoirs')
eq('looksLikeCslJson', looksLikeCslJson(CSL), true)

// ---------- CrossRef 解析（离线样本） ----------

const CROSSREF = {
  message: {
    type: 'journal-article',
    title: ['Attention Is All You Need'],
    author: [{ family: 'Vaswani', given: 'Ashish' }],
    issued: { 'date-parts': [[2017]] },
    'container-title': ['Advances in Neural Information Processing Systems'],
    DOI: '10.48550/arXiv.1706.03762',
    URL: 'https://doi.org/10.48550/arXiv.1706.03762',
    abstract: '<jats:p> The dominant sequence transduction models... </jats:p>',
  },
}
const cr = parseCrossRefWork(CROSSREF, '10.48550/arXiv.1706.03762', makeId)
eq('crossref: 类型映射', cr.type, 'article')
eq('crossref: 单作者', cr.authors.length, 1)
eq('crossref: year', cr.year, 2017)
check('crossref: abstract 去 JATS 标签', !cr.abstract.includes('<jats:'), cr.abstract.slice(0, 40))
eq('extractDoi 从文本提取', extractDoi('见论文 https://doi.org/10.48550/arXiv.1706.03762 。'), '10.48550/arXiv.1706.03762')
eq('normalizeDoi 去前缀', normalizeDoi('doi: 10.1000/XYZ'), '10.1000/XYZ')

// ---------- arXiv 解析（离线样本） ----------

const ARXIV = `<?xml version="1.0" encoding="UTF-8"?>
<feed xmlns="http://www.w3.org/2005/Atom">
  <entry>
    <id>http://arxiv.org/abs/1706.03762v7</id>
    <updated>2023-08-02T00:41:48Z</updated>
    <published>2017-06-12T17:57:34Z</published>
    <title>The dominant sequence transduction models are based on complex
  recurrent or convolutional neural networks</title>
    <summary>The dominant sequence transduction models are based on complex
  recurrent or convolutional neural networks in an encoder-decoder
  configuration.</summary>
    <author><name>Ashish Vaswani</name></author>
    <author><name>Noam Shazeer</name></author>
    <arxiv:comment xmlns:arxiv="http://arxiv.org/schemas/atom">31 pages, 9 figures, NeurIPS 2017</arxiv:comment>
    <arxiv:journal_ref xmlns:arxiv="http://arxiv.org/schemas/atom">NeurIPS 2017</arxiv:journal_ref>
  </entry>
</feed>`

const ax = parseArxivFeed(ARXIV, makeId)
eq('arxiv: 去版本号', ax.arxivId, '1706.03762')
eq('arxiv: preprint 类型', ax.type, 'preprint')
eq('arxiv: 标题归一空格', ax.title.includes('\n'), false)
eq('arxiv: 作者数', ax.authors.length, 2)
eq('arxiv: year', ax.year, 2017)
eq('arxiv: venue 取 journal_ref', ax.venue, 'NeurIPS 2017')
eq('normalizeArxivId', normalizeArxivId('https://arxiv.org/abs/2401.1.12345v2'), '2401.1.12345')

// ---------- 短引用 ----------

eq('shortCitation: 单作者', shortCitation({ authors: [{ family: 'Rudin', given: 'Walter', full: 'Rudin, Walter' }], year: 1976 }), '(Rudin, 1976)')
eq('shortCitation: 多作者', shortCitation({ authors: [{ family: 'Vaswani', given: '', full: '' }, { family: 'Shazeer', given: '', full: '' }], year: 2017 }), '(Vaswani 等, 2017)')
eq('shortCitation: 无年份', shortCitation({ authors: [{ family: 'X', given: '', full: 'X' }], year: null }), '(X, n.d.)')

console.log(failures === 0 ? '\n全部通过' : `\n${failures} 项失败`)
process.exit(failures === 0 ? 0 : 1)
