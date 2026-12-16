/**
 * UniEngine Gateway - Extended UniLab RPC namespaces:
 * - `lab.kernels.list`, `lab.kernels.get`, `lab.kernels.upsert`, `lab.kernels.delete`
 * - `lab.analytics.changeSeries`
 * - `lab.ptc.exec`
 */
import type {
  LabChangeSeriesReport,
  LabKernelSpec,
  LabKernelUpsertInput,
  LabPtcExecInput,
  LabPtcExecResult,
} from '../lab/index.js';
import type { PtcLanguage } from '../ptc/index.js';
import { GatewayError, type UniGateway } from './index.js';

function reqStr(p: Record<string, unknown>, key: string): string {
  const v = p[key];
  if (typeof v === 'string' && v.trim().length > 0) return v.trim();
  throw GatewayError.invalidParams(`Parameter \`${key}\` must be a non-empty string`);
}

function optStr(p: Record<string, unknown>, key: string): string | undefined {
  const v = p[key];
  if (v === undefined || v === null) return undefined;
  if (typeof v !== 'string') {
    throw GatewayError.invalidParams(`Parameter \`${key}\` must be a string`);
  }
  const trimmed = v.trim();
  return trimmed.length > 0 ? trimmed : undefined;
}

function optNum(p: Record<string, unknown>, key: string): number | undefined {
  const v = p[key];
  if (v === undefined || v === null) return undefined;
  if (typeof v !== 'number' || !Number.isFinite(v)) {
    throw GatewayError.invalidParams(`Parameter \`${key}\` must be a finite number`);
  }
  return v;
}

function optBool(p: Record<string, unknown>, key: string): boolean | undefined {
  const v = p[key];
  if (v === undefined || v === null) return undefined;
  if (typeof v !== 'boolean') {
    throw GatewayError.invalidParams(`Parameter \`${key}\` must be a boolean`);
  }
  return v;
}

function mapErr(e: unknown): GatewayError {
  if (e instanceof GatewayError) return e;
  const msg = e instanceof Error ? e.message : String(e);
  if (/not found/i.test(msg)) return GatewayError.notFound(msg);
  if (/invalid|must|cannot delete builtin/i.test(msg)) return GatewayError.invalidParams(msg);
  return GatewayError.internal(msg);
}

export function mountLabExtendedNamespaces(gateway: UniGateway): void {
  gateway.registerNamespace('lab.kernels', {
    list: async (): Promise<{ kernels: LabKernelSpec[] }> => {
      try {
        return { kernels: gateway.services.lab!.store.listKernels() };
      } catch (e) {
        throw mapErr(e);
      }
    },
    get: async (p): Promise<{ kernel: LabKernelSpec | null }> => {
      const id = reqStr(p, 'id');
      try {
        return { kernel: gateway.services.lab!.store.getKernel(id) };
      } catch (e) {
        throw mapErr(e);
      }
    },
    upsert: async (p): Promise<{ kernel: LabKernelSpec }> => {
      const rawArgs = p.args;
      let args: string[] | undefined;
      if (rawArgs !== undefined) {
        if (!Array.isArray(rawArgs)) {
          throw GatewayError.invalidParams('Parameter `args` must be a string array');
        }
        args = rawArgs.map((a) => String(a));
      }
      let env: Record<string, string> | undefined;
      if (p.env !== undefined && p.env !== null) {
        if (typeof p.env !== 'object' || Array.isArray(p.env)) {
          throw GatewayError.invalidParams('Parameter `env` must be an object');
        }
        env = {};
        for (const [k, v] of Object.entries(p.env as Record<string, unknown>)) {
          env[k] = String(v);
        }
      }
      const input: LabKernelUpsertInput = {
        id: reqStr(p, 'id'),
        name: reqStr(p, 'name'),
        language: reqStr(p, 'language'),
        command: reqStr(p, 'command'),
        args,
        cwd: optStr(p, 'cwd'),
        env,
        persistentSession: optBool(p, 'persistentSession'),
        allowBash: optBool(p, 'allowBash'),
        allowNetwork: optBool(p, 'allowNetwork'),
        allowFileWrite: optBool(p, 'allowFileWrite'),
        description: optStr(p, 'description'),
      };
      try {
        return { kernel: gateway.services.lab!.store.upsertKernel(input) };
      } catch (e) {
        throw mapErr(e);
      }
    },
    delete: async (p): Promise<{ deleted: boolean; id: string }> => {
      const id = reqStr(p, 'id');
      try {
        return gateway.services.lab!.store.deleteKernel(id);
      } catch (e) {
        throw mapErr(e);
      }
    },
  });

  gateway.registerNamespace('lab.analytics', {
    changeSeries: async (p): Promise<LabChangeSeriesReport> => {
      const days = optNum(p, 'days');
      try {
        return gateway.services.lab!.store.computeChangeSeries(days);
      } catch (e) {
        throw mapErr(e);
      }
    },
  });

  gateway.registerNamespace('lab.ptc', {
    exec: async (p): Promise<LabPtcExecResult> => {
      if (typeof p.code !== 'string') {
        throw GatewayError.invalidParams('Parameter `code` must be a string');
      }
      const rawLang = optStr(p, 'language');
      const language =
        rawLang === 'python' || rawLang === 'node' || rawLang === 'bash'
          ? (rawLang as PtcLanguage)
          : undefined;
      const input: LabPtcExecInput = {
        code: p.code,
        language,
        kernelId: optStr(p, 'kernelId'),
        sessionId: optStr(p, 'sessionId'),
        stateful: optBool(p, 'stateful'),
        batch: optBool(p, 'batch'),
        timeoutMs: optNum(p, 'timeoutMs'),
        agentName: optStr(p, 'agentName'),
        slotId: optStr(p, 'slotId'),
        epochId: optStr(p, 'epochId'),
      };
      try {
        return await gateway.services.lab!.execPtc(input);
      } catch (e) {
        throw mapErr(e);
      }
    },
  });
}
