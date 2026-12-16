/**
 * 符合 RFC 4180 标准的轻量高效 CSV / TSV 解析器与序列化器
 */

export function parseCsv(text: string, delimiter?: string): string[][] {
    const raw = text.replace(/^\uFEFF/, '') // 去除 BOM
    if (!raw.trim()) return []

    const actualDelimiter = delimiter || (raw.includes('\t') && !raw.includes(',') ? '\t' : ',')
    const rows: string[][] = []
    let currentRow: string[] = []
    let currentCell = ''
    let inQuotes = false

    let i = 0
    while (i < raw.length) {
        const char = raw[i]

        if (char === '"') {
            if (inQuotes && raw[i + 1] === '"') {
                currentCell += '"'
                i += 2
                continue
            }
            inQuotes = !inQuotes
            i++
            continue
        }

        if (char === actualDelimiter && !inQuotes) {
            currentRow.push(currentCell)
            currentCell = ''
            i++
            continue
        }

        if ((char === '\r' || char === '\n') && !inQuotes) {
            currentRow.push(currentCell)
            currentCell = ''
            if (currentRow.length > 0 && (currentRow.length > 1 || currentRow[0] !== '')) {
                rows.push(currentRow)
            }
            currentRow = []
            if (char === '\r' && raw[i + 1] === '\n') {
                i++
            }
            i++
            continue
        }

        currentCell += char
        i++
    }

    if (currentCell !== '' || currentRow.length > 0) {
        currentRow.push(currentCell)
        rows.push(currentRow)
    }

    return rows
}

export function serializeCsv(rows: string[][], delimiter = ','): string {
    return rows
        .map((row) =>
            row
                .map((cell) => {
                    const str = cell ?? ''
                    if (str.includes(delimiter) || str.includes('"') || str.includes('\n') || str.includes('\r')) {
                        return `"${str.replace(/"/g, '""')}"`
                    }
                    return str
                })
                .join(delimiter)
        )
        .join('\n')
}
