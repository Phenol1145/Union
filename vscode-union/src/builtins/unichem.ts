import { createHash } from 'node:crypto'
import * as fs from 'node:fs'
import * as path from 'node:path'
import type { SubpluginApi } from '@uni/subplugin-sdk'
import {
  CHEM_SAMPLES,
  analyzeStructure,
  computeDensity,
  computeFormula,
  detectChemFormat,
  emitStructure,
  fractToCart,
  latticeFromParams,
  listChemSamples,
  makeSupercell,
  measureGeometry,
  minimumImageVector,
  normalizeElementSymbol,
  parseStructure,
  vecCross,
  vecNorm,
  vecSub,
  type AtomicStructureIR,
  type ChemFormat,
  type ChemSampleMeta,
  type DisplayAtom,
  type LatticePlaneSpec,
  type NeighborSummary,
  type StructureAnalysisResult,
  type Vec3,
} from '@uni/unidataengine/chem'
import { renderViewerHtml } from '../../../vscode-unichem/src/viewerHtml'
import type {
  ChemAnalysis,
  ChemBoundary,
  ChemFileFormat,
  ChemLatticePlaneSpec,
  ChemMeasurement,
  ChemStructure,
  ViewerStatePayload,
} from '../../../vscode-unichem/src/types'
import type {
  ManifestModuleRegistryEntry,
  VscodeDisposable,
  VscodeWebviewLike,
  VscodeWebviewPanelLike,
} from '../host/types.js'

export const moduleId = 'unichem'
export const canonicalId = 'union.unichem'
export const STRUCTURE_EDITOR_VIEW_TYPE = 'unichem.structureEditor'
export const WORKBENCH_VIEW_TYPE = 'unichem.workbench'

export const DEFAULT_BOUNDARY: Readonly<ChemBoundary> = {
  xMin: -0.05,
  xMax: 1.05,
  yMin: -0.05,
  yMax: 1.05,
  zMin: -0.05,
  zMax: 1.05,
}
export const DEFAULT_BOND_FACTOR = 1.15

const DEFAULT_ROTATION: readonly number[] = [
  0.866, -0.25, 0.433,
  0.0, 0.866, 0.5,
  -0.5, -0.433, 0.75,
]

export const UNICHEM_TRANSIENT_CAMERA_NOTICE =
  '3D 相机视角（旋转/缩放/平移/投影样式）仅在当前会话生效，窗口重启后将重置为默认视角，不会修改晶体源文件。'

export interface UniChemCameraState {
  readonly rotationMatrix: readonly number[]
  readonly zoom: number
  readonly panX: number
  readonly panY: number
  readonly displayStyle: UniChemDisplayStyle
  readonly persisted: false
  readonly modifiedInSession: boolean
  readonly notice: string
}

interface VscodeUiHostFacade {
  getModuleMetadata(moduleId: string): {
    readonly registry: ManifestModuleRegistryEntry
    readonly viewTypes: Readonly<Record<string, 'tree' | 'webview'>>
  }
  openSkeletonPanel(opts: {
    readonly moduleId: string
    readonly viewType: string
    readonly title: string
    readonly html: string
  }): VscodeWebviewPanelLike
  showNotification(message: string): Promise<void>
  openWithDefaultEditor?(uri: string): Promise<void>
}

interface ContextBusFacade {
  getActiveWorkspace(): { readonly workspaceId: string; readonly workspaceRoot?: string } | undefined
}

interface SelectionFacade {
  emitSelection(input: {
    readonly moduleId: string
    readonly kind: string
    readonly itemIds: readonly string[]
    readonly primaryId?: string
  }): void
}

interface SessionBridgeFacade {
  openSession(input: { readonly moduleId: string; readonly workspaceId: string }): unknown
}

export type UniChemDisplayStyle = 'ball-stick' | 'space-filling' | 'wireframe' | 'polyhedral'

export interface UniChemViewport {
  readonly width: number
  readonly height: number
  readonly zoom?: number
  readonly panX?: number
  readonly panY?: number
  readonly displayStyle?: UniChemDisplayStyle
}

export interface UniChemProjectedAtom {
  readonly index: number
  readonly label: string
  readonly element: string
  readonly sx: number
  readonly sy: number
  readonly z: number
  readonly rPx: number
  readonly hitRadius: number
  readonly cart: Vec3
  readonly fract: Vec3
  readonly occludedByFront: boolean
}

export interface UniChemScreenPickResult {
  readonly pickedAtomIndex: number | null
  readonly occludedCandidates: readonly {
    readonly index: number
    readonly label: string
    readonly element: string
    readonly z: number
    readonly distancePx: number
    readonly occluded: boolean
  }[]
  readonly fallbackListUsed: boolean
}

export type UniChemDegeneracyReason =
  | 'coincident-atoms'
  | 'zero-length-vector'
  | 'collinear-atoms'

export interface UniChemMeasurementResult {
  readonly kind: 'atom' | 'distance' | 'angle' | 'dihedral'
  readonly atomIndices: readonly number[]
  readonly labels: readonly string[]
  readonly value: number | null
  readonly unit?: 'Å' | '°'
  readonly directDistance?: number
  readonly micDistance?: number
  readonly neighbors?: readonly NeighborSummary[]
  readonly degenerate: boolean
  readonly degenerateReason?: UniChemDegeneracyReason
  readonly prompt: string
  readonly summary: string
}

export interface UniChemStateSnapshot {
  readonly sceneInitialized: boolean
  readonly disposed: boolean
  readonly fileName: string | null
  readonly format: ChemFormat | null
  readonly formula: string | null
  readonly spaceGroup: string | null
  readonly atomCount: number
  readonly displayAtomCount: number
  readonly bondCount: number
  readonly rotationMatrix: readonly number[]
  readonly cameraState: UniChemCameraState
  readonly transientStateNotice: string
  readonly selectedIndices: readonly number[]
  readonly measurement: UniChemMeasurementResult | null
  readonly measurementHistory: readonly UniChemMeasurementResult[]
  readonly error: string | null
  readonly sourceSha256: string | null
  readonly workspaceId: string
}

interface IncomingViewerMessage {
  type: string
  structure?: ChemStructure
  boundary?: ChemBoundary
  bondFactor?: number
  planes?: ChemLatticePlaneSpec[]
  atomIndices?: number[]
  usePbc?: boolean
  na?: number
  nb?: number
  nc?: number
  format?: ChemFileFormat
  atomIndex?: number
  sx?: number
  sy?: number
  viewport?: UniChemViewport
  deltaYawRad?: number
  deltaPitchRad?: number
  zoom?: number
  panX?: number
  panY?: number
  displayStyle?: UniChemDisplayStyle
  query?: string
}

function getVscodeApi(): typeof import('vscode') | null {
  try {
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    return require('vscode') as typeof import('vscode')
  } catch {
    return null
  }
}

function safeSha256(text: string): string {
  return createHash('sha256').update(text, 'utf8').digest('hex')
}

function matVec(m: readonly number[], v: Vec3): Vec3 {
  return [
    m[0]! * v[0] + m[1]! * v[1] + m[2]! * v[2],
    m[3]! * v[0] + m[4]! * v[1] + m[5]! * v[2],
    m[6]! * v[0] + m[7]! * v[1] + m[8]! * v[2],
  ]
}

function mulMat3(a: readonly number[], b: readonly number[]): number[] {
  const out = new Array<number>(9)
  for (let r = 0; r < 3; r++) {
    for (let c = 0; c < 3; c++) {
      out[r * 3 + c] =
        a[r * 3 + 0]! * b[0 * 3 + c]! +
        a[r * 3 + 1]! * b[1 * 3 + c]! +
        a[r * 3 + 2]! * b[2 * 3 + c]!
    }
  }
  return out
}

function rotX(angleRad: number): number[] {
  const c = Math.cos(angleRad)
  const s = Math.sin(angleRad)
  return [1, 0, 0, 0, c, -s, 0, s, c]
}

function rotY(angleRad: number): number[] {
  const c = Math.cos(angleRad)
  const s = Math.sin(angleRad)
  return [c, 0, s, 0, 1, 0, -s, 0, c]
}

export function inferFormatFromFileName(fileName: string): ChemFormat {
  const base = path.basename(fileName).toLowerCase()
  if (base === 'poscar' || base === 'contcar' || base.endsWith('.vasp') || base.endsWith('.poscar') || base.endsWith('.contcar')) {
    return 'poscar'
  }
  if (base.endsWith('.xyz') || base.endsWith('.extxyz')) {
    return 'xyz'
  }
  return 'cif'
}

export function toViewerStructure(ir: AtomicStructureIR): ChemStructure {
  return {
    name: ir.name,
    formula: ir.formula,
    spaceGroup: ir.spaceGroup,
    format: ir.sourceFormat,
    periodic: Boolean(ir.lattice),
    lattice: ir.lattice
      ? {
          a: ir.lattice.a,
          b: ir.lattice.b,
          c: ir.lattice.c,
          alpha: ir.lattice.alpha,
          beta: ir.lattice.beta,
          gamma: ir.lattice.gamma,
          matrix: ir.lattice.matrix,
          volume: ir.lattice.volume,
        }
      : undefined,
    sites: ir.sites.map((s) => ({
      id: s.id,
      label: s.label,
      element: s.element,
      u: s.fract[0],
      v: s.fract[1],
      w: s.fract[2],
      x: s.cart[0],
      y: s.cart[1],
      z: s.cart[2],
      occupancy: s.occupancy,
      charge: s.charge,
    })),
  }
}

