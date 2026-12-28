import { describe, it, expect } from 'vitest'
import { createTypeRecompilePlan as plan } from '../src/typeRecompilePlan'

const a = { id:'a', name:'A', slots:[{role:'r',label:'R',valueType:'integer',multiplicity:'1'}] }
const reference = (id: string, target: string) => ({id,name:id,slots:[{role:'link',label:'Link',targetType:target}]})
const strict = { strict:true, scope:'dependents' as const, keep:false }

describe('type checking scope and compatibility', () => {
    it('traverses reverse references once even if the dependency graph has a cycle', () => {
        const b = reference('b','a')
        const rows = [a,b,reference('c','b'),reference('other','missing')]
        const current = reference('a','c')
        expect(plan(rows,current,[],strict).ids).toEqual(['a','b','c'])
        expect(plan(rows,current,[],{...strict,scope:'current'}).ids).toEqual(['a'])
        expect(plan(rows,a,[],strict).errors).toEqual([])
        expect(plan(rows,a,[],{...strict,scope:'all'}).errors.join()).toContain('missing')
    })
    it('does not reject compatible widening or display name changes', () => {
        const next = { ...a, name:'A+', slots:[{...a.slots[0],label:'数',multiplicity:'many'}] }
        const p = plan([a],next,[],strict)
        expect(p.errors).toEqual([])
        expect(p.changes.length).toBeGreaterThan(0)
        const risky = { ...next, slots:[{ ...next.slots[0], valueType:'text' }] }
        expect(plan([a],risky,[],strict).errors.join()).toContain('r')
        const relaxed = plan([a],risky,[],{...strict,strict:false})
        expect(relaxed.errors).toEqual([])
        expect(relaxed.warnings.length).toBeGreaterThan(0)
    })
    it('distinguishes required additions, explicit holes and invalid field references', () => {
        const next = {...a,slots:[...a.slots,{role:'new',label:'New',multiplicity:'+',input:{kind:'hole'}}]}
        expect(plan([a],next,[],strict).errors.length).toBeGreaterThan(1)
        const invalid = {...a,slots:[{role:'new',label:'New',input:{kind:'ref',instanceId:'hidden'}}]}
        expect(plan([a],invalid,[],{...strict,strict:false}).errors.length).toBeGreaterThan(0)
    })
    it('only counts authorized matching instances and cannot turn a preview into a verified payload', () => {
        const instances = [{id:'p',typeId:'a'},{id:'q',typeId:'unknown'}]
        expect(plan([a],a,instances,strict).instanceCount).toBe(0)
        const result = plan([a],a,instances,{...strict,instances:'visible'})
        expect(result.instanceCount).toBe(1)
        expect(result.errors.length).toBeGreaterThan(0)
        const b = {...reference('b','a'),slots:[{...reference('b','a').slots[0],input:{kind:'ref',instanceId:'p'}}]}
        expect(plan([a,b],a,instances,strict).instanceCount).toBe(1)
    })
    it('checks the fields of referenced instances in scope once, skipping other visible instances by default', () => {
        const input = {kind:'ref', instanceId:'p'}
        const slot = {...reference('b','a').slots[0], input}
        const b = {id:'b', name:'B', slots:[slot, {...slot, role:'other'}]}
        const invalid = {id:'p', typeId:'a', shape:[{role:'r',valueType:'text'}]}
        const valid = {...invalid, shape:[{role:'r',valueType:'integer'}]}
        const other = {id:'q',typeId:'a'}
        const options = {...strict, instances:'references' as const}
        const result = plan([a,b],a,[invalid,other],options)
        expect(result.instanceCount).toBe(1)
        expect(result.errors).toEqual([expect.stringContaining('p · r')])
        expect(plan([a,b],a,[invalid,other],{...options,strict:false}).warnings).toEqual(result.errors)
        expect(plan([a,b],a,[valid,other],strict).errors).toEqual([])
        expect(plan([a,b],a,[{...other,id:'p'}],options).errors.join()).toContain('无法核验')
    })
    it('reports a reference to a type outside the selected scope without traversing its fields', () => {
        const b = {...reference('b','a'),slots:[{...reference('b','a').slots[0],input:{kind:'ref',instanceId:'p'}}]}
        const instances = [{id:'p',typeId:'a',shape:[]}]
        for (const mode of ['references','visible'] as const) {
            const options = {...strict, scope:'current' as const, instances:mode}
            const result = plan([a,b],b,instances,options)
            expect(result.ids).toEqual(['b'])
            expect(result.instanceCount).toBe(1)
            expect(result.errors).toEqual([])
            expect(result.warnings.join()).toContain('范围外')
            expect(plan([a,b],b,[],options).errors.join()).toContain('不可访问')
            expect(plan([a,b],b,[{id:'p',typeId:'b'}],options).errors.join()).toContain('类型不匹配')
            expect(plan([a,b],b,instances,{...options,scope:'all'}).errors.join()).toContain('p · r')
        }
    })
    it('resolves matching instance and pointer aliases but rejects inconsistent references', () => {
        const opts = {...strict, strict:false}
        const instances = [{id:'p',pointerId:'ptr:p',typeId:'a',shape:[{role:'r',valueType:'integer'}]},
            {id:'q',pointerId:'ptr:q',typeId:'a',shape:[]}]
        const inspect = (instanceId:string, pointerId:string) => {
            const b = {...reference('b','a'),slots:[{...reference('b','a').slots[0],input:{kind:'ref',instanceId,pointerId}}]}
            return plan([a,b],a,instances,opts)
        }
        expect(inspect('p','ptr:p').errors).toEqual([])
        expect(inspect('p','ptr:q').errors.length).toBeGreaterThan(0)
        expect(inspect('missing','ptr:p').errors.length).toBeGreaterThan(0)
        expect(inspect('p','missing').errors.length).toBeGreaterThan(0)
    })
    it('treats one-or-more like + when previewing changes and checking field quantities', () => {
        const required = {...a,slots:[{...a.slots[0],multiplicity:'one-or-more'}]}
        expect(plan([a],required,[],strict).errors).toEqual([])
        expect(plan([{...a,slots:[]}],required,[],strict).errors.join()).toContain('必填字段')
        const result = plan([required],required,[{id:'p',typeId:'a',shape:[]}],{...strict,instances:'visible'})
        expect(result.errors.join()).toContain('数量不符')
    })
})

