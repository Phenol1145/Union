/**
 * UniChem — Periodic Table (Z = 1..118)
 *
 * Atomic masses (IUPAC standard atomic weights), covalent radii (Cordero et al. 2008),
 * van der Waals radii (Bondi / Mantina), and classic VESTA/Jmol/CPK hex colors.
 */
import type { AtomSite, ElementData } from './types.js';

type ElementTuple = [
  z: number,
  symbol: string,
  name: string,
  mass: number,
  covalentRadius: number,
  vdwRadius: number,
  color: string,
];

const RAW_ELEMENTS: readonly ElementTuple[] = [
  [1, 'H', 'Hydrogen', 1.008, 0.31, 1.20, '#e2e8f0'],
  [2, 'He', 'Helium', 4.0026, 0.28, 1.40, '#d9ffff'],
  [3, 'Li', 'Lithium', 6.94, 1.28, 1.82, '#cc80ff'],
  [4, 'Be', 'Beryllium', 9.0122, 0.96, 1.53, '#c2ff00'],
  [5, 'B', 'Boron', 10.81, 0.84, 1.92, '#ffb5b5'],
  [6, 'C', 'Carbon', 12.011, 0.76, 1.70, '#64748b'],
  [7, 'N', 'Nitrogen', 14.007, 0.71, 1.55, '#3b82f6'],
  [8, 'O', 'Oxygen', 15.999, 0.66, 1.52, '#ef4444'],
  [9, 'F', 'Fluorine', 18.998, 0.57, 1.47, '#90e050'],
  [10, 'Ne', 'Neon', 20.180, 0.58, 1.54, '#b3e3f5'],
  [11, 'Na', 'Sodium', 22.990, 1.66, 2.27, '#8b5cf6'],
  [12, 'Mg', 'Magnesium', 24.305, 1.41, 1.73, '#8aff00'],
  [13, 'Al', 'Aluminum', 26.982, 1.21, 1.84, '#bfa6a6'],
  [14, 'Si', 'Silicon', 28.085, 1.11, 2.10, '#f59e0b'],
  [15, 'P', 'Phosphorus', 30.974, 1.07, 1.80, '#ff8000'],
  [16, 'S', 'Sulfur', 32.06, 1.05, 1.80, '#eab308'],
  [17, 'Cl', 'Chlorine', 35.45, 1.02, 1.75, '#22c55e'],
  [18, 'Ar', 'Argon', 39.948, 1.06, 1.88, '#80d1e3'],
  [19, 'K', 'Potassium', 39.098, 2.03, 2.75, '#8f40d4'],
  [20, 'Ca', 'Calcium', 40.078, 1.76, 2.31, '#3dff00'],
  [21, 'Sc', 'Scandium', 44.956, 1.70, 2.11, '#e6e6e6'],
  [22, 'Ti', 'Titanium', 47.867, 1.60, 2.00, '#38bdf8'],
  [23, 'V', 'Vanadium', 50.942, 1.53, 2.00, '#a6a6ab'],
  [24, 'Cr', 'Chromium', 51.996, 1.39, 2.00, '#8a99c7'],
  [25, 'Mn', 'Manganese', 54.938, 1.39, 2.00, '#9c7ac7'],
  [26, 'Fe', 'Iron', 55.845, 1.32, 2.00, '#ea580c'],
  [27, 'Co', 'Cobalt', 58.933, 1.26, 2.00, '#f090a0'],
  [28, 'Ni', 'Nickel', 58.693, 1.24, 1.63, '#50d050'],
  [29, 'Cu', 'Copper', 63.546, 1.32, 1.40, '#c88033'],
  [30, 'Zn', 'Zinc', 65.38, 1.22, 1.39, '#7d80b0'],
  [31, 'Ga', 'Gallium', 69.723, 1.22, 1.87, '#c28f8f'],
  [32, 'Ge', 'Germanium', 72.630, 1.20, 2.11, '#668f8f'],
  [33, 'As', 'Arsenic', 74.922, 1.19, 1.85, '#bd80e3'],
  [34, 'Se', 'Selenium', 78.971, 1.20, 1.90, '#ffa100'],
  [35, 'Br', 'Bromine', 79.904, 1.20, 1.85, '#a62929'],
  [36, 'Kr', 'Krypton', 83.798, 1.16, 2.02, '#5cb8d1'],
  [37, 'Rb', 'Rubidium', 85.468, 2.20, 3.03, '#702eb0'],
  [38, 'Sr', 'Strontium', 87.62, 1.95, 2.49, '#10b981'],
  [39, 'Y', 'Yttrium', 88.906, 1.90, 2.32, '#94ffff'],
  [40, 'Zr', 'Zirconium', 91.224, 1.75, 2.23, '#94e0e0'],
  [41, 'Nb', 'Niobium', 92.906, 1.64, 2.18, '#73c2c9'],
  [42, 'Mo', 'Molybdenum', 95.95, 1.54, 2.17, '#54b5b5'],
  [43, 'Tc', 'Technetium', 98.0, 1.47, 2.16, '#3b9e9e'],
  [44, 'Ru', 'Ruthenium', 101.07, 1.46, 2.13, '#248f8f'],
  [45, 'Rh', 'Rhodium', 102.91, 1.42, 2.10, '#0a7d8c'],
  [46, 'Pd', 'Palladium', 106.42, 1.39, 1.63, '#006985'],
  [47, 'Ag', 'Silver', 107.87, 1.45, 1.72, '#c0c0c0'],
  [48, 'Cd', 'Cadmium', 112.41, 1.44, 1.58, '#ffd98f'],
  [49, 'In', 'Indium', 114.82, 1.42, 1.93, '#a67573'],
  [50, 'Sn', 'Tin', 118.71, 1.39, 2.17, '#668080'],
  [51, 'Sb', 'Antimony', 121.76, 1.39, 2.06, '#9e63b5'],
  [52, 'Te', 'Tellurium', 127.60, 1.38, 2.06, '#d47a00'],
  [53, 'I', 'Iodine', 126.90, 1.39, 1.98, '#940094'],
  [54, 'Xe', 'Xenon', 131.29, 1.40, 2.16, '#429eb0'],
  [55, 'Cs', 'Cesium', 132.91, 2.44, 3.43, '#57178f'],
  [56, 'Ba', 'Barium', 137.33, 2.15, 2.68, '#00c900'],
  [57, 'La', 'Lanthanum', 138.91, 2.07, 2.43, '#70d4ff'],
  [58, 'Ce', 'Cerium', 140.12, 2.04, 2.42, '#ffffc7'],
  [59, 'Pr', 'Praseodymium', 140.91, 2.03, 2.40, '#d9ffc7'],
  [60, 'Nd', 'Neodymium', 144.24, 2.01, 2.39, '#c7ffc7'],
  [61, 'Pm', 'Promethium', 145.0, 1.99, 2.38, '#a3ffc7'],
  [62, 'Sm', 'Samarium', 150.36, 1.98, 2.36, '#8fffc7'],
  [63, 'Eu', 'Europium', 151.96, 1.98, 2.35, '#61ffc7'],
  [64, 'Gd', 'Gadolinium', 157.25, 1.96, 2.34, '#45ffc7'],
  [65, 'Tb', 'Terbium', 158.93, 1.94, 2.33, '#30ffc7'],
  [66, 'Dy', 'Dysprosium', 162.50, 1.92, 2.31, '#1fffc7'],
  [67, 'Ho', 'Holmium', 164.93, 1.92, 2.30, '#00ff9c'],
  [68, 'Er', 'Erbium', 167.26, 1.89, 2.29, '#00e675'],
  [69, 'Tm', 'Thulium', 168.93, 1.90, 2.27, '#00d452'],
  [70, 'Yb', 'Ytterbium', 173.05, 1.87, 2.26, '#00bf38'],
  [71, 'Lu', 'Lutetium', 174.97, 1.87, 2.24, '#00ab24'],
  [72, 'Hf', 'Hafnium', 178.49, 1.75, 2.23, '#4dc2ff'],
  [73, 'Ta', 'Tantalum', 180.95, 1.70, 2.22, '#4da6ff'],
  [74, 'W', 'Tungsten', 183.84, 1.62, 2.18, '#2194d6'],
  [75, 'Re', 'Rhenium', 186.21, 1.51, 2.16, '#267dab'],
  [76, 'Os', 'Osmium', 190.23, 1.44, 2.16, '#266696'],
  [77, 'Ir', 'Iridium', 192.22, 1.41, 2.13, '#175487'],
  [78, 'Pt', 'Platinum', 195.08, 1.36, 1.75, '#d0d0e0'],
  [79, 'Au', 'Gold', 196.97, 1.36, 1.66, '#ffd123'],
  [80, 'Hg', 'Mercury', 200.59, 1.32, 1.55, '#b8b8d0'],
  [81, 'Tl', 'Thallium', 204.38, 1.45, 1.96, '#a6544d'],
  [82, 'Pb', 'Lead', 207.2, 1.46, 2.02, '#575961'],
  [83, 'Bi', 'Bismuth', 208.98, 1.48, 2.07, '#9e4fb5'],
  [84, 'Po', 'Polonium', 209.0, 1.40, 1.97, '#ab5c00'],
  [85, 'At', 'Astatine', 210.0, 1.50, 2.02, '#754f45'],
  [86, 'Rn', 'Radon', 222.0, 1.50, 2.20, '#428296'],
  [87, 'Fr', 'Francium', 223.0, 2.60, 3.48, '#420066'],
  [88, 'Ra', 'Radium', 226.0, 2.21, 2.83, '#007d00'],
  [89, 'Ac', 'Actinium', 227.0, 2.15, 2.47, '#70abfa'],
  [90, 'Th', 'Thorium', 232.04, 2.06, 2.45, '#00baff'],
  [91, 'Pa', 'Protactinium', 231.04, 2.00, 2.43, '#00a1ff'],
  [92, 'U', 'Uranium', 238.03, 1.96, 2.41, '#008fff'],
  [93, 'Np', 'Neptunium', 237.0, 1.90, 2.39, '#0080ff'],
  [94, 'Pu', 'Plutonium', 244.0, 1.87, 2.43, '#006bff'],
  [95, 'Am', 'Americium', 243.0, 1.80, 2.44, '#545cf2'],
  [96, 'Cm', 'Curium', 247.0, 1.69, 2.45, '#785ce3'],
  [97, 'Bk', 'Berkelium', 247.0, 1.66, 2.44, '#8a4fe3'],
  [98, 'Cf', 'Californium', 251.0, 1.68, 2.45, '#a136d4'],
  [99, 'Es', 'Einsteinium', 252.0, 1.65, 2.45, '#b31fd4'],
  [100, 'Fm', 'Fermium', 257.0, 1.67, 2.45, '#b31fba'],
  [101, 'Md', 'Mendelevium', 258.0, 1.73, 2.46, '#b30da6'],
  [102, 'No', 'Nobelium', 259.0, 1.76, 2.46, '#bd0d87'],
  [103, 'Lr', 'Lawrencium', 266.0, 1.61, 2.46, '#c70066'],
  [104, 'Rf', 'Rutherfordium', 267.0, 1.57, 2.40, '#cc0059'],
  [105, 'Db', 'Dubnium', 268.0, 1.49, 2.40, '#d1004f'],
  [106, 'Sg', 'Seaborgium', 269.0, 1.43, 2.40, '#d90045'],
  [107, 'Bh', 'Bohrium', 270.0, 1.41, 2.40, '#e00038'],
  [108, 'Hs', 'Hassium', 277.0, 1.34, 2.40, '#e6002e'],
  [109, 'Mt', 'Meitnerium', 278.0, 1.29, 2.40, '#eb0026'],
  [110, 'Ds', 'Darmstadtium', 281.0, 1.28, 2.40, '#eb0026'],
  [111, 'Rg', 'Roentgenium', 282.0, 1.21, 2.40, '#eb0026'],
  [112, 'Cn', 'Copernicium', 285.0, 1.22, 2.40, '#eb0026'],
  [113, 'Nh', 'Nihonium', 286.0, 1.36, 2.40, '#eb0026'],
  [114, 'Fl', 'Flerovium', 289.0, 1.43, 2.40, '#eb0026'],
  [115, 'Mc', 'Moscovium', 290.0, 1.62, 2.40, '#eb0026'],
  [116, 'Lv', 'Livermorium', 293.0, 1.75, 2.40, '#eb0026'],
  [117, 'Ts', 'Tennessine', 294.0, 1.65, 2.40, '#eb0026'],
  [118, 'Og', 'Oganesson', 294.0, 1.57, 2.40, '#eb0026'],
];

