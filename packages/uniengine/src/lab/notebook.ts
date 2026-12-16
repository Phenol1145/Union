import * as crypto from 'node:crypto';
import * as path from 'node:path';
import { DEFAULT_VAULT_IGNORE, normalizeRelPath, type VaultKernel } from '../kernels/vault/index.js';
import type { ProductExportService } from '../product/index.js';
import type { MatrixRunner } from '../ptc/index.js';
import { evaluateKernelBashPolicy, type LabTraceStore } from './store.js';
import type {
  LabExecuteCellInput,
  LabExecuteCellResult,
  LabExportTracesNotebookInput,
  LabExportTracesNotebookResult,
  LabKernelExecutionRequest,
  LabKernelExecutor,
  LabNotebookCell,
  LabNotebookDocument,
  LabNotebookEntry,
  LabNotebookOutput,
  LabRichOutput,
  LabToolTraceRecord,
} from './types.js';

function joinNbText(raw: unknown): string {
  if (typeof raw === 'string') return raw;
  if (Array.isArray(raw)) return raw.map((x) => String(x ?? '')).join('');
  return '';
}

function splitNbLines(text: string): string[] {
  if (!text) return [];
  const parts = text.split('\n');
  const out: string[] = [];
  for (let i = 0; i < parts.length; i++) {
    const line = parts[i]!;
    if (i < parts.length - 1) {
      out.push(`${line}\n`);
    } else if (line.length > 0) {
      out.push(line);
    }
  }
  return out;
}

function slugifyTitle(raw: string): string {
  const cleaned = raw
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9\u4e00-\u9fa5_-]+/g, '-')
    .replace(/^-+|-+$/g, '');
  return (cleaned || 'unilab').slice(0, 48);
}

function normalizeNbRelPath(relPath: string): string {
  const norm = normalizeRelPath(relPath);
  if (!norm) {
    throw new Error('Notebook path must not be empty');
  }
  if (!norm.toLowerCase().endsWith('.ipynb')) {
    throw new Error(`Notebook path must end with .ipynb (${relPath})`);
  }
  return norm;
}

function parseNbOutput(raw: unknown): LabNotebookOutput | null {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  const obj = raw as Record<string, unknown>;
  const outputType = String(obj.output_type ?? obj.outputType ?? '');
  if (outputType === 'stream') {
    const name = obj.name === 'stderr' ? 'stderr' : 'stdout';
    return {
      outputType: 'stream',
      name,
      text: joinNbText(obj.text),
    };
  }
  if (outputType === 'display_data' || outputType === 'execute_result') {
    const rawData =
      obj.data && typeof obj.data === 'object' && !Array.isArray(obj.data)
        ? (obj.data as Record<string, unknown>)
        : {};
    const data: Record<string, unknown> = {};
    for (const [mime, val] of Object.entries(rawData)) {
      data[mime] = Array.isArray(val) ? joinNbText(val) : val;
    }
    return {
      outputType,
      data,
      metadata:
        obj.metadata && typeof obj.metadata === 'object' && !Array.isArray(obj.metadata)
          ? (obj.metadata as Record<string, unknown>)
          : {},
      ...(outputType === 'execute_result'
        ? {
            executionCount:
              typeof obj.execution_count === 'number'
                ? obj.execution_count
                : typeof obj.executionCount === 'number'
                  ? obj.executionCount
                  : null,
          }
        : {}),
    };
  }
  if (outputType === 'error') {
    return {
      outputType: 'error',
      ename: typeof obj.ename === 'string' ? obj.ename : 'Error',
      evalue: typeof obj.evalue === 'string' ? obj.evalue : '',
      traceback: Array.isArray(obj.traceback) ? obj.traceback.map((x) => String(x)) : [],
    };
  }
  return null;
}

function serializeNbOutput(out: LabNotebookOutput): Record<string, unknown> {
  if (out.outputType === 'stream') {
    return {
      output_type: 'stream',
      name: out.name ?? 'stdout',
      text: splitNbLines(out.text ?? ''),
    };
  }
  if (out.outputType === 'display_data') {
    const data: Record<string, unknown> = {};
    for (const [mime, val] of Object.entries(out.data ?? {})) {
      if (typeof val === 'string' && mime !== 'image/png') {
        data[mime] = splitNbLines(val);
      } else {
        data[mime] = val;
      }
    }
    return {
      output_type: 'display_data',
      data,
      metadata: out.metadata ?? {},
    };
  }
  if (out.outputType === 'execute_result') {
    const data: Record<string, unknown> = {};
    for (const [mime, val] of Object.entries(out.data ?? {})) {
      if (typeof val === 'string' && mime !== 'image/png') {
        data[mime] = splitNbLines(val);
      } else {
        data[mime] = val;
      }
    }
    return {
      output_type: 'execute_result',
      execution_count: out.executionCount ?? null,
      data,
      metadata: out.metadata ?? {},
    };
  }
  return {
    output_type: 'error',
    ename: out.ename ?? 'Error',
    evalue: out.evalue ?? '',
    traceback: out.traceback ?? [],
  };
}

