/**
 * @uni/unicards - 通用工具：环境无关 ID 生成与本地日期时间助手
 */

export const MINUTE_MS = 60_000;
export const HOUR_MS = 3_600_000;
export const DAY_MS = 86_400_000;

let idSeq = 0;

/** 环境无关唯一 id（无 crypto 依赖，浏览器/Node 通用） */
export function newId(prefix: string): string {
  idSeq = (idSeq + 1) % 0x1_0000;
  const rand = Math.floor(Math.random() * 0x100_0000)
    .toString(36)
    .padStart(4, '0');
  return `${prefix}_${Date.now().toString(36)}${rand}${idSeq.toString(36)}`;
}

/** 本地时区当日 00:00 的 ms 时间戳 */
export function startOfDayMs(ms: number): number {
  const d = new Date(ms);
  d.setHours(0, 0, 0, 0);
  return d.getTime();
}

/** ms 时间戳 → 本地日期 YYYYMMDD 整数（buriedUntil 的约定格式） */
export function dateToInt(ms: number): number {
  const d = new Date(ms);
  return d.getFullYear() * 10_000 + (d.getMonth() + 1) * 100 + d.getDate();
}

/** YYYYMMDD 整数 → 'YYYY-MM-DD' 字符串 */
export function intToDateStr(v: number): string {
  const y = Math.floor(v / 10_000);
  const m = Math.floor((v % 10_000) / 100);
  const d = v % 100;
  return `${y}-${String(m).padStart(2, '0')}-${String(d).padStart(2, '0')}`;
}

/** ms 时间戳 → 'YYYY-MM-DD' 字符串（本地时区） */
export function msToDateStr(ms: number): string {
  return intToDateStr(dateToInt(ms));
}