it('validates visible field cardinalities and scalar shapes without trusting preview strings or reading hidden instances', () => {
    const record = { id:'example@1', typeId:'a', shape:[{role:'r',valueType:'integer'}] }
    const opts = {...strict,instances:'visible' as const}
    expect(plan([a],a,[record],opts).errors).toEqual([])
    for (const shape of [[], [...record.shape,...record.shape], [{role:'r',valueType:'text'}], [{role:'unexpected'}]]) {
        expect(plan([a],a,[{...record,shape}],opts).errors.length).toBeGreaterThan(0)
        const relaxed = plan([a],a,[{...record,shape}],{...opts,strict:false})
        expect(relaxed.warnings.length).toBeGreaterThan(0)
        expect(relaxed.errors).toEqual([])
    }
})

it('requires an explicit template refresh when its fields no longer describe the recompiled schema', () => {
    const schema = { ...a, template: { version: 1, fields: [{...a.slots[0],targetType:'*'}] } }
    expect(plan([schema],schema,[],strict).errors).toEqual([])
    const changed = { ...schema, slots: [{ ...a.slots[0], valueType: 'text' }] }
    expect(plan([schema],changed,[],{...strict,strict:false}).errors.join()).toContain('更新模板')
    const refreshed = { ...changed, template: { version: 1, fields: changed.slots } }
    expect(plan([schema],refreshed,[],{...strict,strict:false}).errors).toEqual([])
})
