/**
 * UniEngine Gateway — UniChem (`chem.*`) RPC namespace mount.
 *
 * Mounted methods (ns = 'chem'):
 * - samples.list
 * - samples.get
 * - parse
 * - emit
 * - analyze
 * - measure
 * - transform.supercell
 */
import {
  analyzeStructure,
  emitStructure,
  expandBoundary,
  getChemSampleStructure,
  listChemSamples,
  makeSupercell,
  measureGeometry,
  parseStructure,
  type AtomicStructureIR,
  type BoundaryRange,
  type ChemFormat,
  type DisplayAtom,
  type LatticePlaneSpec,
} from '../chem/index.js';
import { GatewayError, type UniGateway } from './index.js';

function reqStr(p: Record<string, unknown>, key: string): string {
  const v = p[key];
  if (typeof v !== 'string' || v.trim().length === 0) {
    throw GatewayError.invalidParams(`Parameter \`${key}\` must be a non-empty string`);
  }
  return v;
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

function parseOptionalFormat(raw: unknown): ChemFormat | undefined {
  if (raw === undefined || raw === null) return undefined;
  if (raw === 'cif' || raw === 'poscar' || raw === 'xyz') return raw;
  throw GatewayError.invalidParams(`Invalid chem format: ${String(raw)} (expected 'cif' | 'poscar' | 'xyz')`);
}

function parseRequiredStructure(p: Record<string, unknown>): AtomicStructureIR {
  const raw = p.structure;
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    throw GatewayError.invalidParams('Parameter `structure` must be an AtomicStructureIR object');
  }
  const s = raw as Partial<AtomicStructureIR>;
  if (s.kind !== 'unichem.structure' || !Array.isArray(s.sites)) {
    throw GatewayError.invalidParams('Invalid AtomicStructureIR payload');
  }
  return s as AtomicStructureIR;
}

function parseOptionalBoundary(raw: unknown): Partial<BoundaryRange> | undefined {
  if (raw === undefined || raw === null) return undefined;
  if (typeof raw !== 'object' || Array.isArray(raw)) {
    throw GatewayError.invalidParams('Parameter `boundary` must be an object');
  }
  return raw as Partial<BoundaryRange>;
}

function parseOptionalPlanes(raw: unknown): LatticePlaneSpec[] | undefined {
  if (raw === undefined || raw === null) return undefined;
  if (!Array.isArray(raw)) {
    throw GatewayError.invalidParams('Parameter `planes` must be an array');
  }
  return raw as LatticePlaneSpec[];
}

function mapChemError(err: unknown): GatewayError {
  if (err instanceof GatewayError) return err;
  const msg = err instanceof Error ? err.message : String(err);
  return GatewayError.invalidParams(msg);
}

export function mountChemNamespace(gateway: UniGateway): void {
  gateway.registerNamespace('chem', {
    'samples.list': async () => {
      return { samples: listChemSamples() };
    },

    'samples.get': async (p) => {
      const id = reqStr(p, 'id').trim();
      const structure = getChemSampleStructure(id);
      if (!structure) {
        throw GatewayError.notFound(`Unknown chem sample id: "${id}"`);
      }
      const analysis = analyzeStructure(structure);
      return { structure, analysis };
    },

    parse: async (p) => {
      const fileName = typeof p.fileName === 'string' && p.fileName.trim() ? p.fileName.trim() : 'structure.cif';
      const content = reqStr(p, 'content');
      const format = parseOptionalFormat(p.format);
      const boundary = parseOptionalBoundary(p.boundary);
      const bondFactor = optNum(p, 'bondFactor');
      const planes = parseOptionalPlanes(p.planes);
      try {
        const structure = parseStructure(content, fileName, format);
        const analysis = analyzeStructure(structure, { boundary, bondFactor, planes });
        return { structure, analysis };
      } catch (e) {
        throw mapChemError(e);
      }
    },

    emit: async (p) => {
      const structure = parseRequiredStructure(p);
      const format = parseOptionalFormat(p.format);
      if (!format) {
        throw GatewayError.invalidParams("Parameter `format` is required ('cif' | 'poscar' | 'xyz')");
      }
      try {
        return emitStructure(structure, format);
      } catch (e) {
        throw mapChemError(e);
      }
    },

    analyze: async (p) => {
      const structure = parseRequiredStructure(p);
      const bondFactor = optNum(p, 'bondFactor');
      const boundary = parseOptionalBoundary(p.boundary);
      const planes = parseOptionalPlanes(p.planes);
      const xrdWavelength = optNum(p, 'xrdWavelength');
      const xrdTwoThetaMax = optNum(p, 'xrdTwoThetaMax');
      try {
        const analysis = analyzeStructure(structure, {
          bondFactor,
          boundary,
          planes,
          xrdWavelength,
          xrdTwoThetaMax,
        });
        return { analysis };
      } catch (e) {
        throw mapChemError(e);
      }
    },

    measure: async (p) => {
      const structure = parseRequiredStructure(p);
      const rawIndices = p.atomIndices;
      if (!Array.isArray(rawIndices) || rawIndices.length < 1 || rawIndices.length > 4) {
        throw GatewayError.invalidParams('Parameter `atomIndices` must be an array of 1 to 4 integers');
      }
      const atomIndices = rawIndices.map((v) => {
        if (typeof v !== 'number' || !Number.isInteger(v) || v < 0) {
          throw GatewayError.invalidParams(`Invalid atom index: ${String(v)}`);
        }
        return v;
      });
      const usePbc = optBool(p, 'usePbc') ?? true;
      const displayAtoms: DisplayAtom[] = Array.isArray(p.displayAtoms)
        ? (p.displayAtoms as DisplayAtom[])
        : expandBoundary(structure);
      try {
        const measurement = measureGeometry(displayAtoms, structure, atomIndices, usePbc);
        return { measurement };
      } catch (e) {
        throw mapChemError(e);
      }
    },

    'transform.supercell': async (p) => {
      const structure = parseRequiredStructure(p);
      const na = optNum(p, 'na') ?? 1;
      const nb = optNum(p, 'nb') ?? 1;
      const nc = optNum(p, 'nc') ?? 1;
      if (na < 1 || nb < 1 || nc < 1 || na * nb * nc > 64) {
        throw GatewayError.invalidParams('Supercell dimensions must be >= 1 and na*nb*nc <= 64');
      }
      const boundary = parseOptionalBoundary(p.boundary);
      const bondFactor = optNum(p, 'bondFactor');
      try {
        const nextStructure = makeSupercell(structure, na, nb, nc);
        const analysis = analyzeStructure(nextStructure, { boundary, bondFactor });
        return { structure: nextStructure, analysis };
      } catch (e) {
        throw mapChemError(e);
      }
    },
  });
}
