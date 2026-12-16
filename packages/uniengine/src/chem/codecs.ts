/**
 * UniChem — Multi-Format Codecs (CIF, VASP POSCAR/CONTCAR, XYZ / Extended XYZ)
 * and Built-In Classic Crystal Samples.
 *
 * Pure zero-dependency TypeScript (NO node:fs, NO fetch, NO eval/new Function).
 */
import { computeFormula, normalizeElementSymbol } from './elements.js';
import {
  cartToFract,
  computeDensity,
  detMat3,
  fractToCart,
  invertMat3,
  latticeFromParams,
  paramsFromMatrix,
  wrapFract,
} from './geometry.js';
import type {
  AtomicStructureIR,
  AtomSite,
  ChemFormat,
  ChemSampleMeta,
  LatticeParams,
  Mat3,
  Vec3,
} from './types.js';

// ---------- Safe Affine Symmetry Expression Evaluator (No eval) ----------

function parseNumericToken(raw: string): number {
  const s = raw.trim();
  if (!s || s === '+') return 1;
  if (s === '-') return -1;
  const slashIdx = s.indexOf('/');
  if (slashIdx >= 0) {
    const num = Number(s.slice(0, slashIdx));
    const den = Number(s.slice(slashIdx + 1));
    if (Number.isFinite(num) && Number.isFinite(den) && Math.abs(den) > 1e-12) {
      return num / den;
    }
    return 0;
  }
  const val = Number(s);
  return Number.isFinite(val) ? val : 0;
}

/**
 * Evaluate a single CIF symmetry coordinate expression such as
 * "x", "-x+1/2", "1/2-y", "x-y+2/3", "0.5+z" safely without eval.
 */
export function evaluateSymmetryExpr(expr: string, x: number, y: number, z: number): number {
  const compact = expr.replace(/\s+/g, '').toLowerCase();
  if (!compact) return 0;

  // Split into signed terms: e.g. "-x+1/2-y" -> ["-x", "+1/2", "-y"]
  const terms: string[] = [];
  let start = 0;
  for (let i = 1; i < compact.length; i++) {
    const ch = compact[i];
    if (ch === '+' || ch === '-') {
      terms.push(compact.slice(start, i));
      start = i;
    }
  }
  terms.push(compact.slice(start));

  let sum = 0;
  for (const term of terms) {
    if (!term) continue;
    const last = term[term.length - 1];
    if (last === 'x' || last === 'y' || last === 'z') {
      let coeffStr = term.slice(0, -1);
      if (coeffStr.endsWith('*')) coeffStr = coeffStr.slice(0, -1);
      const coeff = parseNumericToken(coeffStr);
      const coord = last === 'x' ? x : last === 'y' ? y : z;
      sum += coeff * coord;
    } else {
      sum += parseNumericToken(term);
    }
  }
  return sum;
}

export function applySymmetryOp(op: string, fract: Vec3): Vec3 {
  const parts = op.split(',');
  if (parts.length !== 3) {
    return [fract[0], fract[1], fract[2]];
  }
  return [
    evaluateSymmetryExpr(parts[0], fract[0], fract[1], fract[2]),
    evaluateSymmetryExpr(parts[1], fract[0], fract[1], fract[2]),
    evaluateSymmetryExpr(parts[2], fract[0], fract[1], fract[2]),
  ];
}

function periodicFractClose(a: Vec3, b: Vec3, tol = 1e-3): boolean {
  for (let i = 0; i < 3; i++) {
    let diff = Math.abs(a[i] - b[i]);
    diff = diff - Math.floor(diff);
    if (diff > 0.5) diff = 1 - diff;
    if (diff > tol) return false;
  }
  return true;
}

// ---------- CIF Tokenizer & Parser ----------

function stripCifUncertainty(raw: string): number {
  const cleaned = raw.trim().replace(/\([^)]*\)/g, '');
  const val = Number(cleaned);
  return Number.isFinite(val) ? val : NaN;
}

/**
 * Tokenize a CIF file into strings while preserving quoted values and semicolon blocks.
 */