export function toViewerAnalysis(
  ir: AtomicStructureIR,
  analysis: StructureAnalysisResult,
): ChemAnalysis {
  return {
    formula: analysis.formula,
    spaceGroup: ir.spaceGroup,
    volume: analysis.volume ?? undefined,
    density: analysis.densityGcm3 ?? undefined,
    densityGcm3: analysis.densityGcm3,
    atomCount: analysis.atomCount,
    cellMatrix: ir.lattice?.matrix,
    latticeMatrix: ir.lattice?.matrix,
    reciprocalMatrix: ir.lattice?.reciprocalMatrix,
    displayAtoms: analysis.displayAtoms.map((a) => ({
      index: a.index,
      siteIndex: a.siteIndex,
      label: a.label,
      element: a.element,
      u: a.fract[0],
      v: a.fract[1],
      w: a.fract[2],
      x: a.cart[0],
      y: a.cart[1],
      z: a.cart[2],
      cart: a.cart,
      fract: a.fract,
      color: a.color,
      covalentRadius: a.covalentRadius,
      vdwRadius: a.vdwRadius,
    })),
    bonds: analysis.bonds.map((b) => ({
      a: b.a,
      b: b.b,
      length: b.length,
      elementA: b.elementA,
      elementB: b.elementB,
    })),
    bondStats: analysis.bondStats.map((s) => ({
      pair: s.pair,
      count: s.count,
      min: s.min,
      avg: s.mean,
      mean: s.mean,
      max: s.max,
    })),
    polyhedra: analysis.polyhedra.map((p) => ({
      centerIndex: p.centerIndex,
      centerElement: p.centerElement,
      ligandIndices: p.ligandIndices,
      faces: p.faces,
      color: p.color,
    })),
    planes: analysis.planes.map((pl) => ({
      h: pl.h,
      k: pl.k,
      l: pl.l,
      dSpacing: pl.dSpacing,
      color: pl.color,
      polygon: pl.verticesCart,
      vertices: pl.verticesCart,
    })),
    xrdPeaks: analysis.xrdPeaks,
    xrd: {
      wavelength: 1.540598,
      twoThetaMax: 80,
      peaks: analysis.xrdPeaks,
    },
    rdf: {
      rMax: 6.0,
      points: analysis.rdf.map((pt) => ({ r: pt.r, g: pt.g })),
    },
  }
}

export function fromViewerStructure(
  vs: ChemStructure,
  fallbackIr: AtomicStructureIR | null,
  fallbackFormat: ChemFormat = 'cif',
): AtomicStructureIR {
  const latRaw = vs.lattice || vs.cell
  const lattice =
    latRaw &&
    Number.isFinite(latRaw.a) &&
    Number.isFinite(latRaw.b) &&
    Number.isFinite(latRaw.c) &&
    latRaw.a > 0 &&
    latRaw.b > 0 &&
    latRaw.c > 0
      ? latticeFromParams(
          latRaw.a,
          latRaw.b,
          latRaw.c,
          Number.isFinite(latRaw.alpha) ? latRaw.alpha : 90,
          Number.isFinite(latRaw.beta) ? latRaw.beta : 90,
          Number.isFinite(latRaw.gamma) ? latRaw.gamma : 90,
        )
      : (fallbackIr?.lattice ?? null)

  const rawSites = Array.isArray(vs.sites)
    ? vs.sites
    : Array.isArray(vs.atoms)
      ? vs.atoms
      : []

  const sites = rawSites.map((s, idx) => {
    const elem = normalizeElementSymbol(s.element || 'C')
    const label = (s.label || '').trim() || `${elem}${idx + 1}`
    const u = Number.isFinite(s.u) ? s.u : 0
    const v = Number.isFinite(s.v) ? s.v : 0
    const w = Number.isFinite(s.w) ? s.w : 0
    const fract: Vec3 = [u, v, w]
    const cart: Vec3 = lattice
      ? fractToCart(fract, lattice.matrix)
      : [
          Number.isFinite(s.x) ? Number(s.x) : u,
          Number.isFinite(s.y) ? Number(s.y) : v,
          Number.isFinite(s.z) ? Number(s.z) : w,
        ]
    return {
      id: s.id || `site_${idx + 1}`,
      label,
      element: elem,
      fract,
      cart,
      ...(s.occupancy !== undefined ? { occupancy: s.occupancy } : {}),
      ...(s.charge !== undefined ? { charge: s.charge } : {}),
    }
  })

  const fmt: ChemFormat =
    vs.format === 'poscar' || vs.format === 'xyz' || vs.format === 'cif'
      ? vs.format
      : (fallbackIr?.sourceFormat ?? fallbackFormat)

  return {
    kind: 'unichem.structure',
    schemaVersion: 1,
    name: vs.name || fallbackIr?.name || 'structure',
    sourceFormat: fmt,
    formula: computeFormula(sites),
    spaceGroup: vs.spaceGroup || fallbackIr?.spaceGroup || 'P1',
    pbc: lattice ? [true, true, true] : [false, false, false],
    lattice,
    sites,
    densityGcm3: computeDensity(sites, lattice),
    comment: fallbackIr?.comment,
  }
}

export function toChemMeasurement(res: UniChemMeasurementResult): ChemMeasurement {
  return {
    kind: res.kind,
    atomIndices: [...res.atomIndices],
    labels: [...res.labels],
    value: res.value,
    unit: res.unit,
    directDistance: res.directDistance,
    pbcDistance: res.micDistance,
    angleDeg: res.kind === 'angle' ? res.value : undefined,
    dihedralDeg: res.kind === 'dihedral' ? res.value : undefined,
    neighbors: res.neighbors?.map((n) => ({
      index: n.index,
      label: n.label,
      element: n.element,
      distance: n.distance,
    })),
    degenerate: res.degenerate,
    degenerateReason: res.degenerateReason,
    prompt: res.prompt,
    summary: res.summary,
  }
}

export function evaluateUniChemMeasurement(
  displayAtoms: readonly DisplayAtom[],
  structure: AtomicStructureIR,
  atomIndices: readonly number[],
  usePbc = true,
): UniChemMeasurementResult {
  if (atomIndices.length < 1 || atomIndices.length > 4) {
    throw new Error('UniChem 几何测量仅支持 1 至 4 个原子索引')
  }

  const atoms = atomIndices.map((idx) => {
    const found = displayAtoms[idx]
    if (!found) {
      throw new Error(`无效的原子索引: ${idx}`)
    }
    return found
  })
  const labels = atoms.map((a) => `${a.label}#${a.index}`)

  const bondVec = (a: DisplayAtom, b: DisplayAtom): Vec3 => {
    if (usePbc && structure.lattice) {
      return minimumImageVector(a.cart, b.cart, structure.lattice)
    }
    return vecSub(b.cart, a.cart)
  }

  const COINCIDENT_EPS = 1e-5
  const COLLINEAR_SIN_EPS = 1e-4

  if (atoms.length === 1) {
    const base = measureGeometry(displayAtoms, structure, atomIndices, usePbc)
    return {
      kind: 'atom',
      atomIndices: [...atomIndices],
      labels,
      value: null,
      neighbors: base.neighbors ?? [],
      degenerate: false,
      prompt: `已选中 ${labels[0]}（最近邻 ${(base.neighbors ?? []).length} 个），继续选择第 2 个原子可测键长。`,
      summary: `${labels[0]} (${atoms[0]!.element})`,
    }
  }

  if (atoms.length === 2) {
    const base = measureGeometry(displayAtoms, structure, atomIndices, usePbc)
    const dist = usePbc && structure.lattice ? (base.micDistance ?? 0) : (base.directDistance ?? 0)
    const coincident =
      atomIndices[0] === atomIndices[1] || !Number.isFinite(dist) || dist < COINCIDENT_EPS
    if (coincident) {
      return {
        kind: 'distance',
        atomIndices: [...atomIndices],
        labels,
        value: null,
        unit: 'Å',
        directDistance: base.directDistance ?? 0,
        micDistance: base.micDistance ?? 0,
        degenerate: true,
        degenerateReason: 'coincident-atoms',
        prompt: `退化几何提示：${labels[0]} 与 ${labels[1]} 原子重合或间距过近 (< 1e-5 Å)，请在备选原子列表中选择不同原子。`,
        summary: `${labels[0]}-${labels[1]}: 重合原子 (退化几何)`,
      }
    }
    return {
      kind: 'distance',
      atomIndices: [...atomIndices],
      labels,
      value: dist,
      unit: 'Å',
      directDistance: base.directDistance,
      micDistance: base.micDistance,
      degenerate: false,
      prompt: `2 原子键长已计算，继续选择第 3 个原子可测键角。`,
      summary: `${labels[0]}-${labels[1]}: ${dist.toFixed(4)} Å`,
    }
  }

  if (atoms.length === 3) {
    const v1 = bondVec(atoms[1]!, atoms[0]!)
    const v2 = bondVec(atoms[1]!, atoms[2]!)
    const len1 = vecNorm(v1)
    const len2 = vecNorm(v2)
    const len13 = vecNorm(bondVec(atoms[0]!, atoms[2]!))

    if (
      atomIndices[0] === atomIndices[1] ||
      atomIndices[1] === atomIndices[2] ||
      atomIndices[0] === atomIndices[2] ||
      !Number.isFinite(len1) ||
      !Number.isFinite(len2) ||
      len1 < COINCIDENT_EPS ||
      len2 < COINCIDENT_EPS ||
      len13 < COINCIDENT_EPS
    ) {
      return {
        kind: 'angle',
        atomIndices: [...atomIndices],
        labels,
        value: null,
        unit: '°',
        degenerate: true,
        degenerateReason:
          len1 < COINCIDENT_EPS || len2 < COINCIDENT_EPS ? 'zero-length-vector' : 'coincident-atoms',
        prompt: `退化几何提示：所选 3 原子中存在重合原子或零长度键向量，无法计算有效键角。`,
        summary: `${labels.join('-')}: 退化几何 (重合原子)`,
      }
    }

    const crossLen = vecNorm(vecCross(v1, v2))
    const sinTheta = crossLen / (len1 * len2)
    const base = measureGeometry(displayAtoms, structure, atomIndices, usePbc)
    const angle = Number.isFinite(base.value) ? Number(base.value) : 0
    if (sinTheta < COLLINEAR_SIN_EPS) {
      return {
        kind: 'angle',
        atomIndices: [...atomIndices],
        labels,
        value: angle,
        unit: '°',
        degenerate: true,
        degenerateReason: 'collinear-atoms',
        prompt: `退化几何提示：${labels.join(' - ')} 三原子共线（夹角 ${angle.toFixed(2)}°），无法唯一张成平面；若继续测第 4 原子二面角将无定义。`,
        summary: `${labels.join('-')}: ${angle.toFixed(2)}° (共线退化)`,
      }
    }

    return {
      kind: 'angle',
      atomIndices: [...atomIndices],
      labels,
      value: angle,
      unit: '°',
      degenerate: false,
      prompt: `3 原子键角已计算，继续选择第 4 个原子可测二面角。`,
      summary: `${labels.join('-')}: ${angle.toFixed(2)}°`,
    }
  }

  // 4 atoms: dihedral angle with explicit collinearity & zero-vector protection
  const uniqueCount = new Set(atomIndices).size
  const b1 = bondVec(atoms[0]!, atoms[1]!)
  const b2 = bondVec(atoms[1]!, atoms[2]!)
  const b3 = bondVec(atoms[2]!, atoms[3]!)
  const l1 = vecNorm(b1)
  const l2 = vecNorm(b2)
  const l3 = vecNorm(b3)

  if (
    uniqueCount < 4 ||
    !Number.isFinite(l1) ||
    !Number.isFinite(l2) ||
    !Number.isFinite(l3) ||
    l1 < COINCIDENT_EPS ||
    l2 < COINCIDENT_EPS ||
    l3 < COINCIDENT_EPS
  ) {
    return {
      kind: 'dihedral',
      atomIndices: [...atomIndices],
      labels,
      value: null,
      unit: '°',
      degenerate: true,
      degenerateReason: uniqueCount < 4 ? 'coincident-atoms' : 'zero-length-vector',
      prompt: `退化几何提示：4 原子二面角选择中存在重合原子或零距离向量，无法定义二面角平面。`,
      summary: `二面角 (${labels.join('-')}): 退化几何 (重合/零向量)`,
    }
  }

  const n1 = vecCross(b1, b2)
  const n2 = vecCross(b2, b3)
  const sin1 = vecNorm(n1) / (l1 * l2)
  const sin2 = vecNorm(n2) / (l2 * l3)
  if (sin1 < COLLINEAR_SIN_EPS || sin2 < COLLINEAR_SIN_EPS) {
    const whichTriplet =
      sin1 < COLLINEAR_SIN_EPS
        ? `${labels[0]}-${labels[1]}-${labels[2]}`
        : `${labels[1]}-${labels[2]}-${labels[3]}`
    return {
      kind: 'dihedral',
      atomIndices: [...atomIndices],
      labels,
      value: null,
      unit: '°',
      degenerate: true,
      degenerateReason: 'collinear-atoms',
      prompt: `退化几何提示：原子三元组 ${whichTriplet} 共线，法向量退化为零，二面角无定义，请改选非共线原子。`,
      summary: `二面角 (${labels.join('-')}): 共线退化 (无定义)`,
    }
  }

  const base = measureGeometry(displayAtoms, structure, atomIndices, usePbc)
  const dihedral = Number.isFinite(base.value) ? Number(base.value) : 0
  return {
    kind: 'dihedral',
    atomIndices: [...atomIndices],
    labels,
    value: dihedral,
    unit: '°',
    degenerate: false,
    prompt: `4 原子有符号二面角已计算（范围 [-180°, 180°]）。`,
    summary: `二面角 (${labels.join('-')}): ${dihedral.toFixed(2)}°`,
  }
}

