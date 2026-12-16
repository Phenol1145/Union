/**
 * UniOffice 轻量电子表格公式引擎与纯表操作（零依赖、纯 TypeScript、CSP 安全）
 *
 * 设计约束：
 * - 严禁使用 eval / new Function，采用纯手写递归下降解析器（Recursive Descent Parser）；
 * - 可在 Node 单元测试中直接导入验证，并在 Webview 中以同构逻辑实时求值；
 * - 支持单元格引用（A1..ZZ999，含可选 $ 绝对引用符）、区域展开（A1:B5）、
 *   四则运算与比较运算符、常用内置函数与循环引用检测。
 */

export type FormulaErrorCode = '#CYCLE!' | '#DIV/0!' | '#VALUE!' | '#REF!' | '#ERR!'

export interface CellCoord {
    row: number
    col: number
}

const FORMULA_ERRORS: ReadonlySet<string> = new Set([
    '#CYCLE!',
    '#DIV/0!',
    '#VALUE!',
    '#REF!',
    '#ERR!'
])

const MAX_RANGE_CELLS = 100_000

class FormulaEvalError extends Error {
    public readonly code: FormulaErrorCode
    constructor(code: FormulaErrorCode) {
        super(code)
        this.code = code
    }
}

export function isFormulaError(value: unknown): value is FormulaErrorCode {
    return typeof value === 'string' && FORMULA_ERRORS.has(value)
}

/** 列号（0-based）转 Excel 列字母：0 -> A, 25 -> Z, 26 -> AA */
export function indexToColLetter(colIndex: number): string {
    if (!Number.isFinite(colIndex) || colIndex < 0) return 'A'
    let n = Math.trunc(colIndex)
    let label = ''
    while (n >= 0) {
        label = String.fromCharCode(65 + (n % 26)) + label
        n = Math.floor(n / 26) - 1
    }
    return label
}

/** Excel 列字母（大小写不敏感）转 0-based 列号：A -> 0, Z -> 25, AA -> 26 */
export function colLetterToIndex(letters: string): number {
    const clean = letters.trim().toUpperCase()
    if (!/^[A-Z]+$/.test(clean)) return -1
    let idx = 0
    for (let i = 0; i < clean.length; i++) {
        idx = idx * 26 + (clean.charCodeAt(i) - 64)
    }
    return idx - 1
}

/** 解析单元格引用（支持 $A$1 / A1 / zz999），返回 0-based 坐标，非法返回 null */
export function parseCellRef(ref: string): CellCoord | null {
    const match = /^\$?([A-Za-z]{1,3})\$?([1-9]\d*)$/.exec(ref.trim())
    if (!match) return null
    const col = colLetterToIndex(match[1])
    const row = parseInt(match[2], 10) - 1
    if (col < 0 || row < 0 || !Number.isSafeInteger(row)) return null
    return { row, col }
}

/** 展开单元格区域（如 A1:B5 或 B5:A1），按行优先返回所有坐标 */
export function expandRange(rangeExpr: string): CellCoord[] | null {
    const parts = rangeExpr.split(':')
    if (parts.length !== 2) return null
    const start = parseCellRef(parts[0])
    const end = parseCellRef(parts[1])
    if (!start || !end) return null

    const rMin = Math.min(start.row, end.row)
    const rMax = Math.max(start.row, end.row)
    const cMin = Math.min(start.col, end.col)
    const cMax = Math.max(start.col, end.col)
    const total = (rMax - rMin + 1) * (cMax - cMin + 1)
    if (total > MAX_RANGE_CELLS) return null

    const coords: CellCoord[] = []
    for (let r = rMin; r <= rMax; r++) {
        for (let c = cMin; c <= cMax; c++) {
            coords.push({ row: r, col: c })
        }
    }
    return coords
}

// ---------- 词法分析 ----------

type TokenKind =
    | 'number'
    | 'string'
    | 'ident'
    | 'op'
    | 'lparen'
    | 'rparen'
    | 'comma'
    | 'colon'
    | 'eof'