export const ELEMENTS: readonly ElementData[] = RAW_ELEMENTS.map(
  ([z, symbol, name, mass, covalentRadius, vdwRadius, color]) => ({
    z,
    symbol,
    name,
    mass,
    covalentRadius,
    vdwRadius,
    color,
  })
);

const BY_SYMBOL = new Map<string, ElementData>();
const BY_Z = new Map<number, ElementData>();

for (const el of ELEMENTS) {
  BY_SYMBOL.set(el.symbol.toLowerCase(), el);
  BY_Z.set(el.z, el);
}

const UNKNOWN_ELEMENT: ElementData = {
  z: 0,
  symbol: 'X',
  name: 'Unknown',
  mass: 12.0,
  covalentRadius: 1.2,
  vdwRadius: 1.8,
  color: '#94a3b8',
};

/**
 * Normalize an element token from CIF/POSCAR/XYZ labels such as "Ti4+", "O2-", "Fe1", "C_a".
 */
export function normalizeElementSymbol(raw: string): string {
  const cleaned = raw.trim().replace(/[^A-Za-z]/g, '');
  if (!cleaned) return 'X';
  // Try 2-letter symbol first, then 1-letter symbol
  if (cleaned.length >= 2) {
    const two = cleaned.slice(0, 2).toLowerCase();
    const hit2 = BY_SYMBOL.get(two);
    if (hit2) return hit2.symbol;
  }
  const one = cleaned.slice(0, 1).toLowerCase();
  const hit1 = BY_SYMBOL.get(one);
  if (hit1) return hit1.symbol;
  return cleaned.slice(0, 1).toUpperCase() + cleaned.slice(1, 2).toLowerCase();
}

