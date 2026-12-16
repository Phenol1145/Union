/**
 * DB Kernel — openCypher 子集 → SQLite SQL 编译器
 *
 * 支持的子集：
 * - 单节点模式：MATCH (n) / MATCH (n:Kind) / MATCH (n {id: $id, kind: '...'})
 * - 单跳边模式：MATCH (a)-[r:REL]->(b) / (a)<-[r:REL]-(b) / (a)-[r:REL]-(b)
 * - 变长路径：MATCH (a)-[:CONTAINS*1..5]->(b) / (a)-[:CONTAINS*]->(b)（编译为 WITH RECURSIVE + 环路保护）
 * - WHERE 子句：=、<>、!=、>、<、>=、<=、CONTAINS、STARTS WITH、ENDS WITH、IS [NOT] NULL、IN、AND、OR、$param
 * - RETURN [DISTINCT] 投影：节点对象、边对象、属性（含 props / props.<key>）、count(...)、AS 别名
 * - ORDER BY / LIMIT
 */
import type { SQLInputValue } from 'node:sqlite';

export interface CypherNodeValue {
  id: string;
  kind: string;
  label: string;
  props: Record<string, unknown>;
  contentHash: string | null;
  canonicalHash: string | null;
  createdAt: number;
  updatedAt: number;
}

export interface CypherEdgeValue {
  id: string;
  srcId: string;
  dstId: string;
  relType: string;
  orderIndex: number | null;
  props: Record<string, unknown>;
  scopePointerId: string | null;
  createdAt: number;
}

export type CypherColumnKind = 'node' | 'edge' | 'json' | 'scalar';

export interface CypherColumnSpec {
  outputName: string;
  kind: CypherColumnKind;
  sqlPrefix: string;
}

export interface CompiledCypher {
  sql: string;
  bindValues: SQLInputValue[];
  columns: CypherColumnSpec[];
}

interface NodePattern {
  variable: string;
  sqlAlias: string;
  label?: string;
  props: Record<string, ParsedValue>;
}

interface EdgePattern {
  variable?: string;
  sqlAlias: string;
  relTypes: string[];
  direction: 'out' | 'in' | 'both';
  varLength?: { min: number; max: number };
}

type ParsedValue =
  | { kind: 'param'; name: string }
  | { kind: 'literal'; value: SQLInputValue };

const DEFAULT_MAX_VAR_DEPTH = 16;
const HARD_MAX_VAR_DEPTH = 64;

const NODE_FIELD_MAP: Record<string, { col: string; isJson?: boolean }> = {
  id: { col: 'id' },
  kind: { col: 'kind' },
  label: { col: 'label' },
  props: { col: 'props_json', isJson: true },
  props_json: { col: 'props_json', isJson: true },
  contentHash: { col: 'content_hash' },
  content_hash: { col: 'content_hash' },
  canonicalHash: { col: 'canonical_hash' },
  canonical_hash: { col: 'canonical_hash' },
  createdAt: { col: 'created_at' },
  created_at: { col: 'created_at' },
  updatedAt: { col: 'updated_at' },
  updated_at: { col: 'updated_at' },
};

const EDGE_FIELD_MAP: Record<string, { col: string; isJson?: boolean }> = {
  id: { col: 'id' },
  srcId: { col: 'src_id' },
  src_id: { col: 'src_id' },
  dstId: { col: 'dst_id' },
  dst_id: { col: 'dst_id' },
  relType: { col: 'rel_type' },
  rel_type: { col: 'rel_type' },
  orderIndex: { col: 'order_index' },
  order_index: { col: 'order_index' },
  props: { col: 'props_json', isJson: true },
  props_json: { col: 'props_json', isJson: true },
  scopePointerId: { col: 'scope_pointer_id' },
  scope_pointer_id: { col: 'scope_pointer_id' },
  createdAt: { col: 'created_at' },
  created_at: { col: 'created_at' },
};

/** 校验安全标识符（防止 SQL 注入） */
function assertSafeIdent(ident: string, context: string): string {
  if (!/^[A-Za-z_][A-Za-z0-9_]*$/.test(ident)) {
    throw new Error(`Cypher 语法错误：非法标识符 "${ident}"（${context}）`);
  }
  return ident;
}

/** 校验安全 JSON 路径键 */
function assertSafeJsonKey(key: string): string {
  if (!/^[A-Za-z_][A-Za-z0-9_.-]*$/.test(key)) {
    throw new Error(`Cypher 语法错误：非法属性路径 "${key}"`);
  }
  return key;
}

/** 在顶层（忽略引号与括号内部）查找关键字位置 */
function findTopLevelKeyword(input: string, keyword: string, startFrom = 0): number {
  const upper = input.toUpperCase();
  const target = keyword.toUpperCase();
  let parenDepth = 0;
  let braceDepth = 0;
  let bracketDepth = 0;
  let quote: '"' | "'" | null = null;

  for (let i = startFrom; i < input.length; i += 1) {
    const ch = input[i];
    if (quote) {
      if (ch === '\\') {
        i += 1;
        continue;
      }
      if (ch === quote) quote = null;
      continue;
    }
    if (ch === "'" || ch === '"') {
      quote = ch;
      continue;
    }
    if (ch === '(') parenDepth += 1;
    else if (ch === ')') parenDepth -= 1;
    else if (ch === '{') braceDepth += 1;
    else if (ch === '}') braceDepth -= 1;
    else if (ch === '[') bracketDepth += 1;
    else if (ch === ']') bracketDepth -= 1;

    if (parenDepth === 0 && braceDepth === 0 && bracketDepth === 0) {
      if (upper.startsWith(target, i)) {
        const prev = i > 0 ? input[i - 1] : ' ';
        const next = i + target.length < input.length ? input[i + target.length] : ' ';
        const prevOk = !/[A-Za-z0-9_]/.test(prev);
        const nextOk = !/[A-Za-z0-9_]/.test(next);
        if (prevOk && nextOk) return i;
      }
    }
  }
  return -1;
}