export class UniChemRuntimeController {
  private sceneInitialized = false
  private disposed = false
  private structure: AtomicStructureIR | null = null
  private analysis: StructureAnalysisResult | null = null
  private fileName: string | null = null
  private filePath: string | null = null
  private sourceKind: 'sample' | 'file' | 'untitled' = 'untitled'
  private sourceId: string | undefined
  private sourceSha256: string | null = null
  private boundary: ChemBoundary = { ...DEFAULT_BOUNDARY }
  private bondFactor = DEFAULT_BOND_FACTOR
  private planes: ChemLatticePlaneSpec[] = []
  private rotationMatrix: number[] = [...DEFAULT_ROTATION]
  private cameraZoom = 1
  private cameraPanX = 0
  private cameraPanY = 0
  private cameraDisplayStyle: UniChemDisplayStyle = 'ball-stick'
  private cameraModifiedInSession = false
  private center: Vec3 = [0, 0, 0]
  private boundingRadius = 5
  private selectedIndices: number[] = []
  private measurement: UniChemMeasurementResult | null = null
  private measurementHistory: UniChemMeasurementResult[] = []
  private lastError: string | null = null
  private readonly workspaceId: string
  private readonly selectionFacade?: SelectionFacade

  constructor(options: {
    readonly workspaceId: string
    readonly selectionFacade?: SelectionFacade
  }) {
    // Intentionally LAZY: zero crystal parsing or 3D scene initialization on startup/setup.
    this.workspaceId = options.workspaceId
    this.selectionFacade = options.selectionFacade
  }

  private assertActive(): void {
    if (this.disposed) {
      throw new Error('UniChem 模块在当前工作区已停用或释放')
    }
  }

  public isSceneInitialized(): boolean {
    return this.sceneInitialized
  }

  public listSamples(): readonly ChemSampleMeta[] {
    return listChemSamples()
  }

  public loadSample(sampleId = 'srtio3'): UniChemStateSnapshot {
    this.assertActive()
    const found = CHEM_SAMPLES.find((s) => s.id === sampleId)
    if (!found) {
      throw new Error(`未找到内置晶体样本: ${sampleId}`)
    }
    this.sourceKind = 'sample'
    this.sourceId = sampleId
    this.filePath = null
    return this.loadContent({
      fileName: found.fileName,
      content: found.content,
      format: found.format,
      sourceKind: 'sample',
      sourceId: sampleId,
    })
  }

  public loadContent(input: {
    readonly fileName: string
    readonly content: string
    readonly format?: ChemFormat
    readonly filePath?: string
    readonly sourceKind?: 'sample' | 'file' | 'untitled'
    readonly sourceId?: string
    readonly boundary?: ChemBoundary
    readonly bondFactor?: number
    readonly planes?: ChemLatticePlaneSpec[]
  }): UniChemStateSnapshot {
    this.assertActive()
    const raw = String(input.content ?? '')
    if (!raw.trim()) {
      this.lastError = `晶体文件内容为空: ${input.fileName}`
      throw new Error(this.lastError)
    }

    const boundary = input.boundary ? { ...input.boundary } : { ...DEFAULT_BOUNDARY }
    const bondFactor = Number.isFinite(input.bondFactor)
      ? Number(input.bondFactor)
      : DEFAULT_BOND_FACTOR
    const planes = Array.isArray(input.planes) ? [...input.planes] : []

    let parsed: AtomicStructureIR
    let analysis: StructureAnalysisResult
    try {
      const fmt = input.format ?? detectChemFormat(input.fileName, raw)
      parsed = parseStructure(raw, input.fileName, fmt)
      if (!parsed.sites || parsed.sites.length === 0) {
        throw new Error('未解析到任何有效原子位点')
      }
      analysis = analyzeStructure(parsed, {
        boundary,
        bondFactor,
        planes: toEnginePlanes(planes),
        xrdWavelength: 1.540598,
        xrdTwoThetaMax: 80,
      })
      if (analysis.displayAtoms.length === 0) {
        throw new Error('边界展开后无可见原子')
      }
    } catch (err) {
      this.lastError = err instanceof Error ? err.message : String(err)
      throw new Error(this.lastError)
    }

    this.applyAnalyzedState(parsed, analysis, {
      fileName: input.fileName,
      filePath: input.filePath ?? null,
      sourceKind: input.sourceKind ?? 'file',
      sourceId: input.sourceId,
      sourceSha256: safeSha256(raw),
      boundary,
      bondFactor,
      planes,
    })
    return this.getSnapshot()
  }

  private applyAnalyzedState(
    parsed: AtomicStructureIR,
    analysis: StructureAnalysisResult,
    meta: {
      readonly fileName: string
      readonly filePath: string | null
      readonly sourceKind: 'sample' | 'file' | 'untitled'
      readonly sourceId?: string
      readonly sourceSha256: string
      readonly boundary: ChemBoundary
      readonly bondFactor: number
      readonly planes: ChemLatticePlaneSpec[]
    },
  ): void {
    this.structure = parsed
    this.analysis = analysis
    this.fileName = meta.fileName
    this.filePath = meta.filePath
    this.sourceKind = meta.sourceKind
    this.sourceId = meta.sourceId
    this.sourceSha256 = meta.sourceSha256
    this.boundary = meta.boundary
    this.bondFactor = meta.bondFactor
    this.planes = meta.planes
    this.selectedIndices = []
    this.measurement = null
    this.lastError = null
    this.sceneInitialized = true

    let cx = 0
    let cy = 0
    let cz = 0
    for (const a of analysis.displayAtoms) {
      cx += a.cart[0]
      cy += a.cart[1]
      cz += a.cart[2]
    }
    const n = Math.max(1, analysis.displayAtoms.length)
    this.center = [cx / n, cy / n, cz / n]
    let maxR = 2.0
    for (const a of analysis.displayAtoms) {
      const d = vecNorm(vecSub(a.cart, this.center)) + a.vdwRadius
      if (d > maxR) maxR = d
    }
    this.boundingRadius = maxR
  }

