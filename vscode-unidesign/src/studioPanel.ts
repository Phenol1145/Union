import * as crypto from 'crypto'
import * as vscode from 'vscode'
import type {
    DesignBoardRecord,
    DesignComponentRecord,
    DesignFileRecord,
    DesignLayoutMode,
    DesignPageRecord,
    DesignShapeNode,
    DesignTokenCompileFormat,
    MaterialItemRecord,
    PenpotBridgeConfig,
    W3CTokenSetRecord,
    W3CTokenTree,
} from '@uni/gateway-client'
import { buildFallbackBoardSvg, normalizeBakeTargets } from './designHelpers'
import { gatewayClient, gatewayErrorMessage } from './gateway'
import { buildStudioHtml } from './studioHtml'

export type StudioTab = 'canvas' | 'tokens' | 'components'

export interface OpenStudioOptions {
    tab?: StudioTab
    fileId?: string
    pageId?: string
    boardId?: string
}

const STUDIO_VIEW_TYPE = 'unidesign.studio'

let activePanel: vscode.WebviewPanel | null = null
let activeTab: StudioTab = 'canvas'
let activeFileId = ''
let activePageId = ''
let activeBoardId = ''
let activeTokenSetId = ''
let activeCompileFormat: DesignTokenCompileFormat = 'css'
let onMutatedCallback: (() => void) | null = null
let loadStateSeq = 0
let inFlightLoad: { seq: number; promise: Promise<void> } | null = null

export function setStudioMutationListener(cb: () => void): void {
    onMutatedCallback = cb
}

export function getActiveDesignContext(): { fileId: string; pageId: string; boardId: string; tokenSetId: string } {
    return {
        fileId: activeFileId,
        pageId: activePageId,
        boardId: activeBoardId,
        tokenSetId: activeTokenSetId,
    }
}

