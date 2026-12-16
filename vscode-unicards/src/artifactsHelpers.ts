/**
 * UniAnki .uat 模板与 .uap 预设纯数据模型与校验辅助函数（零 vscode 依赖，可供 Node 单测直接加载）
 */

import { isBuiltinModelId, sanitizeFieldName } from './editorHelpers'

export interface UniAnkiTemplateCardFace {
    name: string
    qfmt: string
    afmt: string
}

export interface UniAnkiTemplateArtifact {
    id: string
    name: string
    type: 'standard' | 'cloze'
    fields: string[]
    templates: UniAnkiTemplateCardFace[]
    css: string
    description?: string
    filePath?: string
    builtin?: boolean
    updatedAt?: number
}

export interface UniAnkiPresetArtifact {
    id: string
    name: string
    description: string
    defaultTemplateId: string
    dailyNewLimit: number
    dailyReviewLimit: number
    desiredRetention: number
    tags: string[]
    filePath?: string
    builtin?: boolean
    updatedAt?: number
}

export interface UniDitTypeSummary {
    id: string
    name: string
    description?: string
    fieldCount?: number
    filePath?: string
}

export interface ArtifactsListResult {
    templates: UniAnkiTemplateArtifact[]
    presets: UniAnkiPresetArtifact[]
    fallback: boolean
}

export const DEFAULT_PRESETS: UniAnkiPresetArtifact[] = [
    {
        id: 'default',
        name: '默认复习预设',
        description: 'FSRS-5 均衡记忆曲线预设',
        defaultTemplateId: 'basic',
        dailyNewLimit: 20,
        dailyReviewLimit: 200,
        desiredRetention: 0.9,
        tags: [],
        builtin: true,
    },
]

export function clampRetention(value: unknown, fallback = 0.9): number {
    const num = Number(value)
    if (!Number.isFinite(num)) return fallback
    return Math.round(Math.min(0.99, Math.max(0.7, num)) * 100) / 100
}

export function clampNonNegativeInt(value: unknown, fallback: number): number {
    const num = Math.floor(Number(value))
    if (!Number.isFinite(num) || num < 0) return fallback
    return num
}

export function parseTagsInput(raw: unknown): string[] {
    if (Array.isArray(raw)) {
        return Array.from(
            new Set(
                raw
                    .map((item) => String(item ?? '').trim())
                    .filter(Boolean),
            ),
        )
    }
    return Array.from(
        new Set(
            String(raw ?? '')
                .split(/[\s,，;；]+/)
                .map((s) => s.trim())
                .filter(Boolean),
        ),
    )
}

export function basenameFromPath(filePath: string | undefined | null): string {
    if (!filePath) return ''
    const parts = String(filePath).replace(/\\/g, '/').split('/').filter(Boolean)
    return parts.length > 0 ? parts[parts.length - 1] : String(filePath)
}

