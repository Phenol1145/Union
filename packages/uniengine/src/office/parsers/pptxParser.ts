import type { OfficeSlideItem } from '../libreoffice.js';
import { SimpleZipReader } from './zipReader.js';

export interface ParsedPresentationResult {
  format: string;
  fileName: string;
  title: string;
  slides: OfficeSlideItem[];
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

/**
 * 纯 JS 演示文稿结构解析（.pptx / .ppt 兜底）
 */
export function parsePptxBuffer(buffer: Buffer, fileName: string): ParsedPresentationResult {
  try {
    const zip = new SimpleZipReader(buffer);
    const fileNames = zip.getFileNames();

    const slideFiles = fileNames
      .filter((n) => n.startsWith('ppt/slides/slide') && n.endsWith('.xml'))
      .sort((a, b) => {
        const numA = parseInt(a.match(/slide(\d+)\.xml/)?.[1] || '0', 10);
        const numB = parseInt(b.match(/slide(\d+)\.xml/)?.[1] || '0', 10);
        return numA - numB;
      });

    if (slideFiles.length === 0) {
      return fallbackParsePpt(buffer, fileName);
    }

    const slides: OfficeSlideItem[] = [];

    slideFiles.forEach((slidePath, idx) => {
      const xml = zip.readText(slidePath);
      if (!xml) return;

      const textMatches = xml.match(/<a:t\b[^>]*>([\s\S]*?)<\/a:t>/g);
      const texts = textMatches
        ? textMatches.map((m) => decodeXmlEntities(m.replace(/<[^>]+>/g, '').trim())).filter(Boolean)
        : [];

      const title = texts[0] || `幻灯片 ${idx + 1}`;
      const bullets = texts.slice(1);

      // 尝试读取对应的演说者备注 notesSlide
      const notePath = `ppt/notesSlides/notesSlide${idx + 1}.xml`;
      let notes: string | undefined;
      const noteXml = zip.readText(notePath);
      if (noteXml) {
        const noteMatches = noteXml.match(/<a:t\b[^>]*>([\s\S]*?)<\/a:t>/g);
        if (noteMatches) {
          notes = noteMatches
            .map((m) => decodeXmlEntities(m.replace(/<[^>]+>/g, '').trim()))
            .filter(Boolean)
            .join(' ');
        }
      }

      slides.push({
        index: idx + 1,
        title,
        bullets,
        notes,
      });
    });

    return {
      format: 'pptx',
      fileName,
      title: slides[0]?.title || fileName,
      slides: slides.length > 0 ? slides : [{ index: 1, title: '空白演示页', bullets: [] }],
    };
  } catch {
    return fallbackParsePpt(buffer, fileName);
  }
}

function fallbackParsePpt(buffer: Buffer, fileName: string): ParsedPresentationResult {
  const raw = buffer.toString('utf8').replace(/[^\x20-\x7E\u4e00-\u9fa5\r\n\t]/g, ' ');
  const lines = raw
    .split(/[\r\n]+/)
    .map((l) => l.trim())
    .filter((l) => l.length > 3);

  return {
    format: 'ppt',
    fileName,
    title: fileName,
    slides: [
      {
        index: 1,
        title: fileName,
        bullets: lines.slice(0, 10),
        notes: '从旧版 PPT 文件中提取的内容片段',
      },
    ],
  };
}
