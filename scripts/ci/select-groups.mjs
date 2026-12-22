#!/usr/bin/env node
import { spawnSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { appendFileSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const ciDir = dirname(fileURLToPath(import.meta.url));
export const DEFAULT_MANIFEST_PATH = join(ciDir, 'groups.json');
const ZERO_SHA_RE = /^0+$/;

export function loadManifest(manifestPath = DEFAULT_MANIFEST_PATH) {
  const raw = readFileSync(manifestPath, 'utf8');
  const manifest = JSON.parse(raw);
  if (manifest.schemaVersion !== 1 || !manifest.groups || !manifest.platforms || !manifest.modes) {
    throw new Error(`Invalid CI groups manifest at ${manifestPath}`);
  }
  return manifest;
}

export function normalizeRepoPath(input) {
  return String(input ?? '')
    .trim()
    .replaceAll('\\', '/')
    .replace(/^\.\//, '')
    .replace(/^\/+/, '');
}

export function matchGlob(filePath, pattern) {
  const normalizedFile = normalizeRepoPath(filePath);
  const normalizedPattern = normalizeRepoPath(pattern);
  if (!normalizedFile || !normalizedPattern) return false;

  let regex = '^';
  for (let i = 0; i < normalizedPattern.length; i++) {
    const ch = normalizedPattern[i];
    if (ch === '*') {
      if (normalizedPattern[i + 1] === '*') {
        if (normalizedPattern[i + 2] === '/') {
          regex += '(?:.+/)?';
          i += 2;
        } else {
          regex += '.*';
          i += 1;
        }
      } else {
        regex += '[^/]*';
      }
    } else if (ch === '?') {
      regex += '[^/]';
    } else if (/[.+^${}()|[\]\\]/.test(ch)) {
      regex += '\\' + ch;
    } else {
      regex += ch;
    }
  }
  regex += '$';
  return new RegExp(regex).test(normalizedFile);
}

function expandGroupKey(manifest, groupKey) {
  if (!Object.hasOwn(manifest.groups, groupKey)) {
    const allowed = Object.keys(manifest.groups).join(', ');
    throw new Error(`Unknown group "${groupKey}". Allowed groups: ${allowed}`);
  }
  const entry = manifest.groups[groupKey];
  if (entry.kind === 'composite') {
    const leafIds = [];
    for (const member of entry.members) {
      leafIds.push(...expandGroupKey(manifest, member));
    }
    return [...new Set(leafIds)];
  }
  return [entry.id];
}

function resolvePlatforms(manifest, mode, requestedPlatform) {
  if (!requestedPlatform) {
    return [...manifest.modes[mode].defaultPlatforms];
  }
  if (requestedPlatform === 'all') {
    return Object.keys(manifest.platforms);
  }
  if (!Object.hasOwn(manifest.platforms, requestedPlatform)) {
    const allowed = ['all', ...Object.keys(manifest.platforms)].join(', ');
    throw new Error(`Unknown platform "${requestedPlatform}". Allowed platforms: ${allowed}`);
  }
  return [requestedPlatform];
}

function inferMode(event, explicitMode) {
  if (explicitMode) return explicitMode;
  if (event === 'schedule') return 'schedule';
  if (event === 'workflow_dispatch') return 'manual';
  return 'diff';
}

function resolveGitSha(cwd) {
  if (process.env.GITHUB_SHA) return process.env.GITHUB_SHA;
  const res = spawnSync('git', ['rev-parse', 'HEAD'], { cwd, encoding: 'utf8' });
  if (res.status === 0 && res.stdout.trim()) {
    return res.stdout.trim();
  }
  return 'unknown';
}

export function getChangedFilesFromGit({ base, head = 'HEAD', cwd = process.cwd() }) {
  if (!base || ZERO_SHA_RE.test(base)) {
    return { files: [], diffUnavailable: true, note: 'missing-or-zero-base-sha' };
  }
  for (const targetHead of head === 'HEAD' ? ['HEAD'] : [head, 'HEAD']) {
    const direct = spawnSync('git', ['diff', '--name-only', base, targetHead], { cwd, encoding: 'utf8' });
    if (direct.status === 0) {
      const files = direct.stdout
        .split(/\r?\n/)
        .map(normalizeRepoPath)
        .filter(Boolean);
      return { files, diffUnavailable: false };
    }
  }
  return { files: [], diffUnavailable: true, note: 'git-diff-unavailable' };
}

function canonicalLeafOrder(manifest, leafSet) {
  const order = Object.values(manifest.groups)
    .filter(g => g.kind === 'leaf')
    .map(g => g.id);
  return order.filter(id => leafSet.has(id));
}

export function selectGroups(options = {}) {
  const manifest = options.manifest ?? loadManifest(options.manifestPath);
  const event = options.event || 'pull_request';
  const mode = inferMode(event, options.mode);

  if (!Object.hasOwn(manifest.modes, mode)) {
    const allowed = Object.keys(manifest.modes).join(', ');
    throw new Error(`Unknown mode "${mode}". Allowed modes: ${allowed}`);
  }

  const sha = options.sha || resolveGitSha(options.cwd || process.cwd());
  const requestedPlatform = mode === 'candidate' ? 'all' : options.platform || null;
  const platforms = resolvePlatforms(manifest, mode, requestedPlatform);

  const selectedLeafSet = new Set();
  const reasonsMap = new Map();
  const addReason = (rule, groups, file = null) => {
    let entry = reasonsMap.get(rule);
    if (!entry) {
      entry = { rule, groups: [...groups], files: [] };
      reasonsMap.set(rule, entry);
    }
    if (file && !entry.files.includes(file)) {
      entry.files.push(file);
    }
  };

  let requestedGroup = mode === 'candidate' ? 'all' : options.group || null;
  let changedFiles = [];

  if (mode === 'diff') {
    const rawFiles = Array.isArray(options.files) ? options.files : [];
    changedFiles = [...new Set(rawFiles.map(normalizeRepoPath).filter(Boolean))].sort();

    if (options.diffUnavailable || changedFiles.length === 0) {
      for (const g of ['basic/core', 'basic/plugins']) selectedLeafSet.add(g);
      addReason('missing-diff-conservative', ['basic/core', 'basic/plugins']);
    } else {
      let matchedAnyNonDoc = false;
      for (const file of changedFiles) {
        let matchedRule = null;
        for (const rule of manifest.pathRules) {
          if (rule.patterns.some(pattern => matchGlob(file, pattern))) {
            matchedRule = rule;
            break;
          }
        }
        if (!matchedRule) {
          matchedAnyNonDoc = true;
          for (const g of ['basic/core', 'basic/plugins']) selectedLeafSet.add(g);
          addReason('unknown-path-conservative', ['basic/core', 'basic/plugins'], file);
        } else {
          if (!matchedRule.docsOnly) {
            matchedAnyNonDoc = true;
          }
          for (const g of matchedRule.groups) selectedLeafSet.add(g);
          addReason(matchedRule.reason, matchedRule.groups, file);
        }
      }
      if (!matchedAnyNonDoc && selectedLeafSet.size === 0) {
        selectedLeafSet.add('basic/core');
        addReason('docs-only-minimal-core-gate', ['basic/core']);
      }
    }
  } else {
    if (!requestedGroup) {
      requestedGroup = mode === 'schedule' || mode === 'candidate' ? 'all' : 'basic';
    }
    const expanded = expandGroupKey(manifest, requestedGroup);
    for (const g of expanded) selectedLeafSet.add(g);
    addReason(`${mode}-explicit-selection`, expanded);
  }

  const orderedLeaves = canonicalLeafOrder(manifest, selectedLeafSet);
  const selectedGroups = [];
  const pendingGroups = [];

  for (const leafId of orderedLeaves) {
    const groupDef = manifest.groups[leafId];
    if (groupDef.status === 'implemented') {
      selectedGroups.push(leafId);
    } else if (groupDef.status === 'pending') {
      pendingGroups.push({
        group: leafId,
        slug: groupDef.slug,
        trackingIssue: groupDef.trackingIssue,
        pendingReason: groupDef.pendingReason,
      });
    }
  }

  const expectedJobs = [];
  for (const groupId of selectedGroups) {
    const groupDef = manifest.groups[groupId];
    for (const platformId of platforms) {
      const plat = manifest.platforms[platformId];
      expectedJobs.push({
        group: groupId,
        groupSlug: groupDef.slug,
        platform: platformId,
        runner: plat.runner,
        status: 'implemented',
        required: true,
        trackingIssue: groupDef.trackingIssue,
      });
    }
  }
  for (const pending of pendingGroups) {
    for (const platformId of platforms) {
      const plat = manifest.platforms[platformId];
      expectedJobs.push({
        group: pending.group,
        groupSlug: pending.slug,
        platform: platformId,
        runner: plat.runner,
        status: 'pending',
        required: false,
        trackingIssue: pending.trackingIssue,
        pendingReason: pending.pendingReason,
      });
    }
  }

  return {
    schemaVersion: 1,
    mode,
    event,
    sha,
    requestedGroup,
    requestedPlatform,
    selectedGroups,
    pendingGroups,
    platforms,
    expectedJobs,
    reasons: [...reasonsMap.values()],
    changedFiles,
  };
}

export function writeGitHubOutputs(plan, githubOutputPath) {
  const coreMatrix = plan.expectedJobs
    .filter(j => j.group === 'basic/core' && j.status === 'implemented')
    .map(j => ({ platform: j.platform, runner: j.runner }));
  const pluginsMatrix = plan.expectedJobs
    .filter(j => j.group === 'basic/plugins' && j.status === 'implemented')
    .map(j => ({ platform: j.platform, runner: j.runner }));
  const performanceMatrix = plan.expectedJobs
    .filter(j => j.group === 'performance' && j.status === 'implemented')
    .map(j => ({ platform: j.platform, runner: j.runner }));
  const securityMatrix = plan.expectedJobs
    .filter(j => j.group === 'security' && j.status === 'implemented')
    .map(j => ({ platform: j.platform, runner: j.runner }));
  const pendingMatrix = plan.expectedJobs
    .filter(j => j.status === 'pending')
    .map(j => ({ group: j.group, groupSlug: j.groupSlug, platform: j.platform }));

  const delimiter = `EOF_${randomUUID().replaceAll('-', '')}`;
  const lines = [
    `mode=${plan.mode}`,
    `sha=${plan.sha}`,
    `run_basic_core=${coreMatrix.length > 0 ? 'true' : 'false'}`,
    `run_basic_plugins=${pluginsMatrix.length > 0 ? 'true' : 'false'}`,
    `run_performance=${performanceMatrix.length > 0 ? 'true' : 'false'}`,
    `run_security=${securityMatrix.length > 0 ? 'true' : 'false'}`,
    `run_pending_groups=${pendingMatrix.length > 0 ? 'true' : 'false'}`,
    `basic_core_matrix=${JSON.stringify(coreMatrix)}`,
    `basic_plugins_matrix=${JSON.stringify(pluginsMatrix)}`,
    `performance_matrix=${JSON.stringify(performanceMatrix)}`,
    `security_matrix=${JSON.stringify(securityMatrix)}`,
    `pending_matrix=${JSON.stringify(pendingMatrix)}`,
    `selected_groups=${plan.selectedGroups.join(',')}`,
    `pending_groups=${plan.pendingGroups.map(p => p.group).join(',')}`,
    `platforms=${plan.platforms.join(',')}`,
    `plan_json<<${delimiter}`,
    JSON.stringify(plan),
    delimiter,
  ];
  appendFileSync(githubOutputPath, lines.join('\n') + '\n', 'utf8');
}

export function formatPlanMarkdown(plan) {
  const lines = [
    '### CI Group Selection Plan',
    '',
    `- **Commit SHA**: \`${plan.sha}\``,
    `- **Event / Mode**: \`${plan.event}\` / \`${plan.mode}\``,
    `- **Implemented Groups**: ${plan.selectedGroups.length ? plan.selectedGroups.map(g => `\`${g}\``).join(', ') : '_none_'}`,
    `- **Pending Groups (Not Implemented)**: ${plan.pendingGroups.length ? plan.pendingGroups.map(g => `\`${g.group}\` (#${g.trackingIssue})`).join(', ') : '_none_'}`,
    `- **Platforms**: ${plan.platforms.map(p => `\`${p}\``).join(', ')}`,
    '',
    '| Rule | Groups | Matched Files |',
    '| --- | --- | --- |',
  ];
  for (const r of plan.reasons) {
    const groupText = r.groups.length ? r.groups.map(g => `\`${g}\``).join(', ') : '_none_';
    const fileText = r.files.length ? r.files.slice(0, 8).map(f => `\`${f}\``).join(', ') + (r.files.length > 8 ? ` (+${r.files.length - 8} more)` : '') : '_n/a_';
    lines.push(`| \`${r.rule}\` | ${groupText} | ${fileText} |`);
  }
  return lines.join('\n') + '\n';
}

