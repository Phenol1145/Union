/**
 * UniChem — Crystallographic Geometry, Polyhedra, Lattice Planes, XRD & RDF Engine
 *
 * Pure zero-dependency TypeScript implementation (no node:fs, no fetch, no eval).
 */
import { computeFormula, getElement, LIGAND_PREFERENCE_ELEMENTS } from './elements.js';
import {
  DEFAULT_BOUNDARY_RANGE,
  type AtomicStructureIR,
  type AtomSite,
  type BondEntry,
  type BondStatRow,
  type BoundaryRange,
  type DisplayAtom,
  type GeometryMeasurement,
  type LatticeParams,
  type LatticePlaneGeometry,
  type LatticePlaneSpec,
  type Mat3,
  type NeighborSummary,
  type PolyhedronEntry,
  type RdfBin,
  type ReciprocalLatticeParams,
  type StructureAnalysisOptions,
  type StructureAnalysisResult,
  type Vec3,
  type XrdPeak,
} from './types.js';

const DEG_TO_RAD = Math.PI / 180;
const RAD_TO_DEG = 180 / Math.PI;
/** Avogadro constant * 1e-24 (cm^3 per A^3) */
const AVOGADRO_A3 = 0.602214076;

const ALKALI_ALKALINE_EARTH = new Set<string>([
  'Li', 'Na', 'K', 'Rb', 'Cs', 'Fr',
  'Be', 'Mg', 'Ca', 'Sr', 'Ba', 'Ra',
]);

// ---------- Vector & Matrix Math ----------

export function vecAdd(a: Vec3, b: Vec3): Vec3 {
  return [a[0] + b[0], a[1] + b[1], a[2] + b[2]];
}