  public reanalyze(options: {
    readonly structure?: AtomicStructureIR
    readonly boundary?: ChemBoundary
    readonly bondFactor?: number
    readonly planes?: ChemLatticePlaneSpec[]
  }): ViewerStatePayload {
    this.assertActive()
    const targetStructure = options.structure ?? this.structure
    if (!targetStructure) {
      throw new Error('尚未加载晶体结构')
    }
    const boundary = options.boundary ?? this.boundary
    const bondFactor = Number.isFinite(options.bondFactor)
      ? Number(options.bondFactor)
      : this.bondFactor
    const planes = options.planes ?? this.planes
    const analysis = analyzeStructure(targetStructure, {
      boundary,
      bondFactor,
      planes: toEnginePlanes(planes),
      xrdWavelength: 1.540598,
      xrdTwoThetaMax: 80,
    })
    this.applyAnalyzedState(targetStructure, analysis, {
      fileName: this.fileName || `${targetStructure.name}.${targetStructure.sourceFormat}`,
      filePath: this.filePath,
      sourceKind: this.sourceKind,
      sourceId: this.sourceId,
      sourceSha256: this.sourceSha256 ?? safeSha256(targetStructure.formula),
      boundary,
      bondFactor,
      planes,
    })
    return this.getViewerState()
  }

  public transformSupercell(na: number, nb: number, nc: number): ViewerStatePayload {
    this.assertActive()
    if (!this.structure) {
      throw new Error('尚未加载晶体结构')
    }
    const nextStructure = makeSupercell(this.structure, na, nb, nc)
    return this.reanalyze({ structure: nextStructure })
  }

  public rotateView(deltaYawRad: number, deltaPitchRad: number): readonly number[] {
    this.assertActive()
    if (!Number.isFinite(deltaYawRad) || !Number.isFinite(deltaPitchRad)) {
      throw new Error('旋转角度必须为有限数值')
    }
    const r = mulMat3(rotX(deltaPitchRad), rotY(deltaYawRad))
    this.rotationMatrix = mulMat3(r, this.rotationMatrix)
    this.cameraModifiedInSession = true
    return Object.freeze([...this.rotationMatrix])
  }

  public setRotationMatrix(matrix: readonly number[]): readonly number[] {
    this.assertActive()
    if (matrix.length !== 9 || !matrix.every(Number.isFinite)) {
      throw new Error('旋转矩阵必须包含 9 个有限数值')
    }
    this.rotationMatrix = [...matrix]
    this.cameraModifiedInSession = true
    return Object.freeze([...this.rotationMatrix])
  }

  public updateCameraView(input: {
    readonly deltaYawRad?: number
    readonly deltaPitchRad?: number
    readonly zoom?: number
    readonly panX?: number
    readonly panY?: number
    readonly displayStyle?: UniChemDisplayStyle
  }): UniChemCameraState {
    this.assertActive()
    if (input.deltaYawRad !== undefined || input.deltaPitchRad !== undefined) {
      this.rotateView(input.deltaYawRad ?? 0, input.deltaPitchRad ?? 0)
    }
    if (input.zoom !== undefined) {
      if (!Number.isFinite(input.zoom) || input.zoom <= 0) {
        throw new Error('相机缩放比例必须为正有限数值')
      }
      this.cameraZoom = input.zoom
      this.cameraModifiedInSession = true
    }
    if (input.panX !== undefined) {
      if (!Number.isFinite(input.panX)) throw new Error('相机平移 X 必须为有限数值')
      this.cameraPanX = input.panX
      this.cameraModifiedInSession = true
    }
    if (input.panY !== undefined) {
      if (!Number.isFinite(input.panY)) throw new Error('相机平移 Y 必须为有限数值')
      this.cameraPanY = input.panY
      this.cameraModifiedInSession = true
    }
    if (input.displayStyle !== undefined) {
      this.cameraDisplayStyle = input.displayStyle
      this.cameraModifiedInSession = true
    }
    return this.getCameraState()
  }

  public resetCameraView(): UniChemCameraState {
    this.assertActive()
    this.rotationMatrix = [...DEFAULT_ROTATION]
    this.cameraZoom = 1
    this.cameraPanX = 0
    this.cameraPanY = 0
    this.cameraDisplayStyle = 'ball-stick'
    this.cameraModifiedInSession = false
    return this.getCameraState()
  }

  public getCameraState(): UniChemCameraState {
    return Object.freeze({
      rotationMatrix: Object.freeze([...this.rotationMatrix]),
      zoom: this.cameraZoom,
      panX: this.cameraPanX,
      panY: this.cameraPanY,
      displayStyle: this.cameraDisplayStyle,
      persisted: false as const,
      modifiedInSession: this.cameraModifiedInSession,
      notice: UNICHEM_TRANSIENT_CAMERA_NOTICE,
    })
  }

  public projectAtoms(
    viewport: UniChemViewport = { width: 640, height: 480 },
  ): readonly UniChemProjectedAtom[] {
    this.assertActive()
    if (!this.sceneInitialized || !this.analysis) return Object.freeze([])

    const width = Math.max(100, viewport.width)
    const height = Math.max(100, viewport.height)
    const zoom = viewport.zoom ?? 1
    const panX = viewport.panX ?? 0
    const panY = viewport.panY ?? 0
    const style = viewport.displayStyle ?? 'ball-stick'
    const baseScale = (Math.min(width, height) / (this.boundingRadius * 2.75)) * zoom

    const rawProjected = this.analysis.displayAtoms.map((atom) => {
      const rel = vecSub(atom.cart, this.center)
      const cam = matVec(this.rotationMatrix, rel)
      const sx = width * 0.5 + panX + cam[0] * baseScale
      const sy = height * 0.5 + panY - cam[1] * baseScale
      let rWorld = atom.covalentRadius * 0.36
      if (style === 'space-filling') rWorld = atom.vdwRadius * 0.85
      else if (style === 'wireframe') rWorld = 0.16
      else if (style === 'polyhedral') rWorld = atom.covalentRadius * 0.3
      const rPx = Math.max(3, rWorld * baseScale)
      return {
        index: atom.index,
        label: atom.label,
        element: atom.element,
        sx,
        sy,
        z: cam[2],
        rPx,
        hitRadius: Math.max(rPx + 4, 9),
        cart: atom.cart,
        fract: atom.fract,
      }
    })

    const frontSorted = [...rawProjected].sort((a, b) => b.z - a.z)
    const occludedSet = new Set<number>()
    for (let i = 0; i < frontSorted.length; i++) {
      const front = frontSorted[i]!
      for (let j = i + 1; j < frontSorted.length; j++) {
        const back = frontSorted[j]!
        if (Math.hypot(front.sx - back.sx, front.sy - back.sy) <= Math.max(front.rPx * 0.75, 4)) {
          occludedSet.add(back.index)
        }
      }
    }

    return Object.freeze(
      rawProjected.map((p) =>
        Object.freeze({
          ...p,
          occludedByFront: occludedSet.has(p.index),
        }),
      ),
    )
  }

  public pickAtScreenPoint(
    sx: number,
    sy: number,
    viewport: UniChemViewport = { width: 640, height: 480 },
    options: { readonly usePbc?: boolean } = {},
  ): UniChemScreenPickResult {
    this.assertActive()
    const projected = this.projectAtoms(viewport)
    const hits = projected
      .map((p) => ({
        atom: p,
        dist: Math.hypot(sx - p.sx, sy - p.sy),
      }))
      .filter((h) => h.dist <= h.atom.hitRadius)
      .sort((a, b) => b.atom.z - a.atom.z || a.dist - b.dist)

    if (hits.length === 0) {
      return {
        pickedAtomIndex: null,
        occludedCandidates: Object.freeze([]),
        fallbackListUsed: false,
      }
    }

    const front = hits[0]!
    this.pickAtom(front.atom.index, { toggle: true, usePbc: options.usePbc ?? true })

    return {
      pickedAtomIndex: front.atom.index,
      occludedCandidates: Object.freeze(
        hits.map((h, idx) =>
          Object.freeze({
            index: h.atom.index,
            label: h.atom.label,
            element: h.atom.element,
            z: h.atom.z,
            distancePx: h.dist,
            occluded: idx > 0,
          }),
        ),
      ),
      fallbackListUsed: false,
    }
  }

  public listFallbackAtoms(
    query = '',
    viewport: UniChemViewport = { width: 640, height: 480 },
  ): readonly UniChemProjectedAtom[] {
    this.assertActive()
    const all = this.projectAtoms(viewport)
    const q = query.trim().toLowerCase()
    const filtered = q
      ? all.filter(
          (a) =>
            a.label.toLowerCase().includes(q) ||
            a.element.toLowerCase().includes(q) ||
            String(a.index) === q,
        )
      : all
    return Object.freeze([...filtered])
  }

  public pickAtom(
    atomIndex: number,
    options: { readonly toggle?: boolean; readonly usePbc?: boolean } = {},
  ): UniChemMeasurementResult | null {
    this.assertActive()
    if (!this.sceneInitialized || !this.analysis || !this.structure) {
      throw new Error('尚未加载晶体结构，请先打开 CIF/XYZ/VASP 或内置样本')
    }
    if (!Number.isInteger(atomIndex) || atomIndex < 0 || atomIndex >= this.analysis.displayAtoms.length) {
      throw new Error(`原子索引越界: ${atomIndex}`)
    }

    const toggle = options.toggle ?? true
    const existingIdx = this.selectedIndices.indexOf(atomIndex)
    if (existingIdx >= 0 && toggle) {
      this.selectedIndices.splice(existingIdx, 1)
    } else {
      if (this.selectedIndices.length >= 4) {
        this.selectedIndices = []
      }
      this.selectedIndices.push(atomIndex)
    }

    if (this.selectedIndices.length === 0) {
      this.measurement = null
      return null
    }

    const result = evaluateUniChemMeasurement(
      this.analysis.displayAtoms,
      this.structure,
      this.selectedIndices,
      options.usePbc ?? true,
    )
    this.measurement = result
    this.measurementHistory = [result, ...this.measurementHistory].slice(0, 20)

    try {
      this.selectionFacade?.emitSelection({
        moduleId: 'unichem',
        kind: `chem-${result.kind}`,
        itemIds: this.selectedIndices.map((i) => `atom:${i}`),
        primaryId: `atom:${atomIndex}`,
      })
    } catch {
      // Optional selection bus degradation
    }

    return result
  }