export function parseNotebookJson(raw: string, filePath?: string): LabNotebookDocument {
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch (err) {
    throw new Error(`Invalid .ipynb JSON: ${err instanceof Error ? err.message : String(err)}`);
  }
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    throw new Error('Invalid .ipynb document: root must be a JSON object');
  }
  const obj = parsed as Record<string, unknown>;
  const rawCells = Array.isArray(obj.cells) ? obj.cells : [];

  const cells: LabNotebookCell[] = rawCells.map((c, idx) => {
    const cellObj = (c && typeof c === 'object' && !Array.isArray(c) ? c : {}) as Record<string, unknown>;
    const rawType = String(cellObj.cell_type ?? cellObj.cellType ?? 'code');
    const cellType: LabNotebookCell['cellType'] =
      rawType === 'markdown' ? 'markdown' : rawType === 'raw' ? 'raw' : 'code';
    const source = joinNbText(cellObj.source);
    const id = typeof cellObj.id === 'string' && cellObj.id.trim()
      ? cellObj.id.trim()
      : `cell_${idx}_${crypto.createHash('sha1').update(`${idx}:${source}`).digest('hex').slice(0, 8)}`;
    const metadata =
      cellObj.metadata && typeof cellObj.metadata === 'object' && !Array.isArray(cellObj.metadata)
        ? (cellObj.metadata as Record<string, unknown>)
        : {};

    if (cellType === 'code') {
      const execCountRaw = cellObj.execution_count ?? cellObj.executionCount;
      const executionCount = typeof execCountRaw === 'number' ? execCountRaw : null;
      const rawOutputs = Array.isArray(cellObj.outputs) ? cellObj.outputs : [];
      const outputs = rawOutputs
        .map(parseNbOutput)
        .filter((item): item is LabNotebookOutput => item !== null);
      return { id, cellType, source, executionCount, outputs, metadata };
    }
    return { id, cellType, source, metadata };
  });

  const metadata =
    obj.metadata && typeof obj.metadata === 'object' && !Array.isArray(obj.metadata)
      ? (obj.metadata as Record<string, unknown>)
      : {};

  return {
    ...(filePath ? { filePath } : {}),
    nbformat: typeof obj.nbformat === 'number' ? obj.nbformat : 4,
    nbformatMinor:
      typeof obj.nbformat_minor === 'number'
        ? obj.nbformat_minor
        : typeof obj.nbformatMinor === 'number'
          ? obj.nbformatMinor
          : 5,
    metadata,
    cells,
  };
}

export function serializeNotebookJson(doc: LabNotebookDocument): string {
  const metadata: Record<string, unknown> = {
    ...(doc.metadata ?? {}),
  };
  if (!metadata.kernelspec) {
    metadata.kernelspec = {
      display_name: 'Python 3 (UniLab)',
      language: 'python',
      name: 'python3',
    };
  }
  if (!metadata.language_info) {
    metadata.language_info = {
      name: 'python',
    };
  }

  const cells = (doc.cells ?? []).map((cell, idx) => {
    const id =
      cell.id?.trim() ||
      `cell_${idx}_${crypto.createHash('sha1').update(`${idx}:${cell.source}`).digest('hex').slice(0, 8)}`;
    if (cell.cellType === 'code') {
      return {
        id,
        cell_type: 'code',
        execution_count: cell.executionCount ?? null,
        metadata: cell.metadata ?? {},
        outputs: (cell.outputs ?? []).map(serializeNbOutput),
        source: splitNbLines(cell.source ?? ''),
      };
    }
    return {
      id,
      cell_type: cell.cellType,
      metadata: cell.metadata ?? {},
      source: splitNbLines(cell.source ?? ''),
    };
  });

  const payload = {
    cells,
    metadata,
    nbformat: doc.nbformat || 4,
    nbformat_minor: doc.nbformatMinor ?? 5,
  };
  return `${JSON.stringify(payload, null, 1)}\n`;
}

