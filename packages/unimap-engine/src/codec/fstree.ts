/**
 * 导图与文件树双向转换（Tree <-> Map）
 *
 * 1. mapNodeToDirectory:
 *    指定一个导图节点，以其内容为文件夹名，其子树（或每个直接子节点）拆分为独立的 .um 导图文件。
 *    每个拆分出的独立导图，其根节点文本与文件名严格绑定。
 *
 * 2. directoryToMap:
 *    扫描本地文件系统目录结构，生成聚合导图（目录为父节点，子目录/文件为子节点，支持过滤与深度控制）。
 */
import type { MindMapDocument, MindMapNode } from '../model/index.js'
import { createMindMapDocument } from '../model/index.js'
import { makeWrapper, type UmFile } from './um.js'

export interface SplitSubtreeResult {
    /** 文件夹名称（清洗自目标节点 text） */
    folderName: string
    /** 拆分出的独立导图列表 */
    generatedMaps: {
        /** 文件名，如 "子节点名.um" */
        filename: string
        /** 节点显示名称 */
        title: string
        /** 生成的完整导图文档 */
        document: MindMapDocument
        /** 序列化后的 UmFile 包装对象 */
        wrapper: UmFile
    }[]
}

/** 清洗字符串作为合法的文件夹或文件名（跨平台安全） */
export function sanitizeFsName(text: string, fallback = 'untitled'): string {
    const firstLine = (text || '').split('\n')[0].trim()
    const cleaned = firstLine
        .replace(/[/\\?%*:|"<>]/g, '_')
        .replace(/_+/g, '_')
        .replace(/^_+|_+$/g, '')
        .replace(/\s+/g, ' ')
        .trim()
        .slice(0, 60)
    return cleaned || fallback
}

/** 深拷贝节点并重新生成 UUID 或重置 parentId */
function cloneNodeSubtree(node: MindMapNode, parentId?: string): MindMapNode {
    const cloned: MindMapNode = {
        ...node,
        id: crypto.randomUUID ? crypto.randomUUID() : `node_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`,
        parentId,
        children: [],
        position: undefined,
        _x: undefined,
        _y: undefined,
        _width: undefined,
        _height: undefined,
    }
    if (node.children && node.children.length > 0) {
        cloned.children = node.children.map(c => cloneNodeSubtree(c, cloned.id))
    }
    return cloned
}

/**
 * 拆分导图节点为目录与独立子导图：
 * - folderName: 目标节点自身的名称
 * - 每个直接子节点（child）作为一份独立的导图：
 *   - 独立导图的根节点为该 child 及其子树
 *   - 文件名与 child.text 绑定：`${sanitizeFsName(child.text)}.um`
 */
export function splitNodeToSubtreeMaps(
    node: MindMapNode,
    options: {
        layout?: MindMapDocument['layout']
        theme?: MindMapDocument['theme']
        connectionStyle?: MindMapDocument['connectionStyle']
    } = {}
): SplitSubtreeResult {
    const folderName = sanitizeFsName(node.text, '新分类')
    const generatedMaps: SplitSubtreeResult['generatedMaps'] = []

    const children = node.children || []
    if (children.length === 0) {
        // 如果该节点没有子节点，则将该节点自身作为一份独立的单根导图
        const root = cloneNodeSubtree(node)
        const title = sanitizeFsName(node.text, '导图')
        const filename = `${title}.um`
        const doc = createMindMapDocument({
            name: title,
            root,
            layout: options.layout ?? 'mind',
            theme: options.theme ?? 'fresh',
            connectionStyle: options.connectionStyle,
        })
        generatedMaps.push({
            filename,
            title,
            document: doc,
            wrapper: makeWrapper(doc),
        })
    } else {
        // 每个子节点成为独立导图（同名子节点追加 (1)、(2) 序号去重）
        const usedNames = new Map<string, number>()
        for (const child of children) {
            const title = sanitizeFsName(child.text, '子节点')
            const count = usedNames.get(title) || 0
            usedNames.set(title, count + 1)
            const finalTitle = count > 0 ? `${title}(${count})` : title
            const filename = `${finalTitle}.um`

            const root = cloneNodeSubtree(child)
            root.text = finalTitle // 确保根节点与文件名强绑定一致
            const doc = createMindMapDocument({
                name: finalTitle,
                root,
                layout: options.layout ?? 'mind',
                theme: options.theme ?? 'fresh',
                connectionStyle: options.connectionStyle,
            })
            generatedMaps.push({
                filename,
                title: finalTitle,
                document: doc,
                wrapper: makeWrapper(doc),
            })
        }
    }

    return { folderName, generatedMaps }
}

export interface FsTreeNode {
    name: string
    isDirectory: boolean
    children?: FsTreeNode[]
    size?: number
    extension?: string
}

export interface DirectoryToMapOptions {
    /** 导图名称，默认取目录名 */
    mapName?: string
    /** 布局，默认 tree */
    layout?: MindMapDocument['layout']
    /** 主题，默认 fresh */
    theme?: MindMapDocument['theme']
    /** 展开最大层级（默认 3） */
    maxExpandDepth?: number
}

/**
 * 将抽象的文件系统树对象（FsTreeNode）转换为 Unimap MindMapDocument
 */
export function fsTreeToMindMap(tree: FsTreeNode, options: DirectoryToMapOptions = {}): MindMapDocument {
    const maxExpand = options.maxExpandDepth ?? 3

    function buildNode(item: FsTreeNode, depth: number, parentId?: string): MindMapNode {
        const id = crypto.randomUUID ? crypto.randomUUID() : `fs_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`
        const isDir = item.isDirectory
        const isExpanded = depth < maxExpand

        const node: MindMapNode = {
            id,
            text: item.name,
            parentId,
            children: [],
            isExpanded,
            data: {
                icon: isDir ? '📁' : '📄',
                note: item.size !== undefined ? `大小: ${formatBytes(item.size)}` : undefined,
            },
            style: isDir
                ? {
                      fontWeight: 'bold',
                      shape: 'round',
                  }
                : undefined,
        }

        if (item.children && item.children.length > 0) {
            node.children = item.children.map(child => buildNode(child, depth + 1, id))
        }

        return node
    }

    const root = buildNode(tree, 0)
    const mapName = options.mapName || tree.name || '目录导图'
    root.text = mapName

    return createMindMapDocument({
        name: mapName,
        root,
        layout: options.layout ?? 'tree',
        theme: options.theme ?? 'fresh',
    })
}

function formatBytes(bytes: number): string {
    if (bytes === 0) return '0 B'
    const k = 1024
    const sizes = ['B', 'KB', 'MB', 'GB', 'TB']
    const i = Math.floor(Math.log(bytes) / Math.log(k))
    return `${(bytes / Math.pow(k, i)).toFixed(1)} ${sizes[i]}`
}
