import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

import {
  ManifestSynthesisError,
  composeWhenClause,
  normalizeKeyChord,
  synthesizeManifest,
  validateAndSynthesizeManifest,
} from './synthesize-manifest.mjs';
import { buildUnionManifest } from '../../../vscode-union/scripts/build-manifest.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(HERE, '../../..');
const SYNTH_CLI = path.join(HERE, 'synthesize-manifest.mjs');
const BUILD_CLI = path.join(REPO_ROOT, 'vscode-union', 'scripts', 'build-manifest.mjs');

function makeTempDir(prefix = 'union-synth-test-') {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}

function writeJson(filePath, value) {
  fs.mkdirSync(path.dirname(filePath), { recursive: true });
  fs.writeFileSync(filePath, `${JSON.stringify(value, null, 2)}\n`, 'utf8');
}

function writeText(filePath, content) {
  fs.mkdirSync(path.dirname(filePath), { recursive: true });
  fs.writeFileSync(filePath, content, 'utf8');
}

/**
 * Create a minimal valid two-module synthetic repository for isolated positive & negative tests.
 */
function createSyntheticRepo(rootDir, { mutate } = {}) {
  writeJson(path.join(rootDir, 'vscode-union', 'package.json'), {
    name: 'union',
    displayName: 'Union',
    version: '2.0.0',
    publisher: 'union',
    icon: 'media/union.png',
    engines: { vscode: '^1.85.0' },
    extensionPack: ['union.unialpha'],
    license: 'MIT',
  });
  writeText(path.join(rootDir, 'vscode-union', 'media', 'union.png'), 'png-union');

  const alphaDir = path.join(rootDir, 'vscode-unialpha');
  writeJson(path.join(alphaDir, 'package.json'), {
    name: 'unialpha',
    displayName: '%alpha.title%',
    version: '2.0.0',
    publisher: 'union',
    icon: 'media/icon.svg',
    main: './dist/extension.js',
    engines: { vscode: '^1.85.0' },
    contributes: {
      commands: [{ command: 'alpha.open', title: '%alpha.cmd.open%', icon: '$(play)' }],
      submenus: [{ id: 'alpha.submenu', label: 'Alpha Menu', icon: '$(export)' }],
      viewsContainers: {
        activitybar: [{ id: 'alpha-bar', title: '%alpha.view.title%', icon: 'media/icon.svg' }],
      },
      views: {
        'alpha-bar': [{ id: 'alpha.tree', name: '%alpha.tree.name%' }],
      },
      menus: {
        'view/title': [{ command: 'alpha.open', when: 'view == alpha.tree', group: 'navigation@1' }],
      },
      keybindings: [
        { command: 'alpha.open', key: 'ctrl+alt+a', mac: 'cmd+alt+a', when: 'editorTextFocus && !terminalFocus' },
      ],
      customEditors: [
        { viewType: 'alpha.editor', displayName: '%alpha.editor%', selector: [{ filenamePattern: '*.alp' }], priority: 'default' },
      ],
      configuration: {
        title: '%alpha.cfg.title%',
        properties: {
          'alpha.mode': { type: 'string', default: 'auto', description: '%alpha.cfg.mode%' },
        },
      },
      languages: [
        { id: 'alpha-lang', aliases: ['Alpha'], extensions: ['.alp'], configuration: './language-configuration.json' },
      ],
      grammars: [
        { language: 'alpha-lang', scopeName: 'source.alpha', path: './syntaxes/alpha.tmLanguage.json' },
      ],
    },
  });
  writeJson(path.join(alphaDir, 'package.nls.json'), {
    'alpha.title': 'Alpha Module',
    'alpha.cmd.open': 'Alpha: Open',
    'alpha.view.title': 'Alpha',
    'alpha.tree.name': 'Alpha Tree',
    'alpha.editor': 'Alpha Editor',
    'alpha.cfg.title': 'Alpha Settings',
    'alpha.cfg.mode': 'Operating mode',
  });
  writeJson(path.join(alphaDir, 'package.nls.zh-cn.json'), {
    'alpha.title': 'Alpha 模块',
    'alpha.cmd.open': 'Alpha: 打开',
    'alpha.view.title': 'Alpha',
    'alpha.tree.name': 'Alpha 树',
    'alpha.editor': 'Alpha 编辑器',
    'alpha.cfg.title': 'Alpha 设置',
    'alpha.cfg.mode': '运行模式',
  });
  writeText(path.join(alphaDir, 'media', 'icon.svg'), '<svg id="alpha"/>');
  writeText(path.join(alphaDir, 'dist', 'extension.js'), 'module.exports = {};');
  writeText(path.join(alphaDir, 'language-configuration.json'), '{"comments":{"lineComment":"//"}}');
  writeText(path.join(alphaDir, 'syntaxes', 'alpha.tmLanguage.json'), '{"scopeName":"source.alpha"}');

  const betaDir = path.join(rootDir, 'vscode-unibeta');
  writeJson(path.join(betaDir, 'package.json'), {
    name: 'unibeta',
    displayName: 'Beta Module',
    version: '2.0.0',
    publisher: 'union',
    icon: 'media/icon.svg',
    main: './dist/extension.js',
    engines: { vscode: '^1.85.0' },
    contributes: {
      commands: [{ command: 'beta.run', title: '%beta.cmd.run%' }],
      viewsContainers: {
        activitybar: [{ id: 'beta-bar', title: 'Beta', icon: 'media/icon.svg' }],
      },
      views: {
        'beta-bar': [{ id: 'beta.tree', name: 'Beta Tree', when: 'a || b' }],
      },
      menus: {
        'view/title': [{ command: 'beta.run', group: 'navigation@1' }],
      },
      keybindings: [
        { command: 'beta.run', key: 'ctrl+alt+b', mac: 'cmd+alt+b' },
      ],
      customEditors: [
        { viewType: 'beta.editor', displayName: 'Beta Editor', selector: [{ filenamePattern: '*.bet' }], priority: 'default' },
      ],
      configuration: {
        title: 'Beta',
        properties: {
          'beta.enabled': { type: 'boolean', default: true },
        },
      },
      languages: [
        { id: 'beta-lang', aliases: ['Beta'], extensions: ['.bet'], configuration: './language-configuration.json' },
      ],
      grammars: [
        { language: 'beta-lang', scopeName: 'source.beta', path: './syntaxes/beta.tmLanguage.json' },
      ],
    },
  });
  writeJson(path.join(betaDir, 'package.nls.json'), {
    'beta.cmd.run': 'Beta: Run',
  });
  writeJson(path.join(betaDir, 'package.nls.zh-cn.json'), {
    'beta.cmd.run': 'Beta: 运行',
  });
  writeText(path.join(betaDir, 'media', 'icon.svg'), '<svg id="beta"/>');
  writeText(path.join(betaDir, 'dist', 'extension.js'), 'module.exports = {};');
  writeText(path.join(betaDir, 'language-configuration.json'), '{"comments":{"lineComment":"#"}}');
  writeText(path.join(betaDir, 'syntaxes', 'beta.tmLanguage.json'), '{"scopeName":"source.beta"}');

  if (mutate) mutate(rootDir);
  return rootDir;
}