function buildOutputsFromExecution(params: {
  ok: boolean;
  stdout?: string;
  stderr?: string;
  output: string;
  error?: string;
  executionCount?: number;
  richOutputs?: LabRichOutput[];
}): LabNotebookOutput[] {
  const outputs: LabNotebookOutput[] = [];
  const stdoutText = params.stdout ?? (params.ok ? params.output : '');
  if (stdoutText) {
    outputs.push({
      outputType: 'stream',
      name: 'stdout',
      text: stdoutText.endsWith('\n') ? stdoutText : `${stdoutText}\n`,
    });
  }
  if (params.stderr) {
    outputs.push({
      outputType: 'stream',
      name: 'stderr',
      text: params.stderr.endsWith('\n') ? params.stderr : `${params.stderr}\n`,
    });
  }
  if (params.richOutputs && params.richOutputs.length > 0) {
    const bundle: Record<string, unknown> = {};
    for (const item of params.richOutputs) {
      bundle[item.mimeType] = item.data;
    }
    outputs.push({
      outputType: 'display_data',
      data: bundle,
      metadata: {},
    });
  }
  if (!params.ok) {
    const errText = params.error ?? 'ExecutionError';
    const colon = errText.indexOf(':');
    const ename = colon > 0 ? errText.slice(0, colon).trim() : 'ExecutionError';
    const evalue = colon > 0 ? errText.slice(colon + 1).trim() : errText;
    outputs.push({
      outputType: 'error',
      ename,
      evalue,
      traceback: [errText],
    });
  }
  return outputs;
}

function traceToNotebookCells(trace: LabToolTraceRecord): LabNotebookCell[] {
  const tsIso = new Date(trace.timestamp).toISOString();
  const statusLabel = trace.ok ? 'OK' : 'ERROR';
  const headerLines = [
    `### [${statusLabel}] ${trace.toolName} (${trace.source})`,
    `- Timestamp: \`${tsIso}\` | Duration: \`${trace.durationMs} ms\``,
    ...(trace.agentName ? [`- Agent: \`${trace.agentName}\``] : []),
    ...(trace.slotId ? [`- Slot: \`${trace.slotId}\``] : []),
    ...(trace.sessionId ? [`- Session: \`${trace.sessionId}\``] : []),
  ];

  const isPythonCode =
    trace.language === 'python' ||
    (trace.source === 'notebook' && (!trace.language || trace.language === 'python'));

  if (isPythonCode && trace.codeOrArgs) {
    const outputs = buildOutputsFromExecution({
      ok: trace.ok,
      output: trace.outputPreview ?? '',
      error: trace.error,
      richOutputs: trace.richOutputs,
    });
    return [
      {
        cellType: 'markdown',
        source: headerLines.join('\n'),
      },
      {
        cellType: 'code',
        source: trace.codeOrArgs,
        executionCount: null,
        outputs,
      },
    ];
  }

  const bodyLines = [...headerLines];
  if (trace.codeOrArgs) {
    bodyLines.push('', '```text', trace.codeOrArgs, '```');
  }
  if (trace.outputPreview) {
    bodyLines.push('', 'Output:', '```text', trace.outputPreview, '```');
  }
  if (trace.error) {
    bodyLines.push('', `Error: \`${trace.error}\``);
  }
  return [
    {
      cellType: 'markdown',
      source: bodyLines.join('\n'),
    },
  ];
}

export class LabNotebookService {
  private readonly vault: VaultKernel;
  private readonly ptc: MatrixRunner;
  private readonly store: LabTraceStore;
  private readonly product: ProductExportService;
  private readonly executor?: LabKernelExecutor;

  constructor(deps: {
    vault: VaultKernel;
    ptc: MatrixRunner;
    store: LabTraceStore;
    product: ProductExportService;
    executor?: LabKernelExecutor;
  }) {
    this.vault = deps.vault;
    this.ptc = deps.ptc;
    this.store = deps.store;
    this.product = deps.product;
    this.executor = deps.executor;
  }

  public listNotebooks(): LabNotebookEntry[] {
    const entries: LabNotebookEntry[] = [];
    const ignoreSet = new Set(DEFAULT_VAULT_IGNORE);

    const walk = (relDir: string): void => {
      const children = this.vault.listDir(relDir);
      for (const child of children) {
        if (ignoreSet.has(child.name) || child.name.startsWith('.')) {
          continue;
        }
        if (child.type === 'dir') {
          walk(child.relPath);
        } else if (child.type === 'file' && child.name.toLowerCase().endsWith('.ipynb')) {
          entries.push({
            name: child.name,
            relPath: child.relPath,
            size: child.size,
            mtimeMs: child.mtimeMs,
          });
        }
      }
    };

    walk('');
    entries.sort((a, b) => a.relPath.localeCompare(b.relPath));
    return entries;
  }

