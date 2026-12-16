/**
 * UniManager Bake Service - product.bake (beta_bake: W -> P) static deliverable exporter
 *
 * Writes status reports, cycle burndown snapshots (with inline SVG), and release notes
 * to productRoot via injected ProductFileWriter, stripping internal ptr: references
 * and enforcing path-traversal guards.
 *
 * Strictly zero bare `node:fs`, zero bare `fetch`, zero colored Unicode emojis.
 */
import type { ManagerGraphQueries } from './cypherQueries.js';
import type { ManagerStore } from './store.js';
import type {
  ManagerBakeInput,
  ManagerBakeOutputFile,
  ManagerBakeResult,
  ManagerBurndownReport,
  ManagerIssue,
  ProductFileWriter,
} from './types.js';

const PTR_PATTERN = /ptr:[0-9A-Za-z_-]+/g;

export function assertSafeProductRelPath(relPath: string): string {
  const trimmed = relPath.trim();
  if (!trimmed) {
    throw new Error('Security error: product output path cannot be empty');
  }
  if (trimmed.includes('\0')) {
    throw new Error(`Security error: product output path contains null byte (${relPath})`);
  }
  if (trimmed.startsWith('/') || trimmed.startsWith('\\') || /^[a-zA-Z]:/.test(trimmed)) {
    throw new Error(
      `Security error: product output path must be relative to productRoot (${relPath})`
    );
  }
  const posix = trimmed.replace(/\\/g, '/');
  const segments = posix.split('/').filter((seg) => seg && seg !== '.');
  if (segments.length === 0 || segments.some((seg) => seg === '..')) {
    throw new Error(
      `Security error: path traversal ("..") is forbidden in product output path (${relPath})`
    );
  }
  return segments.join('/');
}