function tokenizeCif(content: string): string[] {
  const tokens: string[] = [];
  const lines = content.replace(/\r\n/g, '\n').replace(/\r/g, '\n').split('\n');

  let inSemiBlock = false;
  let semiBuf: string[] = [];

  for (const line of lines) {
    if (inSemiBlock) {
      if (line.startsWith(';')) {
        tokens.push(semiBuf.join('\n').trim());
        semiBuf = [];
        inSemiBlock = false;
      } else {
        semiBuf.push(line);
      }
      continue;
    }

    if (line.startsWith(';')) {
      inSemiBlock = true;
      semiBuf = [line.slice(1)];
      continue;
    }

    let i = 0;
    const len = line.length;
    while (i < len) {
      while (i < len && (line[i] === ' ' || line[i] === '\t')) i++;
      if (i >= len || line[i] === '#') break;

      const ch = line[i];
      if (ch === "'" || ch === '"') {
        const quote = ch;
        i++;
        const start = i;
        while (i < len) {
          if (
            line[i] === quote &&
            (i + 1 >= len || line[i + 1] === ' ' || line[i + 1] === '\t')
          ) {
            break;
          }
          i++;
        }
        tokens.push(line.slice(start, i));
        if (i < len && line[i] === quote) i++;
      } else {
        const start = i;
        while (i < len && line[i] !== ' ' && line[i] !== '\t') i++;
        tokens.push(line.slice(start, i));
      }
    }
  }

  return tokens;
}

