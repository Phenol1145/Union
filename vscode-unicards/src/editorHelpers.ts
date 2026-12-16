/**
 * UniAnki 编辑工作室 & 模板工坊纯辅助函数（零 vscode 依赖，可被 Node 单测直接加载）
 */

export const BUILTIN_MODEL_IDS = ['basic', 'basic-reversed', 'cloze'] as const

export const AUTO_SAVE_DEBOUNCE_MS = 700

export interface TemplatePreset {
    key: string
    label: string
    name: string
    type: 'standard' | 'cloze'
    fields: string[]
    templates: Array<{ name: string; front: string; back: string }>
    css: string
}

export const TEMPLATE_PRESETS: TemplatePreset[] = [
    {
        key: 'concept-example-derivation',
        label: '概念 + 例题 + 推导',
        name: '概念 + 例题 + 推导',
        type: 'standard',
        fields: ['概念', '核心定义', '典型例题', '推导与解析'],
        templates: [
            {
                name: 'Card 1',
                front: '<h2>{{概念}}</h2>\n<p>{{核心定义}}</p>\n{{#典型例题}}<hr><p><strong>典型例题：</strong>{{典型例题}}</p>{{/典型例题}}',
                back: '{{FrontSide}}\n<hr id="answer">\n<div><strong>推导与解析：</strong></div>\n<div>{{推导与解析}}</div>',
            },
        ],
        css: '.card { font-family: inherit; font-size: 15px; line-height: 1.65; } h2 { margin: 0 0 8px; }',
    },
    {
        key: 'term-mnemonic-sentence',
        label: '术语 + 助记 + 语境',
        name: '术语 + 助记 + 语境',
        type: 'standard',
        fields: ['术语', '释义', '助记线索', '原句语境'],
        templates: [
            {
                name: 'Card 1',
                front: '<h2>{{术语}}</h2>',
                back: '{{FrontSide}}\n<hr id="answer">\n<p><strong>释义：</strong>{{释义}}</p>\n{{#助记线索}}<p><strong>助记线索：</strong>{{助记线索}}</p>{{/助记线索}}\n{{#原句语境}}<p><strong>原句语境：</strong>{{原句语境}}</p>{{/原句语境}}',
            },
        ],
        css: '.card { font-family: inherit; font-size: 15px; line-height: 1.65; }',
    },
    {
        key: 'basic',
        label: '标准问答',
        name: '标准问答',
        type: 'standard',
        fields: ['Front', 'Back'],
        templates: [
            {
                name: 'Card 1',
                front: '{{Front}}',
                back: '{{FrontSide}}\n\n<hr id="answer">\n\n{{Back}}',
            },
        ],
        css: '.card { font-family: inherit; font-size: 15px; line-height: 1.65; }',
    },
    {
        key: 'cloze',
        label: '完形填空',
        name: '完形填空',
        type: 'cloze',
        fields: ['Text', 'Extra'],
        templates: [
            {
                name: 'Cloze',
                front: '{{cloze:Text}}',
                back: '{{cloze:Text}}\n{{#Extra}}<hr id="answer"><div>{{Extra}}</div>{{/Extra}}',
            },
        ],
        css: '.card { font-family: inherit; font-size: 15px; line-height: 1.65; } .cloze { font-weight: bold; }',
    },
]

export function sanitizeFieldName(raw: string): string {
    return String(raw ?? '').replace(/[,{}]/g, '').replace(/\s+/g, ' ').trim()
}

export function isBuiltinModelId(id: string | null | undefined): boolean {
    if (!id) return false
    return (BUILTIN_MODEL_IDS as readonly string[]).includes(id)
}

/** 检查字段集合中是否至少存在一个非空白字符串 */
export function hasNonEmptyFieldContent(fields: Record<string, string> | null | undefined): boolean {
    if (!fields || typeof fields !== 'object') return false
    return Object.values(fields).some((v) => typeof v === 'string' && v.trim().length > 0)
}

/** 判断编辑器是否满足触发自动保存条件：必须 dirty，且已有 noteId 或至少含一个非空白字段 */
export function shouldTriggerAutoSave(
    editor: { noteId: string | null; dirty?: boolean; fields: Record<string, string> } | null | undefined,
): boolean {
    if (!editor || !editor.dirty) return false
    if (editor.noteId !== null && editor.noteId !== undefined && editor.noteId !== '') return true
    return hasNonEmptyFieldContent(editor.fields)
}

/** 将时间戳格式化为本地 HH:MM:SS */
export function formatAutoSaveTime(ts: number = Date.now()): string {
    const d = new Date(ts)
    const pad = (n: number) => String(n).padStart(2, '0')
    return `${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}`
}

/** 构造模板工坊预览用的示例字段值 */
export function buildTemplateSampleFields(
    fields: string[],
    type: 'standard' | 'cloze' = 'standard',
): Record<string, string> {
    const sample: Record<string, string> = {}
    fields.forEach((name, idx) => {
        if (!name) return
        if (type === 'cloze' && idx === 0) {
            sample[name] = `这是示例文本，包含 {{c1::${name} 关键填空}}。`
        } else {
            sample[name] = `[示例 ${name}]`
        }
    })
    return sample
}