  public openNotebook(relPath: string): LabNotebookDocument {
    const norm = normalizeNbRelPath(relPath);
    const raw = this.vault.readText(norm);
    return parseNotebookJson(raw, norm);
  }

  public saveNotebook(
    relPath: string,
    doc: LabNotebookDocument
  ): { relPath: string; contentHash: string; notebook: LabNotebookDocument } {
    const norm = normalizeNbRelPath(relPath);
    const serialized = serializeNotebookJson(doc);
    const written = this.vault.writeTextAtomic(norm, serialized);
    return {
      relPath: written.relPath,
      contentHash: written.contentHash,
      notebook: parseNotebookJson(serialized, written.relPath),
    };
  }

  public async executeCell(input: LabExecuteCellInput): Promise<LabExecuteCellResult> {
    if (typeof input.code !== 'string') {
      throw new Error('executeCell requires string `code`');
    }
    const kernel = input.kernelId ? this.store.getKernel(input.kernelId) : null;
    if (input.kernelId && !kernel) {
      throw new Error(`Kernel not found: ${input.kernelId}`);
    }
    const language = (input.language ??
      (kernel && (kernel.language === 'python' || kernel.language === 'node' || kernel.language === 'bash')
        ? kernel.language
        : 'python')) as 'python' | 'node' | 'bash';
    const normRel = input.relPath ? normalizeNbRelPath(input.relPath) : undefined;
    const persistent = kernel ? kernel.persistentSession : true;
    const baseSessionId = input.sessionId?.trim() || (normRel ? `nb:${normRel}` : 'default');
    const sessionId = persistent
      ? baseSessionId
      : `ephemeral:${kernel?.id ?? 'stateless'}:${Date.now().toString(36)}_${crypto.randomBytes(3).toString('hex')}`;

    if (kernel) {
      const policy = evaluateKernelBashPolicy(kernel, language, input.code);
      if (!policy.allowed) {
        this.store.recordTrace({
          source: 'notebook',
          toolName: 'lab.executeCell',
          sessionId,
          language,
          codeOrArgs: input.code,
          ok: false,
          durationMs: 0,
          error: policy.reason,
          metadata: {
            kernelId: kernel.id,
            policyBlocked: true,
            ...(normRel ? { relPath: normRel } : {}),
            ...(input.cellIndex !== undefined ? { cellIndex: input.cellIndex } : {}),
          },
        });
        return {
          ok: false,
          ...(normRel ? { relPath: normRel } : {}),
          ...(input.cellIndex !== undefined ? { cellIndex: input.cellIndex } : {}),
          sessionId,
          kernelId: kernel.id,
          policyBlocked: true,
          output: '',
          error: policy.reason,
          richOutputs: [],
          durationMs: 0,
        };
      }
    }

    const execReq: LabKernelExecutionRequest = {
      kernel,
      language,
      code: input.code,
      stateful: persistent,
      batch: false,
      blocking: true,
      sessionId,
      timeoutMs: input.timeoutMs,
    };
    const res = this.executor
      ? await this.executor(execReq)
      : await this.ptc.runSlice(execReq);

    const richOutputs = res.richOutputs ?? [];
    const outputs = buildOutputsFromExecution({
      ok: res.ok,
      stdout: res.stdout,
      stderr: res.stderr,
      output: res.output,
      error: res.error,
      executionCount: res.executionCount,
      richOutputs,
    });

    let updatedNotebook: LabNotebookDocument | undefined;
    let resolvedCellIndex = input.cellIndex;

    if (normRel) {
      const doc = this.vault.exists(normRel)
        ? this.openNotebook(normRel)
        : {
            filePath: normRel,
            nbformat: 4,
            nbformatMinor: 5,
            metadata: {},
            cells: [],
          };

      if (resolvedCellIndex === undefined) {
        resolvedCellIndex = doc.cells.length;
        doc.cells.push({
          cellType: 'code',
          source: input.code,
          executionCount: res.executionCount ?? null,
          outputs,
        });
      } else {
        if (!Number.isInteger(resolvedCellIndex) || resolvedCellIndex < 0 || resolvedCellIndex > doc.cells.length) {
          throw new Error(`Cell index out of range: ${resolvedCellIndex}`);
        }
        if (resolvedCellIndex === doc.cells.length) {
          doc.cells.push({
            cellType: 'code',
            source: input.code,
            executionCount: res.executionCount ?? null,
            outputs,
          });
        } else {
          const existing = doc.cells[resolvedCellIndex]!;
          doc.cells[resolvedCellIndex] = {
            ...existing,
            cellType: 'code',
            source: input.code,
            executionCount: res.executionCount ?? existing.executionCount ?? null,
            outputs,
          };
        }
      }

      const saved = this.saveNotebook(normRel, doc);
      updatedNotebook = saved.notebook;
    }

    this.store.recordTrace({
      source: 'notebook',
      toolName: 'lab.executeCell',
      sessionId,
      language,
      codeOrArgs: input.code,
      ok: res.ok,
      durationMs: res.durationMs,
      outputPreview: res.output,
      error: res.error,
      richOutputs,
      metadata: {
        ...(kernel ? { kernelId: kernel.id } : {}),
        ...(normRel ? { relPath: normRel } : {}),
        ...(resolvedCellIndex !== undefined ? { cellIndex: resolvedCellIndex } : {}),
        ...(res.executionCount !== undefined ? { executionCount: res.executionCount } : {}),
      },
    });

    return {
      ok: res.ok,
      ...(normRel ? { relPath: normRel } : {}),
      ...(resolvedCellIndex !== undefined ? { cellIndex: resolvedCellIndex } : {}),
      sessionId,
      ...(kernel ? { kernelId: kernel.id } : {}),
      executionCount: res.executionCount,
      output: res.output,
      stdout: res.stdout,
      stderr: res.stderr,
      error: res.error,
      richOutputs,
      durationMs: res.durationMs,
      kernelKind: res.kernelKind,
      ...(updatedNotebook ? { notebook: updatedNotebook } : {}),
    };
  }

