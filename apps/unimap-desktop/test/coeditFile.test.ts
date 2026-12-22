import { describe, expect, it } from 'vitest'
import { openMap, renderDraft, saveMap } from '../desktop/shell/coeditFile'

const original = '{"root":{"data":{"text":"first"},"children":[{"text":"first"}]},"size":99177777777777777}'
function file(body = original) {
  let bytes = body
  let pending = ''
  const handle = {
    name: 'example.um',
    getFile: async () => new Blob([bytes]),
    createWritable: async (options: { mode: string }) => {
      expect(options.mode).toBe('exclusive')
      return {
        write: async (text: string) => { pending = text },
        close: async () => { bytes = pending },
        abort: async () => { pending = '' },
      }
    },
  }
  return {
    handle: handle as unknown as FileSystemFileHandle,
    external: (text: string) => { bytes = text },
    read: () => bytes,
  }
}

describe('local .um co-editing', () => {
  it.each([original, '\ufeff{"document":{"root":{"children":[{"text":"child"}], "text":"first"}}}', '{"root":{"text":"first"}}'])('only replaces the root text token in %s', async body => {
    const f = file(body)
    const loaded = await openMap(f.handle)
    const saved = await saveMap(loaded, 'a"b')
    expect(saved.text).toBe('a"b')
    expect(f.read()).toEqual(body.replace('"first"', JSON.stringify('a"b')))
    expect((await saveMap(saved, '续写')).text).toBe('续写')
  })

  it('refuses stale writes and retains both originals for draft export', async () => {
    const f = file()
    const loaded = await openMap(f.handle)
    f.external(original + ' ')
    await expect(saveMap(loaded, 'draft')).rejects.toThrow(/REVISION_CONFLICT/)
    expect(f.read()).toBe(original + ' ')
    expect(renderDraft(loaded, 'draft')).toBe(original.replace('first', 'draft'))
  })

  it('checks again before committing a staged write', async () => {
    const f = file()
    const loaded = await openMap(f.handle)
    const writable = f.handle.createWritable.bind(f.handle)
    f.handle.createWritable = async options => {
      const out = await writable(options)
      const write = out.write.bind(out)
      out.write = async data => { await write(data); f.external(original + ' ') }
      return out
    }
    await expect(saveMap(loaded, 'draft')).rejects.toThrow(/REVISION_CONFLICT/)
    expect(f.read()).toBe(original + ' ')
  })

  it.each(['{}', '{"root":{"text":12}}', '{"root":{"text":"a","text":"b"}}', 'not-json'])('rejects unrecognized or ambiguous map %s', async body => {
    await expect(openMap(file(body).handle)).rejects.toThrow()
  })
})