async function loadStudioState(
    panel: vscode.WebviewPanel,
    tabToApply?: StudioTab,
    options?: { reuseInFlight?: boolean },
): Promise<void> {
    if (options?.reuseInFlight && inFlightLoad && activePanel === panel) {
        return inFlightLoad.promise
    }
    const seq = ++loadStateSeq
    const run = (async (): Promise<void> => {
        const client = gatewayClient()
        try {
            await client.ping()
            const [info, files, allBoards, allTokenSets, allComponents, penpotStatus, imageMaterials, fontMaterials] =
                await Promise.all([
                    client.design.info().catch(() => null),
                    client.design.fileList().catch(() => [] as DesignFileRecord[]),
                    client.design.boardList().catch(() => [] as DesignBoardRecord[]),
                    client.design.tokensList().catch(() => [] as W3CTokenSetRecord[]),
                    client.design.componentList().catch(() => [] as DesignComponentRecord[]),
                    client.design.penpotStatus().catch(() => null),
                    client.materials.list({ assetType: 'image', limit: 60 }).catch(() => [] as MaterialItemRecord[]),
                    client.materials.list({ assetType: 'font', limit: 60 }).catch(() => [] as MaterialItemRecord[]),
                ])

            if (!activeFileId || !files.some((f) => f.id === activeFileId)) {
                activeFileId = files[0]?.id ?? ''
            }

            const pages = activeFileId
                ? await client.design.pageList({ fileId: activeFileId }).catch(() => [] as DesignPageRecord[])
                : []

            if (!activePageId || !pages.some((p) => p.id === activePageId)) {
                activePageId = pages[0]?.id ?? ''
            }

            const fileBoards = activeFileId
                ? allBoards.filter((b) => b.fileId === activeFileId)
                : allBoards

            if (!activeBoardId || !fileBoards.some((b) => b.id === activeBoardId)) {
                const pageMatch = activePageId ? fileBoards.find((b) => b.pageId === activePageId) : undefined
                activeBoardId = pageMatch?.id ?? fileBoards[0]?.id ?? ''
            }

            const activeBoard = activeBoardId
                ? (await client.design.boardGet({ boardId: activeBoardId }).catch(() => null)) ??
                  fileBoards.find((b) => b.id === activeBoardId) ??
                  null
                : null

            if (activeBoard && activeBoard.pageId) {
                activePageId = activeBoard.pageId
            }

            const fileTokenSets = activeFileId
                ? allTokenSets.filter((t) => t.fileId === activeFileId)
                : allTokenSets
            const tokenSets = fileTokenSets.length > 0 ? fileTokenSets : allTokenSets

            if (!activeTokenSetId || !tokenSets.some((t) => t.id === activeTokenSetId)) {
                activeTokenSetId = activeBoard?.tokenSetId || tokenSets[0]?.id || ''
            }

            const [resolvedTokens, projectedTokens] = activeTokenSetId
                ? await Promise.all([
                      client.design.tokensResolve({ tokenSetId: activeTokenSetId }).catch(() => null),
                      client.design
                          .tokensProject({ tokenSetId: activeTokenSetId, format: activeCompileFormat })
                          .catch(() => null),
                  ])
                : [null, null]

            let boardSvg = ''
            let boardCss = ''
            if (activeBoard) {
                const rendered = await client.design
                    .boardRenderSvg({
                        boardId: activeBoard.id,
                        tokenSetId: activeTokenSetId || activeBoard.tokenSetId || undefined,
                    })
                    .catch(() => null)
                if (rendered?.svg) {
                    boardSvg = rendered.svg
                    boardCss = rendered.css || ''
                } else {
                    boardSvg = buildFallbackBoardSvg(activeBoard, resolvedTokens?.flatValues ?? {})
                }
            }

            const fileComponents = activeFileId
                ? allComponents.filter((c) => c.fileId === activeFileId)
                : allComponents

            if (seq !== loadStateSeq || activePanel !== panel) return

            await panel.webview.postMessage({
                type: 'state',
                connected: true,
                serverUrl: client.currentServerUrl,
                tab: tabToApply,
                info,
                files,
                pages,
                boards: fileBoards,
                activeFileId,
                activePageId,
                activeBoardId,
                activeBoard,
                boardSvg,
                boardCss,
                tokenSets,
                activeTokenSetId,
                activeCompileFormat,
                resolvedTokens,
                projectedTokens,
                components: fileComponents.length > 0 ? fileComponents : allComponents,
                penpotStatus,
                imageMaterials,
                fontMaterials,
            })
        } catch (err) {
            if (seq !== loadStateSeq || activePanel !== panel) return
            await panel.webview.postMessage({
                type: 'state',
                connected: false,
                serverUrl: client.currentServerUrl,
                tab: tabToApply,
                files: [],
                pages: [],
                boards: [],
                tokenSets: [],
                components: [],
                imageMaterials: [],
                fontMaterials: [],
                error: gatewayErrorMessage(err),
            })
        }
    })().finally(() => {
        if (inFlightLoad?.seq === seq) {
            inFlightLoad = null
        }
    })

    inFlightLoad = { seq, promise: run }
    return run
}

export async function refreshOpenStudio(): Promise<void> {
    if (!activePanel) return
    await loadStudioState(activePanel)
}

function registerStudioPage(): void {
    const args: OpenStudioOptions = {
        tab: activeTab,
        ...(activeFileId ? { fileId: activeFileId } : {}),
        ...(activePageId ? { pageId: activePageId } : {}),
        ...(activeBoardId ? { boardId: activeBoardId } : {}),
    }
    void gatewayClient()
        .call('system', 'registerPage', {
            id: 'unidesign.studio',
            plugin: 'unidesign',
            viewType: STUDIO_VIEW_TYPE,
            command: 'unidesign.openStudio',
            args: [args],
            title: 'UniDesign Studio',
        })
        .catch(() => {})
}

function unregisterStudioPage(): void {
    void gatewayClient()
        .call('system', 'unregisterPage', {
            id: 'unidesign.studio',
        })
        .catch(() => {})
}