export function getElement(symbolOrZ: string | number): ElementData {
  if (typeof symbolOrZ === 'number') {
    return BY_Z.get(Math.round(symbolOrZ)) ?? UNKNOWN_ELEMENT;
  }
  const direct = BY_SYMBOL.get(symbolOrZ.trim().toLowerCase());
  if (direct) return direct;
  const norm = normalizeElementSymbol(symbolOrZ);
  return BY_SYMBOL.get(norm.toLowerCase()) ?? UNKNOWN_ELEMENT;
}

/**
 * Non-metal / anion elements that are typically ligands rather than polyhedron centers
 * when metals or metalloids are present in the structure.
 */
export const LIGAND_PREFERENCE_ELEMENTS = new Set<string>([
  'H',
  'He',
  'N',
  'O',
  'F',
  'Ne',
  'Cl',
  'Ar',
  'Br',
  'Kr',
  'I',
  'Xe',
  'S',
  'Se',
  'Te',
]);

/**
 * Compute reduced or Hill-like chemical formula from AtomSite list.
 * Follows standard inorganic/organic conventions:
 * - If C is present: C first, then H, then remaining alphabetically.
 * - Otherwise: sort by ascending atomic number (or electronegativity-like cation first)
 *   Wait: for SrTiO3, standard formula is SrTiO3 or O3SrTi. Let's sort cations before anions
 *   (or preserve site encounter order for inorganic crystals so SrTiO3 -> SrTiO3, NaCl -> NaCl!).
 */