function parseArgs(argv) {
  const opts = { files: [] };
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    const next = () => {
      if (i + 1 >= argv.length) throw new Error(`Missing value for ${arg}`);
      return argv[++i];
    };
    switch (arg) {
      case '--event':
        opts.event = next();
        break;
      case '--mode':
        opts.mode = next();
        break;
      case '--rerun-ref':
        opts.rerunRef = next();
        break;
      case '--group':
        opts.group = next();
        break;
      case '--platform':
        opts.platform = next();
        break;
      case '--sha':
        opts.sha = next();
        break;
      case '--base':
        opts.base = next();
        break;
      case '--head':
        opts.head = next();
        break;
      case '--files': {
        const raw = next();
        opts.hasExplicitFiles = true;
        if (raw.trim()) {
          opts.files.push(...raw.split(/[,\r\n]+/).map(s => s.trim()).filter(Boolean));
        }
        break;
      }
      case '--files-json': {
        opts.hasExplicitFiles = true;
        const parsed = JSON.parse(next());
        if (!Array.isArray(parsed)) throw new Error('--files-json must be a JSON array');
        opts.files.push(...parsed);
        break;
      }
      case '--manifest':
        opts.manifestPath = resolve(next());
        break;
      case '--out':
        opts.out = resolve(next());
        break;
      case '--github-output':
        opts.githubOutput = resolve(next());
        break;
      case '--markdown-out':
        opts.markdownOut = resolve(next());
        break;
      case '--cwd':
        opts.cwd = resolve(next());
        break;
      default:
        throw new Error(`Unknown argument: ${arg}`);
    }
  }
  return opts;
}

