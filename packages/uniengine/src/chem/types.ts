/**
 * UniChem — Crystallographic & Computational Chemistry Typed IR
 *
 * Zero-dependency pure TypeScript data model replicating VESTA's core
 * representation, boundary expansion, coordination polyhedra, lattice planes,
 * geometry measurements (with PBC MIC), simulated Powder XRD, and RDF.
 */

export type ChemFormat = 'cif' | 'poscar' | 'xyz';

export type Vec3 = [number, number, number];

/** Rows = lattice vectors a, b, c in Angstroms */
export type Mat3 = [Vec3, Vec3, Vec3];

export interface ReciprocalLatticeParams {
  aStar: number;
  bStar: number;
  cStar: number;
  alphaStar: number;
  betaStar: number;
  gammaStar: number;
}

export interface LatticeParams {
  a: number;
  b: number;
  c: number;
  alpha: number;
  beta: number;
  gamma: number;
  matrix: Mat3;
  volume: number;
  reciprocalMatrix: Mat3;
  reciprocalParams: ReciprocalLatticeParams;
}

export interface AtomSite {
  id: string;
  label: string;
  element: string;
  fract: Vec3;
  cart: Vec3;
  occupancy?: number;
  charge?: number;
  selectiveDynamics?: [boolean, boolean, boolean];
}

export interface AtomicStructureIR {
  kind: 'unichem.structure';
  schemaVersion: 1;
  name: string;
  sourceFormat: ChemFormat;
  formula: string;
  spaceGroup: string;
  pbc: [boolean, boolean, boolean];
  lattice: LatticeParams | null;
  sites: AtomSite[];
  densityGcm3: number | null;
  comment?: string;
}

export interface BoundaryRange {
  xMin: number;
  xMax: number;
  yMin: number;
  yMax: number;
  zMin: number;
  zMax: number;
}

export const DEFAULT_BOUNDARY_RANGE: Readonly<BoundaryRange> = {
  xMin: -0.05,
  xMax: 1.05,
  yMin: -0.05,
  yMax: 1.05,
  zMin: -0.05,
  zMax: 1.05,
};

export interface DisplayAtom {
  index: number;
  siteIndex: number;
  label: string;
  element: string;
  atomicNumber: number;
  color: string;
  covalentRadius: number;
  vdwRadius: number;
  fract: Vec3;
  cart: Vec3;
  imageShift: Vec3;
}

export interface BondEntry {
  a: number;
  b: number;
  elementA: string;
  elementB: string;
  length: number;
}

export interface BondStatRow {
  pair: string;
  count: number;
  min: number;
  max: number;
  mean: number;
}

export interface PolyhedronEntry {
  centerIndex: number;
  centerElement: string;
  ligandIndices: number[];
  faces: Array<[number, number, number]>;
  color: string;
  coordinationNumber: number;
}

export interface LatticePlaneSpec {
  id: string;
  h: number;
  k: number;
  l: number;
  dOffset?: number;
  color?: string;
  opacity?: number;
}

export interface LatticePlaneGeometry {
  id: string;
  h: number;
  k: number;
  l: number;
  dSpacing: number;
  color: string;
  opacity: number;
  verticesCart: Vec3[];
}

export interface XrdPeak {
  twoTheta: number;
  dSpacing: number;
  intensity: number;
  hkl: [number, number, number];
  multiplicity: number;
}

export interface RdfBin {
  r: number;
  g: number;
  count: number;
}

export interface StructureAnalysisOptions {
  bondFactor?: number;
  boundary?: Partial<BoundaryRange>;
  planes?: LatticePlaneSpec[];
  xrdWavelength?: number;
  xrdTwoThetaMax?: number;
  rdfRMax?: number;
  rdfBinWidth?: number;
}

export interface StructureAnalysisResult {
  formula: string;
  atomCount: number;
  displayAtomCount: number;
  densityGcm3: number | null;
  volume: number | null;
  displayAtoms: DisplayAtom[];
  bonds: BondEntry[];
  bondStats: BondStatRow[];
  polyhedra: PolyhedronEntry[];
  planes: LatticePlaneGeometry[];
  xrdPeaks: XrdPeak[];
  rdf: RdfBin[];
}

export interface NeighborSummary {
  index: number;
  label: string;
  element: string;
  distance: number;
}

export interface GeometryMeasurement {
  kind: 'atom' | 'distance' | 'angle' | 'dihedral';
  atomIndices: number[];
  labels: string[];
  value?: number;
  unit?: 'A' | 'deg';
  directDistance?: number;
  micDistance?: number;
  neighbors?: NeighborSummary[];
}

export interface ChemSampleMeta {
  id: string;
  name: string;
  formula: string;
  spaceGroup: string;
  description: string;
}

export interface ElementData {
  z: number;
  symbol: string;
  name: string;
  mass: number;
  covalentRadius: number;
  vdwRadius: number;
  color: string;
}
