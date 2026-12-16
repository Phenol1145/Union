import { gatewayClient } from './gateway'
import {
    DEFAULT_PRESETS,
    normalizePresetArtifact,
    normalizeTemplateArtifact,
    type ArtifactsListResult,
    type UniAnkiPresetArtifact,
    type UniAnkiTemplateArtifact,
    type UniDitTypeSummary,
} from './artifactsHelpers'

/**
 * UniAnki .uat / .uap 与 UniDit 标准型 Gateway RPC 适配器
 *
 * 优先调用新版共享 RPC：
 * - cards.artifacts.list / get / upsert / delete
 * - unidit.types.list / project / extract
 * 当后端尚未升级新 RPC 时，平滑回落至既有 cards.listModels / upsertModel / deleteModel + 默认预设。
 */

const fallbackPresetStore = new Map<string, UniAnkiPresetArtifact>(
    DEFAULT_PRESETS.map((p) => [p.id, { ...p, tags: [...p.tags] }]),
)

export async function listArtifacts(): Promise<ArtifactsListResult> {
    const client = gatewayClient()
    try {
        const res = await client.call<{
            templates?: Array<Record<string, unknown>>
            presets?: Array<Record<string, unknown>>
        }>('cards', 'artifacts.list', {})
        const templates = (res.templates ?? []).map(normalizeTemplateArtifact)
        const presets = (res.presets ?? []).map(normalizePresetArtifact)
        return {
            templates,
            presets: presets.length > 0 ? presets : Array.from(fallbackPresetStore.values()),
            fallback: false,
        }
    } catch {
        // 回落：使用已有 cards.listModels + 默认预设
        let templates: UniAnkiTemplateArtifact[] = []
        try {
            const models = await client.cards.listModels()
            templates = models.map((m) => normalizeTemplateArtifact(m as unknown as Record<string, unknown>))
        } catch {
            templates = []
        }
        return {
            templates,
            presets: Array.from(fallbackPresetStore.values()),
            fallback: true,
        }
    }
}

export async function getArtifact(
    kind: 'uat' | 'uap',
    id: string,
): Promise<{ artifact: UniAnkiTemplateArtifact | UniAnkiPresetArtifact | null; filePath?: string; fallback: boolean }> {
    const client = gatewayClient()
    try {
        const res = await client.call<{
            artifact?: Record<string, unknown>
            filePath?: string
        }>('cards', 'artifacts.get', { kind, id })
        if (!res.artifact) return { artifact: null, filePath: res.filePath, fallback: false }
        const merged = { ...res.artifact, ...(res.filePath ? { filePath: res.filePath } : {}) }
        const artifact = kind === 'uat' ? normalizeTemplateArtifact(merged) : normalizePresetArtifact(merged)
        return { artifact, filePath: res.filePath ?? artifact.filePath, fallback: false }
    } catch {
        const list = await listArtifacts()
        const found =
            kind === 'uat'
                ? list.templates.find((t) => t.id === id) ?? null
                : list.presets.find((p) => p.id === id) ?? null
        return { artifact: found, filePath: found?.filePath, fallback: true }
    }
}

export async function upsertTemplateArtifact(
    artifact: UniAnkiTemplateArtifact,
): Promise<{ artifact: UniAnkiTemplateArtifact; filePath?: string; fallback: boolean }> {
    const client = gatewayClient()
    try {
        const res = await client.call<{
            artifact?: Record<string, unknown>
            filePath?: string
        }>('cards', 'artifacts.upsert', {
            kind: 'uat',
            artifact: {
                ...artifact,
                templates: artifact.templates.map((t) => ({
                    name: t.name,
                    qfmt: t.qfmt,
                    afmt: t.afmt,
                    front: t.qfmt,
                    back: t.afmt,
                })),
            },
        })
        const merged = { ...(res.artifact ?? artifact), ...(res.filePath ? { filePath: res.filePath } : {}) }
        const normalized = normalizeTemplateArtifact(merged as Record<string, unknown>)
        return { artifact: normalized, filePath: res.filePath ?? normalized.filePath, fallback: false }
    } catch {
        // 回落：cards.upsertModel
        const saved = await client.cards.upsertModel({
            id: artifact.id || undefined,
            name: artifact.name,
            type: artifact.type,
            fields: artifact.fields,
            templates: artifact.templates.map((t) => ({
                name: t.name,
                front: t.qfmt,
                back: t.afmt,
            })),
            css: artifact.css,
        })
        const normalized = normalizeTemplateArtifact(saved as unknown as Record<string, unknown>)
        return { artifact: normalized, filePath: normalized.filePath, fallback: true }
    }
}