export async function openUniDesignStudio(options?: OpenStudioOptions): Promise<void> {
    if (options?.tab) activeTab = options.tab
    if (options?.fileId) activeFileId = options.fileId
    if (options?.pageId) activePageId = options.pageId
    if (options?.boardId) activeBoardId = options.boardId

    if (activePanel) {
        activePanel.reveal(activePanel.viewColumn ?? vscode.ViewColumn.One)
        registerStudioPage()
        await loadStudioState(activePanel, options?.tab ?? activeTab)
        return
    }

    const panel = vscode.window.createWebviewPanel(
        STUDIO_VIEW_TYPE,
        'UniDesign Studio',
        vscode.ViewColumn.One,
        {
            enableScripts: true,
            retainContextWhenHidden: true,
        },
    )
    activePanel = panel
    registerStudioPage()

    panel.onDidDispose(() => {
        if (activePanel === panel) {
            activePanel = null
            inFlightLoad = null
            unregisterStudioPage()
        }
    })

    // Attach message listener BEFORE assigning webview.html so early `ready` messages are never dropped.
    panel.webview.onDidReceiveMessage(async (msg: Record<string, unknown>) => {
        const type = typeof msg.type === 'string' ? msg.type : ''
        const client = gatewayClient()
        try {
            switch (type) {
                case 'ready': {
                    await loadStudioState(panel, activeTab, { reuseInFlight: true })
                    break
                }
                case 'refresh': {
                    await loadStudioState(panel)
                    break
                }
                case 'tabChanged': {
                    if (msg.tab === 'canvas' || msg.tab === 'tokens' || msg.tab === 'components') {
                        activeTab = msg.tab
                        registerStudioPage()
                    }
                    break
                }
                case 'selectFile': {
                    activeFileId = typeof msg.fileId === 'string' ? msg.fileId : ''
                    activePageId = ''
                    activeBoardId = ''
                    activeTokenSetId = ''
                    registerStudioPage()
                    await loadStudioState(panel)
                    break
                }
                case 'selectPage': {
                    activePageId = typeof msg.pageId === 'string' ? msg.pageId : ''
                    activeBoardId = ''
                    registerStudioPage()
                    await loadStudioState(panel)
                    break
                }
                case 'selectBoard': {
                    activeBoardId = typeof msg.boardId === 'string' ? msg.boardId : ''
                    registerStudioPage()
                    await loadStudioState(panel)
                    break
                }
                case 'createFile': {
                    const name = typeof msg.name === 'string' && msg.name.trim() ? msg.name.trim() : 'Design File'
                    const file = await client.design.fileCreate({ name, syncMode: 'local' })
                    const page = await client.design.pageUpsert({ fileId: file.id, name: 'Page 1', index: 0 })
                    const board = await client.design.boardUpsert({
                        fileId: file.id,
                        pageId: page.id,
                        name: 'Board 1',
                        width: 800,
                        height: 600,
                        background: '#0f172a',
                        layoutMode: 'none',
                        cssLayoutProps: {},
                        nodes: [],
                    })
                    activeFileId = file.id
                    activePageId = page.id
                    activeBoardId = board.id
                    onMutatedCallback?.()
                    await loadStudioState(panel)
                    await panel.webview.postMessage({ type: 'notice', text: `Created file "${file.name}"` })
                    break
                }
                case 'createBoard': {
                    if (!activeFileId) {
                        const existingFiles = await client.design.fileList().catch(() => [] as DesignFileRecord[])
                        if (existingFiles.length > 0) {
                            activeFileId = existingFiles[0]!.id
                        } else {
                            const createdFile = await client.design.fileCreate({
                                name: 'Design System',
                                syncMode: 'local',
                            })
                            activeFileId = createdFile.id
                        }
                    }
                    let pageId = activePageId
                    if (!pageId) {
                        const pages = await client.design.pageList({ fileId: activeFileId }).catch(() => [] as DesignPageRecord[])
                        pageId =
                            pages[0]?.id ??
                            (await client.design.pageUpsert({ fileId: activeFileId, name: 'Page 1', index: 0 })).id
                    }
                    const name = typeof msg.name === 'string' && msg.name.trim() ? msg.name.trim() : 'Board 1'
                    const width = typeof msg.width === 'number' && msg.width > 0 ? msg.width : 800
                    const height = typeof msg.height === 'number' && msg.height > 0 ? msg.height : 600
                    const board = await client.design.boardUpsert({
                        fileId: activeFileId,
                        pageId,
                        name,
                        width,
                        height,
                        background: '#0f172a',
                        layoutMode: 'none',
                        cssLayoutProps: {},
                        nodes: [],
                    })
                    activePageId = pageId
                    activeBoardId = board.id
                    onMutatedCallback?.()
                    await loadStudioState(panel)
                    await panel.webview.postMessage({ type: 'notice', text: `Created board "${board.name}"` })
                    break
                }
                case 'autoCreateBoardAndNodes':
                case 'autoCreateAndSave': {
                    if (!activeFileId) {
                        const existingFiles = await client.design.fileList().catch(() => [] as DesignFileRecord[])
                        if (existingFiles.length > 0) {
                            activeFileId = existingFiles[0]!.id
                        } else {
                            const fileName =
                                typeof msg.fileName === 'string' && msg.fileName.trim()
                                    ? msg.fileName.trim()
                                    : 'Design System'
                            const createdFile = await client.design.fileCreate({ name: fileName, syncMode: 'local' })
                            activeFileId = createdFile.id
                        }
                    }
                    let pageId = activePageId
                    if (!pageId) {
                        const pages = await client.design.pageList({ fileId: activeFileId }).catch(() => [] as DesignPageRecord[])
                        pageId =
                            pages[0]?.id ??
                            (await client.design.pageUpsert({ fileId: activeFileId, name: 'Page 1', index: 0 })).id
                    }
                    const boardName =
                        typeof msg.boardName === 'string' && msg.boardName.trim()
                            ? msg.boardName.trim()
                            : (typeof msg.name === 'string' && msg.name.trim() ? msg.name.trim() : 'Board 1')
                    const width = typeof msg.width === 'number' && msg.width > 0 ? msg.width : 800
                    const height = typeof msg.height === 'number' && msg.height > 0 ? msg.height : 600
                    const background =
                        typeof msg.background === 'string' && msg.background.trim() ? msg.background.trim() : '#0f172a'
                    const layoutMode: DesignLayoutMode =
                        msg.layoutMode === 'flex' || msg.layoutMode === 'grid' ? msg.layoutMode : 'none'
                    const nodes = Array.isArray(msg.nodes) ? (msg.nodes as DesignShapeNode[]) : []
                    const board = await client.design.boardUpsert({
                        fileId: activeFileId,
                        pageId,
                        name: boardName,
                        width,
                        height,
                        background,
                        layoutMode,
                        cssLayoutProps:
                            msg.cssLayoutProps && typeof msg.cssLayoutProps === 'object'
                                ? (msg.cssLayoutProps as Record<string, string | number>)
                                : {},
                        nodes,
                    })
                    activePageId = pageId
                    activeBoardId = board.id
                    onMutatedCallback?.()
                    await loadStudioState(panel)
                    await panel.webview.postMessage({
                        type: 'notice',
                        text: `Created "${board.name}" (${nodes.length} shape${nodes.length === 1 ? '' : 's'})`,
                    })
                    break
                }
                case 'saveBoardNodes': {
                    const boardId = typeof msg.boardId === 'string' && msg.boardId ? msg.boardId : activeBoardId
                    if (!boardId) break
                    const existing = await client.design.boardGet({ boardId })
                    if (!existing) break
                    const nodes = Array.isArray(msg.nodes) ? (msg.nodes as DesignShapeNode[]) : existing.nodes
                    const updated = await client.design.boardUpsert({
                        id: existing.id,
                        fileId: existing.fileId,
                        pageId: existing.pageId,
                        name: existing.name,
                        width: existing.width,
                        height: existing.height,
                        x: existing.x,
                        y: existing.y,
                        background: existing.background,
                        layoutMode: existing.layoutMode,
                        cssLayoutProps: existing.cssLayoutProps,
                        nodes,
                        tokenSetId: existing.tokenSetId,
                        materialPtrIds: existing.materialPtrIds,
                        exportPresets: existing.exportPresets,
                    })
                    const rendered = await client.design
                        .boardRenderSvg({
                            boardId: updated.id,
                            tokenSetId: activeTokenSetId || updated.tokenSetId || undefined,
                        })
                        .catch(() => null)
                    onMutatedCallback?.()
                    await panel.webview.postMessage({
                        type: 'boardUpdated',
                        rev: typeof msg.rev === 'number' ? msg.rev : undefined,
                        board: updated,
                        boardSvg: rendered?.svg || buildFallbackBoardSvg(updated),
                        boardCss: rendered?.css || '',
                    })
                    break
                }
                case 'updateBoardMeta': {
                    const boardId = typeof msg.boardId === 'string' && msg.boardId ? msg.boardId : activeBoardId
                    if (!boardId) break
                    const existing = await client.design.boardGet({ boardId })
                    if (!existing) break
                    const layoutMode =
                        msg.layoutMode === 'flex' || msg.layoutMode === 'grid' || msg.layoutMode === 'none'
                            ? (msg.layoutMode as DesignLayoutMode)
                            : existing.layoutMode
                    const updated = await client.design.boardUpsert({
                        id: existing.id,
                        fileId: existing.fileId,
                        pageId: existing.pageId,
                        name: typeof msg.name === 'string' && msg.name.trim() ? msg.name.trim() : existing.name,
                        width: typeof msg.width === 'number' && msg.width > 0 ? msg.width : existing.width,
                        height: typeof msg.height === 'number' && msg.height > 0 ? msg.height : existing.height,
                        background: typeof msg.background === 'string' ? msg.background : existing.background,
                        layoutMode,
                        cssLayoutProps:
                            msg.cssLayoutProps && typeof msg.cssLayoutProps === 'object'
                                ? (msg.cssLayoutProps as Record<string, string | number>)
                                : existing.cssLayoutProps,
                        nodes: existing.nodes,
                        tokenSetId:
                            typeof msg.tokenSetId === 'string'
                                ? (msg.tokenSetId || undefined)
                                : existing.tokenSetId,
                    })
                    const rendered = await client.design
                        .boardRenderSvg({
                            boardId: updated.id,
                            tokenSetId: activeTokenSetId || updated.tokenSetId || undefined,
                        })
                        .catch(() => null)
                    onMutatedCallback?.()
                    await panel.webview.postMessage({
                        type: 'boardUpdated',
                        rev: typeof msg.rev === 'number' ? msg.rev : undefined,
                        board: updated,
                        boardSvg: rendered?.svg || buildFallbackBoardSvg(updated),
                        boardCss: rendered?.css || '',
                    })
                    await panel.webview.postMessage({ type: 'notice', text: `Updated board "${updated.name}"` })
                    break
                }
                case 'importSvg': {
                    if (!activeFileId) {
                        const existingFiles = await client.design.fileList().catch(() => [] as DesignFileRecord[])
                        if (existingFiles.length > 0) {
                            activeFileId = existingFiles[0]!.id
                        } else {
                            const createdFile = await client.design.fileCreate({
                                name: 'Design System',
                                syncMode: 'local',
                            })
                            activeFileId = createdFile.id
                        }
                    }
                    const svgText = typeof msg.svgText === 'string' ? msg.svgText.trim() : ''
                    if (!svgText) throw new Error('SVG markup is empty')
                    const name = typeof msg.name === 'string' && msg.name.trim() ? msg.name.trim() : 'Imported SVG'
                    const board = await client.design.boardImportSvg({
                        fileId: activeFileId,
                        pageId: activePageId || undefined,
                        boardId: msg.replaceCurrent && activeBoardId ? activeBoardId : undefined,
                        name,
                        svgText,
                        tokenSetId: activeTokenSetId || undefined,
                    })
                    activePageId = board.pageId
                    activeBoardId = board.id
                    onMutatedCallback?.()
                    await loadStudioState(panel)
                    await panel.webview.postMessage({ type: 'notice', text: `Imported SVG into "${board.name}"` })
                    break
                }
                case 'whereUsed': {
                    const ptrOrId = typeof msg.ptrOrId === 'string' ? msg.ptrOrId : ''
                    if (!ptrOrId) break
                    const res = await client.design.whereUsed({ ptrOrId })
                    await panel.webview.postMessage({ type: 'whereUsedResult', result: res })
                    break
                }
                case 'selectTokenSet': {
                    activeTokenSetId = typeof msg.tokenSetId === 'string' ? msg.tokenSetId : ''
                    const [resolvedTokens, projectedTokens] = activeTokenSetId
                        ? await Promise.all([
                              client.design.tokensResolve({ tokenSetId: activeTokenSetId }).catch(() => null),
                              client.design
                                  .tokensProject({ tokenSetId: activeTokenSetId, format: activeCompileFormat })
                                  .catch(() => null),
                          ])
                        : [null, null]
                    await panel.webview.postMessage({
                        type: 'tokensUpdated',
                        activeTokenSetId,
                        resolvedTokens,
                        projectedTokens,
                    })
                    break
                }
                case 'createTokenSet': {
                    if (!activeFileId) throw new Error('Select or create a Design File first')
                    const name = typeof msg.name === 'string' && msg.name.trim() ? msg.name.trim() : 'Tokens'
                    const slug = typeof msg.slug === 'string' && msg.slug.trim() ? msg.slug.trim() : undefined
                    const parentSetId = typeof msg.parentSetId === 'string' && msg.parentSetId ? msg.parentSetId : undefined
                    const themeGroup = typeof msg.themeGroup === 'string' && msg.themeGroup.trim() ? msg.themeGroup.trim() : undefined
                    const created = await client.design.tokensSet({
                        fileId: activeFileId,
                        name,
                        slug,
                        parentSetId,
                        themeGroup,
                        tokens: {
                            color: {
                                primary: { $type: 'color', $value: '#3b82f6', $description: 'Primary accent' },
                                surface: { $type: 'color', $value: '#0f172a', $description: 'Canvas surface' },
                                text: { $type: 'color', $value: '#f8fafc', $description: 'Foreground text' },
                            },
                        },
                    })
                    activeTokenSetId = created.id
                    onMutatedCallback?.()
                    await loadStudioState(panel)
                    await panel.webview.postMessage({ type: 'notice', text: `Created token set "${created.name}"` })
                    break
                }
                case 'saveTokenSet': {
                    const id = typeof msg.id === 'string' ? msg.id : activeTokenSetId
                    if (!id) throw new Error('No active token set')
                    const existing = await client.design.tokensGet({ tokenSetId: id })
                    if (!existing) throw new Error('Token set not found')
                    const saved = await client.design.tokensSet({
                        id: existing.id,
                        fileId: existing.fileId,
                        slug: existing.slug,
                        name: typeof msg.name === 'string' && msg.name.trim() ? msg.name.trim() : existing.name,
                        parentSetId:
                            typeof msg.parentSetId === 'string'
                                ? (msg.parentSetId || undefined)
                                : existing.parentSetId,
                        themeGroup:
                            typeof msg.themeGroup === 'string'
                                ? (msg.themeGroup || undefined)
                                : existing.themeGroup,
                        tokens:
                            msg.tokens && typeof msg.tokens === 'object'
                                ? (msg.tokens as W3CTokenTree)
                                : existing.tokens,
                    })
                    const [tokenSets, resolvedTokens, projectedTokens] = await Promise.all([
                        client.design.tokensList({ fileId: activeFileId || undefined }).catch(() => []),
                        client.design.tokensResolve({ tokenSetId: saved.id }).catch(() => null),
                        client.design
                            .tokensProject({ tokenSetId: saved.id, format: activeCompileFormat })
                            .catch(() => null),
                    ])
                    onMutatedCallback?.()
                    await panel.webview.postMessage({
                        type: 'tokensUpdated',
                        tokenSets,
                        activeTokenSetId: saved.id,
                        resolvedTokens,
                        projectedTokens,
                    })
                    await panel.webview.postMessage({ type: 'notice', text: `Saved token set "${saved.name}"` })
                    break
                }
                case 'projectTokens': {
                    const format =
                        msg.format === 'w3c' || msg.format === 'css' || msg.format === 'tailwind' || msg.format === 'ts'
                            ? (msg.format as DesignTokenCompileFormat)
                            : activeCompileFormat
                    activeCompileFormat = format
                    const setId = typeof msg.tokenSetId === 'string' && msg.tokenSetId ? msg.tokenSetId : activeTokenSetId
                    if (!setId) break
                    const projectedTokens = await client.design.tokensProject({ tokenSetId: setId, format })
                    await panel.webview.postMessage({
                        type: 'tokensProjected',
                        activeCompileFormat,
                        projectedTokens,
                    })
                    break
                }
                case 'checkContrast': {
                    const fgHex = typeof msg.fgHex === 'string' ? msg.fgHex.trim() : '#f8fafc'
                    const bgHex = typeof msg.bgHex === 'string' ? msg.bgHex.trim() : '#0f172a'
                    const contrast = await client.design.tokensContrast({ fgHex, bgHex })
                    await panel.webview.postMessage({
                        type: 'contrastResult',
                        fgHex,
                        bgHex,
                        contrast,
                    })
                    break
                }
                case 'upsertComponent': {
                    if (!activeFileId) throw new Error('Select or create a Design File first')
                    const name = typeof msg.name === 'string' && msg.name.trim() ? msg.name.trim() : 'Component'
                    let nodes: DesignShapeNode[] = []
                    if (Array.isArray(msg.nodes)) {
                        nodes = msg.nodes as DesignShapeNode[]
                    } else if (typeof msg.nodesJson === 'string' && msg.nodesJson.trim()) {
                        const parsed = JSON.parse(msg.nodesJson)
                        if (Array.isArray(parsed)) nodes = parsed as DesignShapeNode[]
                    }
                    const saved = await client.design.componentUpsert({
                        id: typeof msg.id === 'string' && msg.id ? msg.id : undefined,
                        fileId: activeFileId,
                        name,
                        variantGroup:
                            typeof msg.variantGroup === 'string' && msg.variantGroup.trim()
                                ? msg.variantGroup.trim()
                                : undefined,
                        nodes,
                    })
                    onMutatedCallback?.()
                    await loadStudioState(panel)
                    await panel.webview.postMessage({ type: 'notice', text: `Saved component "${saved.name}"` })
                    break
                }
                case 'instantiateComponent': {
                    const componentId = typeof msg.componentId === 'string' ? msg.componentId : ''
                    const boardId = typeof msg.boardId === 'string' && msg.boardId ? msg.boardId : activeBoardId
                    if (!componentId || !boardId) throw new Error('Select both a component and an active board')
                    await client.design.componentInstantiate({
                        boardId,
                        componentId,
                        name: typeof msg.name === 'string' && msg.name.trim() ? msg.name.trim() : undefined,
                        x: typeof msg.x === 'number' ? msg.x : 40,
                        y: typeof msg.y === 'number' ? msg.y : 40,
                        width: typeof msg.width === 'number' && msg.width > 0 ? msg.width : undefined,
                        height: typeof msg.height === 'number' && msg.height > 0 ? msg.height : undefined,
                    })
                    onMutatedCallback?.()
                    await loadStudioState(panel)
                    await panel.webview.postMessage({ type: 'notice', text: 'Instantiated component onto active board' })
                    break
                }
                case 'bakeProduct': {
                    const fileId = typeof msg.fileId === 'string' && msg.fileId ? msg.fileId : activeFileId
                    if (!fileId) throw new Error('Select a Design File to bake')
                    const targets = normalizeBakeTargets(Array.isArray(msg.targets) ? (msg.targets as string[]) : undefined)
                    const res = await client.design.bake({
                        fileId,
                        boardIds: Array.isArray(msg.boardIds) ? (msg.boardIds as string[]) : undefined,
                        tokenSetId: activeTokenSetId || undefined,
                        outDirRelPath:
                            typeof msg.outDirRelPath === 'string' && msg.outDirRelPath.trim()
                                ? msg.outDirRelPath.trim()
                                : undefined,
                        targets,
                        title: typeof msg.title === 'string' && msg.title.trim() ? msg.title.trim() : undefined,
                        stripAnchors: msg.stripAnchors !== false,
                    })
                    onMutatedCallback?.()
                    await panel.webview.postMessage({ type: 'bakeResult', result: res })
                    await panel.webview.postMessage({
                        type: 'notice',
                        text: `Baked ${res.artifacts.length} artifact(s) to ${res.outDirRelPath}`,
                    })
                    break
                }
                case 'penpotStatus': {
                    const status = await client.design.penpotStatus()
                    await panel.webview.postMessage({ type: 'penpotStatusResult', penpotStatus: status })
                    break
                }
                case 'penpotConfigure': {
                    const cfg: PenpotBridgeConfig = {
                        baseUrl: typeof msg.baseUrl === 'string' ? msg.baseUrl.trim() || undefined : undefined,
                        accessToken: typeof msg.accessToken === 'string' ? msg.accessToken.trim() || undefined : undefined,
                        mcpUrl: typeof msg.mcpUrl === 'string' ? msg.mcpUrl.trim() || undefined : undefined,
                        pluginWsUrl: typeof msg.pluginWsUrl === 'string' ? msg.pluginWsUrl.trim() || undefined : undefined,
                        teamId: typeof msg.teamId === 'string' ? msg.teamId.trim() || undefined : undefined,
                    }
                    await client.design.penpotConfigure(cfg)
                    const status = await client.design.penpotStatus()
                    onMutatedCallback?.()
                    await panel.webview.postMessage({ type: 'penpotStatusResult', penpotStatus: status })
                    await panel.webview.postMessage({ type: 'notice', text: 'Updated Penpot bridge configuration' })
                    break
                }
                case 'penpotPull': {
                    const penpotFileId = typeof msg.penpotFileId === 'string' ? msg.penpotFileId.trim() : ''
                    if (!penpotFileId) throw new Error('Penpot File ID is required to pull')
                    const res = await client.design.penpotPull({
                        penpotFileId,
                        fileId: typeof msg.fileId === 'string' && msg.fileId ? msg.fileId : (activeFileId || undefined),
                        name: typeof msg.name === 'string' && msg.name.trim() ? msg.name.trim() : undefined,
                    })
                    if (!res.ok) throw new Error(res.error || `Penpot pull failed (${res.reachability})`)
                    if (res.file?.id) activeFileId = res.file.id
                    onMutatedCallback?.()
                    await loadStudioState(panel)
                    await panel.webview.postMessage({
                        type: 'notice',
                        text: `Pulled from Penpot: ${res.pagesImported} pages, ${res.boardsImported} boards, ${res.componentsImported} components`,
                    })
                    break
                }
                case 'penpotPush': {
                    const fileId = typeof msg.fileId === 'string' && msg.fileId ? msg.fileId : activeFileId
                    if (!fileId) throw new Error('Select a Design File to push to Penpot')
                    const res = await client.design.penpotPush({
                        fileId,
                        penpotFileId:
                            typeof msg.penpotFileId === 'string' && msg.penpotFileId.trim()
                                ? msg.penpotFileId.trim()
                                : undefined,
                        comment: typeof msg.comment === 'string' && msg.comment.trim() ? msg.comment.trim() : undefined,
                    })
                    if (!res.ok) throw new Error(res.error || `Penpot push failed (${res.reachability})`)
                    onMutatedCallback?.()
                    await panel.webview.postMessage({
                        type: 'notice',
                        text: `Pushed file ${res.fileId} to Penpot (rev ${res.rev || 'ok'})`,
                    })
                    break
                }
            }
        } catch (err) {
            await panel.webview.postMessage({
                type: 'notice',
                text: gatewayErrorMessage(err),
                isError: true,
            })
        }
    })

    const nonce = crypto.randomBytes(16).toString('hex')
    panel.webview.html = buildStudioHtml(nonce, panel.webview.cspSource)
    void loadStudioState(panel, activeTab)
}