interface Token {
    kind: TokenKind
    value: string
}

function tokenize(expr: string): Token[] {
    const tokens: Token[] = []
    let i = 0
    const len = expr.length

    while (i < len) {
        const ch = expr[i]
        if (ch === ' ' || ch === '\t' || ch === '\r' || ch === '\n') {
            i++
            continue
        }

        // 字符串字面量（支持 "" 转义双引号）
        if (ch === '"') {
            let str = ''
            i++
            let closed = false
            while (i < len) {
                if (expr[i] === '"') {
                    if (expr[i + 1] === '"') {
                        str += '"'
                        i += 2
                    } else {
                        i++
                        closed = true
                        break
                    }
                } else {
                    str += expr[i++]
                }
            }
            if (!closed) throw new FormulaEvalError('#ERR!')
            tokens.push({ kind: 'string', value: str })
            continue
        }

        // 数字字面量
        if ((ch >= '0' && ch <= '9') || (ch === '.' && i + 1 < len && expr[i + 1] >= '0' && expr[i + 1] <= '9')) {
            let num = ''
            let hasDot = false
            while (i < len) {
                const c = expr[i]
                if (c >= '0' && c <= '9') {
                    num += c
                    i++
                } else if (c === '.' && !hasDot) {
                    hasDot = true
                    num += c
                    i++
                } else {
                    break
                }
            }
            tokens.push({ kind: 'number', value: num })
            continue
        }

        // 标识符 / 函数名 / 单元格引用（允许 $）
        if ((ch >= 'A' && ch <= 'Z') || (ch >= 'a' && ch <= 'z') || ch === '_' || ch === '$') {
            let ident = ''
            while (i < len) {
                const c = expr[i]
                if (
                    (c >= 'A' && c <= 'Z') ||
                    (c >= 'a' && c <= 'z') ||
                    (c >= '0' && c <= '9') ||
                    c === '_' ||
                    c === '$'
                ) {
                    ident += c
                    i++
                } else {
                    break
                }
            }
            tokens.push({ kind: 'ident', value: ident })
            continue
        }

        // 双字符比较运算符
        const two = expr.slice(i, i + 2)
        if (two === '<=' || two === '>=' || two === '<>' || two === '!=') {
            tokens.push({ kind: 'op', value: two })
            i += 2
            continue
        }

        // 单字符运算符与分隔符
        if (ch === '+' || ch === '-' || ch === '*' || ch === '/' || ch === '=' || ch === '<' || ch === '>') {
            tokens.push({ kind: 'op', value: ch })
            i++
            continue
        }
        if (ch === '(') {
            tokens.push({ kind: 'lparen', value: ch })
            i++
            continue
        }
        if (ch === ')') {
            tokens.push({ kind: 'rparen', value: ch })
            i++
            continue
        }
        if (ch === ',' || ch === ';') {
            tokens.push({ kind: 'comma', value: ch })
            i++
            continue
        }
        if (ch === ':') {
            tokens.push({ kind: 'colon', value: ch })
            i++
            continue
        }

        throw new FormulaEvalError('#ERR!')
    }

    tokens.push({ kind: 'eof', value: '' })
    return tokens
}

// ---------- 求值器（递归下降） ----------

type ScalarValue = number | string | boolean

interface EvalContext {
    rows: string[][]
    visiting: Set<string>
    cache: Map<string, ScalarValue>
}

function isStrictNumericString(text: string): boolean {
    return /^[+-]?(\d+\.?\d*|\.\d+)([eE][+-]?\d+)?$/.test(text.trim())
}

function toNumber(val: ScalarValue): number {
    if (typeof val === 'number') {
        if (!Number.isFinite(val)) throw new FormulaEvalError('#VALUE!')
        return val
    }
    if (typeof val === 'boolean') return val ? 1 : 0
    const trimmed = val.trim()
    if (trimmed === '') return 0
    if (isFormulaError(trimmed)) throw new FormulaEvalError(trimmed)
    if (!isStrictNumericString(trimmed)) throw new FormulaEvalError('#VALUE!')
    const n = Number(trimmed)
    if (!Number.isFinite(n)) throw new FormulaEvalError('#VALUE!')
    return n
}

