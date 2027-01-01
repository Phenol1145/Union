import test from 'node:test'
import assert from 'node:assert/strict'
import {
    classifyProblem, isProblemGroup, problemClassLabels, problemGroupLabels, problemGroupsByClass,
} from '../dist/model/problemClassification.js'

test('only programming-language evidence identifies syntax, never difficulty or common subject tags', () => {
    assert.deepEqual(classifyProblem(['luogu:354','luogu:5']), {
        category:'syntax', group:'branch', algorithms:[],
    })
    assert.equal(classifyProblem(['luogu:-2','luogu:355']).group, 'loop')
    assert.equal(classifyProblem(['luogu:356','luogu:113']).category, 'basic')
    for (const ids of [
        ['codeforces:implementation','codeforces:math'], ['leetcode:array','leetcode:string'],
        ['luogu:5','luogu:6'], ['leetcode:database'], ['luogu:110'], ['easy','800'], ['new-site:dp'],
    ]) {
        assert.equal(classifyProblem(ids).category, 'unclassified')
        assert.deepEqual(classifyProblem(ids).algorithms, [])
    }
    assert.equal(classifyProblem([]).group, 'no-tags')
    assert.equal(classifyProblem(['constructor','__proto__']).group, 'other')
})

test('overlapping, synonymous and cross-site method labels do not inflate algorithm counts', () => {
    for (const ids of [
        ['luogu:3','luogu:152','leetcode:dp-on-trees','codeforces:dp','leetcode:dynamic-programming'],
        ['luogu:4','luogu:158','luogu:127','codeforces:dfs-and-similar','leetcode:depth-first-search'],
        ['leetcode:binary-search','codeforces:binary-search','luogu:45','luogu:45'],
        ['leetcode:sort','leetcode:sorting','codeforces:sortings','leetcode:quicksort','luogu:113'],
        ['luogu:160','leetcode:shortest-path','leetcode:dijkstras-algorithm','codeforces:shortest-paths'],
        ['luogu:235','luogu:473','leetcode:hash-table','leetcode:array'],
        ['luogu:42','luogu:233','leetcode:segment-tree','leetcode:persistent-data-structure'],
        ['luogu:111','codeforces:brute-force','luogu:5','codeforces:math'],
        ['leetcode:enumeration','leetcode:array'],
        ['luogu:7','luogu:524','codeforces:greedy','leetcode:greedy'],
        ['leetcode:sliding-window','leetcode:two-pointers'],
    ]) {
        const result = classifyProblem(ids)
        assert.equal(result.category, 'basic', ids.join(','))
        assert.equal(result.algorithms.length, 1, ids.join(','))
        assert.deepEqual(classifyProblem(ids.reverse()), result)
    }
})

test('advanced means more than one distinct method, including two methods from the same area', () => {
    for (const ids of [
        ['luogu:126','luogu:127','luogu:4'],
        ['luogu:353','luogu:3','codeforces:binary-search','leetcode:binary-search'],
        ['leetcode:array','leetcode:hash-table','leetcode:prefix-sum'],
        ['luogu:7','luogu:113','leetcode:sorting'],
    ]) {
        const result = classifyProblem(Object.freeze(ids))
        assert.equal(result.category, 'advanced')
        assert.equal(result.algorithms.length, 2)
        assert.equal(new Set(result.algorithms).size, 2)
        assert.deepEqual(classifyProblem([...ids].reverse()), result)
    }
})

test('all declared topic groups have a stable label and reject incompatible selectors', () => {
    for (const category of Object.keys(problemClassLabels)) {
        const groups = problemGroupsByClass[category as keyof typeof problemGroupsByClass]
        assert.equal(groups.length,new Set(groups).size)
        for (const group of groups) {
            assert.match(group,/^[a-z-]+$/)
            assert.ok(problemGroupLabels[group])
            assert.equal(isProblemGroup(category,group),true)
        }
    }
    assert.equal(isProblemGroup('advanced','branch'),false)
    assert.equal(isProblemGroup('syntax','dp'),false)
    assert.equal(isProblemGroup('__proto__','dp'),false)
    assert.equal(isProblemGroup('basic','constructor'),false)
})