export function parseCif(content: string, name = 'structure.cif'): AtomicStructureIR {
  const tokens = tokenizeCif(content);
  const scalars = new Map<string, string>();
  const loops: Array<{ headers: string[]; rows: string[][] }> = [];

  let i = 0;
  while (i < tokens.length) {
    const tok = tokens[i];
    const lower = tok.toLowerCase();

    if (lower === 'loop_') {
      i++;
      const headers: string[] = [];
      while (i < tokens.length && tokens[i].startsWith('_')) {
        headers.push(tokens[i].toLowerCase());
        i++;
      }
      const cols = headers.length;
      const values: string[] = [];
      while (i < tokens.length) {
        const cur = tokens[i];
        const curLower = cur.toLowerCase();
        if (
          curLower === 'loop_' ||
          curLower.startsWith('data_') ||
          curLower === 'stop_' ||
          curLower === 'global_' ||
          cur.startsWith('_')
        ) {
          break;
        }
        values.push(cur);
        i++;
      }
      const rows: string[][] = [];
      if (cols > 0) {
        for (let r = 0; r + cols <= values.length; r += cols) {
          rows.push(values.slice(r, r + cols));
        }
      }
      loops.push({ headers, rows });
      continue;
    }

    if (tok.startsWith('_')) {
      const key = lower;
      if (i + 1 < tokens.length) {
        scalars.set(key, tokens[i + 1]);
        i += 2;
      } else {
        i += 1;
      }
      continue;
    }

    i += 1;
  }

  const a = stripCifUncertainty(scalars.get('_cell_length_a') ?? '');
  const b = stripCifUncertainty(scalars.get('_cell_length_b') ?? '');
  const c = stripCifUncertainty(scalars.get('_cell_length_c') ?? '');
  const alpha = stripCifUncertainty(scalars.get('_cell_angle_alpha') ?? '90');
  const beta = stripCifUncertainty(scalars.get('_cell_angle_beta') ?? '90');
  const gamma = stripCifUncertainty(scalars.get('_cell_angle_gamma') ?? '90');

  let lattice: LatticeParams | null = null;
  if (
    Number.isFinite(a) && a > 0 &&
    Number.isFinite(b) && b > 0 &&
    Number.isFinite(c) && c > 0
  ) {
    lattice = latticeFromParams(
      a,
      b,
      c,
      Number.isFinite(alpha) ? alpha : 90,
      Number.isFinite(beta) ? beta : 90,
      Number.isFinite(gamma) ? gamma : 90
    );
  }

  const spaceGroup =
    scalars.get('_symmetry_space_group_name_h-m') ??
    scalars.get('_space_group_name_h-m_alt') ??
    scalars.get('_space_group_name_hall') ??
    'P 1';

  // Extract symmetry operations
  const symOps: string[] = [];
  for (const loop of loops) {
    const symIdx = loop.headers.findIndex(
      (h) =>
        h === '_symmetry_equiv_pos_as_xyz' ||
        h === '_space_group_symop_operation_xyz'
    );
    if (symIdx >= 0) {
      for (const row of loop.rows) {
        const op = row[symIdx]?.trim();
        if (op) symOps.push(op);
      }
    }
  }
  if (symOps.length === 0) {
    symOps.push('x, y, z');
  }

  // Extract asymmetric unit atom sites
  interface RawAsymSite {
    label: string;
    element: string;
    fract: Vec3;
    occupancy?: number;
  }
  const asymSites: RawAsymSite[] = [];
  for (const loop of loops) {
    const fxIdx = loop.headers.indexOf('_atom_site_fract_x');
    const fyIdx = loop.headers.indexOf('_atom_site_fract_y');
    const fzIdx = loop.headers.indexOf('_atom_site_fract_z');
    if (fxIdx < 0 || fyIdx < 0 || fzIdx < 0) continue;

    const labelIdx = loop.headers.indexOf('_atom_site_label');
    const typeIdx = loop.headers.indexOf('_atom_site_type_symbol');
    const occIdx = loop.headers.indexOf('_atom_site_occupancy');

    for (const row of loop.rows) {
      const fx = stripCifUncertainty(row[fxIdx] ?? '');
      const fy = stripCifUncertainty(row[fyIdx] ?? '');
      const fz = stripCifUncertainty(row[fzIdx] ?? '');
      if (!Number.isFinite(fx) || !Number.isFinite(fy) || !Number.isFinite(fz)) continue;

      const label = (labelIdx >= 0 ? row[labelIdx] : undefined) || `Atom${asymSites.length + 1}`;
      const rawEl = (typeIdx >= 0 ? row[typeIdx] : undefined) || label;
      const element = normalizeElementSymbol(rawEl);
      const occRaw = occIdx >= 0 ? stripCifUncertainty(row[occIdx] ?? '') : NaN;
      asymSites.push({
        label,
        element,
        fract: [fx, fy, fz],
        ...(Number.isFinite(occRaw) ? { occupancy: occRaw } : {}),
      });
    }
  }

  // Expand asymmetric unit into full unit cell via symmetry operations & deduplicate
  const sites: AtomSite[] = [];
  for (const asym of asymSites) {
    for (const op of symOps) {
      const transformed = wrapFract(applySymmetryOp(op, asym.fract));
      const duplicate = sites.some(
        (existing) =>
          existing.element === asym.element &&
          periodicFractClose(existing.fract, transformed, 1e-3)
      );
      if (duplicate) continue;

      const cart: Vec3 = lattice
        ? fractToCart(transformed, lattice.matrix)
        : [transformed[0], transformed[1], transformed[2]];
      sites.push({
        id: `site_${sites.length + 1}`,
        label: asym.label,
        element: asym.element,
        fract: transformed,
        cart,
        ...(asym.occupancy !== undefined ? { occupancy: asym.occupancy } : {}),
      });
    }
  }

  const formula = computeFormula(sites);
  const densityGcm3 = computeDensity(sites, lattice);

  return {
    kind: 'unichem.structure',
    schemaVersion: 1,
    name,
    sourceFormat: 'cif',
    formula,
    spaceGroup: spaceGroup.trim() || 'P 1',
    pbc: lattice ? [true, true, true] : [false, false, false],
    lattice,
    sites,
    densityGcm3,
  };
}

// ---------- VASP POSCAR / CONTCAR Parser ----------

