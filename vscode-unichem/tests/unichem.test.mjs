import { after, describe, it } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import vm from 'node:vm'
import { createRequire } from 'node:module'
import { fileURLToPath } from 'node:url'
import { build } from 'esbuild'

const projectRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'unichem-test-'))
const require = createRequire(import.meta.url)

await build({
    entryPoints: [path.join(projectRoot, 'src', 'viewerHtml.ts')],
    bundle: true,
    platform: 'node',
    format: 'cjs',
    outdir: tempDir,
    logLevel: 'silent',
})

const viewerHtml = require(path.join(tempDir, 'viewerHtml.js'))

after(() => {
    fs.rmSync(tempDir, { recursive: true, force: true })
})

const EMOJI_RE = /\p{Extended_Pictographic}/u

function makeSampleState(overrides = {}) {
    return {
        title: 'UniChem: SrTiO3',
        sourceKind: 'sample',
        sourceId: 'srtio3',
        canSave: false,
        structure: {
            name: 'SrTiO3',
            formula: 'SrTiO3',
            spaceGroup: 'Pm-3m',
            periodic: true,
            lattice: { a: 3.905, b: 3.905, c: 3.905, alpha: 90, beta: 90, gamma: 90, volume: 59.55 },
            sites: [
                { element: 'Sr', label: 'Sr1', u: 0, v: 0, w: 0 },
                { element: 'Ti', label: 'Ti1', u: 0.5, v: 0.5, w: 0.5 },
                { element: 'O', label: 'O1', u: 0.5, v: 0.5, w: 0 },
            ],
        },
        analysis: {
            formula: 'SrTiO3',
            spaceGroup: 'Pm-3m',
            volume: 59.55,
            density: 5.117,
            atomCount: 5,
            displayAtoms: [
                { index: 0, element: 'Sr', label: 'Sr1', u: 0, v: 0, w: 0, x: 0, y: 0, z: 0 },
                { index: 1, element: 'Ti', label: 'Ti1', u: 0.5, v: 0.5, w: 0.5, x: 1.9525, y: 1.9525, z: 1.9525 },
                { index: 2, element: 'O', label: 'O1', u: 0.5, v: 0.5, w: 0, x: 1.9525, y: 1.9525, z: 0 },
            ],
            bonds: [{ a: 1, b: 2, length: 1.9525 }],
            bondStats: [{ pair: 'Ti-O', count: 6, min: 1.9525, avg: 1.9525, max: 1.9525 }],
            polyhedra: [],
            planes: [],
            xrd: {
                wavelength: 1.5406,
                twoThetaMax: 80,
                peaks: [{ twoTheta: 32.42, dSpacing: 2.761, intensity: 100, hkl: [1, 1, 0] }],
            },
            rdf: {
                points: [
                    { r: 0, g: 0 },
                    { r: 1.95, g: 4.2 },
                    { r: 3.9, g: 2.1 },
                ],
            },
        },
        boundary: { xMin: -0.05, xMax: 1.05, yMin: -0.05, yMax: 1.05, zMin: -0.05, zMax: 1.05 },
        bondFactor: 1.15,
        planes: [],
        error: null,
        ...overrides,
    }
}