/** 在顶层按分隔符拆分字符串（忽略引号与括号内部） */
function splitTopLevel(input: string, sep: string): string[] {
  const parts: string[] = [];
  let parenDepth = 0;
  let braceDepth = 0;
  let bracketDepth = 0;
  let quote: '"' | "'" | null = null;
  let lastIdx = 0;
  const upper = input.toUpperCase();
  const sepUpper = sep.toUpperCase();
  const isWordSep = /^[A-Za-z]+$/.test(sep);

  for (let i = 0; i < input.length; i += 1) {
    const ch = input[i];
    if (quote) {
      if (ch === '\\') {
        i += 1;
        continue;
      }
      if (ch === quote) quote = null;
      continue;
    }
    if (ch === "'" || ch === '"') {
      quote = ch;
      continue;
    }
    if (ch === '(') parenDepth += 1;
    else if (ch === ')') parenDepth -= 1;
    else if (ch === '{') braceDepth += 1;
    else if (ch === '}') braceDepth -= 1;
    else if (ch === '[') bracketDepth += 1;
    else if (ch === ']') bracketDepth -= 1;

    if (parenDepth === 0 && braceDepth === 0 && bracketDepth === 0) {
      if (upper.startsWith(sepUpper, i)) {
        if (isWordSep) {
          const prev = i > 0 ? input[i - 1] : ' ';
          const next = i + sep.length < input.length ? input[i + sep.length] : ' ';
          if (/[A-Za-z0-9_]/.test(prev) || /[A-Za-z0-9_]/.test(next)) {
            continue;
          }
        }
        parts.push(input.slice(lastIdx, i).trim());
        i += sep.length - 1;
        lastIdx = i + 1;
      }
    }
  }
  const tail = input.slice(lastIdx).trim();
  if (tail) parts.push(tail);
  return parts;
}

