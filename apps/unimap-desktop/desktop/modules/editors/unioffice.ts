import JSZip from 'jszip'
import type { SubpluginApi, SubpluginModule } from '../../adapters/types'
import {
  createEditorsHostBridge,
  localEditorStorage,
  safeDigest,
  safeTextDigest,
  sanitizeEditorError,
  type EditorsHostBridge,
} from './shared'

export type UniOfficeInputFormat = 'docx' | 'xlsx' | 'pptx' | 'pdf' | 'md' | 'csv' | 'udoc'
export type UniOfficeExportFormat = 'md' | 'txt' | 'csv' | 'json' | 'udoc' | 'html'

export interface UniOfficeSheet {
  name: string
  rows: string[][]
  hasFormulas: boolean
}

export interface UniOfficeSlide {
  index: number
  title: string
  bullets: string[]
  notes?: string
}

export interface UniOfficeFeatures {
  readonly hasTables: boolean
  readonly hasDrawingsOrImages: boolean
  readonly hasCommentsOrRevisions: boolean
  readonly hasMultiSheet: boolean
  readonly hasFormulas: boolean
  readonly hasSpeakerNotes: boolean
  readonly hasFixedPageLayout: boolean
  readonly hasLiveBlocks: boolean
  readonly hasRichStyles: boolean
}

export interface UniOfficeDocumentState {
  readonly docId: string
  readonly fileName: string
  readonly format: UniOfficeInputFormat
  readonly title: string
  readonly summary: string
  readonly rawText: string
  readonly headings: readonly { readonly level: number; readonly text: string }[]
  readonly paragraphs: readonly string[]
  readonly sheets: readonly UniOfficeSheet[]
  readonly slides: readonly UniOfficeSlide[]
  readonly pageCount: number
  readonly features: UniOfficeFeatures
  readonly revision: number
  readonly dirty: boolean
  readonly sourceSha256: string
  readonly currentSha256: string
  readonly workspaceId: string
  readonly offlineCached: boolean
  readonly updatedAt: number
}

export interface UniOfficeLossyAssessment {
  readonly sourceFormat: UniOfficeInputFormat
  readonly targetFormat: UniOfficeExportFormat
  readonly isLossy: boolean
  readonly severity: 'none' | 'warning' | 'high'
  readonly requiresConfirmation: boolean
  readonly lostFeatures: readonly string[]
  readonly warnings: readonly string[]
  readonly promptMessage: string
}

export interface UniOfficeExportArtifact {
  readonly fileName: string
  readonly mimeType: string
  readonly content: string
  readonly sha256: string
  readonly provenance: {
    readonly docId: string
    readonly sourceFileName: string
    readonly sourceFormat: UniOfficeInputFormat
    readonly targetFormat: UniOfficeExportFormat
    readonly sourceSha256: string
    readonly revision: number
    readonly workspaceId: string
    readonly offlineMode: boolean
  }
}

export type UniOfficeExportResult =
  | {
      readonly exported: false
      readonly confirmationRequired: true
      readonly assessment: UniOfficeLossyAssessment
    }
  | {
      readonly exported: true
      readonly confirmationRequired: false
      readonly assessment: UniOfficeLossyAssessment
      readonly artifact: UniOfficeExportArtifact
    }

const STORAGE_DOCS_KEY = 'unioffice.docs.v1'
const STORAGE_DRAFTS_KEY = 'unioffice.drafts.v1'

function decodeXmlEntities(str: string): string {
  return str
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'")
}