function escapeHtml(text: string): string {
  return text
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function stripInternalPointers(raw: string): { text: string; count: number } {
  let count = 0;
  const text = raw.replace(PTR_PATTERN, () => {
    count += 1;
    return '[internal-ref]';
  });
  return { text, count };
}

function renderBurndownSvg(report: ManagerBurndownReport): string {
  const width = 720;
  const height = 280;
  const padLeft = 56;
  const padRight = 24;
  const padTop = 24;
  const padBottom = 42;
  const plotW = width - padLeft - padRight;
  const plotH = height - padTop - padBottom;

  const series = report.series;
  const maxY = Math.max(1, report.totalPoints);
  const n = series.length;

  const xFor = (idx: number): number => {
    if (n <= 1) return padLeft;
    return padLeft + (idx / (n - 1)) * plotW;
  };
  const yFor = (val: number): number => {
    return padTop + plotH - (Math.max(0, Math.min(val, maxY)) / maxY) * plotH;
  };

  const idealPoints = series
    .map((pt, idx) => `${xFor(idx).toFixed(1)},${yFor(pt.idealRemainingPoints).toFixed(1)}`)
    .join(' ');
  const actualPoints = series
    .map((pt, idx) => `${xFor(idx).toFixed(1)},${yFor(pt.actualRemainingPoints).toFixed(1)}`)
    .join(' ');

  const circles = series
    .map(
      (pt, idx) =>
        `<circle cx="${xFor(idx).toFixed(1)}" cy="${yFor(pt.actualRemainingPoints).toFixed(1)}" r="3.5" fill="#2563eb"><title>${escapeHtml(pt.date)}: ${pt.actualRemainingPoints} pts remaining</title></circle>`
    )
    .join('');

  const startLabel = series[0]?.date ?? report.cycle.startDate;
  const endLabel = series[series.length - 1]?.date ?? report.cycle.endDate;

  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${width} ${height}" width="100%" height="${height}" role="img" aria-label="Cycle Burndown Chart">
  <rect x="0" y="0" width="${width}" height="${height}" fill="#ffffff" stroke="#e2e8f0" rx="6" />
  <line x1="${padLeft}" y1="${padTop}" x2="${padLeft}" y2="${padTop + plotH}" stroke="#94a3b8" stroke-width="1.5" />
  <line x1="${padLeft}" y1="${padTop + plotH}" x2="${padLeft + plotW}" y2="${padTop + plotH}" stroke="#94a3b8" stroke-width="1.5" />
  <line x1="${padLeft}" y1="${padTop}" x2="${padLeft + plotW}" y2="${padTop}" stroke="#f1f5f9" stroke-dasharray="4 4" />
  <line x1="${padLeft}" y1="${(padTop + plotH / 2).toFixed(1)}" x2="${padLeft + plotW}" y2="${(padTop + plotH / 2).toFixed(1)}" stroke="#f1f5f9" stroke-dasharray="4 4" />
  <text x="${padLeft - 8}" y="${padTop + 4}" text-anchor="end" font-size="11" fill="#475569">${maxY}</text>
  <text x="${padLeft - 8}" y="${(padTop + plotH / 2 + 4).toFixed(1)}" text-anchor="end" font-size="11" fill="#475569">${(maxY / 2).toFixed(1)}</text>
  <text x="${padLeft - 8}" y="${padTop + plotH + 4}" text-anchor="end" font-size="11" fill="#475569">0</text>
  <text x="${padLeft}" y="${height - 14}" text-anchor="start" font-size="11" fill="#475569">${escapeHtml(startLabel)}</text>
  <text x="${padLeft + plotW}" y="${height - 14}" text-anchor="end" font-size="11" fill="#475569">${escapeHtml(endLabel)}</text>
  <polyline fill="none" stroke="#94a3b8" stroke-width="2" stroke-dasharray="6 4" points="${idealPoints}" />
  <polyline fill="none" stroke="#2563eb" stroke-width="2.5" points="${actualPoints}" />
  ${circles}
</svg>`;
}

export class ManagerBakeService {
  constructor(
    private readonly store: ManagerStore,
    private readonly queries: ManagerGraphQueries,
    private readonly writeProductFile?: ProductFileWriter
  ) {}

  private requireWriter(): ProductFileWriter {
    if (!this.writeProductFile) {
      throw new Error('ProductFileWriter is not configured for ManagerBakeService');
    }
    return this.writeProductFile;
  }

  private buildRelPath(outDir: string | undefined, filename: string): string {
    if (!outDir || !outDir.trim()) {
      return assertSafeProductRelPath(filename);
    }
    const cleanDir = assertSafeProductRelPath(outDir);
    return assertSafeProductRelPath(`${cleanDir}/${filename}`);
  }

  public bake(input: ManagerBakeInput): ManagerBakeResult {
    const project = this.store.getProject(input.projectIdOrKey);
    if (!project) {
      throw new Error(`Project not found: ${input.projectIdOrKey}`);
    }
    const writer = this.requireWriter();
    const bakedAt = Date.now();
    let strippedPointerCount = 0;

    const writeSanitized = (
      relPath: string,
      rawContent: string,
      format: 'markdown' | 'html' | 'json'
    ): ManagerBakeOutputFile => {
      const safeRel = assertSafeProductRelPath(relPath);
      const { text, count } = stripInternalPointers(rawContent);
      strippedPointerCount += count;
      const written = writer(safeRel, text);
      return {
        outRelPath: written.outRelPath,
        absPath: written.absPath,
        contentHash: written.contentHash,
        format,
      };
    };

    if (input.kind === 'report') {
      const issues = this.store.listIssues({ projectId: project.id, limit: 10000 });
      const cycles = this.store.listCycles(project.id);
      const modules = this.store.listModules(project.id);
      const milestones = this.store.listMilestones(project.id);
      const depGraph = this.queries.getProjectDependencyGraph(project.id);

      const stateCounts: Record<string, number> = {
        backlog: 0,
        unstarted: 0,
        started: 0,
        completed: 0,
        cancelled: 0,
      };
      for (const iss of issues) {
        stateCounts[iss.stateGroup] = (stateCounts[iss.stateGroup] ?? 0) + 1;
      }

      const reportTitle = input.title?.trim() || `${project.name} (${project.key}) Status Report`;
      const mdLines: string[] = [
        `# ${reportTitle}`,
        '',
        `- Project Key: \`${project.key}\``,
        `- Generated At: ${new Date(bakedAt).toISOString()}`,
        `- Total Issues: ${issues.length} (Completed: ${stateCounts.completed}, Started: ${stateCounts.started}, Unstarted: ${stateCounts.unstarted}, Backlog: ${stateCounts.backlog}, Cancelled: ${stateCounts.cancelled})`,
        `- Cycles: ${cycles.length} | Modules: ${modules.length} | Milestones: ${milestones.length}`,
        `- Dependency Cycle Detected: ${depGraph.hasCycle ? 'Yes' : 'No'}`,
        '',
        '## Modules Summary',
        '',
      ];

      if (modules.length === 0) {
        mdLines.push('_No modules defined._', '');
      } else {
        mdLines.push('| Module | Status | Completed / Total | Points | Blocked |');
        mdLines.push('| :--- | :--- | :--- | :--- | :--- |');
        for (const mod of modules) {
          const summary = this.store.getModuleSummary(mod.id);
          mdLines.push(
            `| ${mod.name} | ${mod.status} | ${summary.completedCount} / ${summary.totalCount} (${summary.completionPercent}%) | ${summary.completedPoints} / ${summary.totalPoints} | ${summary.blockedCount} |`
          );
        }
        mdLines.push('');
      }

      mdLines.push('## Issues', '');
      if (issues.length === 0) {
        mdLines.push('_No issues found._', '');
      } else {
        mdLines.push('| Identifier | Title | State | Priority | Assignees | Points |');
        mdLines.push('| :--- | :--- | :--- | :--- | :--- | :--- |');
        for (const iss of issues) {
          const assignees = iss.assigneeRefs.length > 0 ? iss.assigneeRefs.join(', ') : '-';
          const pts = iss.estimatePoints !== null ? String(iss.estimatePoints) : '-';
          mdLines.push(
            `| ${iss.identifier} | ${iss.title.replace(/\|/g, '\\|')} | ${iss.stateName} (${iss.stateGroup}) | ${iss.priority} | ${assignees} | ${pts} |`
          );
        }
        mdLines.push('');
      }

      const mdContent = `${mdLines.join('\n')}\n`;
      const issueRowsHtml = issues
        .map(
          (iss) =>
            `<tr><td><code>${escapeHtml(iss.identifier)}</code></td><td>${escapeHtml(iss.title)}</td><td>${escapeHtml(iss.stateName)} (${escapeHtml(iss.stateGroup)})</td><td>${escapeHtml(iss.priority)}</td><td>${escapeHtml(iss.assigneeRefs.join(', ') || '-')}</td><td>${iss.estimatePoints ?? '-'}</td></tr>`
        )
        .join('\n');

      const htmlContent = `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="utf-8" />
<title>${escapeHtml(reportTitle)}</title>
<style>
  body { font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif; margin: 2rem auto; max-width: 960px; color: #0f172a; line-height: 1.5; }
  h1, h2 { color: #0f172a; }
  table { width: 100%; border-collapse: collapse; margin-top: 1rem; }
  th, td { border: 1px solid #cbd5e1; padding: 0.5rem 0.75rem; text-align: left; font-size: 0.9rem; }
  th { background: #f8fafc; }
  .meta { background: #f8fafc; border: 1px solid #e2e8f0; border-radius: 6px; padding: 1rem; margin-bottom: 1.5rem; }
</style>
</head>
<body>
  <h1>${escapeHtml(reportTitle)}</h1>
  <div class="meta">
    <div><strong>Project:</strong> ${escapeHtml(project.key)} - ${escapeHtml(project.name)}</div>
    <div><strong>Generated:</strong> ${escapeHtml(new Date(bakedAt).toISOString())}</div>
    <div><strong>Issues:</strong> ${issues.length} total (${stateCounts.completed} completed, ${stateCounts.started} started, ${stateCounts.unstarted} unstarted, ${stateCounts.backlog} backlog)</div>
  </div>
  <h2>Issues</h2>
  <table>
    <thead><tr><th>ID</th><th>Title</th><th>State</th><th>Priority</th><th>Assignees</th><th>Points</th></tr></thead>
    <tbody>${issueRowsHtml}</tbody>
  </table>
</body>
</html>
`;

      const files = [
        writeSanitized(this.buildRelPath(input.outDir, 'status-report.md'), mdContent, 'markdown'),
        writeSanitized(this.buildRelPath(input.outDir, 'status-report.html'), htmlContent, 'html'),
      ];

      return {
        kind: 'report',
        projectKey: project.key,
        projectName: project.name,
        files,
        strippedPointerCount,
        bakedAt,
      };
    }

    if (input.kind === 'burndown') {
      const cycles = this.store.listCycles(project.id);
      const targetCycle = input.cycleId
        ? this.store.getCycle(input.cycleId)
        : cycles.find((c) => c.status === 'active') ?? cycles[cycles.length - 1] ?? null;
      if (!targetCycle) {
        throw new Error(`No cycle found for burndown bake in project ${project.key}`);
      }

      const report = this.store.getCycleBurndown(targetCycle.id);
      const sanitizedPayload = {
        projectKey: project.key,
        projectName: project.name,
        cycle: {
          id: report.cycle.id,
          name: report.cycle.name,
          goal: report.cycle.goal,
          startDate: report.cycle.startDate,
          endDate: report.cycle.endDate,
          status: report.cycle.status,
        },
        totalPoints: report.totalPoints,
        completedPoints: report.completedPoints,
        remainingPoints: report.remainingPoints,
        totalCount: report.totalCount,
        completedCount: report.completedCount,
        series: report.series,
        bakedAt,
      };

      const svg = renderBurndownSvg(report);
      const rowsHtml = report.series
        .map(
          (pt) =>
            `<tr><td>${escapeHtml(pt.date)}</td><td>${pt.idealRemainingPoints}</td><td>${pt.actualRemainingPoints}</td><td>${pt.completedPoints}</td><td>${pt.completedCount}</td></tr>`
        )
        .join('\n');

      const htmlContent = `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="utf-8" />
<title>${escapeHtml(project.key)} Cycle Burndown - ${escapeHtml(report.cycle.name)}</title>
<style>
  body { font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif; margin: 2rem auto; max-width: 880px; color: #0f172a; }
  table { width: 100%; border-collapse: collapse; margin-top: 1.5rem; }
  th, td { border: 1px solid #cbd5e1; padding: 0.45rem 0.7rem; text-align: left; font-size: 0.9rem; }
  th { background: #f8fafc; }
</style>
</head>
<body>
  <h1>${escapeHtml(project.key)} Cycle Burndown: ${escapeHtml(report.cycle.name)}</h1>
  <p>Window: ${escapeHtml(report.cycle.startDate)} to ${escapeHtml(report.cycle.endDate)} | Total Points: ${report.totalPoints} | Completed: ${report.completedPoints} | Remaining: ${report.remainingPoints}</p>
  ${svg}
  <table>
    <thead><tr><th>Date</th><th>Ideal Remaining</th><th>Actual Remaining</th><th>Completed Points</th><th>Completed Issues</th></tr></thead>
    <tbody>${rowsHtml}</tbody>
  </table>
</body>
</html>
`;

      const files = [
        writeSanitized(
          this.buildRelPath(input.outDir, 'cycle-burndown.json'),
          `${JSON.stringify(sanitizedPayload, null, 2)}\n`,
          'json'
        ),
        writeSanitized(this.buildRelPath(input.outDir, 'cycle-burndown.html'), htmlContent, 'html'),
      ];

      return {
        kind: 'burndown',
        projectKey: project.key,
        projectName: project.name,
        files,
        strippedPointerCount,
        bakedAt,
      };
    }

    // kind === 'release-notes'
    const allCompleted = this.store.listIssues({
      projectId: project.id,
      stateGroup: 'completed',
      cycleId: input.cycleId,
      moduleId: input.moduleId,
      milestoneId: input.milestoneId,
      limit: 10000,
    });

    const modulesById = new Map(this.store.listModules(project.id).map((m) => [m.id, m.name]));
    const grouped = new Map<string, ManagerIssue[]>();
    for (const iss of allCompleted) {
      const groupName = (iss.moduleId && modulesById.get(iss.moduleId)) || 'General';
      const bucket = grouped.get(groupName) ?? [];
      bucket.push(iss);
      grouped.set(groupName, bucket);
    }

    const releaseTitle = input.title?.trim() || `Changelog - ${project.name} (${project.key})`;
    const mdLines: string[] = [
      `# ${releaseTitle}`,
      '',
      `- Generated At: ${new Date(bakedAt).toISOString()}`,
      `- Completed Issues: ${allCompleted.length}`,
      '',
    ];

    if (allCompleted.length === 0) {
      mdLines.push('_No completed issues in the selected scope._', '');
    } else {
      for (const [section, list] of grouped.entries()) {
        mdLines.push(`## ${section}`, '');
        for (const iss of list) {
          const labelsPart = iss.labels.length > 0 ? ` [${iss.labels.join(', ')}]` : '';
          mdLines.push(`- **${iss.identifier}**: ${iss.title}${labelsPart}`);
        }
        mdLines.push('');
      }
    }

    const releaseJson = {
      title: releaseTitle,
      projectKey: project.key,
      projectName: project.name,
      bakedAt,
      completedCount: allCompleted.length,
      items: allCompleted.map((iss) => ({
        identifier: iss.identifier,
        title: iss.title,
        priority: iss.priority,
        labels: iss.labels,
        module: (iss.moduleId && modulesById.get(iss.moduleId)) || null,
        estimatePoints: iss.estimatePoints,
        completedAt: iss.completedAt,
      })),
    };

    const files = [
      writeSanitized(
        this.buildRelPath(input.outDir, `CHANGELOG-${project.key}.md`),
        `${mdLines.join('\n')}\n`,
        'markdown'
      ),
      writeSanitized(
        this.buildRelPath(input.outDir, 'release-notes.json'),
        `${JSON.stringify(releaseJson, null, 2)}\n`,
        'json'
      ),
    ];

    return {
      kind: 'release-notes',
      projectKey: project.key,
      projectName: project.name,
      files,
      strippedPointerCount,
      bakedAt,
    };
  }
}