  public measureExplicit(
    atomIndices: readonly number[],
    options: { readonly usePbc?: boolean } = {},
  ): UniChemMeasurementResult {
    this.assertActive()
    if (!this.sceneInitialized || !this.analysis || !this.structure) {
      throw new Error('尚未加载晶体结构')
    }
    const result = evaluateUniChemMeasurement(
      this.analysis.displayAtoms,
      this.structure,
      atomIndices,
      options.usePbc ?? true,
    )
    this.selectedIndices = [...atomIndices]
    this.measurement = result
    this.measurementHistory = [result, ...this.measurementHistory].slice(0, 20)
    return result
  }

  public clearMeasurement(): void {
    this.selectedIndices = []
    this.measurement = null
  }

  public exportStructure(format: ChemFormat): {
    readonly format: ChemFormat
    readonly suggestedExt: string
    readonly fileName: string
    readonly content: string
    readonly sha256: string
  } {
    this.assertActive()
    if (!this.structure) {
      throw new Error('当前没有可导出的晶体结构')
    }
    const emitted = emitStructure(this.structure, format)
    const ext = emitted.suggestedExt || (format === 'poscar' ? '.vasp' : `.${format}`)
    const base = (this.fileName || this.structure.name || 'structure').replace(/\.[^.]+$/, '')
    return {
      format,
      suggestedExt: ext,
      fileName: `${base}${ext}`,
      content: emitted.content,
      sha256: safeSha256(emitted.content),
    }
  }

  public getStructure(): AtomicStructureIR | null {
    return this.structure
  }

  public getAnalysis(): StructureAnalysisResult | null {
    return this.analysis
  }

  public getViewerState(overrides: {
    readonly title?: string
    readonly viewType?: string
    readonly filePath?: string
    readonly fileName?: string
    readonly canSave?: boolean
    readonly error?: string | null
  } = {}): ViewerStatePayload {
    const structure = this.structure ? toViewerStructure(this.structure) : null
    const analysis =
      this.structure && this.analysis ? toViewerAnalysis(this.structure, this.analysis) : null
    const fileName = overrides.fileName ?? this.fileName ?? undefined
    const title =
      overrides.title ??
      (fileName
        ? `UniChem: ${fileName}`
        : this.structure
          ? `UniChem: ${this.structure.name || this.structure.formula}`
          : 'UniChem 3D 晶体工作台')

    return {
      title,
      viewType: overrides.viewType ?? STRUCTURE_EDITOR_VIEW_TYPE,
      sourceKind: this.sourceKind,
      sourceId: this.sourceId,
      filePath: overrides.filePath ?? this.filePath ?? undefined,
      fileName,
      canSave: overrides.canSave ?? Boolean(this.filePath),
      structure,
      analysis,
      boundary: { ...this.boundary },
      bondFactor: this.bondFactor,
      planes: [...this.planes],
      error: overrides.error ?? this.lastError,
    }
  }

  public getSnapshot(): UniChemStateSnapshot {
    return Object.freeze({
      sceneInitialized: this.sceneInitialized,
      disposed: this.disposed,
      fileName: this.fileName,
      format: this.structure?.sourceFormat ?? null,
      formula: this.structure?.formula ?? null,
      spaceGroup: this.structure?.spaceGroup ?? null,
      atomCount: this.structure?.sites.length ?? 0,
      displayAtomCount: this.analysis?.displayAtoms.length ?? 0,
      bondCount: this.analysis?.bonds.length ?? 0,
      rotationMatrix: Object.freeze([...this.rotationMatrix]),
      cameraState: this.getCameraState(),
      transientStateNotice: UNICHEM_TRANSIENT_CAMERA_NOTICE,
      selectedIndices: Object.freeze([...this.selectedIndices]),
      measurement: this.measurement,
      measurementHistory: Object.freeze([...this.measurementHistory]),
      error: this.lastError,
      sourceSha256: this.sourceSha256,
      workspaceId: this.workspaceId,
    })
  }

  public dispose(): void {
    this.disposed = true
    this.sceneInitialized = false
    this.structure = null
    this.analysis = null
    this.rotationMatrix = [...DEFAULT_ROTATION]
    this.cameraZoom = 1
    this.cameraPanX = 0
    this.cameraPanY = 0
    this.cameraDisplayStyle = 'ball-stick'
    this.cameraModifiedInSession = false
    this.selectedIndices = []
    this.measurement = null
    this.measurementHistory = []
  }
}

function toEnginePlanes(planes: readonly ChemLatticePlaneSpec[]): LatticePlaneSpec[] {
  return planes.map((pl, idx) => ({
    id: `plane_${idx}`,
    h: Math.round(Number(pl.h) || 0),
    k: Math.round(Number(pl.k) || 0),
    l: Math.round(Number(pl.l) || 0),
    dOffset: Number.isFinite(Number(pl.dOffset)) ? Number(pl.dOffset) : 1.0,
    color: pl.color,
  }))
}

async function scanWorkspaceCrystalFiles(
  workspaceRoot: string | undefined,
  vscodeApi: typeof import('vscode') | null,
): Promise<Array<{ fsPath: string; relativePath: string }>> {
  if (vscodeApi?.workspace?.workspaceFolders && vscodeApi.workspace.workspaceFolders.length > 0) {
    const exclude = '{**/node_modules/**,**/.git/**,**/dist/**,**/out/**}'
    const [extFiles, poscarFiles, contcarFiles] = await Promise.all([
      vscodeApi.workspace.findFiles('**/*.{cif,vasp,xyz}', exclude, 50),
      vscodeApi.workspace.findFiles('**/POSCAR', exclude, 50),
      vscodeApi.workspace.findFiles('**/CONTCAR', exclude, 50),
    ])
    const seen = new Set<string>()
    const merged: Array<{ fsPath: string; relativePath: string }> = []
    for (const uri of [...extFiles, ...poscarFiles, ...contcarFiles]) {
      if (seen.has(uri.fsPath)) continue
      seen.add(uri.fsPath)
      merged.push({
        fsPath: uri.fsPath,
        relativePath: vscodeApi.workspace.asRelativePath(uri, false),
      })
      if (merged.length >= 50) break
    }
    merged.sort((a, b) => a.relativePath.localeCompare(b.relativePath))
    return merged
  }

  if (!workspaceRoot || !fs.existsSync(workspaceRoot)) return []
  const out: Array<{ fsPath: string; relativePath: string }> = []
  const walk = (dir: string, depth: number) => {
    if (depth > 3 || out.length >= 50) return
    let entries: fs.Dirent[]
    try {
      entries = fs.readdirSync(dir, { withFileTypes: true })
    } catch {
      return
    }
    for (const ent of entries) {
      if (out.length >= 50) break
      if (ent.name === 'node_modules' || ent.name === '.git' || ent.name === 'dist' || ent.name === 'out') {
        continue
      }
      const full = path.join(dir, ent.name)
      if (ent.isDirectory()) {
        walk(full, depth + 1)
      } else if (ent.isFile()) {
        const lower = ent.name.toLowerCase()
        if (
          lower.endsWith('.cif') ||
          lower.endsWith('.vasp') ||
          lower.endsWith('.xyz') ||
          lower === 'poscar' ||
          lower === 'contcar'
        ) {
          out.push({
            fsPath: full,
            relativePath: path.relative(workspaceRoot, full),
          })
        }
      }
    }
  }
  walk(workspaceRoot, 0)
  out.sort((a, b) => a.relativePath.localeCompare(b.relativePath))
  return out
}