function escapeXml(str: string): string {
  return String(str ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&apos;')
}

function encodeUtf8(str: string): Uint8Array {
  return new TextEncoder().encode(str)
}

function decodeUtf8(bytes: Uint8Array): string {
  return new TextDecoder('utf-8', { fatal: false }).decode(bytes)
}

function toUint8Array(data: Uint8Array | ArrayBuffer | string): Uint8Array {
  if (typeof data === 'string') return encodeUtf8(data)
  if (data instanceof Uint8Array) return data
  return new Uint8Array(data)
}

function bytesDigest(bytes: Uint8Array): string {
  let acc = ''
  for (let i = 0; i < bytes.length; i++) {
    acc += String.fromCharCode(bytes[i]!)
  }
  return safeTextDigest(acc)
}

export function inferOfficeFormat(fileName: string): UniOfficeInputFormat | null {
  const lower = fileName.trim().toLowerCase()
  if (lower.endsWith('.docx') || lower.endsWith('.doc') || lower.endsWith('.odt')) return 'docx'
  if (lower.endsWith('.xlsx') || lower.endsWith('.xls') || lower.endsWith('.ods')) return 'xlsx'
  if (lower.endsWith('.pptx') || lower.endsWith('.ppt') || lower.endsWith('.odp')) return 'pptx'
  if (lower.endsWith('.pdf')) return 'pdf'
  if (lower.endsWith('.md') || lower.endsWith('.markdown')) return 'md'
  if (lower.endsWith('.csv') || lower.endsWith('.tsv')) return 'csv'
  if (lower.endsWith('.udoc') || lower.endsWith('.unidoc')) return 'udoc'
  return null
}

function parseCsvRows(text: string): string[][] {
  const lines = text.replace(/\r\n/g, '\n').replace(/\r/g, '\n').split('\n')
  const rows: string[][] = []
  for (const line of lines) {
    if (!line.trim()) continue
    const sep = line.includes('\t') && !line.includes(',') ? '\t' : ','
    rows.push(line.split(sep).map(c => c.trim()))
  }
  return rows.length > 0 ? rows : [['']]
}

async function parseDocxZip(bytes: Uint8Array, fileName: string): Promise<{
  title: string
  headings: { level: number; text: string }[]
  paragraphs: string[]
  features: UniOfficeFeatures
}> {
  const zip = await JSZip.loadAsync(bytes)
  const docFile = zip.file('word/document.xml')
  if (!docFile) {
    throw new Error(`无效的 DOCX 归档（缺少 word/document.xml）: ${fileName}`)
  }
  const xml = await docFile.async('string')
  const paragraphs: string[] = []
  const headings: { level: number; text: string }[] = []

  const pMatches = xml.match(/<w:p\b[^>]*>([\s\S]*?)<\/w:p>/g) ?? []
  for (const pXml of pMatches) {
    const tMatches = pXml.match(/<w:t\b[^>]*>([\s\S]*?)<\/w:t>/g) ?? []
    const text = decodeXmlEntities(tMatches.map(t => t.replace(/<[^>]+>/g, '')).join('').trim())
    if (!text) continue
    const styleMatch = pXml.match(/<w:pStyle\b[^>]*w:val="([^"]*)"/)
    if (styleMatch) {
      const hm = styleMatch[1]!.toLowerCase().match(/heading(\d)|标题(\d)/)
      if (hm) {
        const level = Math.min(6, Math.max(1, Number(hm[1] || hm[2] || 1)))
        headings.push({ level, text })
      }
    }
    paragraphs.push(text)
  }

  const hasTables = /<w:tbl\b/.test(xml)
  const hasDrawingsOrImages = /<w:drawing\b|<w:pict\b/.test(xml) || zip.file(/^word\/media\//).length > 0
  const hasCommentsOrRevisions =
    /<w:(?:ins|del|commentRangeStart)\b/.test(xml) || Boolean(zip.file('word/comments.xml'))
  const hasRichStyles = /<w:(?:rPr|pPr|b|i|color|sz)\b/.test(xml)

  return {
    title: headings[0]?.text || paragraphs[0]?.slice(0, 60) || fileName,
    headings,
    paragraphs: paragraphs.length > 0 ? paragraphs : ['(空 DOCX 文档)'],
    features: {
      hasTables,
      hasDrawingsOrImages,
      hasCommentsOrRevisions,
      hasMultiSheet: false,
      hasFormulas: false,
      hasSpeakerNotes: false,
      hasFixedPageLayout: false,
      hasLiveBlocks: false,
      hasRichStyles,
    },
  }
}

async function parseXlsxZip(bytes: Uint8Array, fileName: string): Promise<{
  title: string
  sheets: UniOfficeSheet[]
  features: UniOfficeFeatures
}> {
  const zip = await JSZip.loadAsync(bytes)
  const sheetPaths = Object.keys(zip.files)
    .filter(n => /^xl\/worksheets\/sheet\d+\.xml$/.test(n) && !zip.files[n]!.dir)
    .sort((a, b) => {
      const na = Number(a.match(/sheet(\d+)\.xml/)?.[1] ?? 0)
      const nb = Number(b.match(/sheet(\d+)\.xml/)?.[1] ?? 0)
      return na - nb
    })

  if (sheetPaths.length === 0) {
    throw new Error(`无效的 XLSX 归档（缺少工作表）: ${fileName}`)
  }

  const sharedStrings: string[] = []
  const ssFile = zip.file('xl/sharedStrings.xml')
  if (ssFile) {
    const ssXml = await ssFile.async('string')
    const siMatches = ssXml.match(/<si\b[^>]*>([\s\S]*?)<\/si>/g) ?? []
    for (const si of siMatches) {
      const tMatches = si.match(/<t\b[^>]*>([\s\S]*?)<\/t>/g) ?? []
      sharedStrings.push(decodeXmlEntities(tMatches.map(t => t.replace(/<[^>]+>/g, '')).join('')))
    }
  }

  const sheetNames: string[] = []
  const wbFile = zip.file('xl/workbook.xml')
  if (wbFile) {
    const wbXml = await wbFile.async('string')
    const matches = wbXml.match(/<sheet\b[^>]*>/g) ?? []
    for (const tag of matches) {
      const nm = tag.match(/name="([^"]*)"/)
      if (nm?.[1]) sheetNames.push(decodeXmlEntities(nm[1]))
    }
  }

  const sheets: UniOfficeSheet[] = []
  let anyFormula = false
  for (let i = 0; i < sheetPaths.length; i++) {
    const xml = await zip.file(sheetPaths[i]!)!.async('string')
    const rows: string[][] = []
    let sheetHasFormula = false
    const rowMatches = xml.match(/<row\b[^>]*>([\s\S]*?)<\/row>/g) ?? []
    for (const rowXml of rowMatches) {
      const cellMatches = rowXml.match(/<c\b[^>]*>([\s\S]*?)<\/c>/g) ?? []
      const rowData: string[] = []
      for (const cellXml of cellMatches) {
        const fMatch = cellXml.match(/<f\b[^>]*>([\s\S]*?)<\/f>/)
        if (fMatch && fMatch[1]!.trim()) {
          sheetHasFormula = true
          anyFormula = true
          rowData.push(`=${decodeXmlEntities(fMatch[1]!.trim())}`)
        } else if (cellXml.includes('t="s"')) {
          const vMatch = cellXml.match(/<v>(\d+)<\/v>/)
          rowData.push(vMatch ? (sharedStrings[Number(vMatch[1])] ?? '') : '')
        } else if (cellXml.includes('t="inlineStr"')) {
          const tMatch = cellXml.match(/<t\b[^>]*>([\s\S]*?)<\/t>/)
          rowData.push(tMatch ? decodeXmlEntities(tMatch[1]!) : '')
        } else {
          const vMatch = cellXml.match(/<v>([\s\S]*?)<\/v>/)
          rowData.push(vMatch ? decodeXmlEntities(vMatch[1]!) : '')
        }
      }
      if (rowData.length > 0) rows.push(rowData)
    }
    sheets.push({
      name: sheetNames[i] ?? `Sheet${i + 1}`,
      rows: rows.length > 0 ? rows : [['']],
      hasFormulas: sheetHasFormula,
    })
  }

  return {
    title: fileName,
    sheets,
    features: {
      hasTables: true,
      hasDrawingsOrImages: zip.file(/^xl\/drawings\//).length > 0,
      hasCommentsOrRevisions: zip.file(/^xl\/comments/).length > 0,
      hasMultiSheet: sheets.length > 1,
      hasFormulas: anyFormula,
      hasSpeakerNotes: false,
      hasFixedPageLayout: false,
      hasLiveBlocks: false,
      hasRichStyles: Boolean(zip.file('xl/styles.xml')),
    },
  }
}

async function parsePptxZip(bytes: Uint8Array, fileName: string): Promise<{
  title: string
  slides: UniOfficeSlide[]
  features: UniOfficeFeatures
}> {
  const zip = await JSZip.loadAsync(bytes)
  const slidePaths = Object.keys(zip.files)
    .filter(n => /^ppt\/slides\/slide\d+\.xml$/.test(n) && !zip.files[n]!.dir)
    .sort((a, b) => {
      const na = Number(a.match(/slide(\d+)\.xml/)?.[1] ?? 0)
      const nb = Number(b.match(/slide(\d+)\.xml/)?.[1] ?? 0)
      return na - nb
    })

  if (slidePaths.length === 0) {
    throw new Error(`无效的 PPTX 归档（缺少幻灯片）: ${fileName}`)
  }

  const slides: UniOfficeSlide[] = []
  let hasNotes = false
  for (let i = 0; i < slidePaths.length; i++) {
    const xml = await zip.file(slidePaths[i]!)!.async('string')
    const tMatches = xml.match(/<a:t\b[^>]*>([\s\S]*?)<\/a:t>/g) ?? []
    const texts = tMatches
      .map(m => decodeXmlEntities(m.replace(/<[^>]+>/g, '').trim()))
      .filter(Boolean)
    const title = texts[0] ?? `幻灯片 ${i + 1}`
    const bullets = texts.slice(1)

    let notes: string | undefined
    const noteFile = zip.file(`ppt/notesSlides/notesSlide${i + 1}.xml`)
    if (noteFile) {
      const noteXml = await noteFile.async('string')
      const noteMatches = noteXml.match(/<a:t\b[^>]*>([\s\S]*?)<\/a:t>/g) ?? []
      const noteText = noteMatches
        .map(m => decodeXmlEntities(m.replace(/<[^>]+>/g, '').trim()))
        .filter(Boolean)
        .join(' ')
      if (noteText) {
        notes = noteText
        hasNotes = true
      }
    }

    slides.push({ index: i + 1, title, bullets, ...(notes ? { notes } : {}) })
  }

  return {
    title: slides[0]?.title || fileName,
    slides,
    features: {
      hasTables: false,
      hasDrawingsOrImages: zip.file(/^ppt\/media\//).length > 0,
      hasCommentsOrRevisions: zip.file(/^ppt\/comments\//).length > 0,
      hasMultiSheet: false,
      hasFormulas: false,
      hasSpeakerNotes: hasNotes,
      hasFixedPageLayout: true,
      hasLiveBlocks: false,
      hasRichStyles: true,
    },
  }
}

function parsePdfBytes(bytes: Uint8Array, fileName: string): {
  title: string
  pageCount: number
  paragraphs: string[]
  features: UniOfficeFeatures
} {
  const raw = decodeUtf8(bytes)
  if (!raw.startsWith('%PDF-')) {
    throw new Error(`无效的 PDF 文件头: ${fileName}`)
  }

  const pageMatches = raw.match(/\/Type\s*\/Page\b/g)
  const pageCount = Math.max(1, pageMatches ? pageMatches.length : 1)
  const titleMatch = raw.match(/\/Title\s*\(([^)]*)\)/)
  const title = titleMatch?.[1]?.trim() || fileName

  const extracted: string[] = []
  const tjMatches = raw.match(/\(([^()\\]*(?:\\.[^()\\]*)*)\)\s*Tj/g) ?? []
  for (const item of tjMatches) {
    const inner = item.replace(/\)\s*Tj$/, '').replace(/^\(/, '')
    const cleaned = inner.replace(/\\([()\\])/g, '$1').trim()
    if (cleaned) extracted.push(cleaned)
  }

  return {
    title,
    pageCount,
    paragraphs: extracted.length > 0 ? extracted : [`PDF 固定版式预览 (${pageCount} 页)`],
    features: {
      hasTables: false,
      hasDrawingsOrImages: /\/Subtype\s*\/Image\b|\/XObject\b/.test(raw),
      hasCommentsOrRevisions: /\/Annot\b/.test(raw),
      hasMultiSheet: false,
      hasFormulas: false,
      hasSpeakerNotes: false,
      hasFixedPageLayout: true,
      hasLiveBlocks: false,
      hasRichStyles: true,
    },
  }
}

function parseMarkdownText(text: string, fileName: string): {
  title: string
  headings: { level: number; text: string }[]
  paragraphs: string[]
  hasLiveBlocks: boolean
} {
  const lines = text.replace(/\r\n/g, '\n').replace(/\r/g, '\n').split('\n')
  const headings: { level: number; text: string }[] = []
  const paragraphs: string[] = []
  let hasLiveBlocks = false

  for (const line of lines) {
    const trimmed = line.trim()
    if (!trimmed) continue
    if (/^:::live-/i.test(trimmed) || /^<!--\s*unidoc:live\b/i.test(trimmed)) {
      hasLiveBlocks = true
    }
    const hm = trimmed.match(/^(#{1,6})\s+(.+)$/)
    if (hm) {
      headings.push({ level: hm[1]!.length, text: hm[2]!.trim() })
    }
    paragraphs.push(trimmed)
  }

  return {
    title: headings[0]?.text || fileName.replace(/\.(md|udoc|unidoc)$/i, ''),
    headings,
    paragraphs: paragraphs.length > 0 ? paragraphs : [''],
    hasLiveBlocks,
  }
}

export async function buildSampleDocxBytes(input: {
  title?: string
  paragraphs?: string[]
  includeTable?: boolean
  includeComments?: boolean
} = {}): Promise<Uint8Array> {
  const zip = new JSZip()
  const title = input.title ?? 'Union 实验报告'
  const paras = input.paragraphs ?? [
    '第一段：本文档用于验证 UniOffice 独立工作台离线预览与有损导出提示。',
    '第二段：包含表格、样式与批注信息。',
  ]
  const pXml = [
    `<w:p><w:pPr><w:pStyle w:val="Heading1"/></w:pPr><w:r><w:t>${escapeXml(title)}</w:t></w:r></w:p>`,
    ...paras.map(p => `<w:p><w:r><w:rPr><w:b/></w:rPr><w:t>${escapeXml(p)}</w:t></w:r></w:p>`),
    input.includeTable !== false
      ? '<w:tbl><w:tr><w:tc><w:p><w:r><w:t>指标</w:t></w:r></w:p></w:tc><w:tc><w:p><w:r><w:t>数值</w:t></w:r></w:p></w:tc></w:tr></w:tbl>'
      : '',
  ].join('')

  zip.file('[Content_Types].xml', '<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"/>')
  zip.file(
    'word/document.xml',
    `<?xml version="1.0" encoding="UTF-8"?><w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body>${pXml}</w:body></w:document>`,
  )
  if (input.includeComments) {
    zip.file('word/comments.xml', '<w:comments xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:comment w:id="1"><w:p><w:r><w:t>审阅批注</w:t></w:r></w:p></w:comment></w:comments>')
  }
  return zip.generateAsync({ type: 'uint8array' })
}

export async function buildSampleXlsxBytes(input: {
  sheets?: { name: string; rows: string[][] }[]
} = {}): Promise<Uint8Array> {
  const zip = new JSZip()
  const sheets = input.sheets ?? [
    { name: 'Summary', rows: [['Sample', 'Bandgap'], ['SrTiO3', '=1.6+1.6']] },
    { name: 'RawData', rows: [['k', 'v'], ['a', '3.905']] },
  ]

  const sheetTags = sheets
    .map((s, idx) => `<sheet name="${escapeXml(s.name)}" sheetId="${idx + 1}" r:id="rId${idx + 1}"/>`)
    .join('')
  zip.file(
    'xl/workbook.xml',
    `<?xml version="1.0" encoding="UTF-8"?><workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><sheets>${sheetTags}</sheets></workbook>`,
  )
  zip.file('xl/styles.xml', '<styleSheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"/>')

  sheets.forEach((s, idx) => {
    const rowsXml = s.rows
      .map((row, rIdx) => {
        const cells = row
          .map(cell => {
            if (cell.startsWith('=')) {
              return `<c t="str"><f>${escapeXml(cell.slice(1))}</f><v>0</v></c>`
            }
            if (/^-?\d+(\.\d+)?$/.test(cell)) {
              return `<c><v>${cell}</v></c>`
            }
            return `<c t="inlineStr"><is><t>${escapeXml(cell)}</t></is></c>`
          })
          .join('')
        return `<row r="${rIdx + 1}">${cells}</row>`
      })
      .join('')
    zip.file(
      `xl/worksheets/sheet${idx + 1}.xml`,
      `<?xml version="1.0" encoding="UTF-8"?><worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><sheetData>${rowsXml}</sheetData></worksheet>`,
    )
  })

  return zip.generateAsync({ type: 'uint8array' })
}

export async function buildSamplePptxBytes(input: {
  slides?: { title: string; bullets: string[]; notes?: string }[]
} = {}): Promise<Uint8Array> {
  const zip = new JSZip()
  const slides = input.slides ?? [
    {
      title: 'Union 2.1 独立工作台',
      bullets: ['脱离 VS Code 运行', '支持离线重开与有损转换确认'],
      notes: '首页讲者备注',
    },
    {
      title: '结构化制品导出',
      bullets: ['保留大纲与文本', '样式与动画转换时明确提示'],
    },
  ]

  slides.forEach((s, idx) => {
    const texts = [s.title, ...s.bullets].map(t => `<a:p><a:r><a:t>${escapeXml(t)}</a:t></a:r></a:p>`).join('')
    zip.file(
      `ppt/slides/slide${idx + 1}.xml`,
      `<?xml version="1.0" encoding="UTF-8"?><p:sld xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main" xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main"><p:cSld><p:spTree><p:sp><p:txBody>${texts}</p:txBody></p:sp></p:spTree></p:cSld></p:sld>`,
    )
    if (s.notes) {
      zip.file(
        `ppt/notesSlides/notesSlide${idx + 1}.xml`,
        `<?xml version="1.0" encoding="UTF-8"?><p:notes xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main" xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main"><p:cSld><p:spTree><p:sp><p:txBody><a:p><a:r><a:t>${escapeXml(s.notes)}</a:t></a:r></a:p></p:txBody></p:sp></p:spTree></p:cSld></p:notes>`,
      )
    }
  })

  return zip.generateAsync({ type: 'uint8array' })
}

export function buildSamplePdfBytes(title = 'Union Paper Preview', lines = ['Abstract: Local-first PDF preview.', 'Results: Preserved offline.']): Uint8Array {
  const textOps = lines.map(l => `BT /F1 12 Tf 72 720 Td (${l.replace(/[()\\]/g, '\\$&')}) Tj ET`).join('\n')
  const pdf = `%PDF-1.4
1 0 obj << /Type /Catalog /Pages 2 0 R >> endobj
2 0 obj << /Type /Pages /Kids [3 0 R] /Count 1 >> endobj
3 0 obj << /Type /Page /Parent 2 0 R /Contents 4 0 R >> endobj
4 0 obj << /Length ${textOps.length} >> stream
${textOps}
endstream endobj
5 0 obj << /Title (${title}) >> endobj
%%EOF`
  return encodeUtf8(pdf)
}

export function assessLossyOfficeExport(
  doc: UniOfficeDocumentState,
  targetFormat: UniOfficeExportFormat,
): UniOfficeLossyAssessment {
  const lostFeatures: string[] = []
  const warnings: string[] = []

  if (doc.format === 'md' && targetFormat === 'md') {
    return {
      sourceFormat: doc.format,
      targetFormat,
      isLossy: false,
      severity: 'none',
      requiresConfirmation: false,
      lostFeatures: [],
      warnings: [],
      promptMessage: '无损 Markdown 导出。',
    }
  }

  if (doc.format === 'csv' && targetFormat === 'csv') {
    return {
      sourceFormat: doc.format,
      targetFormat,
      isLossy: false,
      severity: 'none',
      requiresConfirmation: false,
      lostFeatures: [],
      warnings: [],
      promptMessage: '无损 CSV 导出。',
    }
  }

  if (doc.format === 'udoc' && (targetFormat === 'udoc' || targetFormat === 'json')) {
    return {
      sourceFormat: doc.format,
      targetFormat,
      isLossy: false,
      severity: 'none',
      requiresConfirmation: false,
      lostFeatures: [],
      warnings: [],
      promptMessage: '无损结构化 UniDoc JSON 导出。',
    }
  }

  if (doc.format === 'docx') {
    if (doc.features.hasRichStyles) lostFeatures.push('字体与段落样式')
    if (doc.features.hasTables) lostFeatures.push('Word 复合表格边框与合并单元格')
    if (doc.features.hasDrawingsOrImages) lostFeatures.push('嵌入图片与矢量图形')
    if (doc.features.hasCommentsOrRevisions) lostFeatures.push('审阅批注与修订记录')
    if (lostFeatures.length === 0) lostFeatures.push('OOXML 版式与页眉页脚元数据')
    warnings.push(`将 .docx 导出为 .${targetFormat} 属于有损转换，将省略：${lostFeatures.join('、')}。`)
  } else if (doc.format === 'xlsx') {
    if (doc.features.hasMultiSheet && targetFormat === 'csv') {
      lostFeatures.push(`多工作表结构（共 ${doc.sheets.length} 个工作表，CSV 仅导出当前首表）`)
    }
    if (doc.features.hasFormulas && (targetFormat === 'csv' || targetFormat === 'txt')) {
      lostFeatures.push('动态公式语义与跨表引用')
    }
    if (doc.features.hasRichStyles) lostFeatures.push('单元格样式、列宽与数字格式')
    if (lostFeatures.length === 0) lostFeatures.push('工作簿元数据')
    warnings.push(`将 .xlsx 导出为 .${targetFormat} 属于有损转换，将省略：${lostFeatures.join('、')}。`)
  } else if (doc.format === 'pptx') {
    lostFeatures.push('幻灯片版式坐标与主题母版')
    if (doc.features.hasDrawingsOrImages) lostFeatures.push('图形与媒体素材')
    if (doc.features.hasSpeakerNotes && targetFormat === 'txt') lostFeatures.push('讲者备注排版')
    warnings.push(`将 .pptx 导出为 .${targetFormat} 属于有损转换，仅保留文本大纲，将省略：${lostFeatures.join('、')}。`)
  } else if (doc.format === 'pdf') {
    lostFeatures.push('PDF 固定分页坐标、字体嵌入与矢量图元')
    if (doc.features.hasDrawingsOrImages) lostFeatures.push('PDF 页面图像与图表')
    warnings.push(`将 .pdf 导出为 .${targetFormat} 属于高有损提取，将省略：${lostFeatures.join('、')}。`)
  } else if (doc.format === 'md' || doc.format === 'udoc') {
    if (targetFormat === 'txt') {
      lostFeatures.push('Markdown 标题层级、代码块语言与列表格式')
      if (doc.features.hasLiveBlocks) lostFeatures.push('UniDoc 活块动态绑定 (:::live-*)')
      warnings.push(`将 .${doc.format} 导出为纯文本 .txt 属于有损转换，将省略：${lostFeatures.join('、')}。`)
    } else if (doc.format === 'udoc' && targetFormat === 'md') {
      if (doc.features.hasLiveBlocks) lostFeatures.push('双向活块交互状态（仅保留静态 Markdown 快照）')
      else lostFeatures.push('UniDoc 结构化节点元数据')
      warnings.push('将 .udoc 降级导出为 .md 将丢失部分结构化元数据。')
    }
  } else if (doc.format === 'csv' && targetFormat === 'txt') {
    lostFeatures.push('表格列分隔结构')
    warnings.push('将 .csv 导出为 .txt 将丢失列结构约束。')
  }

  const isLossy = lostFeatures.length > 0
  const severity =
    doc.format === 'pdf' || (doc.format === 'xlsx' && doc.features.hasMultiSheet && targetFormat === 'csv')
      ? 'high'
      : isLossy
        ? 'warning'
        : 'none'

  return {
    sourceFormat: doc.format,
    targetFormat,
    isLossy,
    severity,
    requiresConfirmation: isLossy,
    lostFeatures: Object.freeze(lostFeatures),
    warnings: Object.freeze(warnings),
    promptMessage: isLossy
      ? `确认有损导出？${warnings.join(' ')}`
      : `无损导出为 .${targetFormat}`,
  }
}

export class UniOfficeWorkbenchService {
  private readonly docs = new Map<string, UniOfficeDocumentState>()
  private readonly drafts = new Map<string, { content: string; baseRevision: number; updatedAt: number }>()
  private activeDocId: string | null = null
  private disposed = false
  private bridge: EditorsHostBridge | null = null
  private readonly fallbackStore = new Map<string, string>()

  private readonly storage?: ReturnType<typeof localEditorStorage>
  private readonly workspaceId?: string
  constructor(options: { bridge?: EditorsHostBridge; workspaceId?: string } = {}) {
    this.workspaceId = options.workspaceId
    if (options.workspaceId) this.storage = localEditorStorage(options.workspaceId)
    this.bridge = options.bridge ?? null
    this.restoreCache()
  }

  private getWorkspaceId(): string {
    return this.bridge?.workspaceId ?? this.workspaceId ?? 'ws-local-default'
  }

  private readStorage(key: string): string | null {
    if (this.storage) return this.storage.getItem(key)
    if (this.bridge) return this.bridge.storageLike.getItem(key)
    return this.fallbackStore.get(`${this.getWorkspaceId()}::${key}`) ?? null
  }

  private writeStorage(key: string, val: string): void {
    if (this.storage) return this.storage.setItem(key, val)
    if (this.bridge) {
      this.bridge.storageLike.setItem(key, val)
      return
    }
    this.fallbackStore.set(`${this.getWorkspaceId()}::${key}`, val)
  }

  private persistAll(): void {
    const payload = Array.from(this.docs.values()).sort((a, b) => b.updatedAt - a.updatedAt)
    this.writeStorage(STORAGE_DOCS_KEY, JSON.stringify(payload))
    const draftEntries = Array.from(this.drafts.entries())
    this.writeStorage(STORAGE_DRAFTS_KEY, JSON.stringify(draftEntries))
  }

  private restoreCache(): void {
    const rawDocs = this.readStorage(STORAGE_DOCS_KEY)
    if (rawDocs) {
      try {
        const list = JSON.parse(rawDocs) as UniOfficeDocumentState[]
        if (Array.isArray(list)) {
          for (const d of list) {
            if (d && typeof d.docId === 'string') {
              this.docs.set(d.docId, { ...d, offlineCached: true })
              this.activeDocId ??= d.docId
            }
          }
        }
      } catch {
        // ignore corrupt cache
      }
    }
    const rawDrafts = this.readStorage(STORAGE_DRAFTS_KEY)
    if (rawDrafts) {
      try {
        const entries = JSON.parse(rawDrafts) as [string, { content: string; baseRevision: number; updatedAt: number }][]
        if (Array.isArray(entries)) {
          for (const [id, draft] of entries) {
            if (id && draft) this.drafts.set(id, draft)
          }
        }
      } catch {
        // ignore
      }
    }
  }

  private assertActive(): void {
    if (this.disposed) {
      throw new Error('UniOffice 模块已停用或已释放')
    }
  }

  public async openFile(input: {
    readonly docId?: string
    readonly fileName: string
    readonly content: Uint8Array | ArrayBuffer | string
    readonly format?: UniOfficeInputFormat
  }): Promise<UniOfficeDocumentState> {
    this.assertActive()
    const format = input.format ?? inferOfficeFormat(input.fileName)
    if (!format) {
      throw new Error(`不支持的 UniOffice 文档格式: ${input.fileName}`)
    }

    const bytes = toUint8Array(input.content)
    if (bytes.length === 0) {
      throw new Error(`文档内容为空: ${input.fileName}`)
    }

    const sourceSha256 = bytesDigest(bytes)
    const docId = input.docId ?? `office:${input.fileName.replace(/[^a-zA-Z0-9._-]/g, '_')}`
    let title = input.fileName
    let headings: { level: number; text: string }[] = []
    let paragraphs: string[] = []
    let sheets: UniOfficeSheet[] = []
    let slides: UniOfficeSlide[] = []
    let pageCount = 1
    let features: UniOfficeFeatures = {
      hasTables: false,
      hasDrawingsOrImages: false,
      hasCommentsOrRevisions: false,
      hasMultiSheet: false,
      hasFormulas: false,
      hasSpeakerNotes: false,
      hasFixedPageLayout: false,
      hasLiveBlocks: false,
      hasRichStyles: false,
    }

    if (format === 'docx') {
      const parsed = await parseDocxZip(bytes, input.fileName)
      title = parsed.title
      headings = parsed.headings
      paragraphs = parsed.paragraphs
      features = parsed.features
    } else if (format === 'xlsx') {
      const parsed = await parseXlsxZip(bytes, input.fileName)
      title = parsed.title
      sheets = parsed.sheets
      features = parsed.features
      paragraphs = parsed.sheets.map(s => `[${s.name}] ${s.rows.map(r => r.join(' | ')).join('\n')}`)
    } else if (format === 'pptx') {
      const parsed = await parsePptxZip(bytes, input.fileName)
      title = parsed.title
      slides = parsed.slides
      features = parsed.features
      paragraphs = parsed.slides.map(s => `${s.title}: ${s.bullets.join('; ')}`)
    } else if (format === 'pdf') {
      const parsed = parsePdfBytes(bytes, input.fileName)
      title = parsed.title
      pageCount = parsed.pageCount
      paragraphs = parsed.paragraphs
      features = parsed.features
    } else if (format === 'csv') {
      const text = decodeUtf8(bytes)
      const rows = parseCsvRows(text)
      sheets = [{ name: 'Sheet1', rows, hasFormulas: rows.some(r => r.some(c => c.startsWith('='))) }]
      paragraphs = rows.map(r => r.join(', '))
      features = { ...features, hasTables: true, hasFormulas: sheets[0]!.hasFormulas }
    } else {
      const text = decodeUtf8(bytes)
      const parsed = parseMarkdownText(text, input.fileName)
      title = parsed.title
      headings = parsed.headings
      paragraphs = parsed.paragraphs
      features = { ...features, hasLiveBlocks: parsed.hasLiveBlocks }
    }

    const rawText = paragraphs.join('\n\n')
    const summary = rawText.replace(/\s+/g, ' ').trim().slice(0, 240)
    const state: UniOfficeDocumentState = Object.freeze({
      docId,
      fileName: input.fileName,
      format,
      title,
      summary,
      rawText,
      headings: Object.freeze(headings),
      paragraphs: Object.freeze(paragraphs),
      sheets: Object.freeze(sheets),
      slides: Object.freeze(slides),
      pageCount,
      features: Object.freeze(features),
      revision: 1,
      dirty: false,
      sourceSha256,
      currentSha256: safeDigest({ rawText, sheets, slides }),
      workspaceId: this.getWorkspaceId(),
      offlineCached: true,
      updatedAt: Date.now(),
    })

    this.docs.set(docId, state)
    this.activeDocId = docId
    this.persistAll()

    try {
      this.bridge?.documents?.openDocument({
        docId,
        kind: 'note',
        title,
        content: rawText,
      })
      this.bridge?.files?.writeFile(`unioffice/${docId}.json`, JSON.stringify(state))
    } catch {
      // optional capability degraded cleanly
    }

    return state
  }

  public updateContent(
    docId: string,
    patch: {
      readonly title?: string
      readonly rawText?: string
      readonly paragraphs?: readonly string[]
      readonly expectedRevision?: number
    },
  ): UniOfficeDocumentState {
    this.assertActive()
    const current = this.docs.get(docId)
    if (!current) {
      throw new Error(`UniOffice 文档不存在: ${docId}`)
    }
    if (patch.expectedRevision !== undefined && patch.expectedRevision !== current.revision) {
      // Preserve unsaved draft on conflict
      const draftContent = patch.rawText ?? patch.paragraphs?.join('\n\n') ?? current.rawText
      this.drafts.set(docId, {
        content: draftContent,
        baseRevision: patch.expectedRevision,
        updatedAt: Date.now(),
      })
      this.persistAll()
      throw Object.assign(new Error(`UniOffice 保存冲突：期望修订 ${patch.expectedRevision}，当前修订 ${current.revision}，已保留本地草稿`), {
        code: 'REVISION_CONFLICT',
      })
    }

    const nextParagraphs = patch.paragraphs
      ? [...patch.paragraphs]
      : patch.rawText !== undefined
        ? patch.rawText.split(/\n{2,}/).map(s => s.trim()).filter(Boolean)
        : [...current.paragraphs]
    const nextRaw = patch.rawText ?? nextParagraphs.join('\n\n')
    const nextTitle = patch.title?.trim() || current.title
    const nextState: UniOfficeDocumentState = Object.freeze({
      ...current,
      title: nextTitle,
      rawText: nextRaw,
      summary: nextRaw.replace(/\s+/g, ' ').trim().slice(0, 240),
      paragraphs: Object.freeze(nextParagraphs),
      revision: current.revision + 1,
      dirty: false,
      currentSha256: safeDigest({ rawText: nextRaw, sheets: current.sheets, slides: current.slides }),
      updatedAt: Date.now(),
    })

    this.docs.set(docId, nextState)
    this.drafts.delete(docId)
    this.persistAll()

    try {
      this.bridge?.files?.writeFile(`unioffice/${docId}.json`, JSON.stringify(nextState))
    } catch {
      // ignore if workspace.fs degraded
    }
    return nextState
  }

  public reopenOffline(docId: string): UniOfficeDocumentState {
    this.assertActive()
    this.restoreCache()
    const doc = this.docs.get(docId)
    if (!doc) {
      throw new Error(`离线缓存中未找到 UniOffice 文档: ${docId}`)
    }
    this.activeDocId = docId
    return doc
  }

  public getDocument(docId: string): UniOfficeDocumentState | null {
    return this.docs.get(docId) ?? null
  }

  public getActiveDocument(): UniOfficeDocumentState | null {
    return this.activeDocId ? this.docs.get(this.activeDocId) ?? null : null
  }

  public getSavedDraft(docId: string): { content: string; baseRevision: number; updatedAt: number } | null {
    return this.drafts.get(docId) ?? null
  }

  public listDocuments(): readonly UniOfficeDocumentState[] {
    return Object.freeze([...this.docs.values()])
  }

  public assessExport(docId: string, targetFormat: UniOfficeExportFormat): UniOfficeLossyAssessment {
    this.assertActive()
    const doc = this.docs.get(docId)
    if (!doc) {
      throw new Error(`UniOffice 文档不存在: ${docId}`)
    }
    return assessLossyOfficeExport(doc, targetFormat)
  }

  public exportDocument(
    docId: string,
    targetFormat: UniOfficeExportFormat,
    options: { readonly confirmed?: boolean } = {},
  ): UniOfficeExportResult {
    this.assertActive()
    const doc = this.docs.get(docId)
    if (!doc) {
      throw new Error(`UniOffice 文档不存在: ${docId}`)
    }
    const assessment = assessLossyOfficeExport(doc, targetFormat)
    if (assessment.requiresConfirmation && options.confirmed !== true) {
      return {
        exported: false,
        confirmationRequired: true,
        assessment,
      }
    }

    let content = ''
    let mimeType = 'text/plain;charset=utf-8'
    if (targetFormat === 'md') {
      mimeType = 'text/markdown;charset=utf-8'
      if (doc.slides.length > 0) {
        content = doc.slides
          .map(s => `## ${s.index}. ${s.title}\n\n${s.bullets.map(b => `- ${b}`).join('\n')}${s.notes ? `\n\n> 备注: ${s.notes}` : ''}`)
          .join('\n\n')
      } else if (doc.sheets.length > 0) {
        content = doc.sheets
          .map(s => `## ${s.name}\n\n${s.rows.map(r => `| ${r.join(' | ')} |`).join('\n')}`)
          .join('\n\n')
      } else {
        content = `# ${doc.title}\n\n${doc.rawText}`
      }
    } else if (targetFormat === 'csv') {
      mimeType = 'text/csv;charset=utf-8'
      const firstSheet = doc.sheets[0]
      if (firstSheet) {
        content = firstSheet.rows.map(r => r.join(',')).join('\n')
      } else {
        content = doc.paragraphs.map((p, idx) => `${idx + 1},"${p.replace(/"/g, '""')}"`).join('\n')
      }
    } else if (targetFormat === 'json' || targetFormat === 'udoc') {
      mimeType = 'application/json;charset=utf-8'
      content = JSON.stringify({
        version: 1,
        id: doc.docId,
        title: doc.title,
        format: doc.format,
        sourceSha256: doc.sourceSha256,
        blocks: doc.paragraphs.map((p, idx) => ({ id: `blk_${idx + 1}`, type: 'paragraph', content: p })),
        sheets: doc.sheets,
        slides: doc.slides,
      }, null, 2)
    } else if (targetFormat === 'html') {
      mimeType = 'text/html;charset=utf-8'
      const body = doc.paragraphs.map(p => `<p>${escapeXml(p)}</p>`).join('\n')
      content = `<!doctype html><html><head><meta charset="utf-8"><title>${escapeXml(doc.title)}</title></head><body><h1>${escapeXml(doc.title)}</h1>${body}</body></html>`
    } else {
      content = `${doc.title}\n\n${doc.rawText}`
    }

    const baseName = doc.fileName.replace(/\.[^.]+$/, '') || 'export'
    const sha256 = safeTextDigest(content)
    return {
      exported: true,
      confirmationRequired: false,
      assessment,
      artifact: {
        fileName: `${baseName}.${targetFormat}`,
        mimeType,
        content,
        sha256,
        provenance: {
          docId: doc.docId,
          sourceFileName: doc.fileName,
          sourceFormat: doc.format,
          targetFormat,
          sourceSha256: doc.sourceSha256,
          revision: doc.revision,
          workspaceId: doc.workspaceId,
          offlineMode: true,
        },
      },
    }
  }

  public dispose(): void {
    this.disposed = true
    this.docs.clear()
    this.drafts.clear()
  }
}

export function createUniOfficeModule(
  fallbackStorageMap: Map<string, string> = new Map(),
): SubpluginModule {
  return {
    setup(api: SubpluginApi) {
      const bridge = createEditorsHostBridge(api, 'unioffice', fallbackStorageMap)
      const service = new UniOfficeWorkbenchService({ bridge })

      api.onDispose(() => {
        service.dispose()
      })

      api.registerContribution('command', 'unioffice.open', () => ({
        moduleId: 'unioffice',
        surface: 'adapter-slot',
        documents: service.listDocuments(),
      }))

      api.registerContribution('command', 'unioffice.openBuffer', async (input: unknown) => {
        try {
          return await service.openFile(input as Parameters<UniOfficeWorkbenchService['openFile']>[0])
        } catch (err) {
          throw new Error(sanitizeEditorError(err, '打开 UniOffice 文档失败'))
        }
      })

      api.registerContribution('command', 'unioffice.save', (docId: unknown, patch: unknown) => {
        return service.updateContent(String(docId ?? ''), patch as Parameters<UniOfficeWorkbenchService['updateContent']>[1])
      })

      api.registerContribution('command', 'unioffice.reopen', (docId: unknown) => {
        return service.reopenOffline(String(docId ?? ''))
      })

      api.registerContribution('command', 'unioffice.assessExport', (docId: unknown, targetFormat: unknown) => {
        return service.assessExport(String(docId ?? ''), targetFormat as UniOfficeExportFormat)
      })

      api.registerContribution('command', 'unioffice.export', (docId: unknown, targetFormat: unknown, opts: unknown) => {
        return service.exportDocument(
          String(docId ?? ''),
          targetFormat as UniOfficeExportFormat,
          (opts as { confirmed?: boolean }) ?? {},
        )
      })

      api.registerContribution('command', 'unioffice.getState', () => ({
        active: service.getActiveDocument(),
        documents: service.listDocuments(),
      }))

      api.registerContribution('view', 'unioffice.main', () => ({
        moduleId: 'unioffice',
        extensionId: 'union.unioffice',
        activeDocument: service.getActiveDocument(),
        documents: service.listDocuments(),
      }))
    },
  }
}