export async function upsertPresetArtifact(
    artifact: UniAnkiPresetArtifact,
): Promise<{ artifact: UniAnkiPresetArtifact; filePath?: string; fallback: boolean }> {
    const client = gatewayClient()
    try {
        const res = await client.call<{
            artifact?: Record<string, unknown>
            filePath?: string
        }>('cards', 'artifacts.upsert', {
            kind: 'uap',
            artifact,
        })
        const merged = { ...(res.artifact ?? artifact), ...(res.filePath ? { filePath: res.filePath } : {}) }
        const normalized = normalizePresetArtifact(merged as Record<string, unknown>)
        return { artifact: normalized, filePath: res.filePath ?? normalized.filePath, fallback: false }
    } catch {
        const stored: UniAnkiPresetArtifact = { ...artifact, updatedAt: Date.now() }
        fallbackPresetStore.set(stored.id, stored)
        return { artifact: stored, filePath: stored.filePath, fallback: true }
    }
}

export async function deleteArtifact(kind: 'uat' | 'uap', id: string): Promise<{ ok: boolean; fallback: boolean }> {
    const client = gatewayClient()
    try {
        const res = await client.call<{ ok?: boolean }>('cards', 'artifacts.delete', { kind, id })
        return { ok: res.ok !== false, fallback: false }
    } catch {
        if (kind === 'uat') {
            await client.cards.deleteModel({ id })
            return { ok: true, fallback: true }
        }
        fallbackPresetStore.delete(id)
        return { ok: true, fallback: true }
    }
}

export async function listUniditTypes(): Promise<UniDitTypeSummary[]> {
    const client = gatewayClient()
    const res = await client.call<{ types?: Array<Record<string, unknown>> }>('unidit', 'types.list', {})
    return (res.types ?? []).map((t) => ({
        id: String(t.id ?? t.typeId ?? ''),
        name: String(t.name ?? t.title ?? t.id ?? ''),
        description: typeof t.description === 'string' ? t.description : undefined,
        fieldCount: Array.isArray(t.fields) ? t.fields.length : typeof t.fieldCount === 'number' ? t.fieldCount : undefined,
        filePath: typeof t.filePath === 'string' ? t.filePath : undefined,
    })).filter((t) => t.id.length > 0)
}

export async function projectUniditToUat(
    typeId: string,
): Promise<{ artifact?: UniAnkiTemplateArtifact; filePath?: string }> {
    const client = gatewayClient()
    const res = await client.call<{
        artifact?: Record<string, unknown>
        filePath?: string
    }>('unidit', 'types.project', {
        typeId,
        target: 'uat',
        writeToWorkspace: true,
    })
    return {
        artifact: res.artifact ? normalizeTemplateArtifact({ ...res.artifact, ...(res.filePath ? { filePath: res.filePath } : {}) }) : undefined,
        filePath: res.filePath,
    }
}

export async function extractUatToUnidit(
    filePath: string,
): Promise<{ typeId?: string; filePath?: string; name?: string }> {
    const client = gatewayClient()
    const res = await client.call<{
        type?: { id?: string; name?: string }
        typeId?: string
        filePath?: string
    }>('unidit', 'types.extract', {
        source: 'uat',
        filePath,
        save: true,
    })
    return {
        typeId: res.typeId ?? res.type?.id,
        name: res.type?.name,
        filePath: res.filePath,
    }
}