export function normalizeTemplateArtifact(raw: Record<string, unknown>): UniAnkiTemplateArtifact {
    const id = String(raw.id ?? '').trim() || `tpl-${Date.now()}`
    const name = String(raw.name ?? id).trim() || id
    const type: 'standard' | 'cloze' = raw.type === 'cloze' ? 'cloze' : 'standard'
    const rawFields = Array.isArray(raw.fields) ? raw.fields : []
    const fields: string[] = []
    const seen = new Set<string>()
    for (const f of rawFields) {
        const clean = sanitizeFieldName(typeof f === 'string' ? f : String((f as { name?: unknown })?.name ?? ''))
        if (!clean || seen.has(clean)) continue
        seen.add(clean)
        fields.push(clean)
    }
    if (fields.length === 0) {
        fields.push(...(type === 'cloze' ? ['Text', 'Extra'] : ['Front', 'Back']))
    }

    const rawTemplates = Array.isArray(raw.templates)
        ? raw.templates
        : Array.isArray(raw.cardFaces)
            ? raw.cardFaces
            : []
    const templates: UniAnkiTemplateCardFace[] = rawTemplates.map((t, idx) => {
        const obj = (t && typeof t === 'object' ? t : {}) as Record<string, unknown>
        const qfmt = String(obj.qfmt ?? obj.front ?? '')
        const afmt = String(obj.afmt ?? obj.back ?? '')
        return {
            name: String(obj.name ?? '').trim() || `Card ${idx + 1}`,
            qfmt,
            afmt,
        }
    })
    if (templates.length === 0) {
        templates.push(
            type === 'cloze'
                ? {
                      name: 'Cloze',
                      qfmt: `{{cloze:${fields[0]}}}`,
                      afmt: `{{cloze:${fields[0]}}}\n${fields[1] ? `{{#${fields[1]}}}<hr id="answer">{{${fields[1]}}}{{/${fields[1]}}}` : ''}`,
                  }
                : {
                      name: 'Card 1',
                      qfmt: `{{${fields[0]}}}`,
                      afmt: `{{FrontSide}}\n<hr id="answer">\n${fields[1] ? `{{${fields[1]}}}` : ''}`,
                  },
        )
    }

    return {
        id,
        name,
        type,
        fields,
        templates,
        css: typeof raw.css === 'string' ? raw.css : '.card { font-family: inherit; font-size: 15px; line-height: 1.65; }',
        description: typeof raw.description === 'string' ? raw.description : undefined,
        filePath: typeof raw.filePath === 'string' && raw.filePath.trim() ? raw.filePath.trim() : undefined,
        builtin: typeof raw.builtin === 'boolean' ? raw.builtin : isBuiltinModelId(id),
        updatedAt: typeof raw.updatedAt === 'number' ? raw.updatedAt : undefined,
    }
}

export function normalizePresetArtifact(raw: Record<string, unknown>): UniAnkiPresetArtifact {
    const id = String(raw.id ?? '').trim() || `preset-${Date.now()}`
    const name = String(raw.name ?? id).trim() || id
    return {
        id,
        name,
        description: String(raw.description ?? '').trim(),
        defaultTemplateId: String(raw.defaultTemplateId ?? raw.templateId ?? 'basic').trim() || 'basic',
        dailyNewLimit: clampNonNegativeInt(raw.dailyNewLimit ?? raw.newCardsPerDay, 20),
        dailyReviewLimit: clampNonNegativeInt(raw.dailyReviewLimit ?? raw.maxReviewsPerDay, 200),
        desiredRetention: clampRetention(raw.desiredRetention, 0.9),
        tags: parseTagsInput(raw.tags),
        filePath: typeof raw.filePath === 'string' && raw.filePath.trim() ? raw.filePath.trim() : undefined,
        builtin: typeof raw.builtin === 'boolean' ? raw.builtin : id === 'default',
        updatedAt: typeof raw.updatedAt === 'number' ? raw.updatedAt : undefined,
    }
}

export function formatTemplateSummary(tpl: Pick<UniAnkiTemplateArtifact, 'fields' | 'type'>): string {
    const count = Array.isArray(tpl.fields) ? tpl.fields.length : 0
    return tpl.type === 'cloze' ? `${count} 字段 · Cloze` : `${count} 字段`
}

export function formatPresetSummary(
    preset: Pick<UniAnkiPresetArtifact, 'desiredRetention' | 'dailyNewLimit' | 'dailyReviewLimit'>,
): string {
    const pct = Math.round(clampRetention(preset.desiredRetention) * 100)
    return `保留 ${pct}% · 新 ${clampNonNegativeInt(preset.dailyNewLimit, 20)}/天`
}

export function validateTemplateArtifact(draft: Partial<UniAnkiTemplateArtifact>): {
    ok: true
    artifact: UniAnkiTemplateArtifact
} | {
    ok: false
    error: string
} {
    const name = String(draft.name ?? '').trim()
    if (!name) return { ok: false, error: '模板名称不能为空' }
    const type: 'standard' | 'cloze' = draft.type === 'cloze' ? 'cloze' : 'standard'
    const seen = new Set<string>()
    const fields: string[] = []
    for (const raw of draft.fields ?? []) {
        const clean = sanitizeFieldName(raw)
        if (!clean || seen.has(clean)) continue
        seen.add(clean)
        fields.push(clean)
    }
    if (fields.length === 0) return { ok: false, error: '至少需要一个有效字段' }
    const templates = (draft.templates ?? [])
        .map((t, idx) => ({
            name: String(t.name ?? '').trim() || `Card ${idx + 1}`,
            qfmt: String(t.qfmt ?? (t as unknown as { front?: string }).front ?? ''),
            afmt: String(t.afmt ?? (t as unknown as { back?: string }).back ?? ''),
        }))
        .filter((t) => t.qfmt.trim().length > 0 || t.afmt.trim().length > 0)
    if (templates.length === 0) return { ok: false, error: '至少需要一个非空卡面模板（正面/背面）' }

    const slug = name
        .toLowerCase()
        .replace(/[^a-z0-9\u4e00-\u9fff]+/g, '-')
        .replace(/^-+|-+$/g, '')
    const id = (typeof draft.id === 'string' && draft.id.trim()) ? draft.id.trim() : (slug || `tpl-${Date.now()}`)

    return {
        ok: true,
        artifact: {
            id,
            name,
            type,
            fields,
            templates,
            css: typeof draft.css === 'string' ? draft.css : '',
            description: typeof draft.description === 'string' ? draft.description.trim() : undefined,
            filePath: draft.filePath,
            builtin: draft.builtin,
            updatedAt: Date.now(),
        },
    }
}

export function validatePresetArtifact(draft: Partial<UniAnkiPresetArtifact>): {
    ok: true
    artifact: UniAnkiPresetArtifact
} | {
    ok: false
    error: string
} {
    const name = String(draft.name ?? '').trim()
    if (!name) return { ok: false, error: '预设名称不能为空' }
    const retNum = Number(draft.desiredRetention)
    if (!Number.isFinite(retNum) || retNum < 0.7 || retNum > 0.99) {
        return { ok: false, error: '目标保留率须在 0.70 至 0.99 之间' }
    }
    const newLimit = Number(draft.dailyNewLimit)
    if (!Number.isFinite(newLimit) || newLimit < 0) {
        return { ok: false, error: '每日新卡上限须为非负整数' }
    }
    const reviewLimit = Number(draft.dailyReviewLimit)
    if (!Number.isFinite(reviewLimit) || reviewLimit < 0) {
        return { ok: false, error: '每日复习上限须为非负整数' }
    }
    const slug = name
        .toLowerCase()
        .replace(/[^a-z0-9\u4e00-\u9fff]+/g, '-')
        .replace(/^-+|-+$/g, '')
    const id = (typeof draft.id === 'string' && draft.id.trim()) ? draft.id.trim() : (slug || `preset-${Date.now()}`)

    return {
        ok: true,
        artifact: {
            id,
            name,
            description: String(draft.description ?? '').trim(),
            defaultTemplateId: String(draft.defaultTemplateId ?? 'basic').trim() || 'basic',
            dailyNewLimit: Math.floor(newLimit),
            dailyReviewLimit: Math.floor(reviewLimit),
            desiredRetention: Math.round(retNum * 100) / 100,
            tags: parseTagsInput(draft.tags),
            filePath: draft.filePath,
            builtin: draft.builtin,
            updatedAt: Date.now(),
        },
    }
}