export async function setup(api: SubpluginApi): Promise<void> {
  const ui = api.hostService<VscodeUiHostFacade>('union.vscodeUi')
  const bus = api.hostService<ContextBusFacade>('union.contextBus')
  let selectionFacade: SelectionFacade | undefined
  try {
    selectionFacade = api.hostService<SelectionFacade>('union.selection')
  } catch {
    selectionFacade = undefined
  }
  try {
    const sessionBridge = api.hostService<SessionBridgeFacade>('union.sessionBridge')
    const wsId = bus.getActiveWorkspace()?.workspaceId || 'empty-window'
    sessionBridge.openSession({ moduleId: 'unichem', workspaceId: wsId })
  } catch {
    // Optional gateway.client session bridge degradation
  }

  const wsSnapshot = bus.getActiveWorkspace()
  const controller = new UniChemRuntimeController({
    workspaceId: wsSnapshot?.workspaceId || 'empty-window',
    selectionFacade,
  })
  api.provide(controller)

  const vscodeApi = getVscodeApi()
  let workbenchPanel: VscodeWebviewPanelLike | null = null
  const trackedPanels = new Set<VscodeWebviewPanelLike>()
  const panelCleanupDisposables = new Map<VscodeWebviewPanelLike, VscodeDisposable[]>()
  let workspaceFilesCache: Array<{ fsPath: string; relativePath: string }> = []

  const disposePanelResources = (panel: VscodeWebviewPanelLike) => {
    const list = panelCleanupDisposables.get(panel)
    if (list) {
      for (const d of list.splice(0)) {
        try {
          d.dispose()
        } catch {
          // ignore cleanup errors
        }
      }
      panelCleanupDisposables.delete(panel)
    }
    trackedPanels.delete(panel)
    if (workbenchPanel === panel) {
      workbenchPanel = null
    }
  }

  api.onDispose(() => {
    for (const panel of [...trackedPanels]) {
      disposePanelResources(panel)
      try {
        panel.dispose()
      } catch {
        // ignore already disposed panels
      }
    }
    trackedPanels.clear()
    workbenchPanel = null
    controller.dispose()
  })

  const exportWithDialogOrTarget = async (
    format: ChemFormat,
    outputPath?: string,
    dryRun?: boolean,
  ) => {
    const exported = controller.exportStructure(format)
    if (outputPath) {
      fs.mkdirSync(path.dirname(outputPath), { recursive: true })
      fs.writeFileSync(outputPath, exported.content, 'utf8')
      return {
        ok: true,
        moduleId,
        format,
        filePath: outputPath,
        fileName: path.basename(outputPath),
        sha256: exported.sha256,
        content: exported.content,
      }
    }
    if (dryRun) {
      return {
        ok: true,
        moduleId,
        ...exported,
      }
    }
    if (vscodeApi?.window?.showSaveDialog) {
      const wsRoot = vscodeApi.workspace.workspaceFolders?.[0]?.uri
      const defaultUri = wsRoot ? vscodeApi.Uri.joinPath(wsRoot, exported.fileName) : undefined
      const saveUri = await vscodeApi.window.showSaveDialog({
        defaultUri,
        saveLabel: `导出为 ${format.toUpperCase()}`,
        filters:
          format === 'cif'
            ? { 'CIF Files': ['cif'] }
            : format === 'poscar'
              ? { 'VASP POSCAR': ['vasp', 'POSCAR'] }
              : { 'XYZ Files': ['xyz'] },
      })
      if (!saveUri) {
        return { ok: false, cancelled: true, moduleId, format }
      }
      await vscodeApi.workspace.fs.writeFile(saveUri, Buffer.from(exported.content, 'utf8'))
      void vscodeApi.window.showInformationMessage(
        `UniChem：已导出结构至 ${path.basename(saveUri.fsPath)}`,
      )
      return {
        ok: true,
        moduleId,
        format,
        filePath: saveUri.fsPath,
        fileName: path.basename(saveUri.fsPath),
        sha256: exported.sha256,
        content: exported.content,
      }
    }
    return {
      ok: true,
      moduleId,
      ...exported,
    }
  }

  const bindWebviewSession = (
    panel: VscodeWebviewPanelLike,
    options: {
      readonly viewType: string
      readonly getState: () => ViewerStatePayload
      readonly setState: (next: ViewerStatePayload) => void
      readonly getPanelIr: () => AtomicStructureIR | null
      readonly setPanelIr: (ir: AtomicStructureIR | null, analysis: StructureAnalysisResult | null) => void
      readonly getPanelAnalysis: () => StructureAnalysisResult | null
      readonly onSaveToDocument?: (structure: ChemStructure) => Promise<void>
      readonly extraDisposables?: VscodeDisposable[]
    },
  ) => {
    disposePanelResources(panel)
    trackedPanels.add(panel)
    const disposables: VscodeDisposable[] = [...(options.extraDisposables ?? [])]

    panel.webview.options = { enableScripts: true }

    const handleMessage = async (rawMsg: unknown) => {
      const msg = rawMsg as IncomingViewerMessage | undefined
      if (!msg || typeof msg.type !== 'string') return
      const wv: VscodeWebviewLike = panel.webview

      try {
        switch (msg.type) {
          case 'ready': {
            await wv.postMessage?.({
              type: 'state',
              state: options.getState(),
              cameraState: controller.getCameraState(),
              transientStateNotice: UNICHEM_TRANSIENT_CAMERA_NOTICE,
            })
            return
          }
          case 'analyze': {
            const current = options.getState()
            const boundary = msg.boundary ?? current.boundary
            const bondFactor = Number.isFinite(msg.bondFactor)
              ? Number(msg.bondFactor)
              : current.bondFactor
            const planes = Array.isArray(msg.planes) ? msg.planes : current.planes
            const baseIr = options.getPanelIr() ?? controller.getStructure()
            const nextIr = msg.structure
              ? fromViewerStructure(msg.structure, baseIr)
              : baseIr
            if (!nextIr) return
            const analysis = analyzeStructure(nextIr, {
              boundary,
              bondFactor,
              planes: toEnginePlanes(planes),
              xrdWavelength: 1.540598,
              xrdTwoThetaMax: 80,
            })
            options.setPanelIr(nextIr, analysis)
            const merged: ViewerStatePayload = {
              ...current,
              viewType: options.viewType,
              structure: toViewerStructure(nextIr),
              analysis: toViewerAnalysis(nextIr, analysis),
              boundary,
              bondFactor,
              planes,
              error: null,
            }
            options.setState(merged)
            await wv.postMessage?.({ type: 'state', state: merged })
            return
          }
          case 'measure': {
            if (!Array.isArray(msg.atomIndices) || msg.atomIndices.length === 0) return
            const panelIr = options.getPanelIr()
            const panelAnalysis = options.getPanelAnalysis()
            const measured =
              panelIr && panelAnalysis
                ? evaluateUniChemMeasurement(
                    panelAnalysis.displayAtoms,
                    panelIr,
                    msg.atomIndices,
                    msg.usePbc !== false,
                  )
                : controller.measureExplicit(msg.atomIndices, {
                    usePbc: msg.usePbc !== false,
                  })
            await wv.postMessage?.({
              type: 'measurement',
              measurement: toChemMeasurement(measured),
            })
            return
          }
          case 'pickAtom': {
            if (typeof msg.atomIndex !== 'number') return
            const res = controller.pickAtom(msg.atomIndex, { usePbc: msg.usePbc !== false })
            if (res) {
              await wv.postMessage?.({
                type: 'measurement',
                measurement: toChemMeasurement(res),
              })
            }
            return
          }
          case 'pickAtScreen': {
            const res = controller.pickAtScreenPoint(
              Number(msg.sx ?? 0),
              Number(msg.sy ?? 0),
              msg.viewport,
              { usePbc: msg.usePbc !== false },
            )
            await wv.postMessage?.({ type: 'pickResult', pickResult: res })
            return
          }
          case 'rotate': {
            const matrix = controller.rotateView(
              Number(msg.deltaYawRad ?? 0),
              Number(msg.deltaPitchRad ?? 0),
            )
            await wv.postMessage?.({
              type: 'rotation',
              rotationMatrix: matrix,
              cameraState: controller.getCameraState(),
              transientStateNotice: UNICHEM_TRANSIENT_CAMERA_NOTICE,
            })
            return
          }
          case 'updateCamera': {
            const cameraState = controller.updateCameraView({
              deltaYawRad: msg.deltaYawRad,
              deltaPitchRad: msg.deltaPitchRad,
              zoom: msg.zoom,
              panX: msg.panX,
              panY: msg.panY,
              displayStyle: msg.displayStyle,
            })
            await wv.postMessage?.({
              type: 'cameraState',
              cameraState,
              transientStateNotice: UNICHEM_TRANSIENT_CAMERA_NOTICE,
            })
            return
          }
          case 'resetCamera': {
            const cameraState = controller.resetCameraView()
            await wv.postMessage?.({
              type: 'cameraState',
              cameraState,
              transientStateNotice: UNICHEM_TRANSIENT_CAMERA_NOTICE,
            })
            return
          }
          case 'listFallbackAtoms': {
            const atoms = controller.listFallbackAtoms(msg.query ?? '', msg.viewport)
            await wv.postMessage?.({ type: 'fallbackAtoms', atoms })
            return
          }
          case 'supercell': {
            const current = options.getState()
            const baseIr = options.getPanelIr() ?? controller.getStructure()
            if (!baseIr) return
            const nextIr = makeSupercell(
              baseIr,
              Number(msg.na ?? 1),
              Number(msg.nb ?? 1),
              Number(msg.nc ?? 1),
            )
            const analysis = analyzeStructure(nextIr, {
              boundary: current.boundary,
              bondFactor: current.bondFactor,
              planes: toEnginePlanes(current.planes),
              xrdWavelength: 1.540598,
              xrdTwoThetaMax: 80,
            })
            options.setPanelIr(nextIr, analysis)
            const merged: ViewerStatePayload = {
              ...current,
              viewType: options.viewType,
              structure: toViewerStructure(nextIr),
              analysis: toViewerAnalysis(nextIr, analysis),
              error: null,
            }
            options.setState(merged)
            await wv.postMessage?.({ type: 'state', state: merged })
            return
          }
          case 'exportStructure': {
            const fmt: ChemFormat =
              msg.format === 'poscar' || msg.format === 'xyz' ? msg.format : 'cif'
            await exportWithDialogOrTarget(fmt)
            return
          }
          case 'saveFile': {
            const current = options.getState()
            const target = msg.structure ?? current.structure
            if (target && options.onSaveToDocument) {
              await options.onSaveToDocument(target)
            }
            return
          }
          default:
            return
        }
      } catch (err) {
        const message = err instanceof Error ? err.message : String(err)
        await wv.postMessage?.({ type: 'error', message })
      }
    }

    if (panel.webview.onDidReceiveMessage) {
      disposables.push(panel.webview.onDidReceiveMessage(handleMessage))
    }
    disposables.push(
      panel.onDidDispose(() => {
        disposePanelResources(panel)
      }),
    )
    panelCleanupDisposables.set(panel, disposables)

    // Render full VESTA-style 3D Crystal Studio HTML with explicit non-persistent camera notice
    const baseHtml = renderViewerHtml(options.getState())
    const noticeBanner = `<div id="unichem-transient-camera-notice" data-union-transient-notice="unichem-camera" data-persisted="false" style="padding:6px 12px;font-size:12px;background:#263238;color:#eceff1;border-bottom:1px solid #455a64;">${UNICHEM_TRANSIENT_CAMERA_NOTICE}</div>`
    panel.webview.html = baseHtml.includes('<body')
      ? baseHtml.replace(/<body([^>]*)>/, `<body$1>\n${noticeBanner}`)
      : `${noticeBanner}\n${baseHtml}`
  }

  const openWorkbenchWithState = (state: ViewerStatePayload): VscodeWebviewPanelLike => {
    let localState = state
    let panelIr = controller.getStructure()
    let panelAnalysis = controller.getAnalysis()
    const bindOpts = {
      viewType: WORKBENCH_VIEW_TYPE,
      getState: () => localState,
      setState: (next: ViewerStatePayload) => {
        localState = next
      },
      getPanelIr: () => panelIr,
      setPanelIr: (ir: AtomicStructureIR | null, analysis: StructureAnalysisResult | null) => {
        panelIr = ir
        panelAnalysis = analysis
      },
      getPanelAnalysis: () => panelAnalysis,
    }
    if (workbenchPanel) {
      workbenchPanel.title = state.title
      workbenchPanel.reveal?.(undefined, false)
      bindWebviewSession(workbenchPanel, bindOpts)
      return workbenchPanel
    }

    const panel = ui.openSkeletonPanel({
      moduleId,
      viewType: WORKBENCH_VIEW_TYPE,
      title: state.title,
      html: '<html></html>',
    })
    workbenchPanel = panel
    bindWebviewSession(panel, bindOpts)
    return panel
  }

  // ---------- 1. CustomEditor: unichem.structureEditor ----------
  api.registerContribution('customEditor', STRUCTURE_EDITOR_VIEW_TYPE, async (rawPayload: unknown) => {
    const payload = rawPayload as {
      readonly uri: string
      readonly fsPath?: string
      readonly content?: string
      readonly webviewPanel: VscodeWebviewPanelLike
    }
    const fsPath = payload.fsPath || ''
    const fileName = path.basename(fsPath || payload.uri || 'structure.cif')
    const format = inferFormatFromFileName(fileName)

    let rawContent: string | null =
      typeof payload.content === 'string' ? payload.content : null
    if (rawContent === null && fsPath && fs.existsSync(fsPath)) {
      rawContent = fs.readFileSync(fsPath, 'utf8')
    } else if (rawContent === null && vscodeApi && payload.uri) {
      const openDoc = vscodeApi.workspace.textDocuments.find(
        (d) => d.uri.toString() === payload.uri,
      )
      if (openDoc) {
        rawContent = openDoc.getText()
      }
    }

    let state: ViewerStatePayload
    let panelIr: AtomicStructureIR | null = null
    let panelAnalysis: StructureAnalysisResult | null = null
    if (rawContent !== null) {
      try {
        controller.loadContent({
          fileName,
          content: rawContent,
          format,
          filePath: fsPath || undefined,
          sourceKind: 'file',
        })
        panelIr = controller.getStructure()
        panelAnalysis = controller.getAnalysis()
        state = controller.getViewerState({
          title: fileName,
          viewType: STRUCTURE_EDITOR_VIEW_TYPE,
          filePath: fsPath || undefined,
          fileName,
          canSave: Boolean(fsPath),
          error: null,
        })
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err)
        state = {
          title: fileName,
          viewType: STRUCTURE_EDITOR_VIEW_TYPE,
          sourceKind: 'file',
          filePath: fsPath || undefined,
          fileName,
          canSave: false,
          structure: null,
          analysis: null,
          boundary: { ...DEFAULT_BOUNDARY },
          bondFactor: DEFAULT_BOND_FACTOR,
          planes: [],
          error: `解析 ${fileName} 失败：${msg}`,
        }
      }
    } else {
      state = {
        title: fileName,
        viewType: STRUCTURE_EDITOR_VIEW_TYPE,
        sourceKind: 'file',
        filePath: fsPath || undefined,
        fileName,
        canSave: false,
        structure: null,
        analysis: null,
        boundary: { ...DEFAULT_BOUNDARY },
        bondFactor: DEFAULT_BOND_FACTOR,
        planes: [],
        error: null,
      }
    }

    let suppressDocChange = false
    const extraDisposables: VscodeDisposable[] = []

    if (vscodeApi?.workspace?.onDidChangeTextDocument) {
      const docDisp = vscodeApi.workspace.onDidChangeTextDocument((ev) => {
        if (suppressDocChange) return
        if (ev.document.uri.toString() !== payload.uri) return
        try {
          controller.loadContent({
            fileName,
            content: ev.document.getText(),
            format,
            filePath: fsPath || undefined,
            sourceKind: 'file',
          })
          panelIr = controller.getStructure()
          panelAnalysis = controller.getAnalysis()
          state = controller.getViewerState({
            title: fileName,
            viewType: STRUCTURE_EDITOR_VIEW_TYPE,
            filePath: fsPath || undefined,
            fileName,
            canSave: Boolean(fsPath),
            error: null,
          })
        } catch (err) {
          state = {
            ...state,
            error: `解析 ${fileName} 失败：${err instanceof Error ? err.message : String(err)}`,
          }
        }
        void payload.webviewPanel.webview.postMessage?.({ type: 'state', state })
      })
      extraDisposables.push(docDisp)
    }

    const saveToDocument = async (structure: ChemStructure) => {
      const ir = fromViewerStructure(structure, panelIr ?? controller.getStructure(), format)
      const emitted = emitStructure(ir, format)
      suppressDocChange = true
      try {
        if (vscodeApi && payload.uri) {
          const doc = vscodeApi.workspace.textDocuments.find(
            (d) => d.uri.toString() === payload.uri,
          )
          if (doc) {
            const fullRange = new vscodeApi.Range(
              doc.positionAt(0),
              doc.positionAt(doc.getText().length),
            )
            const edit = new vscodeApi.WorkspaceEdit()
            edit.replace(doc.uri, fullRange, emitted.content)
            await vscodeApi.workspace.applyEdit(edit)
            await doc.save()
          } else if (fsPath) {
            await vscodeApi.workspace.fs.writeFile(
              vscodeApi.Uri.file(fsPath),
              Buffer.from(emitted.content, 'utf8'),
            )
          }
          void vscodeApi.window.showInformationMessage(`UniChem：已保存写回 ${fileName}`)
        } else if (fsPath) {
          fs.writeFileSync(fsPath, emitted.content, 'utf8')
        }
      } finally {
        suppressDocChange = false
      }
    }

    bindWebviewSession(payload.webviewPanel, {
      viewType: STRUCTURE_EDITOR_VIEW_TYPE,
      getState: () => state,
      setState: (next) => {
        state = next
      },
      getPanelIr: () => panelIr,
      setPanelIr: (ir, analysis) => {
        panelIr = ir
        panelAnalysis = analysis
      },
      getPanelAnalysis: () => panelAnalysis,
      onSaveToDocument: saveToDocument,
      extraDisposables,
    })

    return {
      ok: true,
      moduleId,
      viewType: STRUCTURE_EDITOR_VIEW_TYPE,
      uri: payload.uri,
      snapshot: controller.getSnapshot(),
    }
  })

  // ---------- 2. Sidebar Explorer TreeView: unichem.explorer ----------
  api.registerContribution('view', 'unichem.explorer', async (element?: unknown) => {
    const node = element as { readonly id?: string; readonly kind?: string } | undefined
    if (!node) {
      return [
        {
          id: 'unichem.explorer:group:samples',
          kind: 'group',
          label: '内置经典晶体样例',
          collapsibleState: 2,
          contextValue: 'group:samples',
          ...(vscodeApi ? { iconPath: new vscodeApi.ThemeIcon('beaker') } : {}),
        },
        {
          id: 'unichem.explorer:group:workspace',
          kind: 'group',
          label: '工作区晶体文件',
          collapsibleState: 2,
          contextValue: 'group:workspace',
          ...(vscodeApi ? { iconPath: new vscodeApi.ThemeIcon('folder-library') } : {}),
        },
      ]
    }

    if (node.id === 'unichem.explorer:group:samples') {
      return controller.listSamples().map((sample) => ({
        id: `unichem.explorer:sample:${sample.id}`,
        kind: 'sample',
        label: sample.name,
        description: `${sample.formula} · ${sample.spaceGroup}`,
        tooltip: `${sample.name} (${sample.formula}, ${sample.spaceGroup}): ${sample.description}`,
        collapsibleState: 0,
        contextValue: 'sample',
        ...(vscodeApi ? { iconPath: new vscodeApi.ThemeIcon('symbol-structure') } : {}),
        command: {
          command: 'unichem.openSample',
          title: '打开示例晶体',
          arguments: [sample.id],
        },
      }))
    }

    if (node.id === 'unichem.explorer:group:workspace') {
      workspaceFilesCache = await scanWorkspaceCrystalFiles(
        wsSnapshot?.workspaceRoot,
        vscodeApi,
      )
      if (workspaceFilesCache.length === 0) {
        return [
          {
            id: 'unichem.explorer:workspace:empty',
            kind: 'empty',
            label: '当前工作区未发现 .cif / .vasp / .xyz / POSCAR',
            collapsibleState: 0,
            contextValue: 'empty',
          },
        ]
      }
      return workspaceFilesCache.map((f) => ({
        id: `unichem.explorer:file:${f.relativePath}`,
        kind: 'file',
        label: path.basename(f.fsPath),
        description: path.dirname(f.relativePath) === '.' ? '' : path.dirname(f.relativePath),
        tooltip: f.fsPath,
        collapsibleState: 0,
        contextValue: 'crystalFile',
        ...(vscodeApi
          ? {
              resourceUri: vscodeApi.Uri.file(f.fsPath),
              iconPath: new vscodeApi.ThemeIcon('file-code'),
              command: {
                command: 'vscode.openWith',
                title: '使用 UniChem 3D 晶体工作台打开',
                arguments: [vscodeApi.Uri.file(f.fsPath), STRUCTURE_EDITOR_VIEW_TYPE],
              },
            }
          : {
              command: {
                command: 'unichem.openFile',
                title: '使用 UniChem 3D 晶体工作台打开',
                arguments: [f.fsPath],
              },
            }),
      }))
    }

    return []
  })

  // ---------- 3. Commands (all 5 declared commands) ----------
  api.registerContribution('command', 'unichem.openWorkbench', async (arg?: unknown) => {
    if (arg && typeof arg === 'object' && 'content' in arg && 'fileName' in arg) {
      const input = arg as {
        readonly fileName: string
        readonly content: string
        readonly format?: ChemFormat
        readonly filePath?: string
      }
      controller.loadContent({
        fileName: input.fileName,
        content: input.content,
        format: input.format,
        filePath: input.filePath,
        sourceKind: input.filePath ? 'file' : 'untitled',
      })
    } else if (typeof arg === 'string' && arg.trim() && fs.existsSync(arg.trim())) {
      const fsPath = arg.trim()
      controller.loadContent({
        fileName: path.basename(fsPath),
        content: fs.readFileSync(fsPath, 'utf8'),
        filePath: fsPath,
        sourceKind: 'file',
      })
    } else {
      const sampleId = typeof arg === 'string' && arg.trim() ? arg.trim() : 'srtio3'
      controller.loadSample(sampleId)
    }

    const state = controller.getViewerState({ viewType: WORKBENCH_VIEW_TYPE })
    openWorkbenchWithState(state)
    return {
      ok: true,
      moduleId,
      canonicalId: api.id,
      commandId: 'unichem.openWorkbench',
      snapshot: controller.getSnapshot(),
    }
  })

  api.registerContribution('command', 'unichem.openSample', async (sampleId?: unknown) => {
    let targetId = typeof sampleId === 'string' && sampleId.trim() ? sampleId.trim() : ''
    if (!targetId) {
      if (vscodeApi?.window?.showQuickPick) {
        const picked = await vscodeApi.window.showQuickPick(
          controller.listSamples().map((s) => ({
            label: s.name,
            description: `${s.formula} · ${s.spaceGroup}`,
            detail: s.description,
            id: s.id,
          })),
          { placeHolder: '选择内置经典晶体样例' },
        )
        if (!picked) {
          return { ok: false, cancelled: true, moduleId, commandId: 'unichem.openSample' }
        }
        targetId = picked.id
      } else {
        targetId = 'srtio3'
      }
    }

    controller.loadSample(targetId)
    const state = controller.getViewerState({ viewType: WORKBENCH_VIEW_TYPE })
    openWorkbenchWithState(state)
    return {
      ok: true,
      moduleId,
      canonicalId: api.id,
      commandId: 'unichem.openSample',
      sampleId: targetId,
      snapshot: controller.getSnapshot(),
    }
  })

  api.registerContribution('command', 'unichem.openFile', async (fileArg?: unknown) => {
    let targetPath: string | undefined
    if (typeof fileArg === 'string' && fileArg.trim()) {
      targetPath = fileArg.trim()
    } else if (
      fileArg &&
      typeof fileArg === 'object' &&
      'fsPath' in fileArg &&
      typeof (fileArg as { fsPath?: unknown }).fsPath === 'string'
    ) {
      targetPath = (fileArg as { fsPath: string }).fsPath
    } else if (vscodeApi?.window?.showOpenDialog) {
      const picked = await vscodeApi.window.showOpenDialog({
        canSelectMany: false,
        openLabel: '使用 UniChem 3D 打开',
        filters: {
          'Crystal Structures': ['cif', 'vasp', 'xyz'],
          'All Files': ['*'],
        },
      })
      if (!picked || picked.length === 0) {
        return { ok: false, cancelled: true, moduleId, commandId: 'unichem.openFile' }
      }
      targetPath = picked[0]!.fsPath
    }

    if (!targetPath) {
      return {
        ok: false,
        reason: 'NO_FILE_SELECTED',
        moduleId,
        commandId: 'unichem.openFile',
      }
    }

    if (vscodeApi?.commands?.executeCommand) {
      try {
        await vscodeApi.commands.executeCommand(
          'vscode.openWith',
          vscodeApi.Uri.file(targetPath),
          STRUCTURE_EDITOR_VIEW_TYPE,
        )
        return {
          ok: true,
          moduleId,
          canonicalId: api.id,
          commandId: 'unichem.openFile',
          filePath: targetPath,
          openedVia: 'customEditor',
          snapshot: controller.getSnapshot(),
        }
      } catch {
        // Fallback to workbench panel
      }
    }

    const content = fs.readFileSync(targetPath, 'utf8')
    controller.loadContent({
      fileName: path.basename(targetPath),
      content,
      filePath: targetPath,
      sourceKind: 'file',
    })
    openWorkbenchWithState(controller.getViewerState({ viewType: WORKBENCH_VIEW_TYPE }))
    return {
      ok: true,
      moduleId,
      canonicalId: api.id,
      commandId: 'unichem.openFile',
      filePath: targetPath,
      openedVia: 'workbench',
      snapshot: controller.getSnapshot(),
    }
  })

  api.registerContribution('command', 'unichem.exportStructure', async (arg?: unknown) => {
    if (!controller.getStructure()) {
      await ui.showNotification('UniChem：当前没有已打开的晶体结构可导出。')
      return {
        ok: false,
        reason: 'NO_STRUCTURE',
        moduleId,
        commandId: 'unichem.exportStructure',
      }
    }

    let format: ChemFormat | undefined
    let outputPath: string | undefined
    let dryRun = false
    if (arg === 'cif' || arg === 'poscar' || arg === 'xyz') {
      format = arg
    } else if (arg && typeof arg === 'object') {
      const obj = arg as { format?: string; outputPath?: string; dryRun?: boolean }
      if (obj.format === 'cif' || obj.format === 'poscar' || obj.format === 'xyz') {
        format = obj.format
      }
      if (typeof obj.outputPath === 'string' && obj.outputPath.trim()) {
        outputPath = obj.outputPath.trim()
      }
      dryRun = obj.dryRun === true
    }

    if (!format) {
      if (vscodeApi?.window?.showQuickPick) {
        const picked = await vscodeApi.window.showQuickPick(
          [
            { label: 'CIF (.cif)', description: 'Crystallographic Information File', format: 'cif' as ChemFormat },
            { label: 'POSCAR (.vasp)', description: 'VASP POSCAR / CONTCAR', format: 'poscar' as ChemFormat },
            { label: 'XYZ (.xyz)', description: 'Cartesian XYZ coordinates', format: 'xyz' as ChemFormat },
          ],
          { placeHolder: '选择目标导出格式' },
        )
        if (!picked) {
          return { ok: false, cancelled: true, moduleId, commandId: 'unichem.exportStructure' }
        }
        format = picked.format
      } else {
        format = 'cif'
      }
    }

    return exportWithDialogOrTarget(format, outputPath, dryRun)
  })

  api.registerContribution('command', 'unichem.refresh', async () => {
    workspaceFilesCache = await scanWorkspaceCrystalFiles(
      wsSnapshot?.workspaceRoot,
      vscodeApi,
    )
    return {
      ok: true,
      moduleId,
      canonicalId: api.id,
      commandId: 'unichem.refresh',
      samples: controller.listSamples(),
      workspaceFiles: workspaceFilesCache,
      sceneInitialized: controller.isSceneInitialized(),
    }
  })

  // Session event bridge for programmatic inspection & E2E geometry verification
  api.registerContribution('event', 'unichem.session', async (rawAction?: unknown) => {
    const req = (rawAction && typeof rawAction === 'object' ? rawAction : { action: 'getSnapshot' }) as {
      readonly action?: string
      readonly fileName?: string
      readonly content?: string
      readonly format?: ChemFormat
      readonly sampleId?: string
      readonly matrix?: readonly number[]
      readonly deltaYawRad?: number
      readonly deltaPitchRad?: number
      readonly zoom?: number
      readonly panX?: number
      readonly panY?: number
      readonly displayStyle?: UniChemDisplayStyle
      readonly sx?: number
      readonly sy?: number
      readonly viewport?: UniChemViewport
      readonly query?: string
      readonly atomIndex?: number
      readonly atomIndices?: readonly number[]
      readonly usePbc?: boolean
    }
    switch (req.action) {
      case 'isSceneInitialized':
        return controller.isSceneInitialized()
      case 'loadSample':
        return controller.loadSample(req.sampleId ?? 'srtio3')
      case 'loadContent':
        return controller.loadContent({
          fileName: req.fileName ?? 'structure.cif',
          content: req.content ?? '',
          format: req.format,
        })
      case 'setRotationMatrix':
        return controller.setRotationMatrix(req.matrix ?? DEFAULT_ROTATION)
      case 'rotate':
        return controller.rotateView(req.deltaYawRad ?? 0, req.deltaPitchRad ?? 0)
      case 'updateCamera':
        return controller.updateCameraView({
          deltaYawRad: req.deltaYawRad,
          deltaPitchRad: req.deltaPitchRad,
          zoom: req.zoom,
          panX: req.panX,
          panY: req.panY,
          displayStyle: req.displayStyle,
        })
      case 'resetCamera':
        return controller.resetCameraView()
      case 'getCameraState':
        return controller.getCameraState()
      case 'projectAtoms':
        return controller.projectAtoms(req.viewport)
      case 'pickAtScreen':
        return controller.pickAtScreenPoint(req.sx ?? 0, req.sy ?? 0, req.viewport, {
          usePbc: req.usePbc ?? true,
        })
      case 'listFallbackAtoms':
        return controller.listFallbackAtoms(req.query ?? '', req.viewport)
      case 'pickAtom':
        return controller.pickAtom(Number(req.atomIndex ?? 0), { usePbc: req.usePbc ?? true })
      case 'measure':
        return controller.measureExplicit(req.atomIndices ?? [], { usePbc: req.usePbc ?? true })
      case 'clearMeasurement':
        controller.clearMeasurement()
        return controller.getSnapshot()
      case 'getViewerState':
        return controller.getViewerState()
      case 'getSnapshot':
      default:
        return controller.getSnapshot()
    }
  })
}
