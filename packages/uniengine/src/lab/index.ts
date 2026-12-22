import * as crypto from 'node:crypto';
import type { EngineKernels } from '../kernels/index.js';
import type { ProductExportService } from '../product/index.js';
import type { MatrixRunner, PtcLanguage } from '../ptc/index.js';
import { LabNotebookService } from './notebook.js';
import { LabTraceStore, evaluateKernelBashPolicy } from './store.js';
import type {
  LabHealthResult,
  LabKernelExecutionRequest,
  LabKernelExecutor,
  LabPtcExecInput,
  LabPtcExecResult,
} from './types.js';

export * from './types.js';
export * from './store.js';
export * from './notebook.js';

export interface LabServiceDeps {
  kernels: EngineKernels;
  ptc: MatrixRunner;
  product: ProductExportService;
  executor?: LabKernelExecutor;
}

export class LabService {
  public readonly store: LabTraceStore;
  public readonly notebooks: LabNotebookService;
  public readonly kernels: EngineKernels;
  public readonly ptc: MatrixRunner;
  public readonly product: ProductExportService;
  private readonly executor?: LabKernelExecutor;

  constructor(deps: LabServiceDeps) {
    this.kernels = deps.kernels;
    this.ptc = deps.ptc;
    this.product = deps.product;
    this.executor = deps.executor;
    this.store = new LabTraceStore(deps.kernels.db);
    this.notebooks = new LabNotebookService({
      vault: deps.kernels.vault,
      ptc: deps.ptc,
      store: this.store,
      product: deps.product,
      executor: deps.executor,
    });
  }

  public async execPtc(input: LabPtcExecInput): Promise<LabPtcExecResult> {
    if (typeof input.code !== 'string') {
      throw new Error('lab.ptc.exec requires string `code`');
    }
    const kernel = input.kernelId
      ? this.store.getKernel(input.kernelId)
      : this.store.getKernel('python-default');
    if (input.kernelId && !kernel) {
      throw new Error(`Kernel not found: ${input.kernelId}`);
    }

    const rawLang = (input.language ?? kernel?.language ?? 'python').toLowerCase();
    const language: PtcLanguage =
      rawLang === 'node' || rawLang === 'bash' ? rawLang : 'python';

    const persistent = kernel ? kernel.persistentSession : (input.stateful ?? true);
    const effectiveStateful = persistent ? (input.stateful ?? true) : false;
    const effectiveSessionId = persistent
      ? (input.sessionId?.trim() || 'default')
      : `ephemeral:${kernel?.id ?? 'stateless'}:${Date.now().toString(36)}_${crypto.randomBytes(3).toString('hex')}`;

    if (kernel) {
      const policy = evaluateKernelBashPolicy(kernel, rawLang, input.code);
      if (!policy.allowed) {
        this.store.recordTrace({
          source: 'ptc',
          toolName: 'lab.ptc.exec',
          agentName: input.agentName,
          slotId: input.slotId,
          epochId: input.epochId,
          sessionId: effectiveSessionId,
          language,
          codeOrArgs: input.code,
          ok: false,
          durationMs: 0,
          error: policy.reason,
          metadata: {
            kernelId: kernel.id,
            policyBlocked: true,
          },
        });
        return {
          ok: false,
          output: '',
          error: policy.reason,
          sessionId: effectiveSessionId,
          kernelId: kernel.id,
          policyBlocked: true,
          durationMs: 0,
        };
      }
    }

    const execReq: LabKernelExecutionRequest = {
      kernel,
      language,
      code: input.code,
      stateful: effectiveStateful,
      batch: input.batch === true,
      blocking: true,
      sessionId: effectiveSessionId,
      timeoutMs: input.timeoutMs,
    };
    if (!this.executor) throw new Error('请通过 UniFlowEngine 提交固定修订的代码单元格');
    const result = await this.executor(execReq);

    try {
      this.store.recordTrace({
        source: 'ptc',
        toolName: 'lab.ptc.exec',
        agentName: input.agentName,
        slotId: input.slotId,
        epochId: input.epochId,
        sessionId: result.sessionId ?? effectiveSessionId,
        language,
        codeOrArgs: input.code,
        ok: result.ok,
        durationMs: result.durationMs,
        outputPreview: result.output,
        error: result.error,
        richOutputs: result.richOutputs,
        metadata: {
          ...(kernel ? { kernelId: kernel.id } : {}),
          persistentSession: persistent,
          kernelKind: result.kernelKind,
          executionCount: result.executionCount,
          variablesCount: result.variablesCount,
        },
      });
    } catch {
      // trace recording never blocks lab.ptc.exec
    }

    return {
      ...result,
      sessionId: result.sessionId ?? effectiveSessionId,
      ...(kernel ? { kernelId: kernel.id } : {}),
    };
  }

  public async health(): Promise<LabHealthResult> {
    const ptc = await this.ptc.health();
    const totalTraces = this.store.countTraces();
    const notebookCount = this.notebooks.listNotebooks().length;
    return {
      ok: true,
      ptc,
      totalTraces,
      notebookCount,
    };
  }
}

export * from './results.js'
