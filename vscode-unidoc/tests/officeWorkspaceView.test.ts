import { describe, it, after } from 'node:test'
import * as assert from 'node:assert/strict'
import * as fs from 'node:fs'
import * as os from 'node:os'
import * as path from 'node:path'
import {
    CONVERTIBLE_OFFICE_EXTENSIONS,
    DEFAULT_SCAN_EXCLUDE_DIRS,
    OFFICE_FILE_CATEGORIES,
    categorizeOfficeFile,
    dedupeScanRoots,
    extractConversionSourceFsPath,
    formatBackendStatus,
    groupOfficeFilesByCategory,
    isUnidocNativeFile,
    scanOfficeFiles
} from '../src/views/officeWorkspaceModel'

function makeTempTree(): string {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'unidoc-office-view-'))
    const mkdir = (...segments: string[]) => fs.mkdirSync(path.join(root, ...segments), { recursive: true })
    const touch = (rel: string) => {
        const abs = path.join(root, rel)
        fs.mkdirSync(path.dirname(abs), { recursive: true })
        fs.writeFileSync(abs, 'x')
    }

    touch('报告.docx')
    touch('legacy.DOC')
    touch('data/预算表.xlsx')
    touch('data/导出.csv')
    touch('slides/路线图.pptx')
    touch('notes/研究长文.udoc')
    touch('notes/草稿.unidoc')
    // 排除目录内的 Office 文件不应被扫描
    touch('node_modules/dep/带毒.docx')
    touch('.git/objects/垃圾.docx')
    touch('dist/构建产物.docx')
    touch('out/编译输出.xlsx')
    touch('.unimap/datasets/tables/元数据.docx')
    // 超过默认 maxDepth=8 的深层文件
    touch('a/b/c/d/e/f/g/h/i/过深.docx')
    return root
}

const tempRoots: string[] = []

describe('UniOffice 工作台 · 文件归类', () => {
    it('categorizeOfficeFile：四类分区映射 + 大小写不敏感 + 未知后缀为 null', () => {
        assert.equal(categorizeOfficeFile('a.docx'), 'document')
        assert.equal(categorizeOfficeFile('b.doc'), 'document')
        assert.equal(categorizeOfficeFile('c.odt'), 'document')
        assert.equal(categorizeOfficeFile('d.rtf'), 'document')
        assert.equal(categorizeOfficeFile('e.xlsx'), 'spreadsheet')
        assert.equal(categorizeOfficeFile('f.xls'), 'spreadsheet')
        assert.equal(categorizeOfficeFile('g.ods'), 'spreadsheet')
        assert.equal(categorizeOfficeFile('h.csv'), 'spreadsheet')
        assert.equal(categorizeOfficeFile('i.pptx'), 'presentation')
        assert.equal(categorizeOfficeFile('j.ppt'), 'presentation')
        assert.equal(categorizeOfficeFile('k.odp'), 'presentation')
        assert.equal(categorizeOfficeFile('l.udoc'), 'native')
        assert.equal(categorizeOfficeFile('m.unidoc'), 'native')
        assert.equal(categorizeOfficeFile('大写.DOCX'), 'document')
        assert.equal(categorizeOfficeFile('无后缀'), null)
        assert.equal(categorizeOfficeFile('note.md'), null)
        assert.equal(categorizeOfficeFile('archive.zip'), null)
    })

    it('分区定义覆盖全部扩展名且互不重叠', () => {
        const all = OFFICE_FILE_CATEGORIES.flatMap((meta) => [...meta.extensions])
        assert.equal(new Set(all).size, all.length)
        assert.ok(DEFAULT_SCAN_EXCLUDE_DIRS.includes('node_modules'))
        assert.ok(DEFAULT_SCAN_EXCLUDE_DIRS.includes('.git'))
        assert.ok(CONVERTIBLE_OFFICE_EXTENSIONS.has('docx'))
        assert.ok(!CONVERTIBLE_OFFICE_EXTENSIONS.has('udoc'))
    })

    it('isUnidocNativeFile：udoc / unidoc → unidoc.editor，其余 false', () => {
        assert.equal(isUnidocNativeFile('a.udoc'), true)
        assert.equal(isUnidocNativeFile('b.UNIDOC'), true)
        assert.equal(isUnidocNativeFile('c.docx'), false)
        assert.equal(isUnidocNativeFile('d.md'), false)
    })
})

