import { createZip } from './zipWriter'
import { serializeCsv } from './parsers/csvParser'
import type { SlideItem } from './types'

const XML_HEADER = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>'

const RELS_NS = 'http://schemas.openxmlformats.org/package/2006/relationships'
const CT_NS = 'http://schemas.openxmlformats.org/package/2006/content-types'
const REL_NS = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships'
const W_NS = 'http://schemas.openxmlformats.org/wordprocessingml/2006/main'
const SS_NS = 'http://schemas.openxmlformats.org/spreadsheetml/2006/main'
const A_NS = 'http://schemas.openxmlformats.org/drawingml/2006/main'
const P_NS = 'http://schemas.openxmlformats.org/presentationml/2006/main'

function escapeXml(text: string): string {
    return text
        .replace(/&/g, '&amp;')
        .replace(/</g, '&lt;')
        .replace(/>/g, '&gt;')
        .replace(/"/g, '&quot;')
        .replace(/'/g, '&apos;')
}

function isoNow(): string {
    return new Date().toISOString().replace(/\.\d+Z$/, 'Z')
}

function corePropsXml(title: string): string {
    return `${XML_HEADER}<cp:coreProperties xmlns:cp="http://schemas.openxmlformats.org/package/2006/metadata/core-properties" xmlns:dc="http://purl.org/dc/elements/1.1/" xmlns:dcterms="http://purl.org/dc/terms/" xmlns:xsi="http://www.w3.org/2001/XMLSchema-instance"><dc:title>${escapeXml(title)}</dc:title><dc:creator>UniDoc</dc:creator><cp:lastModifiedBy>UniDoc</cp:lastModifiedBy><dcterms:created xsi:type="dcterms:W3CDTF">${isoNow()}</dcterms:created><dcterms:modified xsi:type="dcterms:W3CDTF">${isoNow()}</dcterms:modified></cp:coreProperties>`
}

const APP_PROPS_XML = `${XML_HEADER}<Properties xmlns="http://schemas.openxmlformats.org/officeDocument/2006/extended-properties"><Application>UniDoc Office Suite Hub</Application></Properties>`

function contentTypesXml(overrides: Array<{ partName: string; contentType: string }>): string {
    const overrideTags = overrides
        .map((o) => `<Override PartName="${o.partName}" ContentType="${o.contentType}"/>`)
        .join('')
    return `${XML_HEADER}<Types xmlns="${CT_NS}"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/>${overrideTags}</Types>`
}

function rootRelsXml(targets: Array<{ id: string; type: string; target: string }>): string {
    const tags = targets
        .map((r) => `<Relationship Id="${r.id}" Type="${r.type}" Target="${r.target}"/>`)
        .join('')
    return `${XML_HEADER}<Relationships xmlns="${RELS_NS}">${tags}</Relationships>`
}

const CORE_PROPS_REL_TYPE = 'http://schemas.openxmlformats.org/package/2006/relationships/metadata/core-properties'
const EXT_PROPS_REL_TYPE = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships/extended-properties'

/**
 * 生成最小合法合规的 OOXML Word 文档（.docx），包含标题 Heading 与说明段落
 */
export function createEmptyDocx(title: string = '新建文档'): Buffer {
    const safeTitle = title.trim() || '新建文档'

    const contentTypes = contentTypesXml([
        { partName: '/word/document.xml', contentType: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml' },
        { partName: '/word/styles.xml', contentType: 'application/vnd.openxmlformats-officedocument.wordprocessingml.styles+xml' },
        { partName: '/docProps/core.xml', contentType: 'application/vnd.openxmlformats-package.core-properties+xml' },
        { partName: '/docProps/app.xml', contentType: 'application/vnd.openxmlformats-officedocument.extended-properties+xml' }
    ])

    const rootRels = rootRelsXml([
        { id: 'rId1', type: `${REL_NS}/officeDocument`, target: 'word/document.xml' },
        { id: 'rId2', type: CORE_PROPS_REL_TYPE, target: 'docProps/core.xml' },
        { id: 'rId3', type: EXT_PROPS_REL_TYPE, target: 'docProps/app.xml' }
    ])

    const documentRels = `${XML_HEADER}<Relationships xmlns="${RELS_NS}"><Relationship Id="rId1" Type="${REL_NS}/styles" Target="styles.xml"/></Relationships>`

    const document = `${XML_HEADER}<w:document xmlns:w="${W_NS}"><w:body><w:p><w:pPr><w:pStyle w:val="Heading1"/></w:pPr><w:r><w:rPr><w:b/></w:rPr><w:t>${escapeXml(safeTitle)}</w:t></w:r></w:p><w:p><w:r><w:t xml:space="preserve">本文档由 UniDoc Office 办公中枢创建，可直接在 MS Word / WPS 中编辑。</w:t></w:r></w:p><w:sectPr><w:pgSz w:w="11906" w:h="16838"/><w:pgMar w:top="1440" w:right="1800" w:bottom="1440" w:left="1800" w:header="851" w:footer="992" w:gutter="0"/></w:sectPr></w:body></w:document>`

    const styles = `${XML_HEADER}<w:styles xmlns:w="${W_NS}"><w:style w:type="paragraph" w:styleId="Heading1"><w:name w:val="heading 1"/><w:basedOn w:val="Normal"/><w:next w:val="Normal"/><w:pPr><w:keepNext/><w:spacing w:before="240" w:after="120"/><w:outlineLvl w:val="0"/></w:pPr><w:rPr><w:b/><w:sz w:val="32"/><w:szCs w:val="32"/></w:rPr></w:style></w:styles>`

    return createZip([
        { name: '[Content_Types].xml', data: contentTypes },
        { name: '_rels/.rels', data: rootRels },
        { name: 'word/document.xml', data: document },
        { name: 'word/_rels/document.xml.rels', data: documentRels },
        { name: 'word/styles.xml', data: styles },
        { name: 'docProps/core.xml', data: corePropsXml(safeTitle) },
        { name: 'docProps/app.xml', data: APP_PROPS_XML }
    ])
}

const COLUMN_LETTERS = ['A', 'B', 'C', 'D', 'E', 'F', 'G', 'H']

/** xlsx 最小样式表（createEmptyXlsx 与 createXlsxFromSheets 共用） */
const STYLES_XML = `${XML_HEADER}<styleSheet xmlns="${SS_NS}"><fonts count="1"><font><sz val="11"/><name val="Calibri"/></font></fonts><fills count="2"><fill><patternFill patternType="none"/></fill><fill><patternFill patternType="gray125"/></fill></fills><borders count="1"><border><left/><right/><top/><bottom/><diagonal/></border></borders><cellStyleXfs count="1"><xf numFmtId="0" fontId="0" fillId="0" borderId="0"/></cellStyleXfs><cellXfs count="1"><xf numFmtId="0" fontId="0" fillId="0" borderId="0" xfId="0"/></cellXfs></styleSheet>`

/**
 * 生成最小合法合规的 OOXML 电子表格（.xlsx），首行为共享字符串表头
 */
export function createEmptyXlsx(sheetName: string = 'Sheet1', headers: string[] = ['列1', '列2', '列3', '列4']): Buffer {
    const safeSheetName = (sheetName.trim() || 'Sheet1').replace(/[\\/?*[\]:]/g, '_').slice(0, 31)
    const safeHeaders = headers.length > 0 ? headers.slice(0, COLUMN_LETTERS.length) : ['列1', '列2']

    const contentTypes = contentTypesXml([
        { partName: '/xl/workbook.xml', contentType: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml' },
        { partName: '/xl/worksheets/sheet1.xml', contentType: 'application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml' },
        { partName: '/xl/sharedStrings.xml', contentType: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sharedStrings+xml' },
        { partName: '/xl/styles.xml', contentType: 'application/vnd.openxmlformats-officedocument.spreadsheetml.styles+xml' },
        { partName: '/docProps/core.xml', contentType: 'application/vnd.openxmlformats-package.core-properties+xml' },
        { partName: '/docProps/app.xml', contentType: 'application/vnd.openxmlformats-officedocument.extended-properties+xml' }
    ])

    const rootRels = rootRelsXml([
        { id: 'rId1', type: `${REL_NS}/officeDocument`, target: 'xl/workbook.xml' },
        { id: 'rId2', type: CORE_PROPS_REL_TYPE, target: 'docProps/core.xml' },
        { id: 'rId3', type: EXT_PROPS_REL_TYPE, target: 'docProps/app.xml' }
    ])

    const workbook = `${XML_HEADER}<workbook xmlns="${SS_NS}" xmlns:r="${REL_NS}"><sheets><sheet name="${escapeXml(safeSheetName)}" sheetId="1" r:id="rId1"/></sheets></workbook>`

    const workbookRels = `${XML_HEADER}<Relationships xmlns="${RELS_NS}"><Relationship Id="rId1" Type="${REL_NS}/worksheet" Target="worksheets/sheet1.xml"/><Relationship Id="rId2" Type="${REL_NS}/sharedStrings" Target="sharedStrings.xml"/><Relationship Id="rId3" Type="${REL_NS}/styles" Target="styles.xml"/></Relationships>`

    const sharedStrings = `${XML_HEADER}<sst xmlns="${SS_NS}" count="${safeHeaders.length}" uniqueCount="${safeHeaders.length}">${safeHeaders
        .map((h) => `<si><t>${escapeXml(h)}</t></si>`)
        .join('')}</sst>`

    const headerCells = safeHeaders
        .map((_h, idx) => `<c r="${COLUMN_LETTERS[idx]}1" t="s"><v>${idx}</v></c>`)
        .join('')
    const sheet1 = `${XML_HEADER}<worksheet xmlns="${SS_NS}"><sheetData><row r="1">${headerCells}</row></sheetData></worksheet>`

    const styles = STYLES_XML

    return createZip([
        { name: '[Content_Types].xml', data: contentTypes },
        { name: '_rels/.rels', data: rootRels },
        { name: 'xl/workbook.xml', data: workbook },
        { name: 'xl/_rels/workbook.xml.rels', data: workbookRels },
        { name: 'xl/sharedStrings.xml', data: sharedStrings },
        { name: 'xl/worksheets/sheet1.xml', data: sheet1 },
        { name: 'xl/styles.xml', data: styles },
        { name: 'docProps/core.xml', data: corePropsXml(safeSheetName) },
        { name: 'docProps/app.xml', data: APP_PROPS_XML }
    ])
}

/**
 * 页面内编辑写回：由完整行矩阵（多工作表）生成 OOXML 电子表格（.xlsx）
 *
 * 纯数字字符串写为数值单元格（t 省略），其余进 sharedStrings；
 * 工作表名做 Excel 非法字符清洗与 31 字符截断。
 */
export function createXlsxFromSheets(sheets: Array<{ name: string; rows: string[][] }>): Buffer {
    const safeSheets = sheets.map((sheet, idx) => ({
        name: (sheet.name?.trim() || `Sheet${idx + 1}`).replace(/[\\/?*[\]:]/g, '_').slice(0, 31),
        rows: sheet.rows ?? []
    }))

    const sharedStrings: string[] = []
    const sharedIndex = new Map<string, number>()
    const intern = (text: string): number => {
        const found = sharedIndex.get(text)
        if (found !== undefined) return found
        const id = sharedStrings.length
        sharedStrings.push(text)
        sharedIndex.set(text, id)
        return id
    }

    const columnLetter = (idx: number): string => {
        let n = idx
        let label = ''
        while (n >= 0) {
            label = String.fromCharCode(65 + (n % 26)) + label
            n = Math.floor(n / 26) - 1
        }
        return label
    }

    const isNumeric = (text: string): boolean => text !== '' && /^[+-]?(\d+\.?\d*|\.\d+)([eE][+-]?\d+)?$/.test(text)

    const sheetXmls = safeSheets.map((sheet) => {
        const rowXmls: string[] = sheet.rows.map((row, rIdx) => {
            const cellXmls = row
                .map((cell, cIdx) => {
                    if (cell === '') return ''
                    const ref = `${columnLetter(cIdx)}${rIdx + 1}`
                    if (cell.startsWith('=') && cell.length > 1) {
                        return `<c r="${ref}"><f>${escapeXml(cell.slice(1))}</f></c>`
                    }
                    if (isNumeric(cell)) {
                        return `<c r="${ref}"><v>${cell}</v></c>`
                    }
                    return `<c r="${ref}" t="s"><v>${intern(cell)}</v></c>`
                })
                .join('')
            return cellXmls ? `<row r="${rIdx + 1}">${cellXmls}</row>` : ''
        })
        return `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><worksheet xmlns="${SS_NS}"><sheetData>${rowXmls.join('')}</sheetData></worksheet>`
    })

    const overrides = [
        { partName: '/xl/workbook.xml', contentType: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml' },
        { partName: '/xl/sharedStrings.xml', contentType: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sharedStrings+xml' },
        { partName: '/xl/styles.xml', contentType: 'application/vnd.openxmlformats-officedocument.spreadsheetml.styles+xml' },
        { partName: '/docProps/core.xml', contentType: 'application/vnd.openxmlformats-package.core-properties+xml' },
        { partName: '/docProps/app.xml', contentType: 'application/vnd.openxmlformats-officedocument.extended-properties+xml' }
    ]
    const sheetEntries: Array<{ name: string; data: string }> = []
    safeSheets.forEach((_sheet, idx) => {
        overrides.push({
            partName: `/xl/worksheets/sheet${idx + 1}.xml`,
            contentType: 'application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml'
        })
        sheetEntries.push({ name: `xl/worksheets/sheet${idx + 1}.xml`, data: sheetXmls[idx] })
    })

    const sheetTags = safeSheets
        .map((sheet, idx) => `<sheet name="${escapeXml(sheet.name)}" sheetId="${idx + 1}" r:id="rId${idx + 1}"/>`)
        .join('')
    const workbook = `${XML_HEADER}<workbook xmlns="${SS_NS}" xmlns:r="${REL_NS}"><sheets>${sheetTags}</sheets></workbook>`

    const sheetRels = safeSheets
        .map((_, idx) => `<Relationship Id="rId${idx + 1}" Type="${REL_NS}/worksheet" Target="worksheets/sheet${idx + 1}.xml"/>`)
        .join('')
    const workbookRels = `${XML_HEADER}<Relationships xmlns="${RELS_NS}">${sheetRels}<Relationship Id="rId${safeSheets.length + 1}" Type="${REL_NS}/sharedStrings" Target="sharedStrings.xml"/><Relationship Id="rId${safeSheets.length + 2}" Type="${REL_NS}/styles" Target="styles.xml"/></Relationships>`

    const sharedStringsXml = `${XML_HEADER}<sst xmlns="${SS_NS}" count="${sharedStrings.length}" uniqueCount="${sharedStrings.length}">${sharedStrings
        .map((s) => `<si><t xml:space="preserve">${escapeXml(s)}</t></si>`)
        .join('')}</sst>`

    return createZip([
        { name: '[Content_Types].xml', data: contentTypesXml(overrides) },
        { name: '_rels/.rels', data: rootRelsXml([
            { id: 'rId1', type: `${REL_NS}/officeDocument`, target: 'xl/workbook.xml' },
            { id: 'rId2', type: CORE_PROPS_REL_TYPE, target: 'docProps/core.xml' },
            { id: 'rId3', type: EXT_PROPS_REL_TYPE, target: 'docProps/app.xml' }
        ]) },
        { name: 'xl/workbook.xml', data: workbook },
        { name: 'xl/_rels/workbook.xml.rels', data: workbookRels },
        { name: 'xl/sharedStrings.xml', data: sharedStringsXml },
        { name: 'xl/styles.xml', data: STYLES_XML },
        ...sheetEntries,
        { name: 'docProps/core.xml', data: corePropsXml(safeSheets[0]?.name || 'Sheet1') },
        { name: 'docProps/app.xml', data: APP_PROPS_XML }
    ])
}

/**
 * 页面内编辑写回 / 多页生成：由幻灯片列表生成合法合规的 OOXML 演示文稿（.pptx）
 *
 * 每页包含 title 占位符与 body 占位符（逐条要点为独立 <a:p>），
 * 存在演说者备注时同步生成 notesSlide 与关联关系，可被 parsePptx 无损往返读取。
 */
export function createPptxFromSlides(slides: SlideItem[], docTitle?: string): Buffer {
    const safeDocTitle = (docTitle?.trim() || slides[0]?.title?.trim() || '新建演示文稿')
    const normalizedSlides: SlideItem[] =
        slides.length > 0
            ? slides
            : [{ index: 1, title: safeDocTitle, bullets: [] }]

    const overrides: Array<{ partName: string; contentType: string }> = [
        { partName: '/ppt/presentation.xml', contentType: 'application/vnd.openxmlformats-officedocument.presentationml.presentation.main+xml' },
        { partName: '/ppt/slideLayouts/slideLayout1.xml', contentType: 'application/vnd.openxmlformats-officedocument.presentationml.slideLayout+xml' },
        { partName: '/ppt/slideMasters/slideMaster1.xml', contentType: 'application/vnd.openxmlformats-officedocument.presentationml.slideMaster+xml' },
        { partName: '/ppt/theme/theme1.xml', contentType: 'application/vnd.openxmlformats-officedocument.theme+xml' },
        { partName: '/docProps/core.xml', contentType: 'application/vnd.openxmlformats-package.core-properties+xml' },
        { partName: '/docProps/app.xml', contentType: 'application/vnd.openxmlformats-officedocument.extended-properties+xml' }
    ]

    const slideEntries: Array<{ name: string; data: string }> = []
    const sldIdTags: string[] = []
    const presRels: string[] = [
        `<Relationship Id="rId1" Type="${REL_NS}/slideMaster" Target="slideMasters/slideMaster1.xml"/>`
    ]

    normalizedSlides.forEach((slide, idx) => {
        const num = idx + 1
        const relId = `rId${idx + 2}`
        const safeTitle = slide.title?.trim() || `幻灯片 ${num}`
        const bullets = (slide.bullets ?? []).map((b) => String(b ?? '').trim()).filter(Boolean)
        const notes = slide.notes?.trim() || ''

        overrides.push({
            partName: `/ppt/slides/slide${num}.xml`,
            contentType: 'application/vnd.openxmlformats-officedocument.presentationml.slide+xml'
        })
        sldIdTags.push(`<p:sldId id="${256 + idx}" r:id="${relId}"/>`)
        presRels.push(`<Relationship Id="${relId}" Type="${REL_NS}/slide" Target="slides/slide${num}.xml"/>`)

        const bulletParagraphs =
            bullets.length > 0
                ? bullets
                      .map(
                          (b) =>
                              `<a:p><a:r><a:rPr lang="zh-CN" altLang="en-US"/><a:t>${escapeXml(b)}</a:t></a:r><a:endParaRPr lang="zh-CN" altLang="en-US"/></a:p>`
                      )
                      .join('')
                : `<a:p><a:endParaRPr lang="zh-CN" altLang="en-US"/></a:p>`

        const bodyShape =
            bullets.length > 0
                ? `<p:sp><p:nvSpPr><p:cNvPr id="3" name="Content"/><p:cNvSpPr><a:spLocks noGrp="1"/></p:cNvSpPr><p:nvPr><p:ph type="body" idx="1"/></p:nvPr></p:nvSpPr><p:spPr><a:xfrm><a:off x="838200" y="1825625"/><a:ext cx="10515600" cy="4343400"/></a:xfrm></p:spPr><p:txBody><a:bodyPr/><a:lstStyle/>${bulletParagraphs}</p:txBody></p:sp>`
                : ''

        const slideXml = `${XML_HEADER}<p:sld xmlns:a="${A_NS}" xmlns:r="${REL_NS}" xmlns:p="${P_NS}"><p:cSld><p:spTree><p:nvGrpSpPr><p:cNvPr id="1" name=""/><p:cNvGrpSpPr/><p:nvPr/></p:nvGrpSpPr><p:grpSpPr/><p:sp><p:nvSpPr><p:cNvPr id="2" name="Title"/><p:cNvSpPr><a:spLocks noGrp="1"/></p:cNvSpPr><p:nvPr><p:ph type="title"/></p:nvPr></p:nvSpPr><p:spPr><a:xfrm><a:off x="838200" y="365125"/><a:ext cx="10515600" cy="1325563"/></a:xfrm></p:spPr><p:txBody><a:bodyPr/><a:lstStyle/><a:p><a:r><a:rPr lang="zh-CN" altLang="en-US"/><a:t>${escapeXml(safeTitle)}</a:t></a:r><a:endParaRPr lang="zh-CN" altLang="en-US"/></a:p></p:txBody></p:sp>${bodyShape}</p:spTree></p:cSld><p:clrMapOvr><a:masterClrMapping/></p:clrMapOvr></p:sld>`

        slideEntries.push({ name: `ppt/slides/slide${num}.xml`, data: slideXml })

        const slideRelItems = [
            `<Relationship Id="rId1" Type="${REL_NS}/slideLayout" Target="../slideLayouts/slideLayout1.xml"/>`
        ]
        if (notes) {
            overrides.push({
                partName: `/ppt/notesSlides/notesSlide${num}.xml`,
                contentType: 'application/vnd.openxmlformats-officedocument.presentationml.notesSlide+xml'
            })
            slideRelItems.push(
                `<Relationship Id="rId2" Type="${REL_NS}/notesSlide" Target="../notesSlides/notesSlide${num}.xml"/>`
            )
            const notesXml = `${XML_HEADER}<p:notes xmlns:a="${A_NS}" xmlns:r="${REL_NS}" xmlns:p="${P_NS}"><p:cSld><p:spTree><p:nvGrpSpPr><p:cNvPr id="1" name=""/><p:cNvGrpSpPr/><p:nvPr/></p:nvGrpSpPr><p:grpSpPr/><p:sp><p:nvSpPr><p:cNvPr id="2" name="Notes"/><p:cNvSpPr><a:spLocks noGrp="1"/></p:cNvSpPr><p:nvPr><p:ph type="body" idx="1"/></p:nvPr></p:nvSpPr><p:spPr/><p:txBody><a:bodyPr/><a:lstStyle/><a:p><a:r><a:rPr lang="zh-CN" altLang="en-US"/><a:t>${escapeXml(notes)}</a:t></a:r><a:endParaRPr lang="zh-CN" altLang="en-US"/></a:p></p:txBody></p:sp></p:spTree></p:cSld><p:clrMapOvr><a:masterClrMapping/></p:clrMapOvr></p:notes>`
            const notesRels = `${XML_HEADER}<Relationships xmlns="${RELS_NS}"><Relationship Id="rId1" Type="${REL_NS}/slide" Target="../slides/slide${num}.xml"/></Relationships>`
            slideEntries.push(
                { name: `ppt/notesSlides/notesSlide${num}.xml`, data: notesXml },
                { name: `ppt/notesSlides/_rels/notesSlide${num}.xml.rels`, data: notesRels }
            )
        }

        slideEntries.push({
            name: `ppt/slides/_rels/slide${num}.xml.rels`,
            data: `${XML_HEADER}<Relationships xmlns="${RELS_NS}">${slideRelItems.join('')}</Relationships>`
        })
    })

    const themeRelId = `rId${normalizedSlides.length + 2}`
    presRels.push(`<Relationship Id="${themeRelId}" Type="${REL_NS}/theme" Target="theme/theme1.xml"/>`)

    const rootRels = rootRelsXml([
        { id: 'rId1', type: `${REL_NS}/officeDocument`, target: 'ppt/presentation.xml' },
        { id: 'rId2', type: CORE_PROPS_REL_TYPE, target: 'docProps/core.xml' },
        { id: 'rId3', type: EXT_PROPS_REL_TYPE, target: 'docProps/app.xml' }
    ])

    const presentation = `${XML_HEADER}<p:presentation xmlns:a="${A_NS}" xmlns:r="${REL_NS}" xmlns:p="${P_NS}"><p:sldMasterIdLst><p:sldMasterId id="2147483648" r:id="rId1"/></p:sldMasterIdLst><p:sldIdLst>${sldIdTags.join('')}</p:sldIdLst><p:sldSz cx="12192000" cy="6858000"/><p:notesSz cx="6858000" cy="9144000"/></p:presentation>`
    const presentationRels = `${XML_HEADER}<Relationships xmlns="${RELS_NS}">${presRels.join('')}</Relationships>`

    const slideLayout = `${XML_HEADER}<p:sldLayout xmlns:a="${A_NS}" xmlns:r="${REL_NS}" xmlns:p="${P_NS}" type="title" preserve="1"><p:cSld name="Title Slide"><p:spTree><p:nvGrpSpPr><p:cNvPr id="1" name=""/><p:cNvGrpSpPr/><p:nvPr/></p:nvGrpSpPr><p:grpSpPr/></p:spTree></p:cSld><p:clrMapOvr><a:masterClrMapping/></p:clrMapOvr></p:sldLayout>`
    const slideLayoutRels = `${XML_HEADER}<Relationships xmlns="${RELS_NS}"><Relationship Id="rId1" Type="${REL_NS}/slideMaster" Target="../slideMasters/slideMaster1.xml"/></Relationships>`
    const slideMaster = `${XML_HEADER}<p:sldMaster xmlns:a="${A_NS}" xmlns:r="${REL_NS}" xmlns:p="${P_NS}"><p:cSld><p:spTree><p:nvGrpSpPr><p:cNvPr id="1" name=""/><p:cNvGrpSpPr/><p:nvPr/></p:nvGrpSpPr><p:grpSpPr/></p:spTree></p:cSld><p:clrMap bg1="lt1" tx1="dk1" bg2="lt2" tx2="dk2" accent1="accent1" accent2="accent2" accent3="accent3" accent4="accent4" accent5="accent5" accent6="accent6" hlink="hlink" folHlink="folHlink"/><p:sldLayoutIdLst><p:sldLayoutId id="2147483649" r:id="rId1"/></p:sldLayoutIdLst></p:sldMaster>`
    const slideMasterRels = `${XML_HEADER}<Relationships xmlns="${RELS_NS}"><Relationship Id="rId1" Type="${REL_NS}/slideLayout" Target="../slideLayouts/slideLayout1.xml"/><Relationship Id="rId2" Type="${REL_NS}/theme" Target="../theme/theme1.xml"/></Relationships>`
    const theme = `${XML_HEADER}<a:theme xmlns:a="${A_NS}" name="UniDoc"><a:themeElements><a:clrScheme name="UniDoc"><a:dk1><a:sysClr val="windowText" lastClr="000000"/></a:dk1><a:lt1><a:sysClr val="window" lastClr="FFFFFF"/></a:lt1><a:dk2><a:srgbClr val="44546A"/></a:dk2><a:lt2><a:srgbClr val="E7E6E6"/></a:lt2><a:accent1><a:srgbClr val="4472C4"/></a:accent1><a:accent2><a:srgbClr val="ED7D31"/></a:accent2><a:accent3><a:srgbClr val="A5A5A5"/></a:accent3><a:accent4><a:srgbClr val="FFC000"/></a:accent4><a:accent5><a:srgbClr val="5B9BD5"/></a:accent5><a:accent6><a:srgbClr val="70AD47"/></a:accent6><a:hlink><a:srgbClr val="0563C1"/></a:hlink><a:folHlink><a:srgbClr val="954F72"/></a:folHlink></a:clrScheme><a:fontScheme name="UniDoc"><a:majorFont><a:latin typeface="Calibri Light"/><a:ea typeface=""/><a:cs typeface=""/></a:majorFont><a:minorFont><a:latin typeface="Calibri"/><a:ea typeface=""/><a:cs typeface=""/></a:minorFont></a:fontScheme><a:fmtScheme name="UniDoc"><a:fillStyleLst><a:solidFill><a:schemeClr val="phClr"/></a:solidFill><a:solidFill><a:schemeClr val="phClr"/></a:solidFill><a:solidFill><a:schemeClr val="phClr"/></a:solidFill></a:fillStyleLst><a:lnStyleLst><a:ln><a:solidFill><a:schemeClr val="phClr"/></a:solidFill></a:ln><a:ln><a:solidFill><a:schemeClr val="phClr"/></a:solidFill></a:ln><a:ln><a:solidFill><a:schemeClr val="phClr"/></a:solidFill></a:ln></a:lnStyleLst><a:effectStyleLst><a:effectStyle><a:effectLst/></a:effectStyle><a:effectStyle><a:effectLst/></a:effectStyle><a:effectStyle><a:effectLst/></a:effectStyle></a:effectStyleLst><a:bgFillStyleLst><a:solidFill><a:schemeClr val="phClr"/></a:solidFill><a:solidFill><a:schemeClr val="phClr"/></a:solidFill><a:solidFill><a:schemeClr val="phClr"/></a:solidFill></a:bgFillStyleLst></a:fmtScheme></a:themeElements></a:theme>`

    return createZip([
        { name: '[Content_Types].xml', data: contentTypesXml(overrides) },
        { name: '_rels/.rels', data: rootRels },
        { name: 'ppt/presentation.xml', data: presentation },
        { name: 'ppt/_rels/presentation.xml.rels', data: presentationRels },
        ...slideEntries,
        { name: 'ppt/slideLayouts/slideLayout1.xml', data: slideLayout },
        { name: 'ppt/slideLayouts/_rels/slideLayout1.xml.rels', data: slideLayoutRels },
        { name: 'ppt/slideMasters/slideMaster1.xml', data: slideMaster },
        { name: 'ppt/slideMasters/_rels/slideMaster1.xml.rels', data: slideMasterRels },
        { name: 'ppt/theme/theme1.xml', data: theme },
        { name: 'docProps/core.xml', data: corePropsXml(safeDocTitle) },
        { name: 'docProps/app.xml', data: APP_PROPS_XML }
    ])
}

/**
 * 生成最小合法合规的 OOXML 演示文稿（.pptx），含标题版式的首张幻灯片
 */
export function createEmptyPptx(slideTitle: string = '新建演示文稿'): Buffer {
    const safeTitle = slideTitle.trim() || '新建演示文稿'
    return createPptxFromSlides([{ index: 1, title: safeTitle, bullets: [] }], safeTitle)
}

/**
 * 生成 UTF-8 带表头的最小合法 CSV
 */
export function createEmptyCsv(headers: string[] = ['列1', '列2', '列3']): string {
    const safeHeaders = headers.length > 0 ? headers : ['列1', '列2', '列3']
    return serializeCsv([safeHeaders]) + '\n'
}