if (import.meta.main) {
  try {
    const opts = parseArgs(process.argv.slice(2));
    const cwd = opts.cwd || process.cwd();
    if (opts.rerunRef !== undefined) {
      const manifest = loadManifest(opts.manifestPath);
      const match = /^refs\/heads\/gpt\/ci-check\/([^/]+)\/([^/]+)$/.exec(opts.rerunRef);
      const leaf = Object.values(manifest.groups).find(g => g.kind === 'leaf' && g.slug === match?.[1]);
      if (opts.event !== 'push' || !leaf || !Object.hasOwn(manifest.platforms, match[2])) {
        throw new Error('A rerun requires a push to gpt/ci-check/<leaf slug>/<platform>');
      }
      opts.mode = 'manual';
      opts.group = leaf.id;
      opts.platform = match[2];
    }
    let files = opts.files;
    let diffUnavailable = false;

    const effectiveMode = inferMode(opts.event || 'pull_request', opts.mode);
    if (effectiveMode === 'diff' && !opts.hasExplicitFiles) {
      const gitDiff = getChangedFilesFromGit({
        base: opts.base,
        head: opts.head || opts.sha || 'HEAD',
        cwd,
      });
      files = gitDiff.files;
      diffUnavailable = gitDiff.diffUnavailable;
    }

    const plan = selectGroups({
      event: opts.event,
      mode: opts.mode,
      group: opts.group,
      platform: opts.platform,
      sha: opts.sha,
      files,
      diffUnavailable,
      manifestPath: opts.manifestPath,
      cwd,
    });

    if (opts.out) {
      mkdirSync(dirname(opts.out), { recursive: true });
      writeFileSync(opts.out, JSON.stringify(plan, null, 2) + '\n', 'utf8');
    }
    if (opts.githubOutput) {
      writeGitHubOutputs(plan, opts.githubOutput);
    }
    if (opts.markdownOut) {
      mkdirSync(dirname(opts.markdownOut), { recursive: true });
      appendFileSync(opts.markdownOut, formatPlanMarkdown(plan), 'utf8');
    }
    process.stdout.write(JSON.stringify(plan, null, 2) + '\n');
  } catch (error) {
    process.stderr.write(`select-groups error: ${error.message}\n`);
    process.exitCode = 1;
  }
}