describe('UniOffice 工作台 · 工作区 / Vault 扫描', () => {
    const root = makeTempTree()
    tempRoots.push(root)
    const scan = scanOfficeFiles([root])
    const rels = scan.entries.map((e) => e.relPath).sort()

    it('扫描命中所有合法 Office / Unidoc 文件并保留相对路径', () => {
        assert.deepEqual(rels, [
            'data/导出.csv',
            'data/预算表.xlsx',
            'legacy.DOC',
            'notes/研究长文.udoc',
            'notes/草稿.unidoc',
            'slides/路线图.pptx',
            '报告.docx'
        ])
        assert.equal(scan.truncated, false)
        assert.ok(scan.entries.every((e) => path.isAbsolute(e.filePath)))
    })

    it('node_modules / .git / dist / out / .unimap 内的文件被排除', () => {
        for (const excluded of ['node_modules/dep/带毒.docx', '.git/objects/垃圾.docx', 'dist/构建产物.docx', 'out/编译输出.xlsx', '.unimap/datasets/tables/元数据.docx']) {
            assert.ok(!rels.includes(excluded), excluded)
        }
    })

    it('超过 maxDepth 的深层文件被剪枝；maxDepth=0 只扫根层', () => {
        assert.ok(!rels.includes('a/b/c/d/e/f/g/h/i/过深.docx'))
        const flat = scanOfficeFiles([root], { maxDepth: 0 })
        assert.deepEqual(
            flat.entries.map((e) => e.relPath).sort(),
            ['legacy.DOC', '报告.docx']
        )
    })

    it('maxFiles 上限触发截断标记 truncated=true', () => {
        const capped = scanOfficeFiles([root], { maxFiles: 3 })
        assert.equal(capped.entries.length, 3)
        assert.equal(capped.truncated, true)
    })

    it('自定义 excludeDirs 生效', () => {
        const custom = scanOfficeFiles([root], { excludeDirs: ['node_modules', '.git', 'dist', 'out', '.unimap', 'notes'] })
        assert.ok(!custom.entries.some((e) => e.relPath.startsWith('notes/')))
        assert.ok(custom.entries.some((e) => e.relPath === '报告.docx'))
    })

    it('groupOfficeFilesByCategory：固定顺序、仅非空分区、组内排序', () => {
        const groups = groupOfficeFilesByCategory(scan.entries)
        assert.deepEqual(
            groups.map((g) => g.category),
            ['document', 'spreadsheet', 'presentation', 'native']
        )
        assert.equal(groups[0].label, '文档 (.docx / .doc / .odt / .rtf)')
        assert.deepEqual(
            groups[1].files.map((f) => f.relPath),
            ['data/导出.csv', 'data/预算表.xlsx']
        )
        assert.equal(groupOfficeFilesByCategory([]).length, 0)
    })
})

describe('UniOffice 工作台 · 扫描根去重', () => {
    it('相同与嵌套根只保留最外层', () => {
        const root = fs.mkdtempSync(path.join(os.tmpdir(), 'unidoc-office-roots-'))
        tempRoots.push(root)
        const nested = path.join(root, 'sub')
        fs.mkdirSync(nested, { recursive: true })

        const deduped = dedupeScanRoots([nested, root, nested, root + path.sep]).sort()
        assert.deepEqual(deduped, [path.resolve(root)])
    })

    it('互不嵌套的根全部保留（工作区根 + 独立 Vault 根）', () => {
        const a = fs.mkdtempSync(path.join(os.tmpdir(), 'unidoc-root-a-'))
        const b = fs.mkdtempSync(path.join(os.tmpdir(), 'unidoc-root-b-'))
        tempRoots.push(a, b)
        assert.deepEqual(dedupeScanRoots([a, b, a]).sort(), [path.resolve(a), path.resolve(b)].sort())
        assert.deepEqual(dedupeScanRoots(['', '   ']), [])
    })
})