function toBoolean(val: ScalarValue): boolean {
    if (typeof val === 'boolean') return val
    if (typeof val === 'number') return val !== 0
    const upper = val.trim().toUpperCase()
    if (upper === '' || upper === 'FALSE' || upper === '0') return false
    if (upper === 'TRUE') return true
    if (isStrictNumericString(upper)) return Number(upper) !== 0
    return true
}

function formatScalar(val: ScalarValue): string {
    if (typeof val === 'boolean') return val ? 'TRUE' : 'FALSE'
    if (typeof val === 'number') {
        if (!Number.isFinite(val)) return '#ERR!'
        if (Object.is(val, -0)) return '0'
        // 消除 IEEE-754 浮点尾差（如 0.1 + 0.2 = 0.30000000000000004）
        const rounded = Number(val.toPrecision(12))
        return String(rounded)
    }
    return val
}

function readCellScalar(ctx: EvalContext, row: number, col: number): ScalarValue {
    if (row < 0 || col < 0) throw new FormulaEvalError('#REF!')
    const key = `${row},${col}`
    if (ctx.cache.has(key)) {
        const cached = ctx.cache.get(key)!
        if (isFormulaError(cached)) throw new FormulaEvalError(cached)
        return cached
    }
    if (ctx.visiting.has(key)) {
        throw new FormulaEvalError('#CYCLE!')
    }

    const raw = ctx.rows[row]?.[col] ?? ''
    if (typeof raw !== 'string') return ''
    if (!raw.startsWith('=')) {
        if (raw === '') return ''
        if (isFormulaError(raw)) throw new FormulaEvalError(raw)
        if (isStrictNumericString(raw)) return Number(raw.trim())
        const upper = raw.trim().toUpperCase()
        if (upper === 'TRUE') return true
        if (upper === 'FALSE') return false
        return raw
    }

    ctx.visiting.add(key)
    try {
        const result = evaluateFormulaInternal(raw.slice(1), ctx)
        ctx.cache.set(key, result)
        return result
    } catch (err) {
        const code: FormulaErrorCode = err instanceof FormulaEvalError ? err.code : '#ERR!'
        ctx.cache.set(key, code)
        throw new FormulaEvalError(code)
    } finally {
        ctx.visiting.delete(key)
    }
}

type ArgItem = { kind: 'range'; values: ScalarValue[] } | { kind: 'scalar'; value: ScalarValue }

class FormulaParser {
    private pos = 0

    constructor(
        private readonly tokens: Token[],
        private readonly ctx: EvalContext
    ) {}

    private peek(offset = 0): Token {
        return this.tokens[this.pos + offset] ?? { kind: 'eof', value: '' }
    }

    private consume(): Token {
        return this.tokens[this.pos++] ?? { kind: 'eof', value: '' }
    }

    public parseExpression(): ScalarValue {
        const val = this.parseComparison()
        return val
    }

    public expectEof(): void {
        if (this.peek().kind !== 'eof') {
            throw new FormulaEvalError('#ERR!')
        }
    }

    private parseComparison(): ScalarValue {
        let left = this.parseAdditive()
        while (
            this.peek().kind === 'op' &&
            (this.peek().value === '=' ||
                this.peek().value === '<>' ||
                this.peek().value === '!=' ||
                this.peek().value === '<' ||
                this.peek().value === '<=' ||
                this.peek().value === '>' ||
                this.peek().value === '>=')
        ) {
            const op = this.consume().value
            const right = this.parseAdditive()
            left = compareValues(left, right, op)
        }
        return left
    }

    private parseAdditive(): ScalarValue {
        let left = this.parseMultiplicative()
        while (this.peek().kind === 'op' && (this.peek().value === '+' || this.peek().value === '-')) {
            const op = this.consume().value
            const right = this.parseMultiplicative()
            const a = toNumber(left)
            const b = toNumber(right)
            left = op === '+' ? a + b : a - b
        }
        return left
    }

