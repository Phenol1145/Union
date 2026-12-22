import fs from 'node:fs'
import { createHash } from 'node:crypto'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { LocalDraft } from '../src/localDraft'

const identity = 'vault:sample/课题一/观察.um'
let storage: string
let dir: string
let file: string
let draft: LocalDraft

beforeEach(() => {
    storage = fs.mkdtempSync(join(tmpdir(), 'unimap-draft-'))
    dir = join(storage, 'recovery-v1')
    file = join(dir, createHash('sha256').update(identity).digest('hex') + '.json')
    draft = new LocalDraft(storage, identity)
})

afterEach(() => {
    vi.restoreAllMocks()
    fs.rmSync(storage, { recursive: true, force: true })
})

describe('本机恢复草稿', () => {
    it('没有草稿时只读操作不创建目录，文件名隐藏原路径并按完整标识隔离', () => {
        expect(draft.read()).toBeUndefined()
        draft.clear()
        expect(fs.existsSync(dir)).toBe(false)
        const sample = { title: '草稿', values: [0, false, null, ''] }
        draft.write(sample)
        expect(fs.readdirSync(dir)).toEqual([file.slice(dir.length + 1)])
        expect(new LocalDraft(storage, identity).read()).toEqual(sample)
        expect(new LocalDraft(storage, 'vault:sample/课题二/观察.um').read()).toBeUndefined()
        if (process.platform !== 'win32') {
            expect(fs.statSync(dir).mode & 0o777).toBe(0o700)
            expect(fs.statSync(file).mode & 0o777).toBe(0o600)
        }
    })

    it('未读过的实例、先前的写入者及读取者都不能删除另一窗口新写的相同内容', () => {
        const oldReader = new LocalDraft(storage, identity)
        const active = new LocalDraft(storage, identity)
        draft.write('相同')
        expect(oldReader.read()).toBe('相同')
        active.write('相同')
        new LocalDraft(storage, identity).clear()
        draft.clear()
        oldReader.clear()
        expect(fs.existsSync(file)).toBe(true)
        active.clear()
        active.clear()
        expect(fs.existsSync(file)).toBe(false)
    })

    it('检查与清理之间若有另一个实例写入，仍保留后者的内容', () => {
        const other = new LocalDraft(storage, identity)
        draft.write('先前版本')
        const rename = fs.renameSync
        vi.spyOn(fs, 'renameSync').mockImplementationOnce((from, to) => {
            other.write('并发的新版本')
            rename(from, to)
        })
        draft.clear()
        expect(other.read()).toBe('并发的新版本')
        expect(fs.readdirSync(dir)).toHaveLength(1)
    })

    it('重启读到的版本可清除，并区分显式空值和不存在的草稿', () => {
        draft.write(null)
        const reopened = new LocalDraft(storage, identity)
        expect(reopened.read()).toBeNull()
        reopened.clear()
        expect(draft.read()).toBeUndefined()
    })

    it('序列化或原子替换失败保留上次成功版本，不残留临时文件', () => {
        draft.write('原始草稿')
        const before = fs.readFileSync(file, 'utf8')
        expect(() => draft.write(undefined)).toThrow()
        expect(() => draft.write(1n)).toThrow()
        const rename = vi.spyOn(fs, 'renameSync').mockImplementationOnce(() => {
            throw new Error('模拟磁盘写入失败')
        })
        expect(() => draft.write('不能写入的新草稿')).toThrow('模拟磁盘写入失败')
        rename.mockRestore()
        expect(fs.readFileSync(file, 'utf8')).toBe(before)
        expect(fs.readdirSync(dir)).toHaveLength(1)
        draft.clear()
        expect(draft.read()).toBeUndefined()
    })

    it.each(['{', '{}', 'null', '{"version":"bad"}'])('损坏的内容不会被当作空文档或误删 %s', bad => {
        draft.write('旧')
        fs.writeFileSync(file, bad)
        expect(() => draft.read()).toThrow()
        expect(fs.readFileSync(file, 'utf8')).toBe(bad)
    })

    it('权限或目录结构错误要上报给宿主', () => {
        fs.writeFileSync(dir, '占用路径')
        expect(() => draft.read()).toThrow()
        expect(() => draft.write('新')).toThrow()
    })

    it('Windows 将父目录被文件占用报告为 ENOENT 时仍应上报错误', () => {
        fs.writeFileSync(dir, '占用路径')
        vi.spyOn(fs, 'readFileSync').mockImplementationOnce(() => {
            throw Object.assign(new Error('找不到路径'), { code: 'ENOENT' })
        })
        expect(() => draft.read()).toThrow('恢复草稿目录无效')
        expect(fs.readFileSync(dir, 'utf8')).toBe('占用路径')
    })

    it('改名后旧实例不再拥有新路径，目标实例可在保存后清理', () => {
        const next = new LocalDraft(storage, '新路径')
        expect(draft.moveTo(next)).toBe(false)
        draft.write({ name: '待保存' })
        expect(draft.moveTo(next)).toBe(true)
        expect(draft.read()).toBeUndefined()
        draft.clear()
        expect(new LocalDraft(storage, '新路径').read()).toEqual({ name: '待保存' })
        next.clear()
        expect(next.read()).toBeUndefined()
    })

    it('移动过程中源路径若有并发编辑，目标只接收本实例的快照', () => {
        const other = new LocalDraft(storage, identity)
        const target = new LocalDraft(storage, '目标')
        draft.write('待移动')
        const link = fs.linkSync
        vi.spyOn(fs, 'linkSync').mockImplementationOnce((from, to) => {
            other.write('源路径另有草稿')
            link(from, to)
        })
        expect(draft.moveTo(target)).toBe(true)
        expect(target.read()).toBe('待移动')
        expect(other.read()).toBe('源路径另有草稿')
    })

    it('移动时不占用其他窗口的更新，也不覆盖已有目标', () => {
        const next = new LocalDraft(storage, '目标')
        draft.write('旧')
        new LocalDraft(storage, identity).write('新')
        expect(draft.moveTo(next)).toBe(false)
        expect(draft.read()).toBe('新')
        next.write('已有目标')
        expect(draft.moveTo(next)).toBe(false)
        expect(draft.read()).toBe('新')
        expect(next.read()).toBe('已有目标')
    })
})
