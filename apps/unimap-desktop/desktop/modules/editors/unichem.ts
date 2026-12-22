import type { SubpluginApi, SubpluginModule } from '../../adapters/types'
import {
  CHEM_SAMPLES,
  analyzeStructure,
  detectChemFormat,
  emitStructure,
  listChemSamples,
  measureGeometry,
  minimumImageVector,
  parseStructure,
  vecCross,
  vecNorm,
  vecSub,
  type AtomicStructureIR,
  type ChemFormat,
  type ChemSampleMeta,
  type DisplayAtom,
  type NeighborSummary,
  type StructureAnalysisResult,
  type Vec3,
} from '../../../../../packages/uniengine/dist/chem/index.js'
import {
  createEditorsHostBridge,
  safeTextDigest,
  sanitizeEditorError,
  type EditorsHostBridge,
} from './shared'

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
  readonly selectedIndices: readonly number[]
  readonly measurement: UniChemMeasurementResult | null
  readonly measurementHistory: readonly UniChemMeasurementResult[]
  readonly error: string | null
  readonly sourceSha256: string | null
  readonly workspaceId: string
}

const STORAGE_STATE_KEY = 'unichem.lastSession.v1'
const DEFAULT_ROTATION: readonly number[] = [
  0.866, -0.25, 0.433,
  0.0, 0.866, 0.5,
  -0.5, -0.433, 0.75,
]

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