test('positive: synthesizes all 18 modules and accounts for the retired Vault index command', () => {
  const first = synthesizeManifest({ repoRoot: REPO_ROOT });
  const second = synthesizeManifest({ repoRoot: REPO_ROOT });

  assert.equal(first.ok, true);
  assert.deepEqual(first.errors, []);
  assert.equal(first.manifestSha256, second.manifestSha256, 'Synthesis must be deterministic');
  assert.equal(first.moduleRegistry.length, 18);

  // The baseline remains an exact historical record. No current menu or lazy activation may revive the old index.
  const retired = 'unidataset.rebuildVaultIndex';
  assert.ok(!first.manifest.contributes.commands.some(c => c.command === retired));
  assert.equal(first.commandOwnership[retired], undefined);
  assert.ok(!first.manifest.activationEvents.includes('onCommand:' + retired));
  assert.ok(!Object.values(first.manifest.contributes.menus).flat().some(m =>
    m.command === retired || m.when?.includes('unidataset.sortFolder')));
  assert.deepEqual(first.reconciliation.retiredCounts, { commands: 1, menuItems: 2 });
  assert.deepEqual(first.reconciliation.actualCounts, {
    commands: 363,
    configurationProperties: 61,
    customEditors: 8,
    grammars: 11,
    keybindings: 89,
    languages: 14,
    menuItems: 353,
    submenus: 1,
    uniqueGrammarScopeNames: 10,
    viewContainers: 23,
    views: 33,
  });
  for (const [k, delta] of Object.entries(first.reconciliation.deltas)) {
    assert.equal(delta, 0, `Expected zero inventory delta for ${k}`);
  }
  assert.equal(first.reconciliation.synthesizedCommandPaletteGates, 338);
  assert.equal(first.reconciliation.totalMenuItemsWithPaletteGates, 691);

  // No eager wildcard activation
  assert.equal(first.manifest.activationEvents.includes('*'), false);
  assert.ok(first.manifest.activationEvents.includes('onStartupFinished'));
  assert.ok(first.manifest.activationEvents.includes('onCommand:unidataset.openDataset'));
  assert.ok(first.manifest.activationEvents.includes('onCommand:unikeys._key'));
  assert.ok(first.manifest.activationEvents.includes('onCustomEditor:unichem.structureEditor'));
  assert.ok(first.manifest.activationEvents.includes('onLanguage:unitime-issue'));
  assert.ok(first.manifest.activationEvents.includes('onView:unimap.maps'));
  assert.ok(first.manifest.activationEvents.includes('onFileSystem:unimap-vault'));

  // Provenance covers every single contribution 1:1
  assert.equal(first.provenance.commands.length, 363);
  assert.equal(first.provenance.menus.length, 353);
  assert.equal(first.provenance.keybindings.length, 89);
  assert.equal(first.provenance.views.length, 33);
  assert.equal(first.provenance.viewContainers.length, 23);
  assert.equal(first.provenance.customEditors.length, 8);
  assert.equal(first.provenance.configuration.length, 61);
  assert.equal(first.provenance.languages.length, 14);
  assert.equal(first.provenance.grammars.length, 11);
  assert.equal(first.provenance.submenus.length, 1);

  // Runtime aliases & undeclared commands are mapped for host command interception
  assert.equal(first.commandOwnership['unidataset.newDataset'].moduleId, 'unistorage');
  assert.equal(first.commandOwnership['unidataset.newDataset'].kind, 'runtime-alias');
  assert.equal(first.commandOwnership['unikeys._key'].moduleId, 'unikeys');
  assert.equal(first.commandOwnership['unikeys._key'].kind, 'runtime-undeclared');

  // Legacy vscode-union/package.json stays intact as extensionPack until #80
  const legacyUnionPkg = JSON.parse(fs.readFileSync(path.join(REPO_ROOT, 'vscode-union', 'package.json'), 'utf8'));
  assert.equal(Array.isArray(legacyUnionPkg.extensionPack), true);
  assert.equal(legacyUnionPkg.extensionPack.length, 13);
  assert.equal(legacyUnionPkg.main, undefined);
});

