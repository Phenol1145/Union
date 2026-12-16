import * as zlib from 'zlib'

/**
 * 纯 Node.js 内置 zlib 实现的轻量 OOXML (.xlsx) 导出与 UniOffice 活块协议工具
 *
 * 零外部依赖，生成的 .xlsx 结构与 vscode-unidoc 完全一致：
 * [Content_Types].xml, _rels/.rels, xl/workbook.xml, xl/_rels/workbook.xml.rels,
 * xl/sharedStrings.xml, xl/styles.xml, xl/worksheets/sheet1.xml, docProps/core.xml, docProps/app.xml
 */

export interface ZipEntryInput {
    name: string
    data: Buffer | string
}

const CRC_TABLE: Uint32Array = (() => {
    const table = new Uint32Array(256)
    for (let n = 0; n < 256; n++) {
        let c = n
        for (let k = 0; k < 8; k++) {
            c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1
        }
        table[n] = c >>> 0
    }
    return table
})()

function crc32(buf: Buffer): number {
    let crc = 0xffffffff
    for (let i = 0; i < buf.length; i++) {
        crc = CRC_TABLE[(crc ^ buf[i]) & 0xff] ^ (crc >>> 8)
    }
    return (crc ^ 0xffffffff) >>> 0
}

function toDosDateTime(date: Date): { time: number; date: number } {
    const year = Math.max(1980, date.getFullYear())
    const time = (date.getHours() << 11) | (date.getMinutes() << 5) | Math.floor(date.getSeconds() / 2)
    const dosDate = ((year - 1980) << 9) | ((date.getMonth() + 1) << 5) | date.getDate()
    return { time, date: dosDate }
}

interface CompiledEntry {
    nameBuf: Buffer
    crc: number
    method: number
    compressedData: Buffer
    uncompressedSize: number
    localHeaderOffset: number
}

export function createZip(entries: ZipEntryInput[], timestamp: Date = new Date()): Buffer {
    const parts: Buffer[] = []
    const compiled: CompiledEntry[] = []
    let offset = 0

    for (const entry of entries) {
        const nameBuf = Buffer.from(entry.name, 'utf8')
        const rawData = Buffer.isBuffer(entry.data) ? entry.data : Buffer.from(entry.data, 'utf8')
        const crc = crc32(rawData)

        let method = 8
        let payload: Buffer = zlib.deflateRawSync(rawData, { level: zlib.constants.Z_DEFAULT_COMPRESSION })
        if (payload.length >= rawData.length) {
            method = 0
            payload = rawData
        }

        const { time, date } = toDosDateTime(timestamp)
        const localHeader = Buffer.alloc(30)
        localHeader.writeUInt32LE(0x04034b50, 0)
        localHeader.writeUInt16LE(20, 4)
        localHeader.writeUInt16LE(0x0800, 6)
        localHeader.writeUInt16LE(method, 8)
        localHeader.writeUInt16LE(time, 10)
        localHeader.writeUInt16LE(date, 12)
        localHeader.writeUInt32LE(crc, 14)
        localHeader.writeUInt32LE(payload.length, 18)
        localHeader.writeUInt32LE(rawData.length, 22)
        localHeader.writeUInt16LE(nameBuf.length, 26)
        localHeader.writeUInt16LE(0, 28)

        compiled.push({
            nameBuf,
            crc,
            method,
            compressedData: payload,
            uncompressedSize: rawData.length,
            localHeaderOffset: offset,
        })
        parts.push(localHeader, nameBuf, payload)
        offset += localHeader.length + nameBuf.length + payload.length
    }

    const centralStart = offset
    for (const entry of compiled) {
        const { time, date } = toDosDateTime(timestamp)
        const centralHeader = Buffer.alloc(46)
        centralHeader.writeUInt32LE(0x02014b50, 0)
        centralHeader.writeUInt16LE(0x0314, 4)
        centralHeader.writeUInt16LE(20, 6)
        centralHeader.writeUInt16LE(0x0800, 8)
        centralHeader.writeUInt16LE(entry.method, 10)
        centralHeader.writeUInt16LE(time, 12)
        centralHeader.writeUInt16LE(date, 14)
        centralHeader.writeUInt32LE(entry.crc, 16)
        centralHeader.writeUInt32LE(entry.compressedData.length, 20)
        centralHeader.writeUInt32LE(entry.uncompressedSize, 24)
        centralHeader.writeUInt16LE(entry.nameBuf.length, 28)
        centralHeader.writeUInt16LE(0, 30)
        centralHeader.writeUInt16LE(0, 32)
        centralHeader.writeUInt16LE(0, 34)
        centralHeader.writeUInt16LE(0, 36)
        centralHeader.writeUInt32LE(0, 38)
        centralHeader.writeUInt32LE(entry.localHeaderOffset, 42)
        parts.push(centralHeader, entry.nameBuf)
        offset += centralHeader.length + entry.nameBuf.length
    }

    const centralSize = offset - centralStart
    const eocd = Buffer.alloc(22)
    eocd.writeUInt32LE(0x06054b50, 0)
    eocd.writeUInt16LE(0, 4)
    eocd.writeUInt16LE(0, 6)
    eocd.writeUInt16LE(compiled.length, 8)
    eocd.writeUInt16LE(compiled.length, 10)
    eocd.writeUInt32LE(centralSize, 12)
    eocd.writeUInt32LE(centralStart, 16)
    eocd.writeUInt16LE(0, 20)
    parts.push(eocd)

    return Buffer.concat(parts)
}