  public exportTracesAsNotebook(
    input: LabExportTracesNotebookInput = {}
  ): LabExportTracesNotebookResult {
    const target: 'workspace' | 'product' = input.target === 'workspace' ? 'workspace' : 'product';
    const traces = this.store.listTraces({
      sessionId: input.sessionId,
      slotId: input.slotId,
      agentName: input.agentName,
      source: input.source,
      limit: input.limit ?? 200,
      order: 'asc',
    });

    const analytics = this.store.computeAnalytics({
      sessionId: input.sessionId,
      slotId: input.slotId,
      agentName: input.agentName,
      source: input.source,
    });

    const title = input.title?.trim() || 'UniLab Execution Trace Notebook';
    const filterParts = [
      input.sessionId ? `session=${input.sessionId}` : null,
      input.slotId ? `slot=${input.slotId}` : null,
      input.agentName ? `agent=${input.agentName}` : null,
      input.source ? `source=${input.source}` : null,
    ].filter(Boolean);

    const overviewMd = [
      `# ${title}`,
      '',
      `- Exported At: \`${new Date().toISOString()}\``,
      `- Scope: ${filterParts.length > 0 ? filterParts.join(', ') : 'all traces'}`,
      `- Total Calls: ${analytics.totalCalls} (Success: ${analytics.successCalls}, Errors: ${analytics.errorCalls}, Success Rate: ${(analytics.successRate * 100).toFixed(1)}%)`,
      `- Latency: avg=${analytics.avgDurationMs}ms, p50=${analytics.p50DurationMs}ms, p95=${analytics.p95DurationMs}ms`,
    ].join('\n');

    const cells: LabNotebookCell[] = [{ cellType: 'markdown', source: overviewMd }];
    for (const trace of traces) {
      cells.push(...traceToNotebookCells(trace));
    }

    const doc: LabNotebookDocument = {
      nbformat: 4,
      nbformatMinor: 5,
      metadata: {
        unilab: {
          title,
          exportedAt: Date.now(),
          traceCount: traces.length,
        },
      },
      cells,
    };

    const json = serializeNotebookJson(doc);
    const defaultName = `${slugifyTitle(title)}-traces-${Date.now()}.ipynb`;
    const rawOutPath = input.outRelPath?.trim() || defaultName;
    const normOutPath = normalizeNbRelPath(rawOutPath);

    if (target === 'workspace') {
      const written = this.vault.writeTextAtomic(normOutPath, json);
      return {
        target: 'workspace',
        outRelPath: written.relPath,
        traceCount: traces.length,
        cellCount: cells.length,
        contentHash: written.contentHash,
        absPath: path.join(this.vault.vaultRoot, written.relPath),
      };
    }

    const written = this.product.writeText(normOutPath, json);
    return {
      target: 'product',
      outRelPath: written.outRelPath,
      traceCount: traces.length,
      cellCount: cells.length,
      contentHash: written.contentHash,
      absPath: written.absPath,
    };
  }
}