test('single-host UniMap can choose a UniStorage view and only edits references in logical mode', () => {
  const result = synthesizeManifest({ repoRoot: REPO_ROOT });
  const { commands, menus, keybindings } = result.manifest.contributes;
  const byId = new Map(commands.map(cmd => [cmd.command, cmd]));
  const unimap = result.moduleRegistry.find(m => m.moduleId === 'unimap');
  const select = 'unimap.selectStorageView';
  const restore = 'unimap.restoreStorageRef';
  for (const id of [select, restore]) {
    assert.equal(result.commandOwnership[id]?.moduleId, 'unimap');
    assert.ok(unimap.commands.includes(id));
    assert.ok(unimap.activationTriggers.includes('command:' + id));
    assert.ok(result.manifest.activationEvents.includes('onCommand:' + id));
  }
  assert.deepEqual(byId.get(select), { command: select, title: 'UniMap: 选择 UniStorage 逻辑视图', icon: '$(list-tree)' });
  assert.equal(byId.get(restore).title, 'UniMap: 恢复已移出的引用');
  const title = menus['view/title'].find(m => m.command === select);
  assert.equal(title.group, 'navigation@0');
  assert.equal(title.when, '!union.module.unimap.disabled && view == unimap.maps');
  const items = menus['view/item/context'];
  const inline = items.find(m => m.command === select);
  assert.equal(inline.group, 'inline');
  assert.ok(inline.when.includes('!union.module.unimap.disabled'));
  assert.ok(inline.when.includes('!union.module.unistorage.disabled'));
  assert.ok(inline.when.includes('view == unistorage.nav'));
  assert.ok(inline.when.includes('(viewItem == unistorage.baseView.custom || viewItem == unistorage.baseView.builtin)'));

  const palette = new Map(menus.commandPalette.map(m => [m.command, m.when]));
  assert.equal(palette.get(restore), '!union.module.unimap.disabled && unimap.storageViewActive');
  for (const id of ['deleteMap', 'deleteFolder', 'renameMap', 'renameFolder', 'selectForMove', 'moveToTargetFolder']) {
    const command = 'unimap.' + id;
    const actions = items.filter(m => m.command === command);
    assert.ok(actions.length);
    for (const action of [...actions, ...keybindings.filter(k => k.command === command)]) {
      assert.match(action.when, /&& unimap\.storageViewActive\b/);
      if (id === 'moveToTargetFolder') assert.match(action.when, /unimap\.hasMoveSource/);
    }
    assert.match(palette.get(command), /&& unimap\.storageViewActive\b/);
    if (id.startsWith('delete')) {
      assert.match(byId.get(command).title, /移出|移除/);
      assert.notEqual(byId.get(command).icon, '$(trash)');
    }
    if (id.startsWith('rename')) assert.match(byId.get(command).title, /显示名称/);
  }
  for (const action of [...items, ...menus['view/title']]) {
    if (['unimap.newMap', 'unimap.newMapInFolder', 'unimap.newDiagram'].includes(action.command)) {
      assert.doesNotMatch(action.when, /!unimap\.storageViewActive/);
    }
    if (action.command === 'unimap.newFolder') assert.doesNotMatch(action.when, /storageViewActive/);
  }
});

test('UniStorage selects a dataset view and confines logical actions to that tree', () => {
  const result = synthesizeManifest({ repoRoot: REPO_ROOT });
  const { commands, menus, keybindings } = result.manifest.contributes;
  const storage = result.moduleRegistry.find(m => m.moduleId === 'unistorage');
  const title = menus['view/title'];
  const context = menus['view/item/context'];
  const palette = new Map(menus.commandPalette.map(m => [m.command, m.when]));
  const actions = ['newLogicalFolder', 'renameLogicalEntry', 'selectLogicalMove', 'moveLogicalHere',
    'cancelLogicalMove', 'removeLogicalEntry', 'restoreLogicalEntry'].map(k => 'unistorage.' + k);
  const select = 'unistorage.selectDatasetView';
  const open = 'unistorage.openLogicalDataset';
  for (const id of [select, open, ...actions]) {
    assert.equal(result.commandOwnership[id]?.moduleId, 'unistorage', id);
    assert.ok(storage.commands.includes(id));
    assert.ok(storage.activationTriggers.includes('command:' + id));
    assert.ok(result.manifest.activationEvents.includes('onCommand:' + id));
  }
  assert.equal(palette.get(open), 'false');
  const dynamics = context.filter(m => m.command === 'unistorage.openDynamics');
  assert.equal(dynamics.length, 2);
  assert.ok(dynamics.some(m => m.when.includes('viewItem == unidataset.graphItem')));
  assert.ok(dynamics.some(m => m.when === '!union.module.unistorage.disabled && view == unistorage.datasets && viewItem == unistorage.logicalGraph && unistorage.datasetViewActive'));
  assert.ok(dynamics.every(m => m.group === 'inline@1'));
  assert.equal(palette.get(select), '!union.module.unistorage.disabled');
  assert.equal(title.find(m => m.command === select).when, '!union.module.unistorage.disabled && view == unistorage.datasets');
  for (const id of ['unistorage.newDataset', 'unistorage.syncDbFiles']) {
    assert.match(title.find(m => m.command === id).when, /!unistorage\.datasetViewActive/);
  }
  const fromView = context.find(m => m.command === select);
  assert.match(fromView.when, /view == unistorage\.nav/);
  assert.match(fromView.when, /viewItem == unistorage\.baseView\.custom \|\| viewItem == unistorage\.baseView\.builtin/);
  for (const id of actions) {
    const items = [...title, ...context].filter(m => m.command === id);
    assert.ok(items.length, id);
    assert.ok(items.every(m => m.when.includes('view == unistorage.datasets')));
    for (const when of [...items.map(m => m.when), palette.get(id)]) {
      assert.match(when, /!union\.module\.unistorage\.disabled/);
      assert.match(when, /&& unistorage\.datasetViewActive\b/);
      if (id.endsWith('moveLogicalHere') || id.endsWith('cancelLogicalMove')) {
        assert.match(when, /&& unistorage\.hasLogicalMoveSource\b/);
      }
    }
  }
  for (const name of ['renameLogicalEntry', 'removeLogicalEntry', 'selectLogicalMove']) {
    const { when } = context.find(m => m.command === 'unistorage.' + name);
    for (const kind of ['logicalFolder', 'logicalGraph', 'logicalTable']) {
      assert.ok(when.includes('viewItem == unistorage.' + kind));
    }
    assert.doesNotMatch(when, /unidataset\.item/);
  }
  for (const name of ['renameDatasetItem', 'deleteDatasetItem']) {
    const { when } = context.find(m => m.command === 'unistorage.' + name);
    assert.match(when, /unidataset\.item/);
    assert.doesNotMatch(when, /unistorage\.logical/);
  }
  assert.match(commands.find(c => c.command === 'unistorage.renameLogicalEntry').title, /显示名称/);
  assert.match(commands.find(c => c.command === 'unistorage.removeLogicalEntry').title, /移出|移除/);
  for (const [action, key, mac] of [
    ['selectLogicalMove', 'ctrl+x', 'cmd+x'], ['moveLogicalHere', 'ctrl+v', 'cmd+v'], ['cancelLogicalMove', 'escape'],
  ]) {
    const kb = keybindings.find(k => k.command === 'unistorage.' + action);
    assert.equal(kb.key, key);
    assert.equal(kb.mac, mac);
    assert.match(kb.when, /focusedView == unistorage\.datasets/);
    assert.match(kb.when, /!inputFocus/);
    assert.match(kb.when, /&& unistorage\.datasetViewActive\b/);
    if (action !== 'selectLogicalMove') assert.match(kb.when, /&& unistorage\.hasLogicalMoveSource\b/);
  }
});

