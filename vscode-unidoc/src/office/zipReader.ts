import * as zlib from 'zlib'

export interface ZipEntry {
    name: string
    compressionMethod: number
    compressedSize: number
    uncompressedSize: number
    dataOffset: number
}

/**
 * 纯 Node.js 内置 zlib 实现的轻量 ZIP 归档读取器（专用于读取 Office OpenXML 内部文档与工作表）
 */
export class SimpleZipReader {
    private buffer: Buffer
    private entries: Map<string, ZipEntry> = new Map()

    constructor(buffer: Buffer) {
        this.buffer = buffer
        this.parseCentralDirectory()
    }

    private parseCentralDirectory(): void {
        const buf = this.buffer
        // 从末尾寻找 EOCD (End of Central Directory Record, 0x06054b50)
        let eocdOffset = -1
        for (let i = buf.length - 22; i >= Math.max(0, buf.length - 65557); i--) {
            if (buf.readUInt32LE(i) === 0x06054b50) {
                eocdOffset = i
                break
            }
        }

        if (eocdOffset === -1) {
            // 回退按 Local File Header 逐项扫描
            this.parseLocalHeaders()
            return
        }

        const cdOffset = buf.readUInt32LE(eocdOffset + 16)
        const totalEntries = buf.readUInt16LE(eocdOffset + 10)

        let offset = cdOffset
        for (let i = 0; i < totalEntries && offset < eocdOffset; i++) {
            if (buf.readUInt32LE(offset) !== 0x02014b50) {
                break
            }

            const compressionMethod = buf.readUInt16LE(offset + 10)
            const compressedSize = buf.readUInt32LE(offset + 20)
            const uncompressedSize = buf.readUInt32LE(offset + 24)
            const fileNameLen = buf.readUInt16LE(offset + 28)
            const extraFieldLen = buf.readUInt16LE(offset + 30)
            const commentLen = buf.readUInt16LE(offset + 32)
            const localHeaderOffset = buf.readUInt32LE(offset + 42)

            const name = buf.toString('utf8', offset + 46, offset + 46 + fileNameLen)

            // 从 Local Header 计算数据实际起始位置
            const localFnLen = buf.readUInt16LE(localHeaderOffset + 26)
            const localExtraLen = buf.readUInt16LE(localHeaderOffset + 28)
            const dataOffset = localHeaderOffset + 30 + localFnLen + localExtraLen

            this.entries.set(name, {
                name,
                compressionMethod,
                compressedSize,
                uncompressedSize,
                dataOffset
            })

            offset += 46 + fileNameLen + extraFieldLen + commentLen
        }
    }

    private parseLocalHeaders(): void {
        const buf = this.buffer
        let offset = 0
        while (offset + 30 <= buf.length) {
            if (buf.readUInt32LE(offset) !== 0x04034b50) {
                break
            }

            const compressionMethod = buf.readUInt16LE(offset + 8)
            const compressedSize = buf.readUInt32LE(offset + 18)
            const uncompressedSize = buf.readUInt32LE(offset + 22)
            const fileNameLen = buf.readUInt16LE(offset + 26)
            const extraFieldLen = buf.readUInt16LE(offset + 28)

            const name = buf.toString('utf8', offset + 30, offset + 30 + fileNameLen)
            const dataOffset = offset + 30 + fileNameLen + extraFieldLen

            this.entries.set(name, {
                name,
                compressionMethod,
                compressedSize,
                uncompressedSize,
                dataOffset
            })

            offset = dataOffset + compressedSize
        }
    }

    public getFileNames(): string[] {
        return Array.from(this.entries.keys())
    }

    public readText(entryName: string): string | null {
        const entry = this.entries.get(entryName)
        if (!entry) return null

        const rawData = this.buffer.subarray(entry.dataOffset, entry.dataOffset + entry.compressedSize)
        if (entry.compressionMethod === 0) {
            // 未压缩 (Stored)
            return rawData.toString('utf8')
        } else if (entry.compressionMethod === 8) {
            // Deflate 压缩
            try {
                const decompressed = zlib.inflateRawSync(rawData)
                return decompressed.toString('utf8')
            } catch {
                return null
            }
        }
        return null
    }
}