export function vecSub(a: Vec3, b: Vec3): Vec3 {
  return [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
}

export function vecScale(a: Vec3, s: number): Vec3 {
  return [a[0] * s, a[1] * s, a[2] * s];
}

export function vecDot(a: Vec3, b: Vec3): number {
  return a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
}

export function vecCross(a: Vec3, b: Vec3): Vec3 {
  return [
    a[1] * b[2] - a[2] * b[1],
    a[2] * b[0] - a[0] * b[2],
    a[0] * b[1] - a[1] * b[0],
  ];
}

export function vecNorm(a: Vec3): number {
  return Math.sqrt(a[0] * a[0] + a[1] * a[1] + a[2] * a[2]);
}

export function vecDist(a: Vec3, b: Vec3): number {
  const dx = a[0] - b[0];
  const dy = a[1] - b[1];
  const dz = a[2] - b[2];
  return Math.sqrt(dx * dx + dy * dy + dz * dz);
}

export function vecAngleDeg(a: Vec3, b: Vec3): number {
  const na = vecNorm(a);
  const nb = vecNorm(b);
  if (na < 1e-12 || nb < 1e-12) return 0;
  const cosVal = Math.max(-1, Math.min(1, vecDot(a, b) / (na * nb)));
  return Math.acos(cosVal) * RAD_TO_DEG;
}

export function detMat3(m: Mat3): number {
  return vecDot(m[0], vecCross(m[1], m[2]));
}

export function invertMat3(m: Mat3): Mat3 {
  const [a, b, c] = m;
  const c0 = vecCross(b, c);
  const c1 = vecCross(c, a);
  const c2 = vecCross(a, b);
  const det = vecDot(a, c0);
  if (Math.abs(det) < 1e-12) {
    throw new Error('Singular lattice matrix cannot be inverted');
  }
  const invDet = 1 / det;
  // Columns of M^-1 are c0/det, c1/det, c2/det
  return [
    [c0[0] * invDet, c1[0] * invDet, c2[0] * invDet],
    [c0[1] * invDet, c1[1] * invDet, c2[1] * invDet],
    [c0[2] * invDet, c1[2] * invDet, c2[2] * invDet],
  ];
}

/**
 * Crystallographic reciprocal lattice (without 2*pi):
 * rows are a*, b*, c* such that a_i . b_j* = delta_ij and d_hkl = 1 / |h a* + k b* + l c*|.
 */
export function reciprocalLattice(matrix: Mat3): {
  reciprocalMatrix: Mat3;
  reciprocalParams: ReciprocalLatticeParams;
} {
  const [a, b, c] = matrix;
  const det = vecDot(a, vecCross(b, c));
  if (Math.abs(det) < 1e-12) {
    throw new Error('Degenerate lattice matrix (zero volume)');
  }
  const invDet = 1 / det;
  const aStarVec = vecScale(vecCross(b, c), invDet);
  const bStarVec = vecScale(vecCross(c, a), invDet);
  const cStarVec = vecScale(vecCross(a, b), invDet);
  const reciprocalMatrix: Mat3 = [aStarVec, bStarVec, cStarVec];
  const reciprocalParams: ReciprocalLatticeParams = {
    aStar: vecNorm(aStarVec),
    bStar: vecNorm(bStarVec),
    cStar: vecNorm(cStarVec),
    alphaStar: vecAngleDeg(bStarVec, cStarVec),
    betaStar: vecAngleDeg(aStarVec, cStarVec),
    gammaStar: vecAngleDeg(aStarVec, bStarVec),
  };
  return { reciprocalMatrix, reciprocalParams };
}

export function paramsFromMatrix(matrix: Mat3): LatticeParams {
  const [aVec, bVec, cVec] = matrix;
  const a = vecNorm(aVec);
  const b = vecNorm(bVec);
  const c = vecNorm(cVec);
  const alpha = vecAngleDeg(bVec, cVec);
  const beta = vecAngleDeg(aVec, cVec);
  const gamma = vecAngleDeg(aVec, bVec);
  const volume = Math.abs(detMat3(matrix));
  const { reciprocalMatrix, reciprocalParams } = reciprocalLattice(matrix);
  return {
    a,
    b,
    c,
    alpha,
    beta,
    gamma,
    matrix: [
      [aVec[0], aVec[1], aVec[2]],
      [bVec[0], bVec[1], bVec[2]],
      [cVec[0], cVec[1], cVec[2]],
    ],
    volume,
    reciprocalMatrix,
    reciprocalParams,
  };
}

export function latticeFromParams(
  a: number,
  b: number,
  c: number,
  alpha: number,
  beta: number,
  gamma: number
): LatticeParams {
  const al = alpha * DEG_TO_RAD;
  const be = beta * DEG_TO_RAD;
  const ga = gamma * DEG_TO_RAD;

  const cosAl = Math.cos(al);
  const cosBe = Math.cos(be);
  const cosGa = Math.cos(ga);
  const sinGa = Math.sin(ga);

  const ax = a;
  const ay = 0;
  const az = 0;

  const bx = b * cosGa;
  const by = b * sinGa;
  const bz = 0;

  const cx = c * cosBe;
  const cy = Math.abs(sinGa) > 1e-12 ? (c * (cosAl - cosBe * cosGa)) / sinGa : 0;
  const czSq = Math.max(0, c * c - cx * cx - cy * cy);
  const cz = Math.sqrt(czSq);

  const clean = (v: number): number => (Math.abs(v) < 1e-14 ? 0 : v);
  const matrix: Mat3 = [
    [clean(ax), clean(ay), clean(az)],
    [clean(bx), clean(by), clean(bz)],
    [clean(cx), clean(cy), clean(cz)],
  ];
  return paramsFromMatrix(matrix);
}

/** Row-vector fractional-to-Cartesian: r = u*a + v*b + w*c */
export function fractToCart(fract: Vec3, matrix: Mat3): Vec3 {
  const [u, v, w] = fract;
  const [a, b, c] = matrix;
  return [
    u * a[0] + v * b[0] + w * c[0],
    u * a[1] + v * b[1] + w * c[1],
    u * a[2] + v * b[2] + w * c[2],
  ];
}

/** Row-vector Cartesian-to-fractional: f = r * M^-1 */
export function cartToFract(cart: Vec3, invMatrix: Mat3): Vec3 {
  const [x, y, z] = cart;
  return [
    x * invMatrix[0][0] + y * invMatrix[1][0] + z * invMatrix[2][0],
    x * invMatrix[0][1] + y * invMatrix[1][1] + z * invMatrix[2][1],
    x * invMatrix[0][2] + y * invMatrix[1][2] + z * invMatrix[2][2],
  ];
}

/** Wrap a fractional coordinate into [0, 1) with tolerance snapping near 0/1. */
export function wrapFractCoord(val: number): number {
  let w = val - Math.floor(val);
  if (w >= 1 - 1e-7 || w < 1e-7) w = 0;
  return w;
}

export function wrapFract(f: Vec3): Vec3 {
  return [wrapFractCoord(f[0]), wrapFractCoord(f[1]), wrapFractCoord(f[2])];
}

/** Compute crystallographic density in g/cm^3 (null if non-periodic or zero volume). */
export function computeDensity(
  sites: readonly Pick<AtomSite, 'element' | 'occupancy'>[],
  lattice: LatticeParams | null
): number | null {
  if (!lattice || lattice.volume <= 1e-9 || sites.length === 0) return null;
  let totalMass = 0;
  for (const s of sites) {
    const el = getElement(s.element);
    const occ = typeof s.occupancy === 'number' && Number.isFinite(s.occupancy) ? s.occupancy : 1;
    totalMass += el.mass * occ;
  }
  return totalMass / (lattice.volume * AVOGADRO_A3);
}

// ---------- Boundary Expansion ----------

export function resolveBoundary(boundary?: Partial<BoundaryRange>): BoundaryRange {
  return {
    xMin: boundary?.xMin ?? DEFAULT_BOUNDARY_RANGE.xMin,
    xMax: boundary?.xMax ?? DEFAULT_BOUNDARY_RANGE.xMax,
    yMin: boundary?.yMin ?? DEFAULT_BOUNDARY_RANGE.yMin,
    yMax: boundary?.yMax ?? DEFAULT_BOUNDARY_RANGE.yMax,
    zMin: boundary?.zMin ?? DEFAULT_BOUNDARY_RANGE.zMin,
    zMax: boundary?.zMax ?? DEFAULT_BOUNDARY_RANGE.zMax,
  };
}

export function expandBoundary(
  structure: AtomicStructureIR,
  boundary?: Partial<BoundaryRange>
): DisplayAtom[] {
  const atoms: DisplayAtom[] = [];
  if (!structure.lattice) {
    for (let i = 0; i < structure.sites.length; i++) {
      const s = structure.sites[i];
      const el = getElement(s.element);
      atoms.push({
        index: atoms.length,
        siteIndex: i,
        label: s.label,
        element: el.symbol,
        atomicNumber: el.z,
        color: el.color,
        covalentRadius: el.covalentRadius,
        vdwRadius: el.vdwRadius,
        fract: [s.fract[0], s.fract[1], s.fract[2]],
        cart: [s.cart[0], s.cart[1], s.cart[2]],
        imageShift: [0, 0, 0],
      });
    }
    return atoms;
  }

  const b = resolveBoundary(boundary);
  const eps = 1e-5;
  const ixMin = Math.floor(b.xMin) - 1;
  const ixMax = Math.ceil(b.xMax) + 1;
  const iyMin = Math.floor(b.yMin) - 1;
  const iyMax = Math.ceil(b.yMax) + 1;
  const izMin = Math.floor(b.zMin) - 1;
  const izMax = Math.ceil(b.zMax) + 1;
  const mat = structure.lattice.matrix;

  for (let i = 0; i < structure.sites.length; i++) {
    const s = structure.sites[i];
    const el = getElement(s.element);
    const fx0 = s.fract[0];
    const fy0 = s.fract[1];
    const fz0 = s.fract[2];

    for (let ix = ixMin; ix <= ixMax; ix++) {
      const fx = fx0 + ix;
      if (fx < b.xMin - eps || fx > b.xMax + eps) continue;
      for (let iy = iyMin; iy <= iyMax; iy++) {
        const fy = fy0 + iy;
        if (fy < b.yMin - eps || fy > b.yMax + eps) continue;
        for (let iz = izMin; iz <= izMax; iz++) {
          const fz = fz0 + iz;
          if (fz < b.zMin - eps || fz > b.zMax + eps) continue;
          const fract: Vec3 = [fx, fy, fz];
          const cart = fractToCart(fract, mat);
          atoms.push({
            index: atoms.length,
            siteIndex: i,
            label: s.label,
            element: el.symbol,
            atomicNumber: el.z,
            color: el.color,
            covalentRadius: el.covalentRadius,
            vdwRadius: el.vdwRadius,
            fract,
            cart,
            imageShift: [ix, iy, iz],
          });
        }
      }
    }
  }

  return atoms;
}

// ---------- Bonds & Bond Statistics ----------

export function computeBonds(
  displayAtoms: readonly DisplayAtom[],
  bondFactor = 1.15
): { bonds: BondEntry[]; bondStats: BondStatRow[] } {
  const bonds: BondEntry[] = [];
  const hasAnion = displayAtoms.some((a) => LIGAND_PREFERENCE_ELEMENTS.has(a.element));
  const n = displayAtoms.length;

  for (let i = 0; i < n; i++) {
    const a = displayAtoms[i];
    for (let j = i + 1; j < n; j++) {
      const b = displayAtoms[j];
      // In ionic compounds (oxides, halides, chalcogenides), exclude spurious metal-metal
      // bonds involving alkali/alkaline-earth cations (e.g. Sr-Ti in SrTiO3).
      if (
        hasAnion &&
        !LIGAND_PREFERENCE_ELEMENTS.has(a.element) &&
        !LIGAND_PREFERENCE_ELEMENTS.has(b.element) &&
        (ALKALI_ALKALINE_EARTH.has(a.element) || ALKALI_ALKALINE_EARTH.has(b.element))
      ) {
        continue;
      }

      const maxLen = (a.covalentRadius + b.covalentRadius) * bondFactor;
      const dx = a.cart[0] - b.cart[0];
      if (Math.abs(dx) > maxLen) continue;
      const dy = a.cart[1] - b.cart[1];
      if (Math.abs(dy) > maxLen) continue;
      const dz = a.cart[2] - b.cart[2];
      if (Math.abs(dz) > maxLen) continue;

      const dist = Math.sqrt(dx * dx + dy * dy + dz * dz);
      if (dist > 0.4 && dist <= maxLen) {
        bonds.push({
          a: a.index,
          b: b.index,
          elementA: a.element,
          elementB: b.element,
          length: dist,
        });
      }
    }
  }

  // Aggregate bondStats by canonical element pair
  const statsMap = new Map<string, { count: number; min: number; max: number; sum: number }>();
  for (const bond of bonds) {
    const pair =
      bond.elementA <= bond.elementB
        ? `${bond.elementA}-${bond.elementB}`
        : `${bond.elementB}-${bond.elementA}`;
    let row = statsMap.get(pair);
    if (!row) {
      row = { count: 0, min: bond.length, max: bond.length, sum: 0 };
      statsMap.set(pair, row);
    }
    row.count += 1;
    if (bond.length < row.min) row.min = bond.length;
    if (bond.length > row.max) row.max = bond.length;
    row.sum += bond.length;
  }

  const bondStats: BondStatRow[] = Array.from(statsMap.entries())
    .sort((a, b) => a[0].localeCompare(b[0]))
    .map(([pair, s]) => ({
      pair,
      count: s.count,
      min: s.min,
      max: s.max,
      mean: s.sum / s.count,
    }));

  return { bonds, bondStats };
}

// ---------- 3D Convex Hull for Coordination Polyhedra ----------

/**
 * Compute outward-oriented triangular faces of the 3D convex hull of `points`
 * (indices 0..points.length-1 mapped back to `atomIndices`).
 * Handles coplanar faces (e.g. cubic/square faces) cleanly without duplicate overlapping triangles.
 */
function convexHullFaces(
  points: readonly Vec3[],
  atomIndices: readonly number[]
): Array<[number, number, number]> {
  const m = points.length;
  if (m < 4) return [];

  // Centroid of vertices
  let cx = 0;
  let cy = 0;
  let cz = 0;
  for (const p of points) {
    cx += p[0];
    cy += p[1];
    cz += p[2];
  }
  const centroid: Vec3 = [cx / m, cy / m, cz / m];

  const seenFaceKeys = new Set<string>();
  const faces: Array<[number, number, number]> = [];
  const tol = 1e-4;

  for (let i = 0; i < m; i++) {
    for (let j = i + 1; j < m; j++) {
      for (let k = j + 1; k < m; k++) {
        const e1 = vecSub(points[j], points[i]);
        const e2 = vecSub(points[k], points[i]);
        let normal = vecCross(e1, e2);
        const normLen = vecNorm(normal);
        if (normLen < 1e-6) continue;
        normal = vecScale(normal, 1 / normLen);

        // Orient normal outward from centroid
        const toFace = vecSub(points[i], centroid);
        if (vecDot(normal, toFace) < 0) {
          normal = vecScale(normal, -1);
        }

        // Verify all vertices lie on or behind this plane
        let isHullPlane = true;
        const coplanar: number[] = [];
        for (let t = 0; t < m; t++) {
          const signed = vecDot(normal, vecSub(points[t], points[i]));
          if (signed > tol) {
            isHullPlane = false;
            break;
          }
          if (Math.abs(signed) <= tol) {
            coplanar.push(t);
          }
        }
        if (!isHullPlane || coplanar.length < 3) continue;

        const key = coplanar.join(',');
        if (seenFaceKeys.has(key)) continue;
        seenFaceKeys.add(key);

        // Sort coplanar vertices counter-clockwise around `normal`
        let fcx = 0;
        let fcy = 0;
        let fcz = 0;
        for (const idx of coplanar) {
          fcx += points[idx][0];
          fcy += points[idx][1];
          fcz += points[idx][2];
        }
        const faceCenter: Vec3 = [fcx / coplanar.length, fcy / coplanar.length, fcz / coplanar.length];

        // Orthonormal basis (u, v) on the face plane
        const refAxis: Vec3 = Math.abs(normal[0]) < 0.9 ? [1, 0, 0] : [0, 1, 0];
        const uRaw = vecCross(normal, refAxis);
        const u = vecScale(uRaw, 1 / vecNorm(uRaw));
        const v = vecCross(normal, u);

        const ordered = coplanar
          .map((idx) => {
            const rel = vecSub(points[idx], faceCenter);
            return { idx, angle: Math.atan2(vecDot(rel, v), vecDot(rel, u)) };
          })
          .sort((a, b) => a.angle - b.angle)
          .map((item) => item.idx);

        // Fan triangulate convex polygon
        for (let r = 1; r < ordered.length - 1; r++) {
          faces.push([
            atomIndices[ordered[0]],
            atomIndices[ordered[r]],
            atomIndices[ordered[r + 1]],
          ]);
        }
      }
    }
  }

  return faces;
}

export function computePolyhedra(
  displayAtoms: readonly DisplayAtom[],
  bonds: readonly BondEntry[]
): PolyhedronEntry[] {
  const adjacency = new Map<number, number[]>();
  for (const bond of bonds) {
    let listA = adjacency.get(bond.a);
    if (!listA) {
      listA = [];
      adjacency.set(bond.a, listA);
    }
    listA.push(bond.b);

    let listB = adjacency.get(bond.b);
    if (!listB) {
      listB = [];
      adjacency.set(bond.b, listB);
    }
    listB.push(bond.a);
  }

  const hasAnion = displayAtoms.some((a) => LIGAND_PREFERENCE_ELEMENTS.has(a.element));
  const polyhedra: PolyhedronEntry[] = [];

  for (const center of displayAtoms) {
    // Skip anions/ligands as polyhedron centers when cations exist
    if (hasAnion && LIGAND_PREFERENCE_ELEMENTS.has(center.element)) continue;

    const neighbors = adjacency.get(center.index);
    if (!neighbors || neighbors.length < 4) continue;

    // Prefer ligand/anion neighbors when present
    let ligandIndices = hasAnion
      ? neighbors.filter((idx) => LIGAND_PREFERENCE_ELEMENTS.has(displayAtoms[idx].element))
      : [...neighbors];

    if (ligandIndices.length < 4) continue;

    // Avoid huge shells (> 12) which are non-standard coordination polyhedra
    if (ligandIndices.length > 12) {
      ligandIndices = ligandIndices
        .map((idx) => ({ idx, d: vecDist(center.cart, displayAtoms[idx].cart) }))
        .sort((a, b) => a.d - b.d)
        .slice(0, 12)
        .map((x) => x.idx);
    }

    const points = ligandIndices.map((idx) => displayAtoms[idx].cart);
    const faces = convexHullFaces(points, ligandIndices);
    if (faces.length === 0) continue;

    polyhedra.push({
      centerIndex: center.index,
      centerElement: center.element,
      ligandIndices,
      faces,
      color: center.color,
      coordinationNumber: ligandIndices.length,
    });
  }

  return polyhedra;
}

// ---------- Geometry Measurement (with PBC MIC) ----------

export function minimumImageVector(
  cartA: Vec3,
  cartB: Vec3,
  lattice: LatticeParams | null
): Vec3 {
  const direct = vecSub(cartB, cartA);
  if (!lattice) return direct;
  const inv = invertMat3(lattice.matrix);
  const df = cartToFract(direct, inv);
  const micF: Vec3 = [
    df[0] - Math.round(df[0]),
    df[1] - Math.round(df[1]),
    df[2] - Math.round(df[2]),
  ];
  // Check neighboring 27 shifts for skewed triclinic cells to guarantee true shortest MIC vector
  let best = fractToCart(micF, lattice.matrix);
  let bestLenSq = vecDot(best, best);
  for (let ix = -1; ix <= 1; ix++) {
    for (let iy = -1; iy <= 1; iy++) {
      for (let iz = -1; iz <= 1; iz++) {
        if (ix === 0 && iy === 0 && iz === 0) continue;
        const cand = fractToCart([micF[0] + ix, micF[1] + iy, micF[2] + iz], lattice.matrix);
        const lenSq = vecDot(cand, cand);
        if (lenSq < bestLenSq) {
          bestLenSq = lenSq;
          best = cand;
        }
      }
    }
  }
  return best;
}

export function measureGeometry(
  displayAtoms: readonly DisplayAtom[],
  structure: AtomicStructureIR,
  atomIndices: readonly number[],
  usePbc = true
): GeometryMeasurement {
  if (atomIndices.length < 1 || atomIndices.length > 4) {
    throw new Error('measureGeometry requires between 1 and 4 atom indices');
  }
  const atoms = atomIndices.map((idx) => {
    const atom = displayAtoms[idx];
    if (!atom) {
      throw new Error(`Invalid atom index: ${idx}`);
    }
    return atom;
  });
  const labels = atoms.map((a) => `${a.label}#${a.index}`);

  if (atoms.length === 1) {
    const target = atoms[0];
    const neighbors: NeighborSummary[] = displayAtoms
      .filter((other) => other.index !== target.index)
      .map((other) => ({
        index: other.index,
        label: other.label,
        element: other.element,
        distance: vecDist(target.cart, other.cart),
      }))
      .sort((a, b) => a.distance - b.distance)
      .slice(0, 8);

    return {
      kind: 'atom',
      atomIndices: [...atomIndices],
      labels,
      neighbors,
    };
  }

  if (atoms.length === 2) {
    const directDistance = vecDist(atoms[0].cart, atoms[1].cart);
    const micVec =
      usePbc && structure.lattice
        ? minimumImageVector(atoms[0].cart, atoms[1].cart, structure.lattice)
        : vecSub(atoms[1].cart, atoms[0].cart);
    const micDistance = vecNorm(micVec);
    return {
      kind: 'distance',
      atomIndices: [...atomIndices],
      labels,
      value: usePbc && structure.lattice ? micDistance : directDistance,
      unit: 'A',
      directDistance,
      micDistance,
    };
  }

  if (atoms.length === 3) {
    const v1 =
      usePbc && structure.lattice
        ? minimumImageVector(atoms[1].cart, atoms[0].cart, structure.lattice)
        : vecSub(atoms[0].cart, atoms[1].cart);
    const v2 =
      usePbc && structure.lattice
        ? minimumImageVector(atoms[1].cart, atoms[2].cart, structure.lattice)
        : vecSub(atoms[2].cart, atoms[1].cart);
    const angle = vecAngleDeg(v1, v2);
    return {
      kind: 'angle',
      atomIndices: [...atomIndices],
      labels,
      value: angle,
      unit: 'deg',
    };
  }

  // 4 atoms: signed dihedral / torsion angle in [-180, 180]
  const b1 =
    usePbc && structure.lattice
      ? minimumImageVector(atoms[0].cart, atoms[1].cart, structure.lattice)
      : vecSub(atoms[1].cart, atoms[0].cart);
  const b2 =
    usePbc && structure.lattice
      ? minimumImageVector(atoms[1].cart, atoms[2].cart, structure.lattice)
      : vecSub(atoms[2].cart, atoms[1].cart);
  const b3 =
    usePbc && structure.lattice
      ? minimumImageVector(atoms[2].cart, atoms[3].cart, structure.lattice)
      : vecSub(atoms[3].cart, atoms[2].cart);

  const n1 = vecCross(b1, b2);
  const n2 = vecCross(b2, b3);
  const b2Len = vecNorm(b2);
  const n1Len = vecNorm(n1);
  const n2Len = vecNorm(n2);
  let dihedral = 0;
  if (b2Len > 1e-12 && n1Len > 1e-12 && n2Len > 1e-12) {
    const b2Unit = vecScale(b2, 1 / b2Len);
    const n1Unit = vecScale(n1, 1 / n1Len);
    const n2Unit = vecScale(n2, 1 / n2Len);
    const m1 = vecCross(n1Unit, b2Unit);
    const x = vecDot(n1Unit, n2Unit);
    const y = vecDot(m1, n2Unit);
    dihedral = Math.atan2(y, x) * RAD_TO_DEG;
  }

  return {
    kind: 'dihedral',
    atomIndices: [...atomIndices],
    labels,
    value: dihedral,
    unit: 'deg',
  };
}

// ---------- Supercell Expansion ----------

export function makeSupercell(
  structure: AtomicStructureIR,
  na: number,
  nb: number,
  nc: number
): AtomicStructureIR {
  const sa = Math.max(1, Math.round(na));
  const sb = Math.max(1, Math.round(nb));
  const sc = Math.max(1, Math.round(nc));
  if (!structure.lattice) {
    throw new Error('Cannot build supercell for a non-periodic structure without lattice');
  }

  const [aVec, bVec, cVec] = structure.lattice.matrix;
  const newMatrix: Mat3 = [
    vecScale(aVec, sa),
    vecScale(bVec, sb),
    vecScale(cVec, sc),
  ];
  const newLattice = paramsFromMatrix(newMatrix);

  const newSites: AtomSite[] = [];
  let counter = 0;
  for (let ia = 0; ia < sa; ia++) {
    for (let ib = 0; ib < sb; ib++) {
      for (let ic = 0; ic < sc; ic++) {
        for (const s of structure.sites) {
          counter += 1;
          const fract: Vec3 = [
            (s.fract[0] + ia) / sa,
            (s.fract[1] + ib) / sb,
            (s.fract[2] + ic) / sc,
          ];
          const cart = fractToCart(fract, newLattice.matrix);
          newSites.push({
            id: `site_${counter}`,
            label: s.label,
            element: s.element,
            fract,
            cart,
            ...(s.occupancy !== undefined ? { occupancy: s.occupancy } : {}),
            ...(s.charge !== undefined ? { charge: s.charge } : {}),
            ...(s.selectiveDynamics ? { selectiveDynamics: [...s.selectiveDynamics] } : {}),
          });
        }
      }
    }
  }

  return {
    ...structure,
    name: `${structure.name} (${sa}x${sb}x${sc})`,
    lattice: newLattice,
    sites: newSites,
    formula: computeFormula(newSites),
    densityGcm3: computeDensity(newSites, newLattice),
  };
}

// ---------- Lattice Plane (h k l) ----------

const UNIT_CUBE_EDGES: ReadonlyArray<[Vec3, Vec3]> = [
  // Edges along x
  [[0, 0, 0], [1, 0, 0]],
  [[0, 1, 0], [1, 1, 0]],
  [[0, 0, 1], [1, 0, 1]],
  [[0, 1, 1], [1, 1, 1]],
  // Edges along y
  [[0, 0, 0], [0, 1, 0]],
  [[1, 0, 0], [1, 1, 0]],
  [[0, 0, 1], [0, 1, 1]],
  [[1, 0, 1], [1, 1, 1]],
  // Edges along z
  [[0, 0, 0], [0, 0, 1]],
  [[1, 0, 0], [1, 0, 1]],
  [[0, 1, 0], [0, 1, 1]],
  [[1, 1, 0], [1, 1, 1]],
];

export function computeLatticePlane(
  lattice: LatticeParams,
  spec: LatticePlaneSpec
): LatticePlaneGeometry {
  const { h, k, l } = spec;
  if (h === 0 && k === 0 && l === 0) {
    throw new Error('Miller indices (h, k, l) cannot all be zero');
  }
  const [aStar, bStar, cStar] = lattice.reciprocalMatrix;
  const gVec: Vec3 = [
    h * aStar[0] + k * bStar[0] + l * cStar[0],
    h * aStar[1] + k * bStar[1] + l * cStar[1],
    h * aStar[2] + k * bStar[2] + l * cStar[2],
  ];
  const gNorm = vecNorm(gVec);
  const dSpacing = gNorm > 1e-12 ? 1 / gNorm : 0;

  const dOffset = spec.dOffset ?? 1;
  const rawFractPoints: Vec3[] = [];
  const evalPlane = (p: Vec3): number => h * p[0] + k * p[1] + l * p[2] - dOffset;

  for (const [pA, pB] of UNIT_CUBE_EDGES) {
    const fA = evalPlane(pA);
    const fB = evalPlane(pB);
    if (Math.abs(fA) < 1e-9) rawFractPoints.push(pA);
    if (Math.abs(fB) < 1e-9) rawFractPoints.push(pB);
    if ((fA < -1e-9 && fB > 1e-9) || (fA > 1e-9 && fB < -1e-9)) {
      const t = fA / (fA - fB);
      rawFractPoints.push([
        pA[0] + t * (pB[0] - pA[0]),
        pA[1] + t * (pB[1] - pA[1]),
        pA[2] + t * (pB[2] - pA[2]),
      ]);
    }
  }

  // Deduplicate vertices
  const uniqueFract: Vec3[] = [];
  for (const pt of rawFractPoints) {
    if (!uniqueFract.some((q) => vecDist(pt, q) < 1e-6)) {
      uniqueFract.push(pt);
    }
  }

  const cartPoints = uniqueFract.map((f) => fractToCart(f, lattice.matrix));

  // Sort CCW around plane normal gVec
  let sortedCart = cartPoints;
  if (cartPoints.length >= 3 && gNorm > 1e-12) {
    const normal = vecScale(gVec, 1 / gNorm);
    let cx = 0;
    let cy = 0;
    let cz = 0;
    for (const p of cartPoints) {
      cx += p[0];
      cy += p[1];
      cz += p[2];
    }
    const centroid: Vec3 = [cx / cartPoints.length, cy / cartPoints.length, cz / cartPoints.length];
    const refAxis: Vec3 = Math.abs(normal[0]) < 0.9 ? [1, 0, 0] : [0, 1, 0];
    const uRaw = vecCross(normal, refAxis);
    const u = vecScale(uRaw, 1 / vecNorm(uRaw));
    const v = vecCross(normal, u);

    sortedCart = cartPoints
      .map((p) => {
        const rel = vecSub(p, centroid);
        return { p, angle: Math.atan2(vecDot(rel, v), vecDot(rel, u)) };
      })
      .sort((a, b) => a.angle - b.angle)
      .map((item) => item.p);
  }

  return {
    id: spec.id,
    h,
    k,
    l,
    dSpacing,
    color: spec.color ?? '#38bdf8',
    opacity: spec.opacity ?? 0.35,
    verticesCart: sortedCart,
  };
}

// ---------- Simulated Powder XRD ----------

function hklCanonicalScore(h: number, k: number, l: number): number {
  let score = 0;
  if (h >= 0) score += 100;
  if (k >= 0) score += 50;
  if (l >= 0) score += 25;
  if (h >= k && k >= l) score += 10;
  return score;
}

export function simulateXrd(
  structure: AtomicStructureIR,
  wavelength = 1.540598,
  twoThetaMax = 80
): XrdPeak[] {
  if (!structure.lattice || structure.sites.length === 0) return [];
  const { a, b, c, reciprocalMatrix } = structure.lattice;
  const [aStar, bStar, cStar] = reciprocalMatrix;

  const sinThetaMax = Math.sin((Math.min(170, Math.max(5, twoThetaMax)) * DEG_TO_RAD) / 2);
  const dMin = wavelength / (2 * sinThetaMax);
  const gMax = 1 / dMin;

  const hMax = Math.min(20, Math.floor(a * gMax) + 1);
  const kMax = Math.min(20, Math.floor(b * gMax) + 1);
  const lMax = Math.min(20, Math.floor(c * gMax) + 1);

  const siteData = structure.sites.map((s) => ({
    z: getElement(s.element).z,
    occ: typeof s.occupancy === 'number' && Number.isFinite(s.occupancy) ? s.occupancy : 1,
    u: s.fract[0],
    v: s.fract[1],
    w: s.fract[2],
  }));

  interface RawReflection {
    twoTheta: number;
    dSpacing: number;
    intensity: number;
    hkl: [number, number, number];
  }

  const reflections: RawReflection[] = [];
  const twoPi = 2 * Math.PI;

  for (let h = -hMax; h <= hMax; h++) {
    for (let k = -kMax; k <= kMax; k++) {
      for (let l = -lMax; l <= lMax; l++) {
        if (h === 0 && k === 0 && l === 0) continue;
        const gx = h * aStar[0] + k * bStar[0] + l * cStar[0];
        const gy = h * aStar[1] + k * bStar[1] + l * cStar[1];
        const gz = h * aStar[2] + k * bStar[2] + l * cStar[2];
        const gLen = Math.sqrt(gx * gx + gy * gy + gz * gz);
        if (gLen <= 1e-9 || gLen > gMax + 1e-6) continue;

        const dSpacing = 1 / gLen;
        const sinTheta = wavelength / (2 * dSpacing);
        if (sinTheta >= 1 || sinTheta <= 0) continue;
        const theta = Math.asin(sinTheta);
        const twoTheta = 2 * theta * RAD_TO_DEG;
        if (twoTheta < 1 || twoTheta > twoThetaMax) continue;

        // Form factor decay s = sin(theta)/lambda = gLen / 2
        const s = 0.5 * gLen;
        const formDecay = Math.exp(-0.5 * s * s);

        let re = 0;
        let im = 0;
        for (const st of siteData) {
          const f = st.z * formDecay * st.occ;
          const phase = twoPi * (h * st.u + k * st.v + l * st.w);
          re += f * Math.cos(phase);
          im += f * Math.sin(phase);
        }
        const fSq = re * re + im * im;
        if (fSq < 1e-4) continue;

        const cosTheta = Math.cos(theta);
        const cos2Theta = Math.cos(2 * theta);
        const lp = (1 + cos2Theta * cos2Theta) / (sinTheta * sinTheta * cosTheta);
        reflections.push({
          twoTheta,
          dSpacing,
          intensity: fSq * lp,
          hkl: [h, k, l],
        });
      }
    }
  }

  if (reflections.length === 0) return [];
  reflections.sort((x, y) => x.twoTheta - y.twoTheta);

  // Merge peaks within 0.08 degrees
  const merged: XrdPeak[] = [];
  for (const ref of reflections) {
    const last = merged[merged.length - 1];
    if (last && Math.abs(ref.twoTheta - last.twoTheta) <= 0.08) {
      const totalI = last.intensity + ref.intensity;
      last.twoTheta = (last.twoTheta * last.intensity + ref.twoTheta * ref.intensity) / totalI;
      last.dSpacing = (last.dSpacing * last.intensity + ref.dSpacing * ref.intensity) / totalI;
      last.intensity = totalI;
      last.multiplicity += 1;
      if (hklCanonicalScore(...ref.hkl) > hklCanonicalScore(...last.hkl)) {
        last.hkl = ref.hkl;
      }
    } else {
      merged.push({
        twoTheta: ref.twoTheta,
        dSpacing: ref.dSpacing,
        intensity: ref.intensity,
        hkl: ref.hkl,
        multiplicity: 1,
      });
    }
  }

  let maxI = 0;
  for (const pk of merged) {
    if (pk.intensity > maxI) maxI = pk.intensity;
  }
  if (maxI <= 0) return [];

  return merged
    .map((pk) => ({
      ...pk,
      intensity: (pk.intensity / maxI) * 100,
    }))
    .filter((pk) => pk.intensity >= 0.5);
}

// ---------- Radial Distribution Function (RDF) ----------

export function computeRdf(
  structure: AtomicStructureIR,
  rMax = 6.0,
  binWidth = 0.1
): RdfBin[] {
  const nBins = Math.max(1, Math.ceil(rMax / binWidth));
  const counts = new Array<number>(nBins).fill(0);
  const n = structure.sites.length;

  if (n === 0) {
    return counts.map((_, idx) => ({ r: (idx + 0.5) * binWidth, g: 0, count: 0 }));
  }

  if (structure.lattice) {
    const mat = structure.lattice.matrix;
    const { aStar, bStar, cStar } = structure.lattice.reciprocalParams;
    const nx = Math.min(4, Math.ceil(rMax * aStar) + 1);
    const ny = Math.min(4, Math.ceil(rMax * bStar) + 1);
    const nz = Math.min(4, Math.ceil(rMax * cStar) + 1);

    for (let i = 0; i < n; i++) {
      const ci = structure.sites[i].cart;
      for (let j = 0; j < n; j++) {
        const fj = structure.sites[j].fract;
        for (let ix = -nx; ix <= nx; ix++) {
          for (let iy = -ny; iy <= ny; iy++) {
            for (let iz = -nz; iz <= nz; iz++) {
              if (i === j && ix === 0 && iy === 0 && iz === 0) continue;
              const cj = fractToCart([fj[0] + ix, fj[1] + iy, fj[2] + iz], mat);
              const d = vecDist(ci, cj);
              if (d > 1e-6 && d < rMax) {
                const bin = Math.floor(d / binWidth);
                if (bin >= 0 && bin < nBins) counts[bin] += 1;
              }
            }
          }
        }
      }
    }

    const rho = n / structure.lattice.volume;
    return counts.map((count, idx) => {
      const rMid = (idx + 0.5) * binWidth;
      const shellVol = 4 * Math.PI * rMid * rMid * binWidth;
      const ideal = n * rho * shellVol;
      return {
        r: Number(rMid.toFixed(4)),
        g: ideal > 1e-12 ? count / ideal : 0,
        count,
      };
    });
  }

  // Non-periodic molecule
  for (let i = 0; i < n; i++) {
    for (let j = i + 1; j < n; j++) {
      const d = vecDist(structure.sites[i].cart, structure.sites[j].cart);
      if (d > 1e-6 && d < rMax) {
        const bin = Math.floor(d / binWidth);
        if (bin >= 0 && bin < nBins) counts[bin] += 2;
      }
    }
  }
  return counts.map((count, idx) => {
    const rMid = (idx + 0.5) * binWidth;
    const shellVol = 4 * Math.PI * rMid * rMid * binWidth;
    return {
      r: Number(rMid.toFixed(4)),
      g: shellVol > 1e-12 ? count / (n * shellVol) : 0,
      count,
    };
  });
}

// ---------- Full Structure Analysis ----------

export function analyzeStructure(
  structure: AtomicStructureIR,
  options: StructureAnalysisOptions = {}
): StructureAnalysisResult {
  const bondFactor = options.bondFactor ?? 1.15;
  const displayAtoms = expandBoundary(structure, options.boundary);
  const { bonds, bondStats } = computeBonds(displayAtoms, bondFactor);
  const polyhedra = computePolyhedra(displayAtoms, bonds);

  const planes: LatticePlaneGeometry[] = [];
  if (structure.lattice && options.planes && options.planes.length > 0) {
    for (const spec of options.planes) {
      if (spec.h === 0 && spec.k === 0 && spec.l === 0) continue;
      planes.push(computeLatticePlane(structure.lattice, spec));
    }
  }

  const xrdPeaks = simulateXrd(
    structure,
    options.xrdWavelength ?? 1.540598,
    options.xrdTwoThetaMax ?? 80
  );
  const rdf = computeRdf(structure, options.rdfRMax ?? 6.0, options.rdfBinWidth ?? 0.1);

  return {
    formula: structure.formula,
    atomCount: structure.sites.length,
    displayAtomCount: displayAtoms.length,
    densityGcm3: structure.densityGcm3,
    volume: structure.lattice ? structure.lattice.volume : null,
    displayAtoms,
    bonds,
    bondStats,
    polyhedra,
    planes,
    xrdPeaks,
    rdf,
  };
}
