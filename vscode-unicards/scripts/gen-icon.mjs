#!/usr/bin/env node
/**
 * 生成 media/unicards-128.png（128×128 RGBA，零依赖：node:zlib 手工编码 PNG）
 * 画面：两张错位的圆角卡片（后卡紫罗兰、前卡靛蓝渐变），前卡带三条白色内容线。
 */
import { deflateSync } from 'node:zlib';
import { writeFileSync, mkdirSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import path from 'node:path';

const SIZE = 128;
const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

// ---------- 像素画布 ----------
const px = new Uint8Array(SIZE * SIZE * 4);

function setPixel(x, y, [r, g, b, a]) {
  if (x < 0 || y < 0 || x >= SIZE || y >= SIZE) return;
  const i = (y * SIZE + x) * 4;
  const sa = a / 255;
  const da = px[i + 3] / 255;
  const oa = sa + da * (1 - sa);
  if (oa === 0) return;
  px[i] = Math.round((r * sa + px[i] * da * (1 - sa)) / oa);
  px[i + 1] = Math.round((g * sa + px[i + 1] * da * (1 - sa)) / oa);
  px[i + 2] = Math.round((b * sa + px[i + 2] * da * (1 - sa)) / oa);
  px[i + 3] = Math.round(oa * 255);
}

/** 圆角矩形 SDF（<0 在内部） */
function roundedRectSDF(x, y, cx, cy, hw, hh, r) {
  const dx = Math.abs(x - cx) - (hw - r);
  const dy = Math.abs(y - cy) - (hh - r);
  const ax = Math.max(dx, 0);
  const ay = Math.max(dy, 0);
  return Math.hypot(ax, ay) + Math.min(Math.max(dx, dy), 0) - r;
}

/** 抗锯齿填充圆角矩形（1px 边缘过渡） */
function fillRoundedRect(cx, cy, hw, hh, r, color) {
  for (let y = Math.floor(cy - hh) - 1; y <= Math.ceil(cy + hh) + 1; y += 1) {
    for (let x = Math.floor(cx - hw) - 1; x <= Math.ceil(cx + hw) + 1; x += 1) {
      const d = roundedRectSDF(x + 0.5, y + 0.5, cx, cy, hw, hh, r);
      if (d < 0.5) {
        const alpha = d <= -0.5 ? 1 : 0.5 - d;
        setPixel(x, y, [color[0], color[1], color[2], Math.round(color[3] * alpha)]);
      }
    }
  }
}

/** 水平圆角线（内容行） */
function fillLine(cx, cy, halfLen, thick, color) {
  fillRoundedRect(cx, cy, halfLen, thick / 2, thick / 2, color);
}

const S = SIZE / 24; // 与 SVG 同构的缩放单位

// 后卡（紫罗兰，右上错位）
fillRoundedRect(12 * S, 9.5 * S, 7.5 * S, 9 * S, 2.5 * S, [124, 108, 240, 255]);
// 前卡（靛蓝渐变，逐行插值 #6366f1 → #4f46e5）
for (let y = 0; y < SIZE; y += 1) {
  const t = Math.min(1, Math.max(0, (y - 8 * S) / (20 * S - 8 * S)));
  const r = Math.round(99 + (79 - 99) * t);
  const g = Math.round(102 + (70 - 102) * t);
  const b = Math.round(241 + (229 - 241) * t);
  const row = px;
  void row;
  // 逐像素行填充前卡
  for (let x = 0; x < SIZE; x += 1) {
    const d = roundedRectSDF(x + 0.5, y + 0.5, 11.5 * S, 16 * S, 7.5 * S, 8 * S, 2.5 * S);
    if (d < -0.5) setPixel(x, y, [r, g, b, 255]);
    else if (d < 0.5) setPixel(x, y, [r, g, b, Math.round(255 * (0.5 - d))]);
  }
}
// 前卡内容线（白）
fillLine(11.5 * S, 12 * S, 4.5 * S, 1.6 * S, [255, 255, 255, 255]);
fillLine(11.5 * S, 16 * S, 3.2 * S, 1.6 * S, [255, 255, 255, 230]);
fillLine(11.5 * S, 20 * S, 3.8 * S, 1.6 * S, [255, 255, 255, 210]);

// ---------- PNG 编码（RGBA8 → deflate → chunk） ----------
const raw = Buffer.alloc((SIZE * 4 + 1) * SIZE);
for (let y = 0; y < SIZE; y += 1) {
  raw[y * (SIZE * 4 + 1)] = 0; // filter: None
  Buffer.from(px.buffer, y * SIZE * 4, SIZE * 4).copy(raw, y * (SIZE * 4 + 1) + 1);
}

function crc32(buf) {
  let c = ~0;
  for (let i = 0; i < buf.length; i += 1) {
    c ^= buf[i];
    for (let k = 0; k < 8; k += 1) c = (c >>> 1) ^ (0xedb88320 & -(c & 1));
  }
  return ~c >>> 0;
}

function chunk(type, data) {
  const len = Buffer.alloc(4);
  len.writeUInt32BE(data.length);
  const typeBuf = Buffer.from(type, 'ascii');
  const crc = Buffer.alloc(4);
  crc.writeUInt32BE(crc32(Buffer.concat([typeBuf, data])));
  return Buffer.concat([len, typeBuf, data, crc]);
}

const ihdr = Buffer.alloc(13);
ihdr.writeUInt32BE(SIZE, 0);
ihdr.writeUInt32BE(SIZE, 4);
ihdr[8] = 8; // bit depth
ihdr[9] = 6; // color type RGBA
const png = Buffer.concat([
  Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
  chunk('IHDR', ihdr),
  chunk('IDAT', deflateSync(raw, { level: 9 })),
  chunk('IEND', Buffer.alloc(0)),
]);

mkdirSync(path.join(root, 'media'), { recursive: true });
writeFileSync(path.join(root, 'media', 'unicards-128.png'), png);
console.log(`media/unicards-128.png written (${png.length} bytes)`);
