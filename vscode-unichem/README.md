# UniChem (VESTA-Style Crystal & Chem Studio)

Standalone VSCode extension (`union.unichem@0.1.0`) providing a VESTA-style 3D crystal structure workbench, interactive geometry measurement, lattice plane cross-sections, simulated powder XRD / RDF charts, and structure editing backed by the UniEngine Gateway `chem` namespace.

## Supported Formats
- `.cif` (Crystallographic Information File)
- `.vasp`, `POSCAR`, `CONTCAR` (VASP structure files)
- `.xyz` (Cartesian coordinates)

## Commands
- `unichem.openWorkbench` — Open the UniChem 3D Crystal Workbench
- `unichem.openSample` — Open a built-in classic crystal sample (`SrTiO3`, `NaCl`, `Si`, `Graphene`)
- `unichem.openFile` — Open a local crystal structure file
- `unichem.exportStructure` — Export active crystal structure to CIF, POSCAR, or XYZ
- `unichem.refresh` — Refresh the sidebar crystal library and workspace files