function escapeSampleHtml(raw: string): string {
    return String(raw ?? '')
        .replace(/&/g, '&amp;')
        .replace(/</g, '&lt;')
        .replace(/>/g, '&gt;')
        .replace(/"/g, '&quot;')
}

/** 轻量 Mustache 模板预览渲染（用于未落库草稿模板实时预览） */
export function renderTemplateSamplePreview(
    tpl: { front: string; back: string },
    fields: Record<string, string>,
    type: 'standard' | 'cloze' = 'standard',
): { front: string; back: string } {
    const renderSide = (source: string, isBack: boolean, frontHtml: string): string => {
        let out = String(source ?? '')
        // 条件段 {{#Field}}...{{/Field}}
        out = out.replace(/\{\{#([^}]+)\}\}([\s\S]*?)\{\{\/\1\}\}/g, (_m, key: string, inner: string) => {
            const val = fields[key.trim()]
            return val && val.trim() ? inner : ''
        })
        // 反向条件段 {{^Field}}...{{/Field}}
        out = out.replace(/\{\{\^([^}]+)\}\}([\s\S]*?)\{\{\/\1\}\}/g, (_m, key: string, inner: string) => {
            const val = fields[key.trim()]
            return !val || !val.trim() ? inner : ''
        })
        // Cloze 占位 {{cloze:Field}}
        out = out.replace(/\{\{cloze:([^}]+)\}\}/g, (_m, key: string) => {
            const raw = String(fields[key.trim()] ?? '')
            return escapeSampleHtml(raw).replace(
                /\{\{c(\d+)::([^:}]+)(?:::([^}]+))?\}\}/g,
                (_cm, _num: string, ans: string, hint?: string) =>
                    isBack
                        ? `<span class="cloze-reveal">${ans}</span>`
                        : `<span class="cloze-blank">[${hint || '...'}]</span>`,
            )
        })
        // {{FrontSide}}
        if (isBack) {
            out = out.replace(/\{\{FrontSide\}\}/g, frontHtml)
        }
        // 普通字段 {{Field}}
        out = out.replace(/\{\{([^}#/]+)\}\}/g, (_m, key: string) => {
            const trimmed = key.trim()
            if (trimmed === 'FrontSide') return ''
            const val = fields[trimmed]
            if (val === undefined) return ''
            const html = escapeSampleHtml(val)
            if (type === 'cloze') {
                return html.replace(
                    /\{\{c(\d+)::([^:}]+)(?:::([^}]+))?\}\}/g,
                    (_cm, _num: string, ans: string, hint?: string) =>
                        isBack
                            ? `<span class="cloze-reveal">${ans}</span>`
                            : `<span class="cloze-blank">[${hint || '...'}]</span>`,
                )
            }
            return html
        })
        return out.replace(/\n/g, '<br>')
    }

    const front = renderSide(tpl.front, false, '')
    const back = renderSide(tpl.back, true, front)
    return { front, back }
}

export interface UpsertModelDraft {
    id?: string | null
    name: string
    type: 'standard' | 'cloze'
    fields: string[]
    templates: Array<{ name?: string; front: string; back: string }>
    css?: string
}

/** 校验并规范化 upsertModel 载荷 */
export function normalizeUpsertModelPayload(draft: UpsertModelDraft): {
    ok: true
    payload: {
        id?: string
        name: string
        type: 'standard' | 'cloze'
        fields: string[]
        templates: Array<{ name?: string; front: string; back: string }>
        css?: string
    }
} | {
    ok: false
    error: string
} {
    const name = String(draft.name ?? '').trim()
    if (!name) return { ok: false, error: '模板名称不能为空' }
    const type: 'standard' | 'cloze' = draft.type === 'cloze' ? 'cloze' : 'standard'
    const seen = new Set<string>()
    const fields: string[] = []
    for (const raw of draft.fields || []) {
        const f = sanitizeFieldName(raw)
        if (!f || seen.has(f)) continue
        seen.add(f)
        fields.push(f)
    }
    if (fields.length === 0) return { ok: false, error: '至少需要一个有效字段' }
    const templates = (draft.templates || [])
        .map((t, i) => ({
            name: String(t.name ?? '').trim() || `Card ${i + 1}`,
            front: String(t.front ?? ''),
            back: String(t.back ?? ''),
        }))
        .filter((t) => t.front.trim().length > 0 || t.back.trim().length > 0)
    if (templates.length === 0) return { ok: false, error: '至少需要一个非空卡片模板（正面/背面）' }
    const id = typeof draft.id === 'string' && draft.id.trim() ? draft.id.trim() : undefined
    const css = typeof draft.css === 'string' ? draft.css : undefined
    return {
        ok: true,
        payload: {
            ...(id ? { id } : {}),
            name,
            type,
            fields,
            templates,
            ...(css !== undefined ? { css } : {}),
        },
    }
}
