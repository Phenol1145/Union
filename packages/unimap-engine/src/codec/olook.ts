/**
 * .olook（OneLook 旧版格式）编解码别名模块。
 * .olook 与 .um 共享同一包装结构，仅 app 标识不同；
 * 序列化默认写 'OneLook' 标识以保证旧版互认。
 */
import type { AnyDocument } from '../model/index.js'
import {
    filenameFor,
    makeWrapper,
    parseUmFile,
    serializeUmFile,
    type OLookFile,
    type SerializeUmOptions,
  type UmFile,
} from './um.js'

export type { OLookFile, SerializeUmOptions, UmFile }

/** 解析 .olook 内容（等价 parseUmFile，保留应用层同名语义） */
export const parseOlookFile: (raw: string, file?: string) => OLookFile = parseUmFile

/** 序列化文档为 .olook JSON 字符串（app 默认写 'OneLook'） */
export function serializeOlookFile(doc: AnyDocument, options: SerializeUmOptions = {}): string {
    return serializeUmFile(doc, { app: 'OneLook', ...options })
}

/** 旧版 .olook 默认文件名（.olook 扩展名） */
export function olookFilenameFor(doc: AnyDocument): string {
    return filenameFor(doc).replace(/\.um$/, '.olook')
}

export { makeWrapper, filenameFor }