export function parsePoscar(content: string, name = 'POSCAR'): AtomicStructureIR {
  const lines = content
    .replace(/\r\n/g, '\n')
    .replace(/\r/g, '\n')
    .split('\n');

  if (lines.length < 8) {
    throw new Error('POSCAR content is too short (expected at least 8 lines)');
  }

  const comment = lines[0].trim();
  const rawScale = Number(lines[1].trim().split(/\s+/)[0]);
  if (!Number.isFinite(rawScale) || rawScale === 0) {
    throw new Error(`Invalid POSCAR scale factor: "${lines[1]}"`);
  }

  const parseVec3 = (line: string): Vec3 => {
    const parts = line.trim().split(/\s+/).map(Number);
    if (parts.length < 3 || parts.slice(0, 3).some((n) => !Number.isFinite(n))) {
      throw new Error(`Invalid POSCAR vector line: "${line}"`);
    }
    return [parts[0], parts[1], parts[2]];
  };

  const rawMatrix: Mat3 = [
    parseVec3(lines[2]),
    parseVec3(lines[3]),
    parseVec3(lines[4]),
  ];

  // Negative scale factor in VASP specifies target total cell volume
  let scale = rawScale;
  if (rawScale < 0) {
    const rawVol = Math.abs(detMat3(rawMatrix));
    if (rawVol <= 1e-12) {
      throw new Error('POSCAR lattice matrix has zero volume');
    }
    scale = Math.cbrt(Math.abs(rawScale) / rawVol);
  }

  const scaledMatrix: Mat3 = [
    [rawMatrix[0][0] * scale, rawMatrix[0][1] * scale, rawMatrix[0][2] * scale],
    [rawMatrix[1][0] * scale, rawMatrix[1][1] * scale, rawMatrix[1][2] * scale],
    [rawMatrix[2][0] * scale, rawMatrix[2][1] * scale, rawMatrix[2][2] * scale],
  ];
  const lattice = paramsFromMatrix(scaledMatrix);
  const invMatrix = invertMat3(lattice.matrix);

  // Detect VASP 5 (element symbols on line 5) vs VASP 4 (counts on line 5)
  let lineIdx = 5;
  const line5Tokens = lines[lineIdx].trim().split(/\s+/).filter(Boolean);
  const line5AllNumbers = line5Tokens.every((t) => /^\d+$/.test(t));

  let symbols: string[];
  let counts: number[];
  if (line5AllNumbers) {
    // VASP 4: fallback element names from comment line or generic X1, X2...
    counts = line5Tokens.map((t) => Number(t));
    const commentTokens = comment.split(/\s+/).filter((t) => /^[A-Za-z]{1,2}$/.test(t));
    symbols = counts.map((_, idx) =>
      commentTokens[idx] ? normalizeElementSymbol(commentTokens[idx]) : `X`
    );
    lineIdx += 1;
  } else {
    symbols = line5Tokens.map((t) => normalizeElementSymbol(t));
    lineIdx += 1;
    counts = (lines[lineIdx] ?? '')
      .trim()
      .split(/\s+/)
      .filter(Boolean)
      .map((t) => Number(t));
    lineIdx += 1;
  }

  if (counts.length !== symbols.length || counts.some((c) => !Number.isFinite(c) || c < 0)) {
    throw new Error('POSCAR element symbols and atom counts mismatch');
  }

  // Optional Selective dynamics
  let selectiveDynamics = false;
  const maybeSel = (lines[lineIdx] ?? '').trim();
  if (/^[Ss]/.test(maybeSel)) {
    selectiveDynamics = true;
    lineIdx += 1;
  }

  // Coordinate mode: Direct vs Cartesian
  const modeLine = (lines[lineIdx] ?? '').trim();
  const isCartesian = /^[CcKk]/.test(modeLine);
  lineIdx += 1;

  const sites: AtomSite[] = [];
  const elementCounts = new Map<string, number>();

  for (let sp = 0; sp < symbols.length; sp++) {
    const el = symbols[sp];
    const count = counts[sp];
    for (let k = 0; k < count; k++) {
      const coordLine = (lines[lineIdx] ?? '').trim();
      lineIdx += 1;
      if (!coordLine) {
        throw new Error(`Unexpected EOF reading POSCAR atom coordinates at site ${sites.length + 1}`);
      }
      const parts = coordLine.split(/\s+/);
      const v0 = Number(parts[0]);
      const v1 = Number(parts[1]);
      const v2 = Number(parts[2]);
      if (!Number.isFinite(v0) || !Number.isFinite(v1) || !Number.isFinite(v2)) {
        throw new Error(`Invalid POSCAR coordinate line: "${coordLine}"`);
      }

      let fract: Vec3;
      let cart: Vec3;
      if (isCartesian) {
        cart = [v0 * scale, v1 * scale, v2 * scale];
        fract = wrapFract(cartToFract(cart, invMatrix));
        cart = fractToCart(fract, lattice.matrix);
      } else {
        fract = wrapFract([v0, v1, v2]);
        cart = fractToCart(fract, lattice.matrix);
      }

      const sd: [boolean, boolean, boolean] | undefined =
        selectiveDynamics && parts.length >= 6
          ? [parts[3].toUpperCase() === 'T', parts[4].toUpperCase() === 'T', parts[5].toUpperCase() === 'T']
          : undefined;

      const idxForEl = (elementCounts.get(el) ?? 0) + 1;
      elementCounts.set(el, idxForEl);
      sites.push({
        id: `site_${sites.length + 1}`,
        label: `${el}${idxForEl}`,
        element: el,
        fract,
        cart,
        ...(sd ? { selectiveDynamics: sd } : {}),
      });
    }
  }

  return {
    kind: 'unichem.structure',
    schemaVersion: 1,
    name,
    sourceFormat: 'poscar',
    formula: computeFormula(sites),
    spaceGroup: 'P 1',
    pbc: [true, true, true],
    lattice,
    sites,
    densityGcm3: computeDensity(sites, lattice),
    ...(comment ? { comment } : {}),
  };
}