    private parseMultiplicative(): ScalarValue {
        let left = this.parseUnary()
        while (this.peek().kind === 'op' && (this.peek().value === '*' || this.peek().value === '/')) {
            const op = this.consume().value
            const right = this.parseUnary()
            const a = toNumber(left)
            const b = toNumber(right)
            if (op === '/') {
                if (b === 0) throw new FormulaEvalError('#DIV/0!')
                left = a / b
            } else {
                left = a * b
            }
        }
        return left
    }

    private parseUnary(): ScalarValue {
        if (this.peek().kind === 'op' && (this.peek().value === '+' || this.peek().value === '-')) {
            const op = this.consume().value
            const val = toNumber(this.parseUnary())
            return op === '-' ? -val : val
        }
        return this.parsePrimary()
    }

    private parsePrimary(): ScalarValue {
        const tok = this.peek()

        if (tok.kind === 'number') {
            this.consume()
            return Number(tok.value)
        }

        if (tok.kind === 'string') {
            this.consume()
            return tok.value
        }

        if (tok.kind === 'lparen') {
            this.consume()
            const val = this.parseComparison()
            if (this.peek().kind !== 'rparen') throw new FormulaEvalError('#ERR!')
            this.consume()
            return val
        }

        if (tok.kind === 'ident') {
            // 函数调用：IDENT(...)
            if (this.peek(1).kind === 'lparen') {
                return this.parseFunctionCall()
            }
            this.consume()
            const upper = tok.value.toUpperCase()
            if (upper === 'TRUE') return true
            if (upper === 'FALSE') return false
            const coord = parseCellRef(tok.value)
            if (!coord) throw new FormulaEvalError('#REF!')
            return readCellScalar(this.ctx, coord.row, coord.col)
        }

        throw new FormulaEvalError('#ERR!')
    }

    /** 跳过当前参数对应的 token（用于 IF 未命中分支的惰性求值，避免未执行分支抛 #DIV/0!） */
    private skipArgumentTokens(): void {
        let depth = 0
        while (this.peek().kind !== 'eof') {
            const k = this.peek().kind
            if (k === 'lparen') {
                depth++
                this.consume()
            } else if (k === 'rparen') {
                if (depth === 0) return
                depth--
                this.consume()
            } else if (k === 'comma' && depth === 0) {
                return
            } else {
                this.consume()
            }
        }
    }

    private parseFunctionCall(): ScalarValue {
        const fnName = this.consume().value.toUpperCase()
        this.consume() // '('

        // IF 支持惰性分支求值
        if (fnName === 'IF') {
            if (this.peek().kind === 'rparen') throw new FormulaEvalError('#VALUE!')
            const cond = toBoolean(this.parseComparison())
            let thenVal: ScalarValue = true
            let elseVal: ScalarValue = false

            if (this.peek().kind === 'comma') {
                this.consume()
                if (cond) {
                    thenVal = this.parseComparison()
                } else {
                    this.skipArgumentTokens()
                }
            } else {
                throw new FormulaEvalError('#VALUE!')
            }

            if (this.peek().kind === 'comma') {
                this.consume()
                if (!cond) {
                    elseVal = this.parseComparison()
                } else {
                    this.skipArgumentTokens()
                }
            }

            if (this.peek().kind !== 'rparen') throw new FormulaEvalError('#ERR!')
            this.consume()
            return cond ? thenVal : elseVal
        }

        const args: ArgItem[] = []
        if (this.peek().kind !== 'rparen') {
            while (true) {
                // 检查区域参数 A1:B5
                if (
                    this.peek(0).kind === 'ident' &&
                    this.peek(1).kind === 'colon' &&
                    this.peek(2).kind === 'ident' &&
                    (this.peek(3).kind === 'comma' || this.peek(3).kind === 'rparen')
                ) {
                    const startRef = this.consume().value
                    this.consume() // ':'
                    const endRef = this.consume().value
                    const coords = expandRange(`${startRef}:${endRef}`)
                    if (!coords) throw new FormulaEvalError('#REF!')
                    const values = coords.map((coord) => readCellScalar(this.ctx, coord.row, coord.col))
                    args.push({ kind: 'range', values })
                } else {
                    args.push({ kind: 'scalar', value: this.parseComparison() })
                }

                if (this.peek().kind === 'comma') {
                    this.consume()
                    continue
                }
                break
            }
        }

        if (this.peek().kind !== 'rparen') throw new FormulaEvalError('#ERR!')
        this.consume() // ')'

        return invokeBuiltinFunction(fnName, args)
    }
}