export function evaluateUniChemMeasurement(
  displayAtoms: readonly DisplayAtom[],
  structure: AtomicStructureIR,
  atomIndices: readonly number[],
  usePbc = true,
): UniChemMeasurementResult {
  if (atomIndices.length < 1 || atomIndices.length > 4) {
    throw new Error('UniChem 几何测量仅支持 1 至 4 个原子索引')
  }

  const atoms = atomIndices.map(idx => {
    const found = displayAtoms[idx]
    if (!found) {
      throw new Error(`无效的原子索引: ${idx}`)
    }
    return found
  })
  const labels = atoms.map(a => `${a.label}#${a.index}`)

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
    const coincident = atomIndices[0] === atomIndices[1] || !Number.isFinite(dist) || dist < COINCIDENT_EPS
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
        prompt: `退化几何提示：${labels[0]} 与 ${labels[1]} 原子重合或间距过近（< 1e-5 Å），请在备选原子列表中选择不同原子。`,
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
    const v13 = bondVec(atoms[0]!, atoms[2]!)
    const len13 = vecNorm(v13)

    if (
      atomIndices[0] === atomIndices[1] ||
      atomIndices[1] === atomIndices[2] ||
      atomIndices[0] === atomIndices[2] ||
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
        degenerateReason: len1 < COINCIDENT_EPS || len2 < COINCIDENT_EPS ? 'zero-length-vector' : 'coincident-atoms',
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

  // 4 atoms: dihedral angle with explicit collinearity & coincidence checks
  const uniqueCount = new Set(atomIndices).size
  const b1 = bondVec(atoms[0]!, atoms[1]!)
  const b2 = bondVec(atoms[1]!, atoms[2]!)
  const b3 = bondVec(atoms[2]!, atoms[3]!)
  const l1 = vecNorm(b1)
  const l2 = vecNorm(b2)
  const l3 = vecNorm(b3)

  if (uniqueCount < 4 || l1 < COINCIDENT_EPS || l2 < COINCIDENT_EPS || l3 < COINCIDENT_EPS) {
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
    const whichTriplet = sin1 < COLLINEAR_SIN_EPS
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

export class UniChemWorkbenchService {
  private sceneInitialized = false
  private disposed = false
  private structure: AtomicStructureIR | null = null
  private analysis: StructureAnalysisResult | null = null
  private fileName: string | null = null
  private sourceSha256: string | null = null
  private rotationMatrix: number[] = [...DEFAULT_ROTATION]
  private center: Vec3 = [0, 0, 0]
  private boundingRadius = 5
  private selectedIndices: number[] = []
  private measurement: UniChemMeasurementResult | null = null
  private measurementHistory: UniChemMeasurementResult[] = []
  private lastError: string | null = null
  private bridge: EditorsHostBridge | null = null
  private readonly fallbackStore = new Map<string, string>()

  constructor(options: { bridge?: EditorsHostBridge } = {}) {
    this.bridge = options.bridge ?? null
    // Intentionally LAZY: do NOT parse/initialize 3D scene in constructor!
  }

  private getWorkspaceId(): string {
    return this.bridge?.workspaceId ?? 'ws-local-default'
  }

  private readStorage(key: string): string | null {
    if (this.bridge) return this.bridge.storageLike.getItem(key)
    return this.fallbackStore.get(`${this.getWorkspaceId()}::${key}`) ?? null
  }

  private writeStorage(key: string, val: string): void {
    if (this.bridge) {
      this.bridge.storageLike.setItem(key, val)
      return
    }
    this.fallbackStore.set(`${this.getWorkspaceId()}::${key}`, val)
  }

  private assertActive(): void {
    if (this.disposed) {
      throw new Error('UniChem 模块已停用或已释放')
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
    const found = CHEM_SAMPLES.find(s => s.id === sampleId)
    if (!found) {
      throw new Error(`未找到内置晶体样本: ${sampleId}`)
    }
    return this.loadContent({
      fileName: found.fileName,
      content: found.content,
      format: found.format,
    })
  }

  public loadContent(input: {
    readonly fileName: string
    readonly content: string
    readonly format?: ChemFormat
    readonly bondFactor?: number
  }): UniChemStateSnapshot {
    this.assertActive()
    const raw = String(input.content ?? '')
    if (!raw.trim()) {
      this.lastError = `晶体文件内容为空: ${input.fileName}`
      throw new Error(this.lastError)
    }

    let parsed: AtomicStructureIR
    let analysis: StructureAnalysisResult
    try {
      const fmt = input.format ?? detectChemFormat(input.fileName, raw)
      parsed = parseStructure(raw, input.fileName, fmt)
      if (!parsed.sites || parsed.sites.length === 0) {
        throw new Error('未解析到任何有效原子位点')
      }
      analysis = analyzeStructure(parsed, { bondFactor: input.bondFactor ?? 1.15 })
      if (analysis.displayAtoms.length === 0) {
        throw new Error('边界展开后无可见原子')
      }
    } catch (err) {
      this.lastError = sanitizeEditorError(err, `解析晶体文件失败: ${input.fileName}`)
      throw new Error(this.lastError)
    }

    this.structure = parsed
    this.analysis = analysis
    this.fileName = input.fileName
    this.sourceSha256 = safeTextDigest(raw)
    this.selectedIndices = []
    this.measurement = null
    this.lastError = null
    this.sceneInitialized = true

    // Compute scene center & bounding radius
    let cx = 0
    let cy = 0
    let cz = 0
    for (const a of analysis.displayAtoms) {
      cx += a.cart[0]
      cy += a.cart[1]
      cz += a.cart[2]
    }
    const n = analysis.displayAtoms.length
    this.center = [cx / n, cy / n, cz / n]
    let maxR = 2.0
    for (const a of analysis.displayAtoms) {
      const d = vecNorm(vecSub(a.cart, this.center)) + a.vdwRadius
      if (d > maxR) maxR = d
    }
    this.boundingRadius = maxR

    this.persistState(raw)
    return this.getSnapshot()
  }

  private persistState(rawContentArg?: string): void {
    if (!this.structure || !this.fileName) return
    try {
      const rawContent = rawContentArg ?? emitStructure(this.structure, this.structure.sourceFormat).content
      const snapshot = {
        fileName: this.fileName,
        format: this.structure.sourceFormat,
        rawContent,
        selectedIndices: this.selectedIndices,
        rotationMatrix: this.rotationMatrix,
      }
      this.writeStorage(STORAGE_STATE_KEY, JSON.stringify(snapshot))
      this.bridge?.files?.writeFile(`unichem/${this.fileName}`, snapshot.rawContent)
    } catch {
      // storage/fs optional capability degraded cleanly
    }
  }

  public reopenOffline(): UniChemStateSnapshot {
    this.assertActive()
    const raw = this.readStorage(STORAGE_STATE_KEY)
    if (!raw) {
      throw new Error('离线缓存中未找到可恢复的 UniChem 结构会话')
    }
    const parsed = JSON.parse(raw) as {
      fileName: string
      format: ChemFormat
      rawContent: string
      selectedIndices?: number[]
      rotationMatrix?: number[]
    }
    this.loadContent({
      fileName: parsed.fileName,
      content: parsed.rawContent,
      format: parsed.format,
    })
    if (Array.isArray(parsed.rotationMatrix) && parsed.rotationMatrix.length === 9) {
      this.rotationMatrix = [...parsed.rotationMatrix]
    }
    if (Array.isArray(parsed.selectedIndices) && parsed.selectedIndices.length > 0 && this.analysis && this.structure) {
      this.selectedIndices = parsed.selectedIndices.filter(idx => idx >= 0 && idx < this.analysis!.displayAtoms.length).slice(0, 4)
      if (this.selectedIndices.length > 0) {
        this.measurement = evaluateUniChemMeasurement(this.analysis.displayAtoms, this.structure, this.selectedIndices, true)
      }
    }
    return this.getSnapshot()
  }

  public rotateView(deltaYawRad: number, deltaPitchRad: number): readonly number[] {
    this.assertActive()
    if (!Number.isFinite(deltaYawRad) || !Number.isFinite(deltaPitchRad)) {
      throw new Error('旋转角度必须为有限数值')
    }
    const r = mulMat3(rotX(deltaPitchRad), rotY(deltaYawRad))
    this.rotationMatrix = mulMat3(r, this.rotationMatrix)
    return Object.freeze([...this.rotationMatrix])
  }

  public setRotationMatrix(matrix: readonly number[]): readonly number[] {
    this.assertActive()
    if (matrix.length !== 9 || !matrix.every(Number.isFinite)) {
      throw new Error('旋转矩阵必须包含 9 个有限数值')
    }
    this.rotationMatrix = [...matrix]
    return Object.freeze([...this.rotationMatrix])
  }

  public projectAtoms(viewport: UniChemViewport = { width: 640, height: 480 }): readonly UniChemProjectedAtom[] {
    this.assertActive()
    if (!this.sceneInitialized || !this.analysis) return Object.freeze([])

    const width = Math.max(100, viewport.width)
    const height = Math.max(100, viewport.height)
    const zoom = viewport.zoom ?? 1
    const panX = viewport.panX ?? 0
    const panY = viewport.panY ?? 0
    const style = viewport.displayStyle ?? 'ball-stick'
    const baseScale = (Math.min(width, height) / (this.boundingRadius * 2.75)) * zoom

    const rawProjected = this.analysis.displayAtoms.map(atom => {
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

    // Sort front-to-back (largest z first) for occlusion analysis
    const frontSorted = [...rawProjected].sort((a, b) => b.z - a.z)
    const occludedSet = new Set<number>()
    for (let i = 0; i < frontSorted.length; i++) {
      const front = frontSorted[i]!
      for (let j = i + 1; j < frontSorted.length; j++) {
        const back = frontSorted[j]!
        const dx = front.sx - back.sx
        const dy = front.sy - back.sy
        if (Math.hypot(dx, dy) <= Math.max(front.rPx * 0.75, 4)) {
          occludedSet.add(back.index)
        }
      }
    }

    return Object.freeze(
      rawProjected.map(p =>
        Object.freeze({
          ...p,
          occludedByFront: occludedSet.has(p.index),
        }),
      ),
    )
  }

  /**
   * 遮挡安全屏幕拾取：按相机深度 z 从前到后排序，优先命中前景原子，
   * 并返回同坐标下被遮挡的候选原子清单，用户可通过备选列表选择后方原子。
   */
  public pickAtScreenPoint(
    sx: number,
    sy: number,
    viewport: UniChemViewport = { width: 640, height: 480 },
    options: { readonly usePbc?: boolean } = {},
  ): UniChemScreenPickResult {
    this.assertActive()
    const projected = this.projectAtoms(viewport)
    const hits = projected
      .map(p => ({
        atom: p,
        dist: Math.hypot(sx - p.sx, sy - p.sy),
      }))
      .filter(h => h.dist <= h.atom.hitRadius)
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
          a =>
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
      this.persistState()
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
    this.persistState()

    try {
      this.bridge?.selection?.emitSelection({
        moduleId: 'unichem',
        kind: `chem-${result.kind}`,
        itemIds: this.selectedIndices.map(i => `atom:${i}`),
        primaryId: `atom:${atomIndex}`,
      })
    } catch {
      // selection.emit degraded cleanly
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
    this.persistState()
  }

  public exportStructure(
    format: ChemFormat,
    options: { readonly confirmed?: boolean } = {},
  ): {
    readonly exported: boolean
    readonly confirmationRequired: boolean
    readonly warnings: readonly string[]
    readonly fileName?: string
    readonly content?: string
    readonly sha256?: string
  } {
    this.assertActive()
    if (!this.structure) {
      throw new Error('当前没有可导出的晶体结构')
    }
    const warnings: string[] = []
    if (this.structure.lattice && format === 'xyz') {
      warnings.push('导出为标准 XYZ 格式会丢失部分周期性空间群对称标签，晶胞矢量将以 Extended XYZ 注释保存。')
    }
    if (warnings.length > 0 && options.confirmed !== true) {
      return {
        exported: false,
        confirmationRequired: true,
        warnings: Object.freeze(warnings),
      }
    }
    const emitted = emitStructure(this.structure, format)
    const ext = emitted.suggestedExt || (format === 'poscar' ? '.vasp' : `.${format}`)
    const base = (this.fileName || this.structure.name || 'structure').replace(/\.[^.]+$/, '')
    return {
      exported: true,
      confirmationRequired: false,
      warnings: Object.freeze(warnings),
      fileName: `${base}${ext}`,
      content: emitted.content,
      sha256: safeTextDigest(emitted.content),
    }
  }

  public getAnalysis(): StructureAnalysisResult | null {
    return this.analysis
  }

  public getStructure(): AtomicStructureIR | null {
    return this.structure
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
      selectedIndices: Object.freeze([...this.selectedIndices]),
      measurement: this.measurement,
      measurementHistory: Object.freeze([...this.measurementHistory]),
      error: this.lastError,
      sourceSha256: this.sourceSha256,
      workspaceId: this.getWorkspaceId(),
    })
  }

  public dispose(): void {
    this.disposed = true
    this.sceneInitialized = false
    this.structure = null
    this.analysis = null
    this.selectedIndices = []
    this.measurement = null
    this.measurementHistory = []
  }
}

export function createUniChemModule(
  fallbackStorageMap: Map<string, string> = new Map(),
): SubpluginModule {
  return {
    setup(api: SubpluginApi) {
      const bridge = createEditorsHostBridge(api, 'unichem', fallbackStorageMap)
      const service = new UniChemWorkbenchService({ bridge })

      api.onDispose(() => {
        service.dispose()
      })

      api.registerContribution('command', 'unichem.open', (sampleId?: unknown) => {
        if (typeof sampleId === 'string' && sampleId.trim()) {
          return service.loadSample(sampleId.trim())
        }
        return service.getSnapshot()
      })

      api.registerContribution('command', 'unichem.loadContent', (input: unknown) => {
        return service.loadContent(input as Parameters<UniChemWorkbenchService['loadContent']>[0])
      })

      api.registerContribution('command', 'unichem.openSample', (sampleId?: unknown) => {
        return service.loadSample(typeof sampleId === 'string' && sampleId.trim() ? sampleId : 'srtio3')
      })

      api.registerContribution('command', 'unichem.rotate', (yawRad: unknown, pitchRad: unknown) => {
        return service.rotateView(Number(yawRad ?? 0), Number(pitchRad ?? 0))
      })

      api.registerContribution('command', 'unichem.pickAtom', (atomIndex: unknown, opts?: unknown) => {
        return service.pickAtom(Number(atomIndex), (opts as { toggle?: boolean; usePbc?: boolean }) ?? {})
      })

      api.registerContribution('command', 'unichem.pickAtScreen', (sx: unknown, sy: unknown, viewport?: unknown) => {
        return service.pickAtScreenPoint(Number(sx), Number(sy), viewport as UniChemViewport | undefined)
      })

      api.registerContribution('command', 'unichem.export', (format: unknown, opts?: unknown) => {
        return service.exportStructure(format as ChemFormat, (opts as { confirmed?: boolean }) ?? {})
      })

      api.registerContribution('command', 'unichem.getState', () => service.getSnapshot())

      if (api.grantedOptionalCapabilities.includes('customEditor.register')) {
        api.registerContribution('customEditor', 'unichem.crystal', (input: unknown) => {
          return service.loadContent(input as Parameters<UniChemWorkbenchService['loadContent']>[0])
        })
      }

      api.registerContribution('view', 'unichem.main', () => ({
        moduleId: 'unichem',
        extensionId: 'union.unichem',
        samples: service.listSamples(),
        snapshot: service.getSnapshot(),
      }))
    },
  }
}
