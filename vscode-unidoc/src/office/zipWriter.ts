import * as zlib from 'zlib'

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

/**
 * 纯 Node.js 内置 zlib 实现的轻量 ZIP 归档打包器（专用于生成 Office OpenXML 容器）
 */
export class SimpleZipWriter {
    private readonly entries: ZipEntryInput[] = []
    private readonly timestamp: Date

    public constructor(timestamp: Date = new Date()) {
        this.timestamp = timestamp
    }

    public addFile(name: string, data: Buffer | string): this {
        this.entries.push({ name, data })
        return this
    }

    public build(): Buffer {
        const parts: Buffer[] = []
        const compiled: CompiledEntry[] = []
        let offset = 0

        for (const entry of this.entries) {
            const nameBuf = Buffer.from(entry.name, 'utf8')
            const rawData = Buffer.isBuffer(entry.data) ? entry.data : Buffer.from(entry.data, 'utf8')
            const crc = crc32(rawData)

            let method = 8
            let payload: Buffer = zlib.deflateRawSync(rawData, { level: zlib.constants.Z_DEFAULT_COMPRESSION })
            if (payload.length >= rawData.length) {
                method = 0
                payload = rawData
            }

            const { time, date } = toDosDateTime(this.timestamp)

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
                localHeaderOffset: offset
            })

            parts.push(localHeader, nameBuf, payload)
            offset += localHeader.length + nameBuf.length + payload.length
        }

        const centralStart = offset
        for (const entry of compiled) {
            const { time, date } = toDosDateTime(this.timestamp)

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
}

export function createZip(entries: ZipEntryInput[], timestamp: Date = new Date()): Buffer {
    const writer = new SimpleZipWriter(timestamp)
    for (const entry of entries) {
        writer.addFile(entry.name, entry.data)
    }
    return writer.build()
}