// ---------- XYZ / Extended XYZ Parser ----------

export function parseXyz(content: string, name = 'structure.xyz'): AtomicStructureIR {
  const lines = content
    .replace(/\r\n/g, '\n')
    .replace(/\r/g, '\n')
    .split('\n');

  const countLine = (lines[0] ?? '').trim();
  const atomCount = Number(countLine);
  if (!Number.isInteger(atomCount) || atomCount < 0) {
    throw new Error(`Invalid XYZ atom count on line 1: "${countLine}"`);
  }

  const comment = (lines[1] ?? '').trim();
  let lattice: LatticeParams | null = null;
  let invMatrix: Mat3 | null = null;

  const latticeMatch = comment.match(/Lattice\s*=\s*"([^"]+)"/i);
  if (latticeMatch) {
    const nums = latticeMatch[1].trim().split(/\s+/).map(Number);
    if (nums.length === 9 && nums.every((n) => Number.isFinite(n))) {
      const mat: Mat3 = [
        [nums[0], nums[1], nums[2]],
        [nums[3], nums[4], nums[5]],
        [nums[6], nums[7], nums[8]],
      ];
      if (Math.abs(detMat3(mat)) > 1e-9) {
        lattice = paramsFromMatrix(mat);
        invMatrix = invertMat3(lattice.matrix);
      }
    }
  }

  const sites: AtomSite[] = [];
  const elementCounts = new Map<string, number>();

  for (let i = 0; i < atomCount; i++) {
    const rawLine = (lines[2 + i] ?? '').trim();
    if (!rawLine) break;
    const parts = rawLine.split(/\s+/);
    if (parts.length < 4) continue;
    const el = normalizeElementSymbol(parts[0]);
    const x = Number(parts[1]);
    const y = Number(parts[2]);
    const z = Number(parts[3]);
    if (!Number.isFinite(x) || !Number.isFinite(y) || !Number.isFinite(z)) continue;

    const cart: Vec3 = [x, y, z];
    const fract: Vec3 = invMatrix ? cartToFract(cart, invMatrix) : [x, y, z];

    const idxForEl = (elementCounts.get(el) ?? 0) + 1;
    elementCounts.set(el, idxForEl);
    sites.push({
      id: `site_${sites.length + 1}`,
      label: `${el}${idxForEl}`,
      element: el,
      fract,
      cart,
    });
  }

  return {
    kind: 'unichem.structure',
    schemaVersion: 1,
    name,
    sourceFormat: 'xyz',
    formula: computeFormula(sites),
    spaceGroup: lattice ? 'P 1' : 'Molecule',
    pbc: lattice ? [true, true, true] : [false, false, false],
    lattice,
    sites,
    densityGcm3: computeDensity(sites, lattice),
    ...(comment ? { comment } : {}),
  };
}