test('positive: rewrites colliding relative asset paths per-module and records legal sharing', () => {
  const res = synthesizeManifest({ repoRoot: REPO_ROOT });

  // language-configuration.json exists in unidit, unimap, unitime — must map to disjoint module paths
  const langMap = new Map(res.manifest.contributes.languages.map((l) => [l.id, l]));
  assert.equal(langMap.get('unimap').configuration, './modules/unimap/language-configuration.json');
  assert.equal(langMap.get('unidit-type').configuration, './modules/unidit/language-configuration.json');
  assert.equal(langMap.get('unitime-issue').configuration, './modules/unitime/language-configuration.json');
  assert.equal(langMap.get('unitime-plan').configuration, './modules/unitime/language-configuration.json');

  // media/icon.svg in unimap panel vs media/unimap.svg in activitybar
  const panelVc = res.manifest.contributes.viewsContainers.panel.find((v) => v.id === 'unimap-panel');
  assert.equal(panelVc.icon, 'modules/unimap/media/icon.svg');
  const unistorageVc = res.manifest.contributes.viewsContainers.activitybar.find((v) => v.id === 'unistorage');
  assert.equal(unistorageVc.icon, 'modules/unistorage/media/unimaterials.svg');

  // Legal grammar scopeName share in vscode-unitime
  assert.equal(res.legalShares.grammars.length, 1);
  assert.deepEqual(res.legalShares.grammars[0], {
    languages: ['unitime-issue', 'unitime-plan'],
    moduleId: 'unitime',
    reason: 'Multiple languages within the same module share an identical TextMate grammar file and scopeName',
    scopeName: 'source.json.unitime',
    targetPath: './modules/unitime/syntaxes/unitime-json.tmLanguage.json',
  });

  // Legal intra-module shared assets (language configs & activitybar/panel SVGs)
  assert.ok(
    res.legalShares.assetsWithinModule.some(
      (a) => a.canonicalTargetRelPath === 'modules/unitime/syntaxes/unitime-json.tmLanguage.json'
    )
  );
});

test('positive: preserves when clauses, parenthesizes OR expressions, gates palette, and documents fallback openers', () => {
  assert.equal(composeWhenClause(undefined, 'unimap'), '!union.module.unimap.disabled');
  assert.equal(composeWhenClause('false', 'unianki'), 'false');
  assert.equal(
    composeWhenClause('editorTextFocus && !terminalFocus', 'unikeys'),
    '!union.module.unikeys.disabled && editorTextFocus && !terminalFocus'
  );
  assert.equal(
    composeWhenClause("activeCustomEditorId != 'unidataset.dataset-editor' || unidataset.activeKind == 'graph'", 'unidata'),
    "!union.module.unidata.disabled && (activeCustomEditorId != 'unidataset.dataset-editor' || unidataset.activeKind == 'graph')"
  );

  const res = synthesizeManifest({ repoRoot: REPO_ROOT });
  const paletteMap = new Map(res.manifest.contributes.menus.commandPalette.map((x) => [x.command, x.when]));
  assert.equal(paletteMap.get('unianki.deleteDeck'), 'false');
  assert.equal(
    paletteMap.get('unidata.openDynamics') ?? paletteMap.get('unidataset.openDynamics'),
    "!union.module.unidata.disabled && (activeCustomEditorId != 'unidataset.dataset-editor' || unidataset.activeKind == 'graph')"
  );
  assert.equal(paletteMap.get('unichem.openWorkbench'), '!union.module.unichem.disabled');
  assert.equal(paletteMap.get('uniconsole.open'), '!union.module.unimcp.disabled');

  // Unconditional keybindings in unimap get module disable gate
  const quickOpenKb = res.manifest.contributes.keybindings.find((k) => k.command === 'unimap.quickOpenMap');
  assert.equal(quickOpenKb.when, '!union.module.unimap.disabled');

  // Static limitations & fallback openers documented in output
  assert.ok(res.staticLimitations.disablementBehavior.staticEntriesRemainingRegistered.length >= 4);
  assert.ok(res.staticLimitations.fallbackOpeners.length >= 2);
});