describe('renderViewerHtml security & syntax', () => {
    it('emits unique per-render random nonce CSP and matching script/style nonces', () => {
        const html1 = viewerHtml.renderViewerHtml(makeSampleState())
        const html2 = viewerHtml.renderViewerHtml(makeSampleState())

        const m1 = html1.match(/script-src 'nonce-([0-9a-f]{32})'/)
        const m2 = html2.match(/script-src 'nonce-([0-9a-f]{32})'/)
        assert.ok(m1, 'expected 32-hex nonce in CSP script-src')
        assert.ok(m2, 'expected 32-hex nonce in second render')
        assert.notEqual(m1[1], m2[1], 'nonces must be unique per render')

        assert.ok(
            html1.includes(`default-src 'none'; style-src 'nonce-${m1[1]}' 'unsafe-inline'; script-src 'nonce-${m1[1]}';`),
            'CSP header must match strict nonce policy',
        )
        assert.ok(html1.includes(`<style nonce="${m1[1]}">`), 'style tag must carry nonce')
        assert.ok(html1.includes(`<script nonce="${m1[1]}">`), 'script tag must carry nonce')
    })

    it('contains zero inline on* event handlers, zero window.confirm/prompt, and zero colored Unicode emojis', () => {
        const html = viewerHtml.renderViewerHtml(makeSampleState())
        // Strip <script>...</script> to inspect HTML markup for inline on* handlers
        const markupOnly = html.replace(/<script[\s\S]*?<\/script>/g, '')
        assert.equal(/\son[a-z]+\s*=/i.test(markupOnly), false, 'HTML must not contain inline on* attributes')
        assert.equal(/\bwindow\.(confirm|prompt)\s*\(/.test(html), false, 'must not use window.confirm or window.prompt')
        assert.equal(EMOJI_RE.test(html), false, 'rendered HTML must not contain colored Unicode emojis')

        // Also scan all src/*.ts files for colored Unicode emojis
        const srcDir = path.join(projectRoot, 'src')
        for (const file of fs.readdirSync(srcDir)) {
            if (!file.endsWith('.ts')) continue
            const content = fs.readFileSync(path.join(srcDir, file), 'utf8')
            assert.equal(EMOJI_RE.test(content), false, `src/${file} must not contain colored Unicode emojis`)
        }
    })

    it('escapes XSS payloads in title and JSON state safely', () => {
        const xssTitle = '<img src=x onerror=alert(1)></script><script>evil()</script>'
        const html = viewerHtml.renderViewerHtml(
            makeSampleState({
                title: xssTitle,
                error: '<script>alert("xss")</script>',
            }),
        )
        assert.equal(html.includes('<img src=x onerror=alert(1)>'), false, 'raw HTML tag must be escaped')
        assert.equal(html.includes('<script>evil()</script>'), false, 'raw script tag must be escaped')
        assert.ok(html.includes('&lt;img src=x onerror=alert(1)&gt;'), 'title must be HTML-escaped')
        assert.ok(html.includes('\\u003c/script\\u003e'), 'embedded JSON must escape </script>')
    })

    it('inline webview script parses cleanly with V8 vm.Script', () => {
        const html = viewerHtml.renderViewerHtml(makeSampleState())
        const match = html.match(/<script nonce="[0-9a-f]+">([\s\S]*?)<\/script>/)
        assert.ok(match && match[1], 'must contain inline script block')
        assert.doesNotThrow(() => {
            new vm.Script(match[1], { filename: 'unichem-webview.js' })
        })
    })

    it('renders all 4 VESTA display styles, 6 axis buttons, 4 tabs, and XRD/RDF charts', () => {
        const html = viewerHtml.renderViewerHtml(makeSampleState())
        for (const style of ['ball-stick', 'polyhedral', 'space-filling', 'wireframe']) {
            assert.ok(html.includes(`data-style="${style}"`), `missing style ${style}`)
        }
        for (const axis of ['a', 'b', 'c', 'a*', 'b*', 'c*']) {
            assert.ok(html.includes(`data-axis="${axis}"`), `missing axis button ${axis}`)
        }
        for (const tab of ['style', 'geometry', 'planes', 'edit']) {
            assert.ok(html.includes(`data-tab="${tab}"`), `missing tab ${tab}`)
        }
        assert.ok(html.includes('id="xrd-svg"'), 'missing XRD SVG chart')
        assert.ok(html.includes('id="rdf-svg"'), 'missing RDF SVG chart')
        assert.ok(html.includes('id="btn-supercell"'), 'missing supercell button')
    })

    it('renders occlusion-safe candidate section, fallback atom list, and degenerate geometry handler', () => {
        const html = viewerHtml.renderViewerHtml(makeSampleState({ viewType: 'unichem.structureEditor' }))
        assert.ok(html.includes('content="unichem.structureEditor"'), 'missing unichem-view-type meta')
        assert.ok(html.includes('id="geom-occluded-section"'), 'missing occluded candidates section')
        assert.ok(html.includes('id="fallback-atom-list"'), 'missing fallback atom list')
        assert.ok(html.includes('id="inp-atom-filter"'), 'missing fallback atom filter input')
        assert.ok(html.includes('退化几何提示'), 'missing degenerate geometry prompt logic')
        assert.ok(html.includes('collinear-atoms'), 'missing collinear degeneracy handling')
    })
})

describe('package.json manifest & icon', () => {
    const pkg = JSON.parse(fs.readFileSync(path.join(projectRoot, 'package.json'), 'utf8'))

    it('declares union.unichem@2.0.0 identity and entrypoint', () => {
        assert.equal(pkg.publisher, 'union')
        assert.equal(pkg.name, 'unichem')
        assert.equal(pkg.version, '2.0.0')
        assert.equal(pkg.main, './dist/extension.js')
    })

    it('declares unichem.structureEditor customEditor for cif, vasp, xyz, POSCAR, CONTCAR', () => {
        const editors = pkg.contributes?.customEditors ?? []
        const editor = editors.find((e) => e.viewType === 'unichem.structureEditor')
        assert.ok(editor, 'missing unichem.structureEditor')
        assert.equal(editor.priority, 'default')
        const patterns = (editor.selector ?? []).map((s) => s.filenamePattern)
        for (const pat of ['*.cif', '*.vasp', '*.xyz', 'POSCAR', 'CONTCAR']) {
            assert.ok(patterns.includes(pat), `missing filenamePattern ${pat}`)
        }
    })

    it('declares sidebar view, 5 commands, serverUrl setting, and monochrome SVG icon', () => {
        const containers = pkg.contributes?.viewsContainers?.activitybar ?? []
        assert.ok(containers.some((c) => c.id === 'unichem-sidebar' && c.icon === 'media/unichem.svg'))
        const views = pkg.contributes?.views?.['unichem-sidebar'] ?? []
        assert.ok(views.some((v) => v.id === 'unichem.explorer'))

        const cmdIds = (pkg.contributes?.commands ?? []).map((c) => c.command)
        for (const id of [
            'unichem.openWorkbench',
            'unichem.openSample',
            'unichem.openFile',
            'unichem.exportStructure',
            'unichem.refresh',
        ]) {
            assert.ok(cmdIds.includes(id), `missing command ${id}`)
        }

        assert.equal(pkg.contributes?.configuration?.properties?.['unichem.serverUrl']?.default, '')

        const svg = fs.readFileSync(path.join(projectRoot, 'media', 'unichem.svg'), 'utf8')
        assert.ok(svg.includes('stroke="currentColor"'), 'icon must be monochrome stroke="currentColor"')
        assert.ok(svg.includes('viewBox="0 0 24 24"'), 'icon must be 24x24')
    })
})