// ---------- Format Detection & Dispatch ----------

export function detectChemFormat(fileName: string, content?: string): ChemFormat {
  const lower = fileName.trim().toLowerCase();
  if (lower.endsWith('.cif')) return 'cif';
  if (lower.endsWith('.xyz') || lower.endsWith('.extxyz')) return 'xyz';
  if (
    lower.endsWith('.vasp') ||
    lower.endsWith('.poscar') ||
    lower.endsWith('.contcar') ||
    lower === 'poscar' ||
    lower === 'contcar' ||
    lower.includes('poscar') ||
    lower.includes('contcar')
  ) {
    return 'poscar';
  }
  if (content) {
    if (/_cell_length_a|_atom_site_fract_x/i.test(content)) return 'cif';
    const firstLine = content.trim().split(/\r?\n/)[0]?.trim() ?? '';
    if (/^\d+$/.test(firstLine)) return 'xyz';
  }
  return 'poscar';
}

export function parseStructure(
  content: string,
  fileName = 'structure.cif',
  format?: ChemFormat
): AtomicStructureIR {
  const fmt = format ?? detectChemFormat(fileName, content);
  if (fmt === 'cif') return parseCif(content, fileName);
  if (fmt === 'poscar') return parsePoscar(content, fileName);
  return parseXyz(content, fileName);
}

// ---------- Multi-Format Emitters ----------

export function emitCif(structure: AtomicStructureIR): string {
  const safeName = structure.name.replace(/[^A-Za-z0-9_-]/g, '_') || 'unichem_structure';
  const lines: string[] = [
    `# Generated by UniChem (Union OS)`,
    `data_${safeName}`,
    `_chemical_formula_sum '${structure.formula}'`,
  ];

  if (structure.lattice) {
    const l = structure.lattice;
    lines.push(
      `_cell_length_a    ${l.a.toFixed(6)}`,
      `_cell_length_b    ${l.b.toFixed(6)}`,
      `_cell_length_c    ${l.c.toFixed(6)}`,
      `_cell_angle_alpha ${l.alpha.toFixed(4)}`,
      `_cell_angle_beta  ${l.beta.toFixed(4)}`,
      `_cell_angle_gamma ${l.gamma.toFixed(4)}`,
      `_cell_volume      ${l.volume.toFixed(6)}`
    );
  }

  lines.push(
    `_symmetry_space_group_name_H-M 'P 1'`,
    `loop_`,
    `  _symmetry_equiv_pos_as_xyz`,
    `  'x, y, z'`,
    `loop_`,
    `  _atom_site_label`,
    `  _atom_site_type_symbol`,
    `  _atom_site_fract_x`,
    `  _atom_site_fract_y`,
    `  _atom_site_fract_z`,
    `  _atom_site_occupancy`
  );

  for (let i = 0; i < structure.sites.length; i++) {
    const s = structure.sites[i];
    const occ = s.occupancy ?? 1.0;
    const label = s.label || `${s.element}${i + 1}`;
    lines.push(
      `  ${label.padEnd(8)} ${s.element.padEnd(4)} ${s.fract[0].toFixed(6).padStart(10)} ${s.fract[1].toFixed(6).padStart(10)} ${s.fract[2].toFixed(6).padStart(10)} ${occ.toFixed(4)}`
    );
  }

  return `${lines.join('\n')}\n`;
}