test('positive: rewrites NLS localization tokens per module and stages assets via build-manifest.mjs', () => {
  const tmpDir = makeTempDir('union-synth-pos-');
  try {
    const repo = createSyntheticRepo(path.join(tmpDir, 'repo'));
    const outDir = path.join(tmpDir, 'out');
    const built = buildUnionManifest({
      inventory: null,
      outDir,
      repoRoot: repo,
      stageAssets: true,
      write: true,
    });

    assert.equal(built.ok, true, `Expected build pass, got ${JSON.stringify(built.errors)}`);
    assert.equal(fs.existsSync(path.join(outDir, 'package.single-host.json')), true);
    assert.equal(fs.existsSync(path.join(outDir, 'manifest-report.json')), true);
    assert.equal(fs.existsSync(path.join(outDir, 'package.nls.json')), true);
    assert.equal(fs.existsSync(path.join(outDir, 'package.nls.zh-cn.json')), true);

    const pkg = JSON.parse(fs.readFileSync(path.join(outDir, 'package.single-host.json'), 'utf8'));
    const alphaCmd = pkg.contributes.commands.find((c) => c.command === 'alpha.open');
    const betaCmd = pkg.contributes.commands.find((c) => c.command === 'beta.run');
    assert.equal(alphaCmd.title, '%unialpha.alpha.cmd.open%');
    assert.equal(betaCmd.title, '%unibeta.beta.cmd.run%');

    const nlsZh = JSON.parse(fs.readFileSync(path.join(outDir, 'package.nls.zh-cn.json'), 'utf8'));
    assert.equal(nlsZh['unialpha.alpha.cmd.open'], 'Alpha: 打开');
    assert.equal(nlsZh['unibeta.beta.cmd.run'], 'Beta: 运行');

    // Disjoint staged assets for colliding relative paths
    assert.equal(fs.readFileSync(path.join(outDir, 'modules/unialpha/media/icon.svg'), 'utf8'), '<svg id="alpha"/>');
    assert.equal(fs.readFileSync(path.join(outDir, 'modules/unibeta/media/icon.svg'), 'utf8'), '<svg id="beta"/>');
    assert.equal(
      fs.readFileSync(path.join(outDir, 'modules/unialpha/language-configuration.json'), 'utf8'),
      '{"comments":{"lineComment":"//"}}'
    );
    assert.equal(
      fs.readFileSync(path.join(outDir, 'modules/unibeta/language-configuration.json'), 'utf8'),
      '{"comments":{"lineComment":"#"}}'
    );

    // Check mode succeeds when up-to-date, and fails when stale
    const checkFresh = buildUnionManifest({ inventory: null, outDir, repoRoot: repo, write: false });
    assert.equal(checkFresh.ok, true);

    fs.writeFileSync(path.join(outDir, 'package.single-host.json'), '{"stale":true}\n', 'utf8');
    const checkStale = buildUnionManifest({ inventory: null, outDir, repoRoot: repo, write: false });
    assert.equal(checkStale.ok, false);
    assert.equal(checkStale.errors[0].code, 'STALE_MANIFEST');
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('positive: CLI check & write --stage-assets succeed on real repo into isolated output dir', () => {
  const tmpDir = makeTempDir('union-synth-cli-');
  try {
    const outDir = path.join(tmpDir, 'dist');
    const writeRes = spawnSync(process.execPath, [BUILD_CLI, '--write', '--stage-assets', '--out', outDir, '--json'], {
      cwd: REPO_ROOT,
      encoding: 'utf8',
    });
    assert.equal(writeRes.status, 0, `CLI write failed: ${writeRes.stderr}\n${writeRes.stdout}`);
    const parsed = JSON.parse(writeRes.stdout);
    assert.equal(parsed.ok, true);
    assert.equal(parsed.moduleCount, 18);
    assert.equal(parsed.reconciliation.actualCounts.commands, 363);

    const checkRes = spawnSync(process.execPath, [BUILD_CLI, '--check', '--out', outDir, '--json'], {
      cwd: REPO_ROOT,
      encoding: 'utf8',
    });
    assert.equal(checkRes.status, 0, `CLI check failed: ${checkRes.stderr}\n${checkRes.stdout}`);

    const synthRes = spawnSync(process.execPath, [SYNTH_CLI, '--check', '--out', path.join(outDir, 'package.single-host.json'), '--json'], {
      cwd: REPO_ROOT,
      encoding: 'utf8',
    });
    assert.equal(synthRes.status, 0, `synthesize-manifest --check failed: ${synthRes.stderr}\n${synthRes.stdout}`);
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('negative: rejects duplicate IDs across commands, views, viewContainers, customEditors, config, languages, submenus, and grammars', () => {
  const cases = [
    {
      name: 'duplicate command ID',
      expectedCode: 'DUPLICATE_COMMAND_ID',
      mutate(root) {
        const p = path.join(root, 'vscode-unibeta', 'package.json');
        const pkg = JSON.parse(fs.readFileSync(p, 'utf8'));
        pkg.contributes.commands.push({ command: 'alpha.open', title: 'Shadow' });
        writeJson(p, pkg);
      },
    },
    {
      name: 'duplicate view ID',
      expectedCode: 'DUPLICATE_VIEW_ID',
      mutate(root) {
        const p = path.join(root, 'vscode-unibeta', 'package.json');
        const pkg = JSON.parse(fs.readFileSync(p, 'utf8'));
        pkg.contributes.views['beta-bar'].push({ id: 'alpha.tree', name: 'Shadow View' });
        writeJson(p, pkg);
      },
    },
    {
      name: 'duplicate viewContainer ID',
      expectedCode: 'DUPLICATE_VIEW_CONTAINER_ID',
      mutate(root) {
        const p = path.join(root, 'vscode-unibeta', 'package.json');
        const pkg = JSON.parse(fs.readFileSync(p, 'utf8'));
        pkg.contributes.viewsContainers.activitybar[0].id = 'alpha-bar';
        pkg.contributes.views['alpha-bar'] = pkg.contributes.views['beta-bar'];
        delete pkg.contributes.views['beta-bar'];
        writeJson(p, pkg);
      },
    },
    {
      name: 'duplicate customEditor viewType',
      expectedCode: 'DUPLICATE_CUSTOM_EDITOR_VIEW_TYPE',
      mutate(root) {
        const p = path.join(root, 'vscode-unibeta', 'package.json');
        const pkg = JSON.parse(fs.readFileSync(p, 'utf8'));
        pkg.contributes.customEditors[0].viewType = 'alpha.editor';
        writeJson(p, pkg);
      },
    },
    {
      name: 'duplicate configuration property',
      expectedCode: 'DUPLICATE_CONFIGURATION_KEY',
      mutate(root) {
        const p = path.join(root, 'vscode-unibeta', 'package.json');
        const pkg = JSON.parse(fs.readFileSync(p, 'utf8'));
        pkg.contributes.configuration.properties['alpha.mode'] = { type: 'string', default: 'x' };
        writeJson(p, pkg);
      },
    },
    {
      name: 'duplicate language ID',
      expectedCode: 'DUPLICATE_LANGUAGE_ID',
      mutate(root) {
        const p = path.join(root, 'vscode-unibeta', 'package.json');
        const pkg = JSON.parse(fs.readFileSync(p, 'utf8'));
        pkg.contributes.languages[0].id = 'alpha-lang';
        pkg.contributes.grammars[0].language = 'alpha-lang';
        writeJson(p, pkg);
      },
    },
    {
      name: 'duplicate submenu ID',
      expectedCode: 'DUPLICATE_SUBMENU_ID',
      mutate(root) {
        const p = path.join(root, 'vscode-unibeta', 'package.json');
        const pkg = JSON.parse(fs.readFileSync(p, 'utf8'));
        pkg.contributes.submenus = [{ id: 'alpha.submenu', label: 'Duplicate Submenu' }];
        writeJson(p, pkg);
      },
    },
    {
      name: 'cross-module duplicate grammar scopeName',
      expectedCode: 'DUPLICATE_GRAMMAR_SCOPE',
      mutate(root) {
        const p = path.join(root, 'vscode-unibeta', 'package.json');
        const pkg = JSON.parse(fs.readFileSync(p, 'utf8'));
        pkg.contributes.grammars[0].scopeName = 'source.alpha';
        writeJson(p, pkg);
      },
    },
    {
      name: 'same-module grammar scopeName with different grammar file paths',
      expectedCode: 'DUPLICATE_GRAMMAR_SCOPE',
      mutate(root) {
        const p = path.join(root, 'vscode-unibeta', 'package.json');
        const pkg = JSON.parse(fs.readFileSync(p, 'utf8'));
        pkg.contributes.languages.push({ id: 'beta-extra', extensions: ['.bet2'] });
        pkg.contributes.grammars.push({
          language: 'beta-extra',
          scopeName: 'source.beta',
          path: './syntaxes/beta-extra.tmLanguage.json',
        });
        writeText(path.join(root, 'vscode-unibeta', 'syntaxes', 'beta-extra.tmLanguage.json'), '{"scopeName":"source.beta"}');
        writeJson(p, pkg);
      },
    },
  ];

  for (const tc of cases) {
    const tmpDir = makeTempDir('union-synth-dup-');
    try {
      const repo = createSyntheticRepo(path.join(tmpDir, 'repo'), { mutate: tc.mutate });
      assert.throws(
        () => synthesizeManifest({ inventory: null, repoRoot: repo }),
        (err) => err instanceof ManifestSynthesisError && err.errors.some((e) => e.code === tc.expectedCode),
        `Expected ${tc.expectedCode} for ${tc.name}`
      );
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  }
});

test('negative: rejects missing assets, empty files, path traversal, symlinks, cross-directory refs, and missing NLS keys', () => {
  const cases = [
    {
      name: 'missing viewContainer icon',
      expectedCode: 'MISSING_ASSET',
      mutate(root) {
        fs.rmSync(path.join(root, 'vscode-unialpha', 'media', 'icon.svg'));
      },
    },
    {
      name: 'empty 0-byte grammar file',
      expectedCode: 'MISSING_ASSET',
      mutate(root) {
        writeText(path.join(root, 'vscode-unibeta', 'syntaxes', 'beta.tmLanguage.json'), '');
      },
    },
    {
      name: 'parent traversal (../) into sibling module',
      expectedCode: 'CROSS_DIRECTORY_REFERENCE',
      mutate(root) {
        const p = path.join(root, 'vscode-unibeta', 'package.json');
        const pkg = JSON.parse(fs.readFileSync(p, 'utf8'));
        pkg.contributes.viewsContainers.activitybar[0].icon = '../vscode-unialpha/media/icon.svg';
        writeJson(p, pkg);
      },
    },
    {
      name: 'absolute path in language configuration',
      expectedCode: 'CROSS_DIRECTORY_REFERENCE',
      mutate(root) {
        const p = path.join(root, 'vscode-unibeta', 'package.json');
        const pkg = JSON.parse(fs.readFileSync(p, 'utf8'));
        pkg.contributes.languages[0].configuration = '/etc/passwd';
        writeJson(p, pkg);
      },
    },
    {
      name: 'backslash path',
      expectedCode: 'INVALID_RESOURCE_PATH',
      mutate(root) {
        const p = path.join(root, 'vscode-unibeta', 'package.json');
        const pkg = JSON.parse(fs.readFileSync(p, 'utf8'));
        pkg.contributes.viewsContainers.activitybar[0].icon = 'media\\icon.svg';
        writeJson(p, pkg);
      },
    },
    {
      name: 'symlink escaping module directory',
      expectedCode: 'CROSS_DIRECTORY_REFERENCE',
      mutate(root) {
        const target = path.join(root, 'vscode-unialpha', 'media', 'icon.svg');
        const linkPath = path.join(root, 'vscode-unibeta', 'media', 'escaped.svg');
        fs.symlinkSync(target, linkPath);
        const p = path.join(root, 'vscode-unibeta', 'package.json');
        const pkg = JSON.parse(fs.readFileSync(p, 'utf8'));
        pkg.contributes.viewsContainers.activitybar[0].icon = 'media/escaped.svg';
        writeJson(p, pkg);
      },
    },
    {
      name: 'protocol URL in command icon',
      expectedCode: 'CROSS_DIRECTORY_REFERENCE',
      mutate(root) {
        const p = path.join(root, 'vscode-unibeta', 'package.json');
        const pkg = JSON.parse(fs.readFileSync(p, 'utf8'));
        pkg.contributes.commands[0].icon = 'https://evil.example/icon.svg';
        writeJson(p, pkg);
      },
    },
    {
      name: 'bare sibling module directory reference without ..',
      expectedCode: 'CROSS_DIRECTORY_REFERENCE',
      mutate(root) {
        const p = path.join(root, 'vscode-unibeta', 'package.json');
        const pkg = JSON.parse(fs.readFileSync(p, 'utf8'));
        fs.mkdirSync(path.join(root, 'vscode-unibeta', 'vscode-unialpha', 'media'), { recursive: true });
        writeText(path.join(root, 'vscode-unibeta', 'vscode-unialpha', 'media', 'icon.svg'), '<svg/>');
        pkg.contributes.viewsContainers.activitybar[0].icon = 'vscode-unialpha/media/icon.svg';
        writeJson(p, pkg);
      },
    },
    {
      name: 'missing localization key in package.nls.json',
      expectedCode: 'MISSING_LOCALIZATION_KEY',
      mutate(root) {
        const p = path.join(root, 'vscode-unibeta', 'package.json');
        const pkg = JSON.parse(fs.readFileSync(p, 'utf8'));
        pkg.contributes.commands[0].title = '%beta.nonexistent.key%';
        writeJson(p, pkg);
      },
    },
  ];

  for (const tc of cases) {
    const tmpDir = makeTempDir('union-synth-asset-');
    try {
      const repo = createSyntheticRepo(path.join(tmpDir, 'repo'), { mutate: tc.mutate });
      const res = validateAndSynthesizeManifest({ inventory: null, repoRoot: repo });
      assert.equal(res.ok, false, `Expected failure for ${tc.name}`);
      assert.ok(
        res.errors.some((e) => e.code === tc.expectedCode),
        `Expected ${tc.expectedCode} for ${tc.name}, got ${JSON.stringify(res.errors)}`
      );
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  }
});

test('negative: rejects overlapping keybindings, customEditor selectors, language extensions, dangling refs, malformed when, and prototype keys', () => {
  assert.equal(normalizeKeyChord('Alt+Ctrl+A'), normalizeKeyChord('ctrl+alt+a'));

  const cases = [
    {
      name: 'conflicting keybinding with reordered modifiers and commutative when',
      expectedCode: 'CONFLICTING_KEYBINDING',
      mutate(root) {
        const p = path.join(root, 'vscode-unibeta', 'package.json');
        const pkg = JSON.parse(fs.readFileSync(p, 'utf8'));
        pkg.contributes.keybindings.push({
          command: 'beta.run',
          key: 'Alt+Ctrl+A',
          when: '!terminalFocus && editorTextFocus',
        });
        writeJson(p, pkg);
      },
    },
    {
      name: 'duplicate keybinding (same command, key, and when)',
      expectedCode: 'DUPLICATE_KEYBINDING',
      mutate(root) {
        const p = path.join(root, 'vscode-unibeta', 'package.json');
        const pkg = JSON.parse(fs.readFileSync(p, 'utf8'));
        pkg.contributes.keybindings.push({ command: 'beta.run', key: 'ctrl+alt+b' });
        writeJson(p, pkg);
      },
    },
    {
      name: 'duplicate menu entry across modules',
      expectedCode: 'DUPLICATE_MENU_ENTRY',
      mutate(root) {
        const p = path.join(root, 'vscode-unibeta', 'package.json');
        const pkg = JSON.parse(fs.readFileSync(p, 'utf8'));
        pkg.contributes.menus['view/title'].push({
          command: 'alpha.open',
          when: 'view == alpha.tree',
          group: 'navigation@1',
        });
        writeJson(p, pkg);
      },
    },
    {
      name: 'unknown language reference in grammar',
      expectedCode: 'UNKNOWN_LANGUAGE_REF',
      mutate(root) {
        const p = path.join(root, 'vscode-unibeta', 'package.json');
        const pkg = JSON.parse(fs.readFileSync(p, 'utf8'));
        pkg.contributes.grammars[0].language = 'missing-lang';
        writeJson(p, pkg);
      },
    },
    {
      name: 'conflicting customEditor filenamePattern with default priority',
      expectedCode: 'CONFLICTING_CUSTOM_EDITOR_SELECTOR',
      mutate(root) {
        const p = path.join(root, 'vscode-unibeta', 'package.json');
        const pkg = JSON.parse(fs.readFileSync(p, 'utf8'));
        pkg.contributes.customEditors[0].selector.push({ filenamePattern: '*.ALP' });
        writeJson(p, pkg);
      },
    },
    {
      name: 'conflicting language extension',
      expectedCode: 'CONFLICTING_LANGUAGE_ASSOCIATION',
      mutate(root) {
        const p = path.join(root, 'vscode-unibeta', 'package.json');
        const pkg = JSON.parse(fs.readFileSync(p, 'utf8'));
        pkg.contributes.languages[0].extensions.push('.alp');
        writeJson(p, pkg);
      },
    },
    {
      name: 'undeclared menu command',
      expectedCode: 'UNDECLARED_MENU_COMMAND',
      mutate(root) {
        const p = path.join(root, 'vscode-unibeta', 'package.json');
        const pkg = JSON.parse(fs.readFileSync(p, 'utf8'));
        pkg.contributes.menus['view/title'].push({ command: 'beta.missingCmd' });
        writeJson(p, pkg);
      },
    },
    {
      name: 'unknown submenu reference',
      expectedCode: 'UNKNOWN_SUBMENU_REF',
      mutate(root) {
        const p = path.join(root, 'vscode-unibeta', 'package.json');
        const pkg = JSON.parse(fs.readFileSync(p, 'utf8'));
        pkg.contributes.menus['view/title'].push({ submenu: 'beta.missingSubmenu' });
        writeJson(p, pkg);
      },
    },
    {
      name: 'unknown viewContainer reference',
      expectedCode: 'UNKNOWN_VIEW_CONTAINER',
      mutate(root) {
        const p = path.join(root, 'vscode-unibeta', 'package.json');
        const pkg = JSON.parse(fs.readFileSync(p, 'utf8'));
        pkg.contributes.views['nonexistent-container'] = [{ id: 'beta.orphan', name: 'Orphan' }];
        writeJson(p, pkg);
      },
    },
    {
      name: 'unknown keybinding command',
      expectedCode: 'UNDECLARED_KEYBINDING_COMMAND',
      mutate(root) {
        const p = path.join(root, 'vscode-unibeta', 'package.json');
        const pkg = JSON.parse(fs.readFileSync(p, 'utf8'));
        pkg.contributes.keybindings.push({ command: 'beta.ghostCmd', key: 'ctrl+alt+z' });
        writeJson(p, pkg);
      },
    },
    {
      name: 'malformed when clause',
      expectedCode: 'INVALID_WHEN_CLAUSE',
      mutate(root) {
        const p = path.join(root, 'vscode-unibeta', 'package.json');
        const pkg = JSON.parse(fs.readFileSync(p, 'utf8'));
        pkg.contributes.views['beta-bar'][0].when = '(a || b';
        writeJson(p, pkg);
      },
    },
    {
      name: 'prototype pollution key (__proto__) in manifest',
      expectedCode: 'FORBIDDEN_KEY',
      mutate(root) {
        const p = path.join(root, 'vscode-unibeta', 'package.json');
        const raw = fs.readFileSync(p, 'utf8');
        fs.writeFileSync(p, raw.replace('"name": "unibeta",', '"name": "unibeta",\n  "__proto__": { "polluted": true },'), 'utf8');
      },
    },
  ];

  for (const tc of cases) {
    const tmpDir = makeTempDir('union-synth-neg-');
    try {
      const repo = createSyntheticRepo(path.join(tmpDir, 'repo'), { mutate: tc.mutate });
      const res = validateAndSynthesizeManifest({ inventory: null, repoRoot: repo });
      assert.equal(res.ok, false, `Expected failure for ${tc.name}`);
      assert.ok(
        res.errors.some((e) => e.code === tc.expectedCode),
        `Expected ${tc.expectedCode} for ${tc.name}, got ${JSON.stringify(res.errors)}`
      );

      // Also verify CLI exits non-zero (blocking the build)
      const cli = spawnSync(process.execPath, [BUILD_CLI, '--check', '--repo', repo, '--json'], {
        cwd: REPO_ROOT,
        encoding: 'utf8',
      });
      assert.notEqual(cli.status, 0, `CLI must fail non-zero for ${tc.name}`);
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  }
});

test('negative: rejects empty repo with zero modules', () => {
  const tmpDir = makeTempDir('union-synth-empty-');
  try {
    writeJson(path.join(tmpDir, 'vscode-union', 'package.json'), {
      name: 'union',
      version: '2.0.0',
      publisher: 'union',
    });
    const res = validateAndSynthesizeManifest({ inventory: null, repoRoot: tmpDir });
    assert.equal(res.ok, false);
    assert.ok(res.errors.some((e) => e.code === 'NO_MODULES_FOUND'));
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('the MCP configuration is discoverable and the VFS folder has visible inline and context creation entries', () => {
  const result = synthesizeManifest({ repoRoot: REPO_ROOT });
  const menus = result.manifest.contributes.menus;
  const command = 'unimcp.copyStdioConfig';
  assert.equal(result.commandOwnership[command]?.moduleId, 'unimcp');
  assert.ok(menus.commandPalette.some(item => item.command === command && item.when === '!union.module.unimcp.disabled'));
  const items = menus['view/item/context'].filter(item => item.command === 'unimap.newMapInFolder');
  assert.ok(items.some(item => item.group.startsWith('inline')));
  assert.ok(items.some(item => item.group.startsWith('1_creation')));
  for (const item of items) {
    assert.equal(item.when, '!union.module.unimap.disabled && view == unimap.maps && viewItem == unimap.folder');
  }
  assert.ok(menus['view/title'].some(item => item.command === 'unimap.newMap' && item.when === '!union.module.unimap.disabled && view == unimap.maps'));
});
