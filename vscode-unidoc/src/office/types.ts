/**
 * Unidoc 办公类多文件类型查看与编辑中枢数据规范
 */

import type {
    OfficeInspectResult,
    OfficeTargetFormat
} from '@uni/gateway-client'

export type OfficeFileType = 'document' | 'spreadsheet' | 'presentation' | 'native'

export type OfficeFormat =
    | 'docx'
    | 'doc'
    | 'rtf'
    | 'odt'
    | 'xlsx'
    | 'xls'
    | 'csv'
    | 'ods'
    | 'pptx'
    | 'ppt'
    | 'odp'
    | 'udoc'
    | 'unidoc'
    | 'md'

/** LibreOffice 后端解析来源徽标 */
export type OfficeBackendKind = 'libreoffice' | 'local'

/** 远端 office.* RPC 结构（@uni/gateway-client 线协议镜像） */
export type RemoteOfficeInspectResult = OfficeInspectResult
export type RemoteOfficeTargetFormat = OfficeTargetFormat

export interface SheetData {
    name: string
    rows: string[][]
}

export interface SpreadsheetModel {
    type: 'spreadsheet'
    format: OfficeFormat
    fileName: string
    sheets: SheetData[]
}

export interface DocHeading {
    level: number
    text: string
}

export interface DocumentModel {
    type: 'document'
    format: OfficeFormat
    fileName: string
    title: string
    headings: DocHeading[]
    paragraphs: string[]
    rawText: string
}

export interface SlideItem {
    index: number
    title: string
    bullets: string[]
    notes?: string
}

export interface PresentationModel {
    type: 'presentation'
    format: OfficeFormat
    fileName: string
    title: string
    slides: SlideItem[]
}

export type OfficeDocumentModel = SpreadsheetModel | DocumentModel | PresentationModel
