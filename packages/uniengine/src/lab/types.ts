import type {
  LabRichOutput,
  PtcLanguage,
  PtcRunnerHealthReport,
  PtcSliceExecutionResult,
} from '../ptc/index.js';

export type { LabRichOutput };

export type LabTraceSource = 'ptc' | 'agent_tool' | 'mcp' | 'notebook';

export interface LabToolTraceRecord {
  id: string;
  timestamp: number;
  source: LabTraceSource;
  toolName: string;
  agentName?: string;
  slotId?: string;
  epochId?: string;
  sessionId?: string;
  language?: string;
  codeOrArgs?: string;
  ok: boolean;
  durationMs: number;
  outputPreview?: string;
  error?: string;
  richOutputs?: LabRichOutput[];
  metadata?: Record<string, unknown>;
  createdAt: number;
}

export interface LabRecordTraceInput {
  id?: string;
  timestamp?: number;
  source: LabTraceSource;
  toolName: string;
  agentName?: string;
  slotId?: string;
  epochId?: string;
  sessionId?: string;
  language?: string;
  codeOrArgs?: string;
  ok: boolean;
  durationMs: number;
  outputPreview?: string;
  error?: string;
  richOutputs?: LabRichOutput[];
  metadata?: Record<string, unknown>;
  createdAt?: number;
}

export interface LabTraceFilter {
  source?: LabTraceSource;
  toolName?: string;
  agentName?: string;
  slotId?: string;
  epochId?: string;
  sessionId?: string;
  language?: string;
  ok?: boolean;
  sinceTs?: number;
  untilTs?: number;
  search?: string;
  limit?: number;
  offset?: number;
  order?: 'asc' | 'desc';
}

export interface LabToolBreakdown {
  toolName: string;
  totalCalls: number;
  successCalls: number;
  errorCalls: number;
  successRate: number;
  avgDurationMs: number;
  p95DurationMs: number;
}

export interface LabAgentBreakdown {
  agentName: string;
  totalCalls: number;
  successCalls: number;
  errorCalls: number;
  successRate: number;
  avgDurationMs: number;
}

export interface LabSourceBreakdown {
  source: LabTraceSource;
  totalCalls: number;
  successCalls: number;
  errorCalls: number;
  successRate: number;
  avgDurationMs: number;
}

export interface LabTimeSeriesBucket {
  bucketStartTs: number;
  label: string;
  totalCalls: number;
  errorCalls: number;
  avgDurationMs: number;
}

export interface LabAnalyticsReport {
  totalCalls: number;
  successCalls: number;
  errorCalls: number;
  successRate: number;
  avgDurationMs: number;
  p50DurationMs: number;
  p95DurationMs: number;
  byTool: LabToolBreakdown[];
  byAgent: LabAgentBreakdown[];
  bySource: LabSourceBreakdown[];
  timeSeries: LabTimeSeriesBucket[];
  slowestCalls: LabToolTraceRecord[];
  recentErrors: LabToolTraceRecord[];
}

export interface LabNotebookOutput {
  outputType: 'stream' | 'display_data' | 'execute_result' | 'error';
  name?: 'stdout' | 'stderr';
  text?: string;
  data?: Record<string, unknown>;
  metadata?: Record<string, unknown>;
  executionCount?: number | null;
  ename?: string;
  evalue?: string;
  traceback?: string[];
}

export interface LabNotebookCell {
  id?: string;
  cellType: 'code' | 'markdown' | 'raw';
  source: string;
  executionCount?: number | null;
  outputs?: LabNotebookOutput[];
  metadata?: Record<string, unknown>;
}

export interface LabNotebookDocument {
  filePath?: string;
  nbformat: number;
  nbformatMinor: number;
  metadata: Record<string, unknown>;
  cells: LabNotebookCell[];
}

export interface LabNotebookEntry {
  name: string;
  relPath: string;
  size?: number;
  mtimeMs?: number;
}

export interface LabExecuteCellInput {
  relPath?: string;
  sessionId?: string;
  kernelId?: string;
  cellIndex?: number;
  code: string;
  language?: PtcLanguage;
  timeoutMs?: number;
}

export interface LabExecuteCellResult {
  ok: boolean;
  relPath?: string;
  cellIndex?: number;
  sessionId: string;
  kernelId?: string;
  policyBlocked?: boolean;
  executionCount?: number;
  output: string;
  stdout?: string;
  stderr?: string;
  error?: string;
  richOutputs: LabRichOutput[];
  durationMs: number;
  kernelKind?: 'ipython-persistent' | 'subprocess';
  notebook?: LabNotebookDocument;
}

export interface LabKernelSpec {
  id: string;
  name: string;
  language: string;
  command: string;
  args: string[];
  cwd?: string;
  env?: Record<string, string>;
  enabled: boolean;
  persistentSession: boolean;
  allowBash: boolean;
  allowNetwork: boolean;
  allowFileWrite: boolean;
  builtin?: boolean;
  description?: string;
  createdAt: number;
  updatedAt: number;
}

export interface LabKernelUpsertInput {
  id: string;
  name: string;
  language: string;
  command: string;
  args?: string[];
  cwd?: string;
  env?: Record<string, string>;
  enabled?: boolean;
  persistentSession?: boolean;
  allowBash?: boolean;
  allowNetwork?: boolean;
  allowFileWrite?: boolean;
  description?: string;
}

export interface LabKernelExecutionRequest {
  kernel?: LabKernelSpec | null;
  language: PtcLanguage;
  code: string;
  stateful: boolean;
  batch: boolean;
  blocking: boolean;
  sessionId?: string;
  timeoutMs?: number;
}

export type LabKernelExecutor = (
  request: LabKernelExecutionRequest
) => Promise<PtcSliceExecutionResult>;

export interface LabPtcExecInput {
  code: string;
  language?: PtcLanguage;
  kernelId?: string;
  sessionId?: string;
  stateful?: boolean;
  batch?: boolean;
  timeoutMs?: number;
  agentName?: string;
  slotId?: string;
  epochId?: string;
}

export interface LabPtcExecResult {
  ok: boolean;
  output: string;
  error?: string;
  sessionId?: string;
  kernelId?: string;
  policyBlocked?: boolean;
  durationMs: number;
  richOutputs?: LabRichOutput[];
  executionCount?: number;
  kernelKind?: 'ipython-persistent' | 'subprocess';
  stdout?: string;
  stderr?: string;
  variablesCount?: number;
}

export interface LabChangeSeriesBucket {
  date: string;
  label: string;
  added: number;
  deleted: number;
  net: number;
  events: number;
}

export interface LabChangeSeriesReport {
  days: number;
  buckets: LabChangeSeriesBucket[];
  totals: {
    added: number;
    deleted: number;
    net: number;
  };
}

export interface LabExportTracesNotebookInput {
  sessionId?: string;
  slotId?: string;
  agentName?: string;
  source?: LabTraceSource;
  outRelPath?: string;
  target?: 'workspace' | 'product';
  title?: string;
  limit?: number;
}

export interface LabExportTracesNotebookResult {
  target: 'workspace' | 'product';
  outRelPath: string;
  traceCount: number;
  cellCount: number;
  contentHash?: string;
  absPath?: string;
}

export interface LabHealthResult {
  ok: boolean;
  ptc: PtcRunnerHealthReport;
  totalTraces: number;
  notebookCount: number;
}