function compareValues(a: ScalarValue, b: ScalarValue, op: string): boolean {
    const aNum = typeof a === 'number' ? a : (typeof a === 'string' && isStrictNumericString(a) ? Number(a) : null)
    const bNum = typeof b === 'number' ? b : (typeof b === 'string' && isStrictNumericString(b) ? Number(b) : null)

    if (aNum !== null && bNum !== null) {
        switch (op) {
            case '=': return aNum === bNum
            case '<>':
            case '!=': return aNum !== bNum
            case '<': return aNum < bNum
            case '<=': return aNum <= bNum
            case '>': return aNum > bNum
            case '>=': return aNum >= bNum
        }
    }

    const aStr = String(a).toLowerCase()
    const bStr = String(b).toLowerCase()
    switch (op) {
        case '=': return aStr === bStr
        case '<>':
        case '!=': return aStr !== bStr
        case '<': return aStr < bStr
        case '<=': return aStr <= bStr
        case '>': return aStr > bStr
        case '>=': return aStr >= bStr
        default: return false
    }
}

function collectNumericValues(args: ArgItem[]): number[] {
    const nums: number[] = []
    for (const arg of args) {
        if (arg.kind === 'range') {
            for (const v of arg.values) {
                if (typeof v === 'number' && Number.isFinite(v)) {
                    nums.push(v)
                }
            }
        } else {
            const v = arg.value
            if (typeof v === 'number' && Number.isFinite(v)) {
                nums.push(v)
            } else if (typeof v === 'boolean') {
                nums.push(v ? 1 : 0)
            } else if (typeof v === 'string' && v.trim() !== '') {
                if (!isStrictNumericString(v)) throw new FormulaEvalError('#VALUE!')
                nums.push(Number(v.trim()))
            }
        }
    }
    return nums
}

function invokeBuiltinFunction(name: string, args: ArgItem[]): ScalarValue {
    switch (name) {
        case 'SUM': {
            const nums = collectNumericValues(args)
            return nums.reduce((acc, n) => acc + n, 0)
        }
        case 'AVERAGE':
        case 'AVG': {
            const nums = collectNumericValues(args)
            if (nums.length === 0) throw new FormulaEvalError('#DIV/0!')
            return nums.reduce((acc, n) => acc + n, 0) / nums.length
        }
        case 'COUNT': {
            const nums = collectNumericValues(args)
            return nums.length
        }
        case 'MIN': {
            const nums = collectNumericValues(args)
            return nums.length === 0 ? 0 : Math.min(...nums)
        }
        case 'MAX': {
            const nums = collectNumericValues(args)
            return nums.length === 0 ? 0 : Math.max(...nums)
        }
        case 'ROUND': {
            if (args.length < 1 || args.length > 2 || args[0].kind !== 'scalar') {
                throw new FormulaEvalError('#VALUE!')
            }
            const value = toNumber(args[0].value)
            const digits =
                args.length === 2 && args[1].kind === 'scalar'
                    ? Math.trunc(toNumber(args[1].value))
                    : 0
            const factor = Math.pow(10, digits)
            if (!Number.isFinite(factor) || factor === 0) return 0
            return Math.round(value * factor) / factor
        }
        case 'ABS': {
            if (args.length !== 1 || args[0].kind !== 'scalar') {
                throw new FormulaEvalError('#VALUE!')
            }
            return Math.abs(toNumber(args[0].value))
        }
        case 'CONCAT': {
            let out = ''
            for (const arg of args) {
                if (arg.kind === 'range') {
                    for (const v of arg.values) {
                        out += formatScalar(v)
                    }
                } else {
                    out += formatScalar(arg.value)
                }
            }
            return out
        }
        default:
            throw new FormulaEvalError('#VALUE!')
    }
}