const XML_HEADER = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>'
const RELS_NS = 'http://schemas.openxmlformats.org/package/2006/relationships'
const CT_NS = 'http://schemas.openxmlformats.org/package/2006/content-types'
const REL_NS = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships'
const SS_NS = 'http://schemas.openxmlformats.org/spreadsheetml/2006/main'
const CORE_PROPS_REL_TYPE = 'http://schemas.openxmlformats.org/package/2006/relationships/metadata/core-properties'
const EXT_PROPS_REL_TYPE = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships/extended-properties'

const STYLES_XML = `${XML_HEADER}<styleSheet xmlns="${SS_NS}"><fonts count="1"><font><sz val="11"/><name val="Calibri"/></font></fonts><fills count="2"><fill><patternFill patternType="none"/></fill><fill><patternFill patternType="gray125"/></fill></fills><borders count="1"><border><left/><right/><top/><bottom/><diagonal/></border></borders><cellStyleXfs count="1"><xf numFmtId="0" fontId="0" fillId="0" borderId="0"/></cellStyleXfs><cellXfs count="1"><xf numFmtId="0" fontId="0" fillId="0" borderId="0" xfId="0"/></cellXfs></styleSheet>`
const APP_PROPS_XML = `${XML_HEADER}<Properties xmlns="http://schemas.openxmlformats.org/officeDocument/2006/extended-properties"><Application>UniData UniOffice Companion</Application></Properties>`

