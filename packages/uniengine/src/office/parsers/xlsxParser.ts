import type { OfficeSheetData } from '../libreoffice.js';
import { SimpleZipReader } from './zipReader.js';
import { parseCsv } from './csvParser.js';

export interface ParsedSpreadsheetResult {
  format: string;
  fileName: string;
  sheets: OfficeSheetData[];
}

function decodeXmlEntities(str: string): string {
  return str
    .replace(/&#x([0-9a-fA-F]+);/g, (_, hex: string) => String.fromCodePoint(parseInt(hex, 16)))
    .replace(/&#(\d+);/g, (_, dec: string) => String.fromCodePoint(parseInt(dec, 10)))
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'");
}

/** workbook.xml 中按声明顺序提取工作表名 */
function readWorkbookSheetNames(workbookXml: string | null): string[] {
  if (!workbookXml) return [];
  const sheetMatches = workbookXml.match(/<sheet\b[^>]*>/g);
  if (!sheetMatches) return [];
  return sheetMatches
    .map((tag) => {
      const nameMatch = tag.match(/name="([^"]*)"/);
      return nameMatch ? decodeXmlEntities(nameMatch[1]) : '';
    })
    .filter((name) => name !== '');
}

/**
 * 纯 JS 电子表格结构解析（.xlsx / .xls 兜底）
 */
export function parseXlsxBuffer(buffer: Buffer, fileName: string): ParsedSpreadsheetResult {
  try {
    const zip = new SimpleZipReader(buffer);
    const fileNames = zip.getFileNames();

    if (fileNames.length === 0) {
      return fallbackParseXls(buffer, fileName);
    }

    // 1. 读取 sharedStrings.xml
    const sharedStrings: string[] = [];
    const ssXml = zip.readText('xl/sharedStrings.xml');
    if (ssXml) {
      const siMatches = ssXml.match(/<si\b[^>]*>([\s\S]*?)<\/si>/g);
      if (siMatches) {
        for (const si of siMatches) {
          const tMatches = si.match(/<t\b[^>]*>([\s\S]*?)<\/t>/g);
          if (tMatches) {
            const text = tMatches.map((t) => t.replace(/<[^>]+>/g, '')).join('');
            sharedStrings.push(decodeXmlEntities(text));
          } else {
            sharedStrings.push('');
          }
        }
      }
    }

    // 2. 读取工作表列表（按 sheet 编号自然序排列，名称优先取 workbook.xml 声明）
    const sheets: OfficeSheetData[] = [];
    const sheetFiles = fileNames
      .filter((n) => n.startsWith('xl/worksheets/sheet') && n.endsWith('.xml'))
      .sort((a, b) => {
        const numA = parseInt(a.match(/sheet(\d+)\.xml/)?.[1] || '0', 10);
        const numB = parseInt(b.match(/sheet(\d+)\.xml/)?.[1] || '0', 10);
        return numA - numB || a.localeCompare(b);
      });

    const workbookSheetNames = readWorkbookSheetNames(zip.readText('xl/workbook.xml'));

    let sheetIdx = 1;
    for (const sheetPath of sheetFiles) {
      const xml = zip.readText(sheetPath);
      if (!xml) continue;

      const sheetName = workbookSheetNames[sheetIdx - 1] ?? `Sheet${sheetIdx}`;
      sheetIdx += 1;
      const rows: string[][] = [];

      const rowMatches = xml.match(/<row\b[^>]*>([\s\S]*?)<\/row>/g);
      if (rowMatches) {
        for (const rowXml of rowMatches) {
          const cellMatches = rowXml.match(/<c\b([^>]*)>([\s\S]*?)<\/c>/g);
          const rowData: string[] = [];
          if (cellMatches) {
            for (const cellXml of cellMatches) {
              const isShared = cellXml.includes('t="s"');
              const isInline = cellXml.includes('t="inlineStr"');

              let val = '';
              if (isShared) {
                const vMatch = cellXml.match(/<v>(\d+)<\/v>/);
                if (vMatch) {
                  const idx = parseInt(vMatch[1], 10);
                  val = sharedStrings[idx] || '';
                }
              } else if (isInline) {
                const tMatch = cellXml.match(/<t\b[^>]*>([\s\S]*?)<\/t>/);
                if (tMatch) {
                  val = decodeXmlEntities(tMatch[1]);
                }
              } else {
                const vMatch = cellXml.match(/<v>([\s\S]*?)<\/v>/);
                if (vMatch) {
                  val = decodeXmlEntities(vMatch[1]);
                }
              }
              rowData.push(val);
            }
          }
          if (rowData.length > 0) {
            rows.push(rowData);
          }
        }
      }

      sheets.push({
        name: sheetName,
        rows: rows.length > 0 ? rows : [['']],
      });
    }

    if (sheets.length === 0) {
      sheets.push({ name: 'Sheet1', rows: [['(空表格)']] });
    }

    return {
      format: 'xlsx',
      fileName,
      sheets,
    };
  } catch {
    return fallbackParseXls(buffer, fileName);
  }
}

function fallbackParseXls(buffer: Buffer, fileName: string): ParsedSpreadsheetResult {
  const raw = buffer.toString('utf8');
  if (raw.includes('\t') || raw.includes(',')) {
    const rows = parseCsv(raw);
    return {
      format: 'xls',
      fileName,
      sheets: [{ name: 'Sheet1', rows }],
    };
  }

  return {
    format: 'xls',
    fileName,
    sheets: [
      {
        name: 'Sheet1',
        rows: [
          ['提示', '此二进制旧版 .xls 文件推荐转换为 .xlsx 或 .csv 获取最佳渲染与交互体验'],
          ['文件大小', `${buffer.length} bytes`],
        ],
      },
    ],
  };
}
