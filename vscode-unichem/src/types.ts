export type ChemFileFormat = 'cif' | 'poscar' | 'xyz'

export type Vec3 = [number, number, number]

export interface ChemSampleSummary {
    id: string
    name: string
    formula: string
    spaceGroup: string
    description: string
}

export interface ChemLattice {
    a: number
    b: number
    c: number
    alpha: number
    beta: number
    gamma: number
    matrix?: [Vec3, Vec3, Vec3]
    volume?: number
}

export interface ChemSite {
    id?: string
    label: string
    element: string
    u: number
    v: number
    w: number
    x?: number
    y?: number
    z?: number
    occupancy?: number
    charge?: number
    color?: string
    covalentRadius?: number
    vdwRadius?: number
}

export interface ChemStructure {
    name?: string
    formula?: string
    spaceGroup?: string
    spaceGroupNumber?: number
    format?: ChemFileFormat | string
    periodic?: boolean
    lattice?: ChemLattice
    cell?: ChemLattice
    sites?: ChemSite[]
    atoms?: ChemSite[]
    metadata?: Record<string, unknown>
}

export interface ChemBoundary {
    xMin: number
    xMax: number
    yMin: number
    yMax: number
    zMin: number
    zMax: number
}

export interface ChemDisplayAtom {
    index: number
    siteIndex?: number
    label: string
    element: string
    u?: number
    v?: number
    w?: number
    x: number
    y: number
    z: number
    cart?: Vec3
    frac?: Vec3
    color?: string
    covalentRadius?: number
    vdwRadius?: number
    radius?: number
}

export interface ChemBond {
    a: number
    b: number
    from?: number
    to?: number
    length: number
    distance?: number
    elementA?: string
    elementB?: string
    pair?: string
}

export interface ChemPolyhedron {
    centerIndex: number
    centerElement?: string
    centerLabel?: string
    ligandIndices?: number[]
    vertices?: Vec3[]
    faces?: number[][]
    triangles?: [Vec3, Vec3, Vec3][]
    color?: string
}

export interface ChemLatticePlaneSpec {
    h: number
    k: number
    l: number
    dOffset?: number
    color?: string
}

export interface ChemLatticePlaneResult {
    h: number
    k: number
    l: number
    dOffset?: number
    dSpacing: number
    color?: string
    polygon?: Vec3[]
    vertices?: Vec3[]
}

export interface ChemBondStat {
    pair: string
    count: number
    min: number
    avg: number
    mean?: number
    max: number
}

export interface ChemXrdPeak {
    twoTheta: number
    dSpacing: number
    intensity: number
    hkl: [number, number, number] | string
    multiplicity?: number
}

export interface ChemRdfPoint {
    r: number
    g: number
}

export interface ChemAnalysis {
    formula?: string
    spaceGroup?: string
    volume?: number
    density?: number
    densityGcm3?: number | null
    atomCount?: number
    cellMatrix?: [Vec3, Vec3, Vec3]
    latticeMatrix?: [Vec3, Vec3, Vec3]
    reciprocalMatrix?: [Vec3, Vec3, Vec3]
    displayAtoms?: ChemDisplayAtom[]
    bonds?: ChemBond[]
    bondStats?: ChemBondStat[]
    polyhedra?: ChemPolyhedron[]
    planes?: ChemLatticePlaneResult[]
    xrdPeaks?: ChemXrdPeak[]
    xrd?: {
        wavelength?: number
        twoThetaMax?: number
        peaks: ChemXrdPeak[]
    } | ChemXrdPeak[]
    rdf?: {
        rMax?: number
        points?: ChemRdfPoint[]
        r?: number[]
        g?: number[]
    } | ChemRdfPoint[]
}

export interface ChemMeasurement {
    kind: 'atom' | 'distance' | 'angle' | 'dihedral' | string
    atomIndices: number[]
    labels?: string[]
    value?: number | null
    unit?: string
    directDistance?: number
    pbcDistance?: number
    angleDeg?: number | null
    dihedralDeg?: number | null
    atom?: ChemDisplayAtom
    neighbors?: Array<{
        index: number
        label: string
        element: string
        distance: number
    }>
    degenerate?: boolean
    degenerateReason?: string
    prompt?: string
    summary?: string
}

export interface ViewerStatePayload {
    title: string
    viewType?: string
    sourceKind: 'sample' | 'file' | 'untitled'
    sourceId?: string
    filePath?: string
    fileName?: string
    canSave: boolean
    structure: ChemStructure | null
    analysis: ChemAnalysis | null
    boundary: ChemBoundary
    bondFactor: number
    planes: ChemLatticePlaneSpec[]
    error?: string | null
}