function escapeXml(text: string): string {
    return text
        .replace(/&/g, '&amp;')
        .replace(/</g, '&lt;')
        .replace(/>/g, '&gt;')
        .replace(/"/g, '&quot;')
        .replace(/'/g, '&apos;')
}

function columnLetter(idx: number): string {
    let n = idx
    let label = ''
    while (n >= 0) {
        label = String.fromCharCode(65 + (n % 26)) + label
        n = Math.floor(n / 26) - 1
    }
    return label
}

function sanitizeSheetName(name: string): string {
    return (name.trim() || 'Sheet1').replace(/[\\/?*[\]:]/g, '_').slice(0, 31)
}

function isNumericCell(text: string): boolean {
    return text !== '' && /^[+-]?(\d+\.?\d*|\.\d+)([eE][+-]?\d+)?$/.test(text)
}

/**
 * 将二维字符串矩阵打包为最小合法 OOXML 电子表格（.xlsx）
 */
export function createXlsxFromTable(sheetName: string, rows: string[][]): Buffer {
    const safeSheetName = sanitizeSheetName(sheetName)
    const sharedStrings: string[] = []
    const sharedIndex = new Map<string, number>()

    const intern = (text: string): number => {
        const existing = sharedIndex.get(text)
        if (existing !== undefined) return existing
        const id = sharedStrings.length
        sharedStrings.push(text)
        sharedIndex.set(text, id)
        return id
    }

    const rowXmls = rows.map((row, rIdx) => {
        const cellXmls = row
            .map((cell, cIdx) => {
                if (cell === '') return ''
                const ref = `${columnLetter(cIdx)}${rIdx + 1}`
                if (isNumericCell(cell)) {
                    return `<c r="${ref}"><v>${cell}</v></c>`
                }
                return `<c r="${ref}" t="s"><v>${intern(cell)}</v></c>`
            })
            .join('')
        return cellXmls ? `<row r="${rIdx + 1}">${cellXmls}</row>` : ''
    })

    const sheetXml = `${XML_HEADER}<worksheet xmlns="${SS_NS}"><sheetData>${rowXmls.join('')}</sheetData></worksheet>`
    const workbookXml = `${XML_HEADER}<workbook xmlns="${SS_NS}" xmlns:r="${REL_NS}"><sheets><sheet name="${escapeXml(safeSheetName)}" sheetId="1" r:id="rId1"/></sheets></workbook>`
    const workbookRelsXml = `${XML_HEADER}<Relationships xmlns="${RELS_NS}"><Relationship Id="rId1" Type="${REL_NS}/worksheet" Target="worksheets/sheet1.xml"/><Relationship Id="rId2" Type="${REL_NS}/sharedStrings" Target="sharedStrings.xml"/><Relationship Id="rId3" Type="${REL_NS}/styles" Target="styles.xml"/></Relationships>`
    const sharedStringsXml = `${XML_HEADER}<sst xmlns="${SS_NS}" count="${sharedStrings.length}" uniqueCount="${sharedStrings.length}">${sharedStrings
        .map(s => `<si><t xml:space="preserve">${escapeXml(s)}</t></si>`)
        .join('')}</sst>`

    const contentTypes = `${XML_HEADER}<Types xmlns="${CT_NS}"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/><Override PartName="/xl/worksheets/sheet1.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/><Override PartName="/xl/sharedStrings.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sharedStrings+xml"/><Override PartName="/xl/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.styles+xml"/><Override PartName="/docProps/core.xml" ContentType="application/vnd.openxmlformats-package.core-properties+xml"/><Override PartName="/docProps/app.xml" ContentType="application/vnd.openxmlformats-officedocument.extended-properties+xml"/></Types>`
    const rootRels = `${XML_HEADER}<Relationships xmlns="${RELS_NS}"><Relationship Id="rId1" Type="${REL_NS}/officeDocument" Target="xl/workbook.xml"/><Relationship Id="rId2" Type="${CORE_PROPS_REL_TYPE}" Target="docProps/core.xml"/><Relationship Id="rId3" Type="${EXT_PROPS_REL_TYPE}" Target="docProps/app.xml"/></Relationships>`

    const iso = new Date().toISOString().replace(/\.\d+Z$/, 'Z')
    const coreProps = `${XML_HEADER}<cp:coreProperties xmlns:cp="http://schemas.openxmlformats.org/package/2006/metadata/core-properties" xmlns:dc="http://purl.org/dc/elements/1.1/" xmlns:dcterms="http://purl.org/dc/terms/" xmlns:xsi="http://www.w3.org/2001/XMLSchema-instance"><dc:title>${escapeXml(safeSheetName)}</dc:title><dc:creator>UniData</dc:creator><cp:lastModifiedBy>UniData</cp:lastModifiedBy><dcterms:created xsi:type="dcterms:W3CDTF">${iso}</dcterms:created><dcterms:modified xsi:type="dcterms:W3CDTF">${iso}</dcterms:modified></cp:coreProperties>`

    return createZip([
        { name: '[Content_Types].xml', data: contentTypes },
        { name: '_rels/.rels', data: rootRels },
        { name: 'xl/workbook.xml', data: workbookXml },
        { name: 'xl/_rels/workbook.xml.rels', data: workbookRelsXml },
        { name: 'xl/sharedStrings.xml', data: sharedStringsXml },
        { name: 'xl/styles.xml', data: STYLES_XML },
        { name: 'xl/worksheets/sheet1.xml', data: sheetXml },
        { name: 'docProps/core.xml', data: coreProps },
        { name: 'docProps/app.xml', data: APP_PROPS_XML },
    ])
}

function cellText(val: unknown): string {
    if (val === null || val === undefined) return ''
    if (typeof val === 'string') return val
    if (typeof val === 'number' || typeof val === 'boolean') return String(val)
    try {
        return JSON.stringify(val)
    } catch {
        return String(val)
    }
}

/**
 * 将 TableDB 载荷（或查询结果二维矩阵）规范化为适合写入 .xlsx 的行矩阵（首行为列头）
 */
export function tableDatasetToSheetMatrix(
    dataset: Record<string, unknown>,
    fallbackName = 'TableDB',
): { sheetName: string; rows: string[][] } {
    const meta = dataset.meta && typeof dataset.meta === 'object' ? (dataset.meta as Record<string, unknown>) : {}
    const sheetName = String(dataset.name || dataset.title || meta.title || meta.name || fallbackName)

    const rawCols = Array.isArray(dataset.columns) ? dataset.columns : []
    const colSpecs: Array<{ id: string; name: string }> = rawCols.map((c, idx) => {
        if (typeof c === 'string') {
            return { id: c, name: c || columnLetter(idx) }
        }
        if (c && typeof c === 'object') {
            const o = c as Record<string, unknown>
            const id = String(o.id || o.key || `c${idx + 1}`)
            const name = String(o.name || o.title || o.key || columnLetter(idx))
            return { id, name }
        }
        return { id: `c${idx + 1}`, name: columnLetter(idx) }
    })

    const rawRows = Array.isArray(dataset.rows) ? dataset.rows : []
    const matrix: string[][] = []
    if (colSpecs.length > 0) {
        matrix.push(colSpecs.map(c => c.name))
    }

    for (const r of rawRows) {
        if (Array.isArray(r)) {
            matrix.push(colSpecs.map((_, idx) => cellText(r[idx])))
        } else if (r && typeof r === 'object') {
            const obj = r as Record<string, unknown>
            const cells = obj.cells && typeof obj.cells === 'object' ? (obj.cells as Record<string, unknown>) : obj
            matrix.push(
                colSpecs.map(c => {
                    const v = cells[c.id] !== undefined ? cells[c.id] : cells[c.name]
                    return cellText(v)
                }),
            )
        }
    }

    if (matrix.length === 0) {
        matrix.push(['A'])
    }
    return { sheetName, rows: matrix }
}

/**
 * 将 SQL / openCypher 查询结果转换为 TableDB 标准载荷，可直接持久化至 dataset.save('tables', ...)
 */
export function queryResultToTableDataset(params: {
    id: string
    name: string
    columns: string[]
    rows: unknown[][]
}): Record<string, unknown> {
    const now = Date.now()
    const colNames = params.columns.length > 0 ? params.columns : ['value']
    const columns = colNames.map((col, idx) => ({
        id: `c${idx + 1}`,
        name: col || columnLetter(idx),
    }))
    const rows = params.rows.map((row, rIdx) => {
        const cells: Record<string, string> = {}
        columns.forEach((col, cIdx) => {
            cells[col.id] = cellText(Array.isArray(row) ? row[cIdx] : undefined)
        })
        return { id: `r${rIdx + 1}`, cells }
    })
    return {
        id: params.id,
        name: params.name,
        columns,
        rows,
        createdAt: now,
        updatedAt: now,
    }
}

export function formatTableProtocolUri(id: string): string {
    const clean = id.trim() || 'unknown'
    const encoded = /^[A-Za-z0-9_.-]+$/.test(clean) ? clean : encodeURIComponent(clean)
    return `unidataset://tables/${encoded}`
}

/**
 * 生成可直接粘贴至 UniOffice (.udoc / .md) 的活块引用指令
 */
export function formatLiveTableDirective(id: string, caption?: string): string {
    const uri = formatTableProtocolUri(id)
    const safeCaption = (caption ?? '').replace(/"/g, '\\"').replace(/\r?\n/g, ' ').trim()
    const capAttr = safeCaption ? ` caption="${safeCaption}"` : ''
    return `:::live-table{src="${uri}"${capAttr}}\n:::`
}