export function emitPoscar(structure: AtomicStructureIR): string {
  if (!structure.lattice) {
    throw new Error('Cannot emit POSCAR for a non-periodic structure without lattice');
  }
  const [aVec, bVec, cVec] = structure.lattice.matrix;
  const fmtVec = (v: Vec3): string =>
    `  ${v[0].toFixed(10).padStart(15)} ${v[1].toFixed(10).padStart(15)} ${v[2].toFixed(10).padStart(15)}`;

  // Group sites by element preserving first-seen order
  const groups = new Map<string, AtomSite[]>();
  const order: string[] = [];
  for (const s of structure.sites) {
    if (!groups.has(s.element)) {
      order.push(s.element);
      groups.set(s.element, []);
    }
    groups.get(s.element)!.push(s);
  }

  const hasSd = structure.sites.some((s) => Boolean(s.selectiveDynamics));
  const lines: string[] = [
    structure.comment || `${structure.formula} (${structure.name})`,
    '1.0000000000',
    fmtVec(aVec),
    fmtVec(bVec),
    fmtVec(cVec),
    `  ${order.join('  ')}`,
    `  ${order.map((el) => groups.get(el)!.length).join('  ')}`,
  ];
  if (hasSd) lines.push('Selective dynamics');
  lines.push('Direct');

  for (const el of order) {
    for (const s of groups.get(el)!) {
      const base = fmtVec(s.fract);
      if (hasSd) {
        const sd = s.selectiveDynamics ?? [true, true, true];
        lines.push(`${base}  ${sd[0] ? 'T' : 'F'} ${sd[1] ? 'T' : 'F'} ${sd[2] ? 'T' : 'F'}`);
      } else {
        lines.push(base);
      }
    }
  }

  return `${lines.join('\n')}\n`;
}

export function emitXyz(structure: AtomicStructureIR): string {
  const lines: string[] = [String(structure.sites.length)];
  if (structure.lattice) {
    const [a, b, c] = structure.lattice.matrix;
    const flat = [...a, ...b, ...c].map((v) => v.toFixed(6)).join(' ');
    lines.push(
      `Lattice="${flat}" Properties=species:S:1:pos:R:3 Formula="${structure.formula}"`
    );
  } else {
    lines.push(structure.comment || structure.name || structure.formula);
  }

  for (const s of structure.sites) {
    lines.push(
      `${s.element.padEnd(4)} ${s.cart[0].toFixed(6).padStart(12)} ${s.cart[1].toFixed(6).padStart(12)} ${s.cart[2].toFixed(6).padStart(12)}`
    );
  }

  return `${lines.join('\n')}\n`;
}

export function emitStructure(
  structure: AtomicStructureIR,
  format: ChemFormat
): { content: string; suggestedExt: string } {
  if (format === 'cif') {
    return { content: emitCif(structure), suggestedExt: '.cif' };
  }
  if (format === 'poscar') {
    return { content: emitPoscar(structure), suggestedExt: '.vasp' };
  }
  return { content: emitXyz(structure), suggestedExt: '.xyz' };
}

// ---------- Built-In Classic Crystal Samples ----------

interface ChemSampleEntry extends ChemSampleMeta {
  format: ChemFormat;
  fileName: string;
  content: string;
}

const SRTIO3_CIF = `data_SrTiO3
_chemical_formula_sum 'SrTiO3'
_cell_length_a    3.9050(2)
_cell_length_b    3.9050(2)
_cell_length_c    3.9050(2)
_cell_angle_alpha 90.0
_cell_angle_beta  90.0
_cell_angle_gamma 90.0
_symmetry_space_group_name_H-M 'P m -3 m'
loop_
  _symmetry_equiv_pos_as_xyz
  'x, y, z'
  'z, x, y'
  'y, z, x'
loop_
  _atom_site_label
  _atom_site_type_symbol
  _atom_site_fract_x
  _atom_site_fract_y
  _atom_site_fract_z
  _atom_site_occupancy
  Sr1  Sr  0.00000  0.00000  0.00000  1.0
  Ti1  Ti  0.50000  0.50000  0.50000  1.0
  O1   O   0.50000  0.50000  0.00000  1.0
`;

const NACL_CIF = `data_NaCl
_chemical_formula_sum 'NaCl'
_cell_length_a    5.6400
_cell_length_b    5.6400
_cell_length_c    5.6400
_cell_angle_alpha 90.0
_cell_angle_beta  90.0
_cell_angle_gamma 90.0
_symmetry_space_group_name_H-M 'F m -3 m'
loop_
  _symmetry_equiv_pos_as_xyz
  'x, y, z'
  'x, y+1/2, z+1/2'
  'x+1/2, y, z+1/2'
  'x+1/2, y+1/2, z'
loop_
  _atom_site_label
  _atom_site_type_symbol
  _atom_site_fract_x
  _atom_site_fract_y
  _atom_site_fract_z
  _atom_site_occupancy
  Na1  Na  0.00000  0.00000  0.00000  1.0
  Cl1  Cl  0.50000  0.00000  0.00000  1.0
`;

