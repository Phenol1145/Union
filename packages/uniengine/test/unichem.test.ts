import { describe, it } from 'node:test';
import assert from 'node:assert';
import {
  analyzeStructure,
  CLOSURE_PLUGIN_EXTENSIONS,
  computeLatticePlane,
  computeRdf,
  ELEMENTS,
  emitCif,
  emitPoscar,
  emitXyz,
  evaluateSymmetryExpr,
  expandBoundary,
  getChemSampleStructure,
  getElement,
  listChemSamples,
  makeSupercell,
  measureGeometry,
  normalizeElementSymbol,
  parseCif,
  parsePoscar,
  parseXyz,
  simulateXrd,
  UniGateway,
  UniGatewayClient,
} from '../dist/index.js';

function assertClose(actual: number, expected: number, tol: number, label = ''): void {
  assert.ok(
    Math.abs(actual - expected) <= tol,
    `${label ? `${label}: ` : ''}expected ${actual} to be within ${tol} of ${expected}`
  );
}

describe('UniChem: Crystallographic & Computational Chemistry Engine', () => {
  it('Periodic table covers Z=1..118 with classic CPK/VESTA colors and symbol normalization', () => {
    assert.strictEqual(ELEMENTS.length, 118);
    assert.strictEqual(getElement('O').color, '#ef4444');
    assert.strictEqual(getElement('Ti').z, 22);
    assert.strictEqual(getElement(38).symbol, 'Sr');
    assert.strictEqual(normalizeElementSymbol('Ti4+'), 'Ti');
    assert.strictEqual(normalizeElementSymbol('O2-'), 'O');
    assert.strictEqual(normalizeElementSymbol('Fe1'), 'Fe');
  });

  it('Safe affine symmetry expression evaluator handles crystallographic ops without eval', () => {
    assertClose(evaluateSymmetryExpr('x', 0.25, 0.5, 0.75), 0.25, 1e-9);
    assertClose(evaluateSymmetryExpr('-x+1/2', 0.25, 0.5, 0.75), 0.25, 1e-9);
    assertClose(evaluateSymmetryExpr('1/2-y', 0.25, 0.1, 0.75), 0.4, 1e-9);
    assertClose(evaluateSymmetryExpr('x-y+1/3', 0.5, 0.25, 0), 0.25 + 1 / 3, 1e-9);
    assertClose(evaluateSymmetryExpr('-z+0.25', 0, 0, 0.75), -0.5, 1e-9);
  });

  it('SrTiO3 sample: CIF symmetry expansion, TiO6 octahedron (CN=6, Ti-O ~1.9525 A), density', () => {
    const samples = listChemSamples();
    assert.strictEqual(samples.length, 4);

    const srtio3 = getChemSampleStructure('srtio3');
    assert.ok(srtio3);
    assert.strictEqual(srtio3.formula, 'SrTiO3');
    assert.strictEqual(srtio3.sites.length, 5); // 1 Sr + 1 Ti + 3 O
    assert.ok(srtio3.lattice);
    assertClose(srtio3.lattice.a, 3.905, 1e-6, 'SrTiO3 a');
    assertClose(srtio3.lattice.volume, 3.905 ** 3, 1e-4, 'SrTiO3 volume');
    assert.ok(srtio3.densityGcm3 !== null);
    assertClose(srtio3.densityGcm3, 5.117, 0.05, 'SrTiO3 density');

    const analysis = analyzeStructure(srtio3);
    // Boundary [-0.05..1.05] expands 1 Sr corner into 8 corners, 3 O faces into 6 faces, 1 Ti center -> 15 atoms
    assert.strictEqual(analysis.displayAtoms.length, 15);

    const tiOBond = analysis.bondStats.find((b) => b.pair === 'O-Ti');
    assert.ok(tiOBond, 'Expected O-Ti bond stat');
    assert.strictEqual(tiOBond.count, 6);
    assertClose(tiOBond.mean, 1.9525, 1e-3, 'Ti-O bond length');

    const tiPoly = analysis.polyhedra.find((p) => p.centerElement === 'Ti');
    assert.ok(tiPoly, 'Expected TiO6 polyhedron');
    assert.strictEqual(tiPoly.coordinationNumber, 6);
    assert.strictEqual(tiPoly.faces.length, 8); // Regular octahedron has 8 triangular faces
  });

  it('NaCl, Si, and Graphene samples: accurate geometry, density, and bonding', () => {
    const nacl = getChemSampleStructure('nacl')!;
    assert.strictEqual(nacl.formula, 'NaCl');
    assert.strictEqual(nacl.sites.length, 8);
    assertClose(nacl.densityGcm3!, 2.164, 0.05, 'NaCl density');
    const naclAnalysis = analyzeStructure(nacl);
    const naclBond = naclAnalysis.bondStats.find((b) => b.pair === 'Cl-Na');
    assert.ok(naclBond);
    assertClose(naclBond.mean, 2.82, 1e-3, 'Na-Cl bond length');

    const si = getChemSampleStructure('si')!;
    assert.strictEqual(si.formula, 'Si');
    assert.strictEqual(si.sites.length, 8);
    assertClose(si.densityGcm3!, 2.329, 0.05, 'Si density');
    const siAnalysis = analyzeStructure(si);
    const siBond = siAnalysis.bondStats.find((b) => b.pair === 'Si-Si');
    assert.ok(siBond);
    assertClose(siBond.mean, 2.3517, 2e-3, 'Si-Si bond length');
    assert.ok(siAnalysis.polyhedra.some((p) => p.centerElement === 'Si' && p.coordinationNumber === 4));

    const graphene = getChemSampleStructure('graphene')!;
    assert.strictEqual(graphene.sites.length, 2);
    assertClose(graphene.lattice!.gamma, 120, 1e-4, 'Graphene gamma');
    const grAnalysis = analyzeStructure(graphene);
    const ccBond = grAnalysis.bondStats.find((b) => b.pair === 'C-C');
    assert.ok(ccBond);
    assertClose(ccBond.mean, 1.4203, 2e-3, 'Graphene C-C bond length');
  });

  it('POSCAR (VASP 5, Selective dynamics, negative volume scale) & XYZ/Extended XYZ round-trip', () => {
    const srtio3 = getChemSampleStructure('srtio3')!;

    // CIF round-trip
    const cifOut = emitCif(srtio3);
    const fromCif = parseCif(cifOut, 'rt.cif');
    assert.strictEqual(fromCif.sites.length, 5);
    assertClose(fromCif.lattice!.a, 3.905, 1e-4);

    // POSCAR round-trip
    const poscarOut = emitPoscar(srtio3);
    const fromPoscar = parsePoscar(poscarOut, 'POSCAR');
    assert.strictEqual(fromPoscar.sites.length, 5);
    assert.strictEqual(fromPoscar.formula, 'SrTiO3');
    assertClose(fromPoscar.lattice!.volume, srtio3.lattice!.volume, 1e-3);

    // POSCAR with negative volume scale & Selective dynamics
    const customPoscar = [
      'Cubic test',
      '-64.0',
      '1.0 0.0 0.0',
      '0.0 1.0 0.0',
      '0.0 0.0 1.0',
      'Fe',
      '1',
      'Selective dynamics',
      'Direct',
      '0.0 0.0 0.0 T T F',
    ].join('\n');
    const parsedNeg = parsePoscar(customPoscar, 'CONTCAR');
    assertClose(parsedNeg.lattice!.volume, 64.0, 1e-4, 'Negative volume scale');
    assertClose(parsedNeg.lattice!.a, 4.0, 1e-4);
    assert.deepStrictEqual(parsedNeg.sites[0].selectiveDynamics, [true, true, false]);

    // Extended XYZ round-trip
    const xyzOut = emitXyz(srtio3);
    const fromXyz = parseXyz(xyzOut, 'rt.xyz');
    assert.strictEqual(fromXyz.sites.length, 5);
    assert.ok(fromXyz.lattice);
    assertClose(fromXyz.lattice!.a, 3.905, 1e-4);

    // Non-periodic molecule XYZ
    const waterXyz = [
      '3',
      'Water molecule',
      'O  0.000000  0.000000  0.000000',
      'H  0.757000  0.586000  0.000000',
      'H -0.757000  0.586000  0.000000',
    ].join('\n');
    const water = parseXyz(waterXyz, 'h2o.xyz');
    assert.strictEqual(water.lattice, null);
    assert.strictEqual(water.sites.length, 3);
    assert.deepStrictEqual(water.pbc, [false, false, false]);
  });

  it('Geometry measurement: atom neighbors, direct vs MIC distance, bond angle, and dihedral', () => {
    const srtio3 = getChemSampleStructure('srtio3')!;
    const displayAtoms = expandBoundary(srtio3);

    // 1 atom: Ti at body center has 6 O nearest neighbors at ~1.9525 A
    const tiIdx = displayAtoms.findIndex((a) => a.element === 'Ti');
    assert.ok(tiIdx >= 0);
    const m1 = measureGeometry(displayAtoms, srtio3, [tiIdx], true);
    assert.strictEqual(m1.kind, 'atom');
    assert.ok(m1.neighbors && m1.neighbors.length >= 6);
    assertClose(m1.neighbors[0].distance, 1.9525, 1e-3);

    // 2 atoms: Sr at (0,0,0) and Sr at (1,0,0) -> direct = 3.905 A, MIC = 0 A
    const srOrigin = displayAtoms.findIndex(
      (a) => a.element === 'Sr' && a.imageShift[0] === 0 && a.imageShift[1] === 0 && a.imageShift[2] === 0
    );
    const srShiftX = displayAtoms.findIndex(
      (a) => a.element === 'Sr' && a.imageShift[0] === 1 && a.imageShift[1] === 0 && a.imageShift[2] === 0
    );
    const m2 = measureGeometry(displayAtoms, srtio3, [srOrigin, srShiftX], true);
    assert.strictEqual(m2.kind, 'distance');
    assertClose(m2.directDistance!, 3.905, 1e-4, 'Direct distance');
    assertClose(m2.micDistance!, 0, 1e-4, 'MIC distance');

    // 3 atoms: O-Ti-O angle in octahedron (either 90 or 180 deg)
    const oIndices = displayAtoms
      .filter((a) => a.element === 'O')
      .map((a) => a.index);
    const m3 = measureGeometry(displayAtoms, srtio3, [oIndices[0], tiIdx, oIndices[1]], false);
    assert.strictEqual(m3.kind, 'angle');
    assert.ok(
      Math.abs(m3.value! - 90) < 0.1 || Math.abs(m3.value! - 180) < 0.1,
      `Expected 90 or 180 deg, got ${m3.value}`
    );

    // 4 atoms: explicit dihedral test on synthetic molecule (90 deg torsion)
    const torsionXyz = [
      '4',
      'Torsion 90 deg',
      'C  1.0  0.0  0.0',
      'C  0.0  0.0  0.0',
      'C  0.0  1.0  0.0',
      'C  0.0  1.0  1.0',
    ].join('\n');
    const mol = parseXyz(torsionXyz, 'torsion.xyz');
    const molAtoms = expandBoundary(mol);
    const m4 = measureGeometry(molAtoms, mol, [0, 1, 2, 3], false);
    assert.strictEqual(m4.kind, 'dihedral');
    assertClose(Math.abs(m4.value!), 90, 1e-4, 'Dihedral angle');
  });

  it('Supercell 2x2x2 scales atoms and volume by 8x while preserving density', () => {
    const srtio3 = getChemSampleStructure('srtio3')!;
    const sc = makeSupercell(srtio3, 2, 2, 2);
    assert.strictEqual(sc.sites.length, srtio3.sites.length * 8);
    assertClose(sc.lattice!.volume, srtio3.lattice!.volume * 8, 1e-3, 'Supercell 8x volume');
    assertClose(sc.densityGcm3!, srtio3.densityGcm3!, 1e-4, 'Supercell invariant density');
  });

  it('Lattice plane (1 1 1) returns clean convex triangle and exact d_111 spacing', () => {
    const srtio3 = getChemSampleStructure('srtio3')!;
    const plane = computeLatticePlane(srtio3.lattice!, { id: 'p111', h: 1, k: 1, l: 1 });
    assert.strictEqual(plane.verticesCart.length, 3);
    assertClose(plane.dSpacing, 3.905 / Math.sqrt(3), 1e-4, 'SrTiO3 d_111');
  });

  it('Simulated Powder XRD and RDF produce physically accurate peaks', () => {
    const srtio3 = getChemSampleStructure('srtio3')!;
    const peaks = simulateXrd(srtio3, 1.540598, 80);
    assert.ok(peaks.length >= 5, 'Expected >= 5 XRD peaks for SrTiO3');
    const maxPeak = peaks.reduce((a, b) => (b.intensity > a.intensity ? b : a));
    assertClose(maxPeak.intensity, 100, 1e-6, 'Normalized max XRD intensity');
    // Strongest SrTiO3 peak is (110) around 2theta = 32.4 deg
    assertClose(maxPeak.twoTheta, 32.4, 0.3, 'SrTiO3 (110) 2theta');

    const rdf = computeRdf(srtio3, 5.0, 0.1);
    assert.strictEqual(rdf.length, 50);
    // Bin around r = 1.95 A (index 19: [1.9, 2.0]) should have non-zero Ti-O count
    assert.ok(rdf[19].count > 0, 'Expected non-zero RDF count at Ti-O distance ~1.95 A');
  });

  it('Gateway RPCs (ns: chem) and projectClosure unichem extensions work end-to-end', async () => {
    assert.ok(Array.isArray(CLOSURE_PLUGIN_EXTENSIONS.unichem));
    assert.ok(CLOSURE_PLUGIN_EXTENSIONS.unichem.includes('.cif'));
    assert.ok(CLOSURE_PLUGIN_EXTENSIONS.unichem.includes('.vasp'));
    assert.ok(CLOSURE_PLUGIN_EXTENSIONS.unichem.includes('.xyz'));

    const gateway = await UniGateway.createDefault();
    try {
      const client = UniGatewayClient.direct(gateway);

      const listRes = await client.chem.samples.list();
      assert.strictEqual(listRes.samples.length, 4);

      const getRes = await client.chem.samples.get({ id: 'srtio3' });
      assert.strictEqual(getRes.structure.formula, 'SrTiO3');
      assert.strictEqual(getRes.analysis.polyhedra.length, 1);

      const emitRes = await client.chem.emit({ structure: getRes.structure, format: 'poscar' });
      assert.strictEqual(emitRes.suggestedExt, '.vasp');

      const parseRes = await client.chem.parse({
        fileName: 'SrTiO3.vasp',
        content: emitRes.content,
        planes: [{ id: 'p111', h: 1, k: 1, l: 1 }],
      });
      assert.strictEqual(parseRes.structure.sites.length, 5);
      assert.strictEqual(parseRes.analysis.planes.length, 1);

      const scRes = await client.chem.transform.supercell({
        structure: getRes.structure,
        na: 2,
        nb: 2,
        nc: 2,
      });
      assert.strictEqual(scRes.structure.sites.length, 40);

      const analyzeRes = await client.chem.analyze({
        structure: getRes.structure,
        planes: [{ id: 'p100', h: 1, k: 0, l: 0, dOffset: 0.5 }],
      });
      assert.strictEqual(analyzeRes.analysis.planes[0].verticesCart.length, 4);

      const tiIdx = getRes.analysis.displayAtoms.findIndex((a) => a.element === 'Ti');
      const measureRes = await client.chem.measure({
        structure: getRes.structure,
        atomIndices: [tiIdx],
        displayAtoms: getRes.analysis.displayAtoms,
      });
      assert.strictEqual(measureRes.measurement.kind, 'atom');
      assert.ok(measureRes.measurement.neighbors && measureRes.measurement.neighbors.length > 0);
    } finally {
      await gateway.dispose();
    }
  });
});