function evaluateFormulaInternal(expr: string, ctx: EvalContext): ScalarValue {
    const trimmed = expr.trim()
    if (!trimmed) return ''
    const tokens = tokenize(trimmed)
    const parser = new FormulaParser(tokens, ctx)
    const result = parser.parseExpression()
    parser.expectEof()
    return result
}

/** 独立求值一个公式字符串（带或不带前导 `=`） */
export function evaluateFormula(formula: string, rows: string[][] = []): string {
    const expr = formula.startsWith('=') ? formula.slice(1) : formula
    const ctx: EvalContext = {
        rows,
        visiting: new Set<string>(),
        cache: new Map<string, ScalarValue>()
    }
    try {
        return formatScalar(evaluateFormulaInternal(expr, ctx))
    } catch (err) {
        return err instanceof FormulaEvalError ? err.code : '#ERR!'
    }
}

/** 求值指定单元格（非公式单元格原样返回） */
export function evaluateCell(rows: string[][], row: number, col: number): string {
    const raw = rows[row]?.[col] ?? ''
    if (!raw.startsWith('=')) return raw
    const ctx: EvalContext = {
        rows,
        visiting: new Set<string>(),
        cache: new Map<string, ScalarValue>()
    }
    try {
        return formatScalar(readCellScalar(ctx, row, col))
    } catch (err) {
        return err instanceof FormulaEvalError ? err.code : '#ERR!'
    }
}

/** 求值整张工作表，返回与输入同维度的显示字符串矩阵 */
export function evaluateSheet(rows: string[][]): string[][] {
    const ctx: EvalContext = {
        rows,
        visiting: new Set<string>(),
        cache: new Map<string, ScalarValue>()
    }
    return rows.map((row, rIdx) =>
        row.map((cell, cIdx) => {
            if (typeof cell !== 'string' || !cell.startsWith('=')) {
                return cell === undefined || cell === null ? '' : String(cell)
            }
            try {
                return formatScalar(readCellScalar(ctx, rIdx, cIdx))
            } catch (err) {
                return err instanceof FormulaEvalError ? err.code : '#ERR!'
            }
        })
    )
}

// ---------- 纯表结构操作（不可变，返回新矩阵） ----------

function cloneRows(rows: string[][]): string[][] {
    return rows.map((r) => [...r])
}

/** 在 afterRowIndex 下方插入一行空白行 */
export function insertRow(rows: string[][], afterRowIndex: number): string[][] {
    const next = cloneRows(rows)
    const width = next.reduce((max, r) => Math.max(max, r.length), 0)
    const insertAt = Math.max(0, Math.min(next.length, afterRowIndex + 1))
    next.splice(insertAt, 0, new Array<string>(width).fill(''))
    return next
}

/** 删除 rowIndex 指定行（越界时返回副本不变） */
export function deleteRow(rows: string[][], rowIndex: number): string[][] {
    const next = cloneRows(rows)
    if (rowIndex >= 0 && rowIndex < next.length) {
        next.splice(rowIndex, 1)
    }
    return next
}

/** 在 afterColIndex 右侧插入一列空白列 */
export function insertCol(rows: string[][], afterColIndex: number): string[][] {
    const next = cloneRows(rows)
    const insertAt = Math.max(0, afterColIndex + 1)
    for (const row of next) {
        while (row.length < insertAt) row.push('')
        row.splice(insertAt, 0, '')
    }
    return next
}

/** 删除 colIndex 指定列 */
export function deleteCol(rows: string[][], colIndex: number): string[][] {
    const next = cloneRows(rows)
    if (colIndex < 0) return next
    for (const row of next) {
        if (colIndex < row.length) {
            row.splice(colIndex, 1)
        }
    }
    return next
}