const SI_CIF = `data_Si_diamond
_chemical_formula_sum 'Si'
_cell_length_a    5.4310
_cell_length_b    5.4310
_cell_length_c    5.4310
_cell_angle_alpha 90.0
_cell_angle_beta  90.0
_cell_angle_gamma 90.0
_symmetry_space_group_name_H-M 'F d -3 m'
loop_
  _symmetry_equiv_pos_as_xyz
  'x, y, z'
  'x, y+1/2, z+1/2'
  'x+1/2, y, z+1/2'
  'x+1/2, y+1/2, z'
  'x+1/4, y+1/4, z+1/4'
  'x+1/4, y+3/4, z+3/4'
  'x+3/4, y+1/4, z+3/4'
  'x+3/4, y+3/4, z+1/4'
loop_
  _atom_site_label
  _atom_site_type_symbol
  _atom_site_fract_x
  _atom_site_fract_y
  _atom_site_fract_z
  _atom_site_occupancy
  Si1  Si  0.00000  0.00000  0.00000  1.0
`;

const GRAPHENE_CIF = `data_Graphene
_chemical_formula_sum 'C2'
_cell_length_a    2.4600
_cell_length_b    2.4600
_cell_length_c    15.0000
_cell_angle_alpha 90.0
_cell_angle_beta  90.0
_cell_angle_gamma 120.0
_symmetry_space_group_name_H-M 'P 6/m m m'
loop_
  _symmetry_equiv_pos_as_xyz
  'x, y, z'
loop_
  _atom_site_label
  _atom_site_type_symbol
  _atom_site_fract_x
  _atom_site_fract_y
  _atom_site_fract_z
  _atom_site_occupancy
  C1  C  0.333333  0.666667  0.500000  1.0
  C2  C  0.666667  0.333333  0.500000  1.0
`;

export const CHEM_SAMPLES: readonly ChemSampleEntry[] = [
  {
    id: 'srtio3',
    name: 'SrTiO3 Perovskite',
    formula: 'SrTiO3',
    spaceGroup: 'P m -3 m',
    description: 'Cubic perovskite (a = 3.905 A) with corner-sharing TiO6 octahedra',
    format: 'cif',
    fileName: 'SrTiO3.cif',
    content: SRTIO3_CIF,
  },
  {
    id: 'nacl',
    name: 'NaCl Rock Salt',
    formula: 'NaCl',
    spaceGroup: 'F m -3 m',
    description: 'Face-centered cubic halite structure (a = 5.640 A) with octahedral coordination',
    format: 'cif',
    fileName: 'NaCl.cif',
    content: NACL_CIF,
  },
  {
    id: 'si',
    name: 'Si Diamond Cubic',
    formula: 'Si',
    spaceGroup: 'F d -3 m',
    description: 'Diamond-cubic silicon (a = 5.431 A) with tetrahedral sp3 bonding',
    format: 'cif',
    fileName: 'Si.cif',
    content: SI_CIF,
  },
  {
    id: 'graphene',
    name: 'Graphene Monolayer',
    formula: 'C',
    spaceGroup: 'P 6/m m m',
    description: 'Hexagonal 2D carbon honeycomb monolayer (a = 2.460 A, c = 15.0 A)',
    format: 'cif',
    fileName: 'Graphene.cif',
    content: GRAPHENE_CIF,
  },
];

export function listChemSamples(): ChemSampleMeta[] {
  return CHEM_SAMPLES.map(({ id, name, formula, spaceGroup, description }) => ({
    id,
    name,
    formula,
    spaceGroup,
    description,
  }));
}

export function getChemSampleStructure(id: string): AtomicStructureIR | null {
  const sample = CHEM_SAMPLES.find((s) => s.id === id.trim().toLowerCase());
  if (!sample) return null;
  return parseStructure(sample.content, sample.fileName, sample.format);
}