/** 解析字面量或 $param */
function parseValueToken(raw: string): ParsedValue {
  const s = raw.trim();
  if (s.startsWith('$')) {
    const name = assertSafeIdent(s.slice(1), '参数名');
    return { kind: 'param', name };
  }
  if ((s.startsWith("'") && s.endsWith("'")) || (s.startsWith('"') && s.endsWith('"'))) {
    const inner = s.slice(1, -1).replace(/\\(['"\\])/g, '$1');
    return { kind: 'literal', value: inner };
  }
  if (/^null$/i.test(s)) {
    return { kind: 'literal', value: null };
  }
  if (/^true$/i.test(s)) {
    return { kind: 'literal', value: 1 };
  }
  if (/^false$/i.test(s)) {
    return { kind: 'literal', value: 0 };
  }
  if (/^-?\d+(\.\d+)?$/.test(s)) {
    return { kind: 'literal', value: Number(s) };
  }
  throw new Error(`Cypher 语法错误：无法解析的值字面量 "${raw}"`);
}

function resolveValue(val: ParsedValue, params: Record<string, unknown>): SQLInputValue {
  if (val.kind === 'literal') return val.value;
  if (!(val.name in params)) {
    throw new Error(`Cypher 参数缺失：未提供 $${val.name}`);
  }
  const v = params[val.name];
  if (v === undefined || v === null) return null;
  if (typeof v === 'boolean') return v ? 1 : 0;
  if (typeof v === 'string' || typeof v === 'number' || typeof v === 'bigint') return v;
  return JSON.stringify(v);
}

/** 解析内联属性对象 { id: $id, kind: 'atom' } */
function parseInlineProps(body: string): Record<string, ParsedValue> {
  const result: Record<string, ParsedValue> = {};
  const trimmed = body.trim();
  if (!trimmed) return result;
  const entries = splitTopLevel(trimmed, ',');
  for (const entry of entries) {
    const colonIdx = entry.indexOf(':');
    if (colonIdx === -1) {
      throw new Error(`Cypher 语法错误：内联属性缺少冒号 "${entry}"`);
    }
    const key = assertSafeJsonKey(entry.slice(0, colonIdx).trim());
    const valRaw = entry.slice(colonIdx + 1).trim();
    result[key] = parseValueToken(valRaw);
  }
  return result;
}

/** 解析节点模式 (n:Kind {id: $id}) */
function parseNodePattern(raw: string, fallbackVar: string, sqlAlias: string): NodePattern {
  let s = raw.trim();
  if (!s.startsWith('(') || !s.endsWith(')')) {
    throw new Error(`Cypher 语法错误：无效节点模式 "${raw}"`);
  }
  s = s.slice(1, -1).trim();

  let props: Record<string, ParsedValue> = {};
  const braceStart = s.indexOf('{');
  if (braceStart !== -1) {
    if (!s.endsWith('}')) {
      throw new Error(`Cypher 语法错误：节点内联属性括号未闭合 "${raw}"`);
    }
    props = parseInlineProps(s.slice(braceStart + 1, -1));
    s = s.slice(0, braceStart).trim();
  }

  let variable = fallbackVar;
  let label: string | undefined;

  if (s.length > 0) {
    const colonIdx = s.indexOf(':');
    if (colonIdx === -1) {
      variable = assertSafeIdent(s, '节点变量');
    } else {
      const vPart = s.slice(0, colonIdx).trim();
      const lPart = s.slice(colonIdx + 1).trim();
      if (vPart) variable = assertSafeIdent(vPart, '节点变量');
      if (lPart) {
        if (!/^[A-Za-z_][A-Za-z0-9_.-]*$/.test(lPart)) {
          throw new Error(`Cypher 语法错误：非法节点标签 "${lPart}"`);
        }
        label = lPart;
      }
    }
  }

  return { variable, sqlAlias, label, props };
}

/** 解析边模式 -[r:REL*1..5]-> / <-[r:REL]- / -[r:REL]- / --> / <-- / -- */
function parseEdgePattern(raw: string, sqlAlias: string): EdgePattern {
  const s = raw.trim();
  let direction: 'out' | 'in' | 'both';
  let inner: string;

  if (s.startsWith('<-') && s.endsWith('-')) {
    direction = 'in';
    inner = s.slice(2, -1).trim();
  } else if (s.startsWith('-') && s.endsWith('->')) {
    direction = 'out';
    inner = s.slice(1, -2).trim();
  } else if (s.startsWith('-') && s.endsWith('-')) {
    direction = 'both';
    inner = s.slice(1, -1).trim();
  } else {
    throw new Error(`Cypher 语法错误：无效边模式 "${raw}"`);
  }

  if (!inner) {
    return { sqlAlias, relTypes: [], direction };
  }
  if (!inner.startsWith('[') || !inner.endsWith(']')) {
    throw new Error(`Cypher 语法错误：无效边中括号模式 "${raw}"`);
  }
  let spec = inner.slice(1, -1).trim();
  if (!spec) {
    return { sqlAlias, relTypes: [], direction };
  }

  let varLength: { min: number; max: number } | undefined;
  const starIdx = spec.indexOf('*');
  if (starIdx !== -1) {
    const rangeStr = spec.slice(starIdx + 1).trim();
    spec = spec.slice(0, starIdx).trim();
    if (!rangeStr) {
      varLength = { min: 1, max: DEFAULT_MAX_VAR_DEPTH };
    } else if (/^\d+$/.test(rangeStr)) {
      const exact = Number(rangeStr);
      varLength = { min: exact, max: Math.min(exact, HARD_MAX_VAR_DEPTH) };
    } else {
      const m = rangeStr.match(/^(\d*)\.\.(\d*)$/);
      if (!m) {
        throw new Error(`Cypher 语法错误：无效变长路径范围 "*${rangeStr}"`);
      }
      const min = m[1] ? Number(m[1]) : 1;
      const max = m[2] ? Math.min(Number(m[2]), HARD_MAX_VAR_DEPTH) : DEFAULT_MAX_VAR_DEPTH;
      if (min > max) {
        throw new Error(`Cypher 语法错误：变长路径下界大于上界 "*${rangeStr}"`);
      }
      varLength = { min, max };
    }
  }

  let variable: string | undefined;
  const relTypes: string[] = [];

  if (spec) {
    const colonIdx = spec.indexOf(':');
    if (colonIdx === -1) {
      variable = assertSafeIdent(spec, '边变量');
    } else {
      const vPart = spec.slice(0, colonIdx).trim();
      const tPart = spec.slice(colonIdx + 1).trim();
      if (vPart) variable = assertSafeIdent(vPart, '边变量');
      if (tPart) {
        for (const rt of tPart.split('|')) {
          const clean = rt.trim();
          if (!/^[A-Za-z_][A-Za-z0-9_.-]*$/.test(clean)) {
            throw new Error(`Cypher 语法错误：非法边类型 "${clean}"`);
          }
          relTypes.push(clean);
        }
      }
    }
  }

  return { variable, sqlAlias, relTypes, direction, varLength };
}

/** 切分 MATCH 子句为节点与可选边+第二节点 */
function parseMatchPattern(matchClause: string): {
  left: NodePattern;
  edge?: EdgePattern;
  right?: NodePattern;
} {
  const s = matchClause.trim();
  if (!s.startsWith('(')) {
    throw new Error(`Cypher 语法错误：MATCH 模式必须以 "(" 开头，收到 "${matchClause}"`);
  }

  // 找到第一个节点的闭合 ')'
  let depth = 0;
  let quote: '"' | "'" | null = null;
  let firstEnd = -1;
  for (let i = 0; i < s.length; i += 1) {
    const ch = s[i];
    if (quote) {
      if (ch === '\\') {
        i += 1;
        continue;
      }
      if (ch === quote) quote = null;
      continue;
    }
    if (ch === "'" || ch === '"') {
      quote = ch;
      continue;
    }
    if (ch === '(') depth += 1;
    else if (ch === ')') {
      depth -= 1;
      if (depth === 0) {
        firstEnd = i;
        break;
      }
    }
  }
  if (firstEnd === -1) {
    throw new Error(`Cypher 语法错误：节点括号未闭合 "${matchClause}"`);
  }

  const leftRaw = s.slice(0, firstEnd + 1);
  const rest = s.slice(firstEnd + 1).trim();
  const left = parseNodePattern(leftRaw, '__n0', '_n0');

  if (!rest) {
    return { left };
  }

  // 找到第二个节点的起始 '('（忽略边方括号内）
  let secondStart = -1;
  let bracketDepth = 0;
  quote = null;
  for (let i = 0; i < rest.length; i += 1) {
    const ch = rest[i];
    if (quote) {
      if (ch === '\\') {
        i += 1;
        continue;
      }
      if (ch === quote) quote = null;
      continue;
    }
    if (ch === "'" || ch === '"') {
      quote = ch;
      continue;
    }
    if (ch === '[') bracketDepth += 1;
    else if (ch === ']') bracketDepth -= 1;
    else if (ch === '(' && bracketDepth === 0) {
      secondStart = i;
      break;
    }
  }
  if (secondStart === -1) {
    throw new Error(`Cypher 语法错误：边模式后缺少目标节点 "${matchClause}"`);
  }

  const edgeRaw = rest.slice(0, secondStart).trim();
  const rightRaw = rest.slice(secondStart).trim();
  const edge = parseEdgePattern(edgeRaw, '_e0');
  const right = parseNodePattern(rightRaw, '__n1', '_n1');

  return { left, edge, right };
}

interface VarBinding {
  kind: 'node' | 'edge';
  sqlAlias: string;
}

/** 将 Cypher 属性表达式（如 a.id / a.props.foo / type(r) / id(a)）编译为 SQL 表达式 */
function compilePropExpr(
  expr: string,
  bindings: Map<string, VarBinding>
): { sql: string; isJson?: boolean } {
  const s = expr.trim();

  const fnMatch = s.match(/^(type|id)\s*\(\s*([A-Za-z_][A-Za-z0-9_]*)\s*\)$/i);
  if (fnMatch) {
    const fnName = fnMatch[1].toLowerCase();
    const varName = fnMatch[2];
    const binding = bindings.get(varName);
    if (!binding) {
      throw new Error(`Cypher 语义错误：未定义变量 "${varName}"`);
    }
    if (fnName === 'type') {
      if (binding.kind !== 'edge') {
        throw new Error(`Cypher 语义错误：type() 仅可用于边变量 "${varName}"`);
      }
      return { sql: `${binding.sqlAlias}.rel_type` };
    }
    return { sql: `${binding.sqlAlias}.id` };
  }

  const dotIdx = s.indexOf('.');
  if (dotIdx === -1) {
    throw new Error(`Cypher 语法错误：期望属性表达式，收到 "${expr}"`);
  }

  const varName = assertSafeIdent(s.slice(0, dotIdx).trim(), '变量名');
  const fieldPath = s.slice(dotIdx + 1).trim();
  const binding = bindings.get(varName);
  if (!binding) {
    throw new Error(`Cypher 语义错误：未定义变量 "${varName}"`);
  }

  if (fieldPath.startsWith('props.')) {
    const jsonKey = assertSafeJsonKey(fieldPath.slice('props.'.length));
    return { sql: `json_extract(${binding.sqlAlias}.props_json, '$.${jsonKey}')` };
  }

  const fieldMap = binding.kind === 'node' ? NODE_FIELD_MAP : EDGE_FIELD_MAP;
  const mapped = fieldMap[fieldPath];
  if (mapped) {
    return { sql: `${binding.sqlAlias}.${mapped.col}`, isJson: mapped.isJson };
  }

  // 兜底：将未在顶层列中的字段映射到 props_json 的属性
  const safeKey = assertSafeJsonKey(fieldPath);
  return { sql: `json_extract(${binding.sqlAlias}.props_json, '$.${safeKey}')` };
}

/** 编译 WHERE 子句（支持 AND / OR / 括号 / 比较运算符 / CONTAINS / STARTS WITH / ENDS WITH / IS [NOT] NULL / IN） */
function compileWhereClause(
  whereStr: string,
  bindings: Map<string, VarBinding>,
  params: Record<string, unknown>,
  bindValues: SQLInputValue[]
): string {
  const s = whereStr.trim();
  if (!s) return '';

  // 剥离最外层冗余括号
  if (s.startsWith('(') && s.endsWith(')')) {
    let depth = 0;
    let wrapsWhole = true;
    let quote: '"' | "'" | null = null;
    for (let i = 0; i < s.length - 1; i += 1) {
      const ch = s[i];
      if (quote) {
        if (ch === '\\') {
          i += 1;
          continue;
        }
        if (ch === quote) quote = null;
        continue;
      }
      if (ch === "'" || ch === '"') quote = ch;
      else if (ch === '(') depth += 1;
      else if (ch === ')') {
        depth -= 1;
        if (depth === 0) {
          wrapsWhole = false;
          break;
        }
      }
    }
    if (wrapsWhole) {
      return `(${compileWhereClause(s.slice(1, -1), bindings, params, bindValues)})`;
    }
  }

  // 优先按 OR 拆分（低优先级）
  const orParts = splitTopLevel(s, 'OR');
  if (orParts.length > 1) {
    return `(${orParts.map((p) => compileWhereClause(p, bindings, params, bindValues)).join(' OR ')})`;
  }

  // 再按 AND 拆分
  const andParts = splitTopLevel(s, 'AND');
  if (andParts.length > 1) {
    return andParts.map((p) => compileWhereClause(p, bindings, params, bindValues)).join(' AND ');
  }

  // 单原子谓词
  const isNotNull = s.match(/^(.+?)\s+IS\s+NOT\s+NULL$/i);
  if (isNotNull) {
    const lhs = compilePropExpr(isNotNull[1], bindings);
    return `${lhs.sql} IS NOT NULL`;
  }
  const isNull = s.match(/^(.+?)\s+IS\s+NULL$/i);
  if (isNull) {
    const lhs = compilePropExpr(isNull[1], bindings);
    return `${lhs.sql} IS NULL`;
  }

  // CONTAINS / STARTS WITH / ENDS WITH
  const strOpMatch = s.match(/^(.+?)\s+(CONTAINS|STARTS\s+WITH|ENDS\s+WITH)\s+(.+)$/i);
  if (strOpMatch) {
    const lhs = compilePropExpr(strOpMatch[1], bindings);
    const op = strOpMatch[2].replace(/\s+/g, ' ').toUpperCase();
    const rhsVal = resolveValue(parseValueToken(strOpMatch[3]), params);
    const rhsStr = rhsVal === null ? '' : String(rhsVal);
    if (op === 'CONTAINS') {
      bindValues.push(rhsStr);
      return `INSTR(${lhs.sql}, ?) > 0`;
    }
    if (op === 'STARTS WITH') {
      bindValues.push(`${rhsStr}%`);
      return `${lhs.sql} LIKE ?`;
    }
    bindValues.push(`%${rhsStr}`);
    return `${lhs.sql} LIKE ?`;
  }

  // IN 操作符
  const inMatch = s.match(/^(.+?)\s+IN\s+(.+)$/i);
  if (inMatch) {
    const lhs = compilePropExpr(inMatch[1], bindings);
    const rhsRaw = inMatch[2].trim();
    let listVals: SQLInputValue[];
    if (rhsRaw.startsWith('$')) {
      const pName = assertSafeIdent(rhsRaw.slice(1), 'IN 参数');
      const arr = params[pName];
      if (!Array.isArray(arr)) {
        throw new Error(`Cypher 参数错误：IN 运算符要求 $${pName} 为数组`);
      }
      listVals = arr.map((item) =>
        item === undefined || item === null
          ? null
          : typeof item === 'string' || typeof item === 'number' || typeof item === 'bigint'
            ? item
            : String(item)
      );
    } else if (rhsRaw.startsWith('[') && rhsRaw.endsWith(']')) {
      const inner = rhsRaw.slice(1, -1).trim();
      listVals = inner
        ? splitTopLevel(inner, ',').map((tok) => resolveValue(parseValueToken(tok), params))
        : [];
    } else {
      throw new Error(`Cypher 语法错误：无效 IN 列表 "${rhsRaw}"`);
    }
    if (listVals.length === 0) return '0 = 1';
    for (const v of listVals) bindValues.push(v);
    return `${lhs.sql} IN (${listVals.map(() => '?').join(', ')})`;
  }

  // 常规比较运算符：<> != >= <= = > <
  const cmpMatch = s.match(/^(.+?)\s*(<>|!=|>=|<=|=|>|<)\s*(.+)$/);
  if (cmpMatch) {
    const lhs = compilePropExpr(cmpMatch[1], bindings);
    const op = cmpMatch[2] === '!=' ? '<>' : cmpMatch[2];
    const rhsRaw = cmpMatch[3].trim();
    // 右侧也可能是另一个变量属性（如 a.id <> b.id）
    if (rhsRaw.includes('.') && !rhsRaw.startsWith("'") && !rhsRaw.startsWith('"') && !/^-?\d/.test(rhsRaw)) {
      const rhs = compilePropExpr(rhsRaw, bindings);
      return `${lhs.sql} ${op} ${rhs.sql}`;
    }
    const rhsVal = resolveValue(parseValueToken(rhsRaw), params);
    bindValues.push(rhsVal);
    return `${lhs.sql} ${op} ?`;
  }

  throw new Error(`Cypher 语法错误：不支持的 WHERE 条件 "${s}"`);
}

/** 编译内联属性与标签过滤为 SQL 条件 */
function compileNodeInlineConditions(
  node: NodePattern,
  params: Record<string, unknown>,
  bindValues: SQLInputValue[]
): string[] {
  const conds: string[] = [];
  if (node.label) {
    bindValues.push(node.label);
    conds.push(`${node.sqlAlias}.kind = ?`);
  }
  for (const [key, parsedVal] of Object.entries(node.props)) {
    const val = resolveValue(parsedVal, params);
    const mapped = NODE_FIELD_MAP[key];
    bindValues.push(val);
    if (mapped) {
      conds.push(`${node.sqlAlias}.${mapped.col} = ?`);
    } else {
      conds.push(`json_extract(${node.sqlAlias}.props_json, '$.${key}') = ?`);
    }
  }
  return conds;
}

/**
 * 将 openCypher 子集查询编译为参数化 SQLite SQL
 */
export function compileCypher(
  query: string,
  params: Record<string, unknown> = {}
): CompiledCypher {
  const trimmed = query.trim().replace(/;+\s*$/, '');
  const matchIdx = findTopLevelKeyword(trimmed, 'MATCH', 0);
  if (matchIdx !== 0) {
    throw new Error('Cypher 语法错误：查询必须以 MATCH 开头');
  }
  const returnIdx = findTopLevelKeyword(trimmed, 'RETURN', 5);
  if (returnIdx === -1) {
    throw new Error('Cypher 语法错误：缺少 RETURN 子句');
  }

  const whereIdx = findTopLevelKeyword(trimmed, 'WHERE', 5);
  const effectiveWhereIdx = whereIdx !== -1 && whereIdx < returnIdx ? whereIdx : -1;

  const orderByIdx = findTopLevelKeyword(trimmed, 'ORDER BY', returnIdx + 6);
  const limitIdx = findTopLevelKeyword(trimmed, 'LIMIT', returnIdx + 6);

  const matchPart = trimmed
    .slice(5, effectiveWhereIdx !== -1 ? effectiveWhereIdx : returnIdx)
    .trim();
  const wherePart =
    effectiveWhereIdx !== -1 ? trimmed.slice(effectiveWhereIdx + 5, returnIdx).trim() : '';

  const returnEnd =
    orderByIdx !== -1
      ? orderByIdx
      : limitIdx !== -1
        ? limitIdx
        : trimmed.length;
  const returnPart = trimmed.slice(returnIdx + 6, returnEnd).trim();

  const orderByPart =
    orderByIdx !== -1
      ? trimmed.slice(orderByIdx + 8, limitIdx !== -1 ? limitIdx : trimmed.length).trim()
      : '';
  const limitPart = limitIdx !== -1 ? trimmed.slice(limitIdx + 5).trim() : '';

  const pattern = parseMatchPattern(matchPart);
  const bindings = new Map<string, VarBinding>();
  bindings.set(pattern.left.variable, { kind: 'node', sqlAlias: pattern.left.sqlAlias });
  if (pattern.right) {
    bindings.set(pattern.right.variable, { kind: 'node', sqlAlias: pattern.right.sqlAlias });
  }
  if (pattern.edge?.variable) {
    if (pattern.edge.varLength) {
      throw new Error('Cypher 限制：变长路径暂不支持绑定边变量');
    }
    bindings.set(pattern.edge.variable, { kind: 'edge', sqlAlias: pattern.edge.sqlAlias });
  }

  const cteBindValues: SQLInputValue[] = [];
  const whereBindValues: SQLInputValue[] = [];
  let cteSql = '';
  let fromSql = '';
  const whereConds: string[] = [];

  if (!pattern.edge || !pattern.right) {
    // 单节点查询
    fromSql = `FROM nodes ${pattern.left.sqlAlias}`;
  } else if (pattern.edge.varLength) {
    // 变长路径查询 → WITH RECURSIVE（带环路保护）
    const { min, max } = pattern.edge.varLength;
    const relFilter = (alias: string): string => {
      if (pattern.edge!.relTypes.length === 0) return '';
      const placeholders = pattern.edge!.relTypes.map(() => '?').join(', ');
      return ` AND ${alias}.rel_type IN (${placeholders})`;
    };

    const pushRelBinds = (): void => {
      for (const rt of pattern.edge!.relTypes) {
        cteBindValues.push(rt);
      }
    };

    const baseParts: string[] = [];
    if (min === 0) {
      baseParts.push(
        `SELECT id AS src_id, id AS dst_id, 0 AS depth, ',' || id || ',' AS visited FROM nodes`
      );
    }

    if (max >= 1) {
      if (pattern.edge.direction === 'out') {
        pushRelBinds();
        baseParts.push(
          `SELECT e.src_id AS src_id, e.dst_id AS dst_id, 1 AS depth, ',' || e.src_id || ',' || e.dst_id || ',' AS visited FROM edges e WHERE 1=1${relFilter('e')}`
        );
      } else if (pattern.edge.direction === 'in') {
        pushRelBinds();
        baseParts.push(
          `SELECT e.dst_id AS src_id, e.src_id AS dst_id, 1 AS depth, ',' || e.dst_id || ',' || e.src_id || ',' AS visited FROM edges e WHERE 1=1${relFilter('e')}`
        );
      } else {
        pushRelBinds();
        baseParts.push(
          `SELECT e.src_id AS src_id, e.dst_id AS dst_id, 1 AS depth, ',' || e.src_id || ',' || e.dst_id || ',' AS visited FROM edges e WHERE 1=1${relFilter('e')}`
        );
        pushRelBinds();
        baseParts.push(
          `SELECT e.dst_id AS src_id, e.src_id AS dst_id, 1 AS depth, ',' || e.dst_id || ',' || e.src_id || ',' AS visited FROM edges e WHERE 1=1${relFilter('e')}`
        );
      }
    }

    const recParts: string[] = [];
    if (max > 1) {
      if (pattern.edge.direction === 'out') {
        pushRelBinds();
        recParts.push(
          `SELECT p.src_id, e.dst_id, p.depth + 1, p.visited || e.dst_id || ',' FROM _path p JOIN edges e ON e.src_id = p.dst_id WHERE p.depth >= 1 AND p.depth < ${max} AND INSTR(p.visited, ',' || e.dst_id || ',') = 0${relFilter('e')}`
        );
      } else if (pattern.edge.direction === 'in') {
        pushRelBinds();
        recParts.push(
          `SELECT p.src_id, e.src_id, p.depth + 1, p.visited || e.src_id || ',' FROM _path p JOIN edges e ON e.dst_id = p.dst_id WHERE p.depth >= 1 AND p.depth < ${max} AND INSTR(p.visited, ',' || e.src_id || ',') = 0${relFilter('e')}`
        );
      } else {
        pushRelBinds();
        recParts.push(
          `SELECT p.src_id, e.dst_id, p.depth + 1, p.visited || e.dst_id || ',' FROM _path p JOIN edges e ON e.src_id = p.dst_id WHERE p.depth >= 1 AND p.depth < ${max} AND INSTR(p.visited, ',' || e.dst_id || ',') = 0${relFilter('e')}`
        );
        pushRelBinds();
        recParts.push(
          `SELECT p.src_id, e.src_id, p.depth + 1, p.visited || e.src_id || ',' FROM _path p JOIN edges e ON e.dst_id = p.dst_id WHERE p.depth >= 1 AND p.depth < ${max} AND INSTR(p.visited, ',' || e.src_id || ',') = 0${relFilter('e')}`
        );
      }
    }

    const unionBody = [...baseParts, ...recParts].join(' UNION ALL ');
    cteSql = `WITH RECURSIVE _path(src_id, dst_id, depth, visited) AS (${unionBody}) `;
    fromSql = `FROM nodes ${pattern.left.sqlAlias} JOIN _path _p ON _p.src_id = ${pattern.left.sqlAlias}.id JOIN nodes ${pattern.right.sqlAlias} ON ${pattern.right.sqlAlias}.id = _p.dst_id`;
    whereConds.push(`_p.depth >= ${min}`);
  } else {
    // 单跳边查询
    const eAlias = pattern.edge.sqlAlias;
    const lAlias = pattern.left.sqlAlias;
    const rAlias = pattern.right.sqlAlias;

    if (pattern.edge.direction === 'out') {
      fromSql = `FROM nodes ${lAlias} JOIN edges ${eAlias} ON ${eAlias}.src_id = ${lAlias}.id JOIN nodes ${rAlias} ON ${rAlias}.id = ${eAlias}.dst_id`;
    } else if (pattern.edge.direction === 'in') {
      fromSql = `FROM nodes ${lAlias} JOIN edges ${eAlias} ON ${eAlias}.dst_id = ${lAlias}.id JOIN nodes ${rAlias} ON ${rAlias}.id = ${eAlias}.src_id`;
    } else {
      fromSql = `FROM nodes ${lAlias} JOIN edges ${eAlias} ON (${eAlias}.src_id = ${lAlias}.id OR ${eAlias}.dst_id = ${lAlias}.id) JOIN nodes ${rAlias} ON ((${eAlias}.src_id = ${lAlias}.id AND ${rAlias}.id = ${eAlias}.dst_id) OR (${eAlias}.dst_id = ${lAlias}.id AND ${rAlias}.id = ${eAlias}.src_id))`;
    }

    if (pattern.edge.relTypes.length > 0) {
      for (const rt of pattern.edge.relTypes) whereBindValues.push(rt);
      whereConds.push(
        `${eAlias}.rel_type IN (${pattern.edge.relTypes.map(() => '?').join(', ')})`
      );
    }
  }

  // 内联节点属性条件
  whereConds.push(...compileNodeInlineConditions(pattern.left, params, whereBindValues));
  if (pattern.right) {
    whereConds.push(...compileNodeInlineConditions(pattern.right, params, whereBindValues));
  }

  // WHERE 子句
  if (wherePart) {
    whereConds.push(compileWhereClause(wherePart, bindings, params, whereBindValues));
  }

  // RETURN 子句
  let distinctSql = '';
  let returnItemsStr = returnPart;
  if (/^DISTINCT\b/i.test(returnItemsStr)) {
    distinctSql = 'DISTINCT ';
    returnItemsStr = returnItemsStr.replace(/^DISTINCT\b\s*/i, '');
  }

  const returnItems = splitTopLevel(returnItemsStr, ',');
  if (returnItems.length === 0) {
    throw new Error('Cypher 语法错误：RETURN 至少需要一个投影项');
  }

  const selectExprs: string[] = [];
  const columns: CypherColumnSpec[] = [];
  const aliasToSqlExpr = new Map<string, string>();

  returnItems.forEach((rawItem, idx) => {
    const asMatch = rawItem.match(/^(.+?)\s+AS\s+([A-Za-z_][A-Za-z0-9_]*)$/i);
    const exprPart = asMatch ? asMatch[1].trim() : rawItem.trim();
    const explicitAlias = asMatch ? assertSafeIdent(asMatch[2], 'RETURN 别名') : undefined;
    const prefix = `__c${idx}`;

    // count(...) 聚合支持
    const countMatch = exprPart.match(/^count\s*\(\s*(DISTINCT\s+)?(\*|[A-Za-z_][A-Za-z0-9_.]*)\s*\)$/i);
    if (countMatch) {
      const isDist = Boolean(countMatch[1]);
      const inner = countMatch[2];
      let innerSql = '*';
      if (inner !== '*') {
        const b = bindings.get(inner);
        innerSql = b ? `${b.sqlAlias}.id` : compilePropExpr(inner, bindings).sql;
      }
      const sqlExpr = `COUNT(${isDist ? 'DISTINCT ' : ''}${innerSql})`;
      const outputName = explicitAlias ?? exprPart;
      selectExprs.push(`${sqlExpr} AS "${prefix}"`);
      columns.push({ outputName, kind: 'scalar', sqlPrefix: prefix });
      aliasToSqlExpr.set(outputName, sqlExpr);
      return;
    }

    // 整个节点或边变量
    const directBinding = bindings.get(exprPart);
    if (directBinding) {
      const outputName = explicitAlias ?? exprPart;
      if (directBinding.kind === 'node') {
        const a = directBinding.sqlAlias;
        selectExprs.push(
          `${a}.id AS "${prefix}__id"`,
          `${a}.kind AS "${prefix}__kind"`,
          `${a}.label AS "${prefix}__label"`,
          `${a}.props_json AS "${prefix}__props_json"`,
          `${a}.content_hash AS "${prefix}__content_hash"`,
          `${a}.canonical_hash AS "${prefix}__canonical_hash"`,
          `${a}.created_at AS "${prefix}__created_at"`,
          `${a}.updated_at AS "${prefix}__updated_at"`
        );
        columns.push({ outputName, kind: 'node', sqlPrefix: prefix });
        aliasToSqlExpr.set(outputName, `${a}.id`);
      } else {
        const a = directBinding.sqlAlias;
        selectExprs.push(
          `${a}.id AS "${prefix}__id"`,
          `${a}.src_id AS "${prefix}__src_id"`,
          `${a}.dst_id AS "${prefix}__dst_id"`,
          `${a}.rel_type AS "${prefix}__rel_type"`,
          `${a}.order_index AS "${prefix}__order_index"`,
          `${a}.props_json AS "${prefix}__props_json"`,
          `${a}.scope_pointer_id AS "${prefix}__scope_pointer_id"`,
          `${a}.created_at AS "${prefix}__created_at"`
        );
        columns.push({ outputName, kind: 'edge', sqlPrefix: prefix });
        aliasToSqlExpr.set(outputName, `${a}.id`);
      }
      return;
    }

    // 属性表达式
    const compiled = compilePropExpr(exprPart, bindings);
    const outputName = explicitAlias ?? exprPart;
    selectExprs.push(`${compiled.sql} AS "${prefix}"`);
    columns.push({
      outputName,
      kind: compiled.isJson ? 'json' : 'scalar',
      sqlPrefix: prefix,
    });
    aliasToSqlExpr.set(outputName, compiled.sql);
  });

  // ORDER BY 子句
  let orderBySql = '';
  if (orderByPart) {
    const orderItems = splitTopLevel(orderByPart, ',').map((item) => {
      const m = item.match(/^(.+?)(?:\s+(ASC|DESC))?$/i);
      if (!m) throw new Error(`Cypher 语法错误：无效 ORDER BY 项 "${item}"`);
      const exprRaw = m[1].trim();
      const dir = m[2] ? ` ${m[2].toUpperCase()}` : '';
      const aliased = aliasToSqlExpr.get(exprRaw);
      if (aliased) return `${aliased}${dir}`;
      return `${compilePropExpr(exprRaw, bindings).sql}${dir}`;
    });
    orderBySql = ` ORDER BY ${orderItems.join(', ')}`;
  }

  // LIMIT 子句
  const limitBindValues: SQLInputValue[] = [];
  let limitSql = '';
  if (limitPart) {
    const val = resolveValue(parseValueToken(limitPart), params);
    const num = Number(val);
    if (!Number.isInteger(num) || num < 0) {
      throw new Error(`Cypher 语法错误：LIMIT 必须为非负整数，收到 "${limitPart}"`);
    }
    limitBindValues.push(num);
    limitSql = ' LIMIT ?';
  }

  const whereSql = whereConds.length > 0 ? ` WHERE ${whereConds.join(' AND ')}` : '';
  const sql = `${cteSql}SELECT ${distinctSql}${selectExprs.join(', ')} ${fromSql}${whereSql}${orderBySql}${limitSql}`;
  const bindValues: SQLInputValue[] = [...cteBindValues, ...whereBindValues, ...limitBindValues];

  return { sql, bindValues, columns };
}

function safeParseJsonObject(raw: unknown): Record<string, unknown> {
  if (typeof raw !== 'string' || !raw) return {};
  try {
    const parsed = JSON.parse(raw);
    return parsed && typeof parsed === 'object' && !Array.isArray(parsed)
      ? (parsed as Record<string, unknown>)
      : {};
  } catch {
    return {};
  }
}

/** 将 SQLite 原始行物化为 Cypher 投影结果 */
export function materializeCypherRows<T = Record<string, unknown>>(
  rawRows: Record<string, unknown>[],
  columns: CypherColumnSpec[]
): T[] {
  return rawRows.map((row) => {
    const out: Record<string, unknown> = {};
    for (const col of columns) {
      if (col.kind === 'node') {
        const node: CypherNodeValue = {
          id: String(row[`${col.sqlPrefix}__id`] ?? ''),
          kind: String(row[`${col.sqlPrefix}__kind`] ?? ''),
          label: String(row[`${col.sqlPrefix}__label`] ?? ''),
          props: safeParseJsonObject(row[`${col.sqlPrefix}__props_json`]),
          contentHash:
            row[`${col.sqlPrefix}__content_hash`] === null ||
            row[`${col.sqlPrefix}__content_hash`] === undefined
              ? null
              : String(row[`${col.sqlPrefix}__content_hash`]),
          canonicalHash:
            row[`${col.sqlPrefix}__canonical_hash`] === null ||
            row[`${col.sqlPrefix}__canonical_hash`] === undefined
              ? null
              : String(row[`${col.sqlPrefix}__canonical_hash`]),
          createdAt: Number(row[`${col.sqlPrefix}__created_at`] ?? 0),
          updatedAt: Number(row[`${col.sqlPrefix}__updated_at`] ?? 0),
        };
        out[col.outputName] = node;
      } else if (col.kind === 'edge') {
        const edge: CypherEdgeValue = {
          id: String(row[`${col.sqlPrefix}__id`] ?? ''),
          srcId: String(row[`${col.sqlPrefix}__src_id`] ?? ''),
          dstId: String(row[`${col.sqlPrefix}__dst_id`] ?? ''),
          relType: String(row[`${col.sqlPrefix}__rel_type`] ?? ''),
          orderIndex:
            row[`${col.sqlPrefix}__order_index`] === null ||
            row[`${col.sqlPrefix}__order_index`] === undefined
              ? null
              : Number(row[`${col.sqlPrefix}__order_index`]),
          props: safeParseJsonObject(row[`${col.sqlPrefix}__props_json`]),
          scopePointerId:
            row[`${col.sqlPrefix}__scope_pointer_id`] === null ||
            row[`${col.sqlPrefix}__scope_pointer_id`] === undefined
              ? null
              : String(row[`${col.sqlPrefix}__scope_pointer_id`]),
          createdAt: Number(row[`${col.sqlPrefix}__created_at`] ?? 0),
        };
        out[col.outputName] = edge;
      } else if (col.kind === 'json') {
        out[col.outputName] = safeParseJsonObject(row[col.sqlPrefix]);
      } else {
        out[col.outputName] = row[col.sqlPrefix];
      }
    }
    return out as T;
  });
}