/** 按指定列排序工作表（默认保留首行表头；数值按大小比较，文本按字典序，空值置底） */
export function sortSheetByCol(
    rows: string[][],
    colIndex: number,
    direction: 'asc' | 'desc' = 'asc',
    keepHeader = true
): string[][] {
    if (rows.length <= 1 || colIndex < 0) return cloneRows(rows)
    const evaluated = evaluateSheet(rows)
    const startIdx = keepHeader ? 1 : 0
    const header = keepHeader ? [[...rows[0]]] : []

    const indexed = rows.slice(startIdx).map((row, i) => ({
        row: [...row],
        evalVal: (evaluated[startIdx + i]?.[colIndex] ?? '').trim()
    }))

    const dir = direction === 'desc' ? -1 : 1
    indexed.sort((a, b) => {
        const aEmpty = a.evalVal === ''
        const bEmpty = b.evalVal === ''
        if (aEmpty && bEmpty) return 0
        if (aEmpty) return 1
        if (bEmpty) return -1

        const aNum = isStrictNumericString(a.evalVal) ? Number(a.evalVal) : null
        const bNum = isStrictNumericString(b.evalVal) ? Number(b.evalVal) : null
        if (aNum !== null && bNum !== null) {
            return (aNum - bNum) * dir
        }
        return a.evalVal.localeCompare(b.evalVal, undefined, { numeric: true, sensitivity: 'base' }) * dir
    })

    return [...header, ...indexed.map((item) => item.row)]
}

/** 解析来自 Excel / LibreOffice / 网页表格的剪贴板 TSV（无制表符且含逗号时回退 CSV 解析） */
export function parseClipboardTsv(text: string): string[][] {
    if (!text) return []
    // 规范化换行并去除 Excel 复制末尾常见的单个尾换行
    const normalized = text.replace(/\r\n/g, '\n').replace(/\r/g, '\n')
    const trimmedTrailing = normalized.endsWith('\n') ? normalized.slice(0, -1) : normalized
    if (trimmedTrailing === '') return []

    const delimiter = trimmedTrailing.includes('\t')
        ? '\t'
        : trimmedTrailing.includes(',')
          ? ','
          : '\t'

    const rows: string[][] = []
    let currentRow: string[] = []
    let currentCell = ''
    let inQuotes = false

    for (let i = 0; i < trimmedTrailing.length; i++) {
        const ch = trimmedTrailing[i]
        if (inQuotes) {
            if (ch === '"') {
                if (trimmedTrailing[i + 1] === '"') {
                    currentCell += '"'
                    i++
                } else {
                    inQuotes = false
                }
            } else {
                currentCell += ch
            }
        } else if (ch === '"' && currentCell === '') {
            inQuotes = true
        } else if (ch === delimiter) {
            currentRow.push(currentCell)
            currentCell = ''
        } else if (ch === '\n') {
            currentRow.push(currentCell)
            rows.push(currentRow)
            currentRow = []
            currentCell = ''
        } else {
            currentCell += ch
        }
    }
    currentRow.push(currentCell)
    rows.push(currentRow)
    return rows
}

/** 将粘贴的二维矩阵从 (startRow, startCol) 起写入工作表副本 */
export function applyClipboardPaste(
    rows: string[][],
    startRow: number,
    startCol: number,
    pastedMatrix: string[][]
): string[][] {
    if (pastedMatrix.length === 0) return cloneRows(rows)
    const next = cloneRows(rows)
    const r0 = Math.max(0, startRow)
    const c0 = Math.max(0, startCol)

    for (let dr = 0; dr < pastedMatrix.length; dr++) {
        const targetRow = r0 + dr
        while (next.length <= targetRow) next.push([])
        const srcRow = pastedMatrix[dr]
        const dstRow = next[targetRow]
        for (let dc = 0; dc < srcRow.length; dc++) {
            const targetCol = c0 + dc
            while (dstRow.length <= targetCol) dstRow.push('')
            dstRow[targetCol] = srcRow[dc]
        }
    }
    return next
}