export function computeFormula(sites: readonly Pick<AtomSite, 'element' | 'occupancy'>[]): string {
  if (sites.length === 0) return '';
  const counts = new Map<string, number>();
  const order: string[] = [];
  for (const s of sites) {
    const el = normalizeElementSymbol(s.element);
    const occ = typeof s.occupancy === 'number' && Number.isFinite(s.occupancy) ? s.occupancy : 1;
    if (!counts.has(el)) {
      order.push(el);
      counts.set(el, 0);
    }
    counts.set(el, (counts.get(el) ?? 0) + occ);
  }

  // Compute GCD if all counts are near-integers
  const vals = Array.from(counts.values());
  const allInt = vals.every((v) => Math.abs(v - Math.round(v)) < 1e-3);
  let divisor = 1;
  if (allInt) {
    const gcd2 = (a: number, b: number): number => {
      let x = Math.abs(a);
      let y = Math.abs(b);
      while (y !== 0) {
        const t = x % y;
        x = y;
        y = t;
      }
      return x || 1;
    };
    divisor = vals.map((v) => Math.round(v)).reduce((acc, v) => gcd2(acc, v));
    if (divisor < 1) divisor = 1;
  }

  // Order: if organic (C + H), Hill system; else preserve non-ligand order first, then ligands
  let sortedKeys: string[];
  if (counts.has('C') && counts.has('H')) {
    const rest = order.filter((k) => k !== 'C' && k !== 'H').sort();
    sortedKeys = ['C', 'H', ...rest];
  } else {
    const cations = order.filter((k) => !LIGAND_PREFERENCE_ELEMENTS.has(k));
    const anions = order.filter((k) => LIGAND_PREFERENCE_ELEMENTS.has(k));
    sortedKeys = [...cations, ...anions];
  }

  return sortedKeys
    .map((el) => {
      const raw = (counts.get(el) ?? 0) / divisor;
      const rounded = Math.round(raw);
      if (Math.abs(raw - rounded) < 1e-3) {
        return rounded === 1 ? el : `${el}${rounded}`;
      }
      return `${el}${Number(raw.toFixed(2))}`;
    })
    .join('');
}