describe('UniOffice 工作台 · 后端状态节点文案', () => {
    it('online：LibreOffice 版本 + 就绪 (UNO)', () => {
        const view = formatBackendStatus({
            kind: 'online',
            mode: 'auto',
            version: '26.8.0.3',
            unoAvailable: true,
            binaryPath: '/Applications/LibreOffice.app/Contents/MacOS/soffice'
        })
        assert.equal(view.label, 'LibreOffice 26.8.0.3 · 就绪 (UNO)')
        assert.equal(view.tone, 'ok')
        assert.ok(view.detail.includes('soffice'))
    })

    it('online：无版本号 / 无 UNO 时文案收敛', () => {
        const view = formatBackendStatus({ kind: 'online', mode: 'always' })
        assert.equal(view.label, 'LibreOffice · 就绪')
        assert.equal(view.tone, 'ok')
    })

    it('offline 与 no-soffice：轻量本地解析 + 橙色警告', () => {
        const offline = formatBackendStatus({ kind: 'offline', mode: 'auto', reason: 'ECONNREFUSED' })
        assert.equal(offline.label, '轻量本地解析（Server 离线 / soffice 未就绪）')
        assert.equal(offline.tone, 'warn')
        assert.ok(offline.detail.includes('ECONNREFUSED'))

        const noSoffice = formatBackendStatus({ kind: 'no-soffice', mode: 'auto' })
        assert.equal(noSoffice.label, '轻量本地解析（Server 离线 / soffice 未就绪）')
        assert.equal(noSoffice.tone, 'warn')
    })

    it('off 模式与 pending 状态', () => {
        const off = formatBackendStatus({ kind: 'off', mode: 'off' })
        assert.equal(off.label, '轻量本地解析（LibreOffice 后端已关闭）')
        assert.equal(off.tone, 'info')

        const pending = formatBackendStatus({ kind: 'pending', mode: 'auto' })
        assert.equal(pending.tone, 'info')
        assert.ok(pending.label.includes('检测'))
    })
})

describe('UniOffice 工作台 · 侧边栏转换目标提取', () => {
    it('OfficeWorkspaceItem 形状（filePath）直接命中', () => {
        assert.equal(extractConversionSourceFsPath({ filePath: '/vault/报告.docx' }), '/vault/报告.docx')
    })

    it('vscode.Uri 形状（fsPath + scheme=file）命中，非 file scheme 拒绝', () => {
        assert.equal(
            extractConversionSourceFsPath({ fsPath: '/ws/data.xlsx', scheme: 'file' }),
            '/ws/data.xlsx'
        )
        assert.equal(
            extractConversionSourceFsPath({ fsPath: 'Untitled-1', scheme: 'untitled' }),
            undefined
        )
    })

    it('裸字符串 / 空对象 / undefined 均安全', () => {
        assert.equal(extractConversionSourceFsPath('/tmp/a.pptx'), '/tmp/a.pptx')
        assert.equal(extractConversionSourceFsPath({}), undefined)
        assert.equal(extractConversionSourceFsPath(undefined), undefined)
        assert.equal(extractConversionSourceFsPath(null), undefined)
        assert.equal(extractConversionSourceFsPath(42), undefined)
        assert.equal(extractConversionSourceFsPath('   '), undefined)
    })
})

after(() => {
    for (const root of tempRoots) {
        fs.rmSync(root, { recursive: true, force: true })
    }
})
