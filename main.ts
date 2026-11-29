// main.ts — a Rubik's Cube solver for make.fun's rubiks-cube-solver-01-run-20261129.
//
// One program answers a whole set of 10 scrambled cubes in a single run: it
// reads /input/<id>/cube.txt and writes /output/<id>/solution.txt.
//
// Method: Herbert Kociemba's two-phase algorithm, written from scratch in
// this file. Phase 1 drives the cube into the subgroup <U, D, R2, F2, L2, B2>
// (corners and edges oriented, middle-slice edges in the slice); phase 2
// finishes inside that subgroup. Both phases are depth-first iterative
// deepening over admissible pruning tables that are built from scratch at
// start-up by breadth-first search, so the program ships no lookup data at
// all — everything it runs is computed here, deterministically, from the
// rules of the cube.
//
// The edge over a first-solution two-phase solver (the house baseline stops
// at its first solution of at most 22 moves) is twofold: the phase-1
// heuristic is the exact distance in the combined (twist, flip) space on
// top of the usual slice-coupled tables, and the search keeps going after
// its first solution, spending its whole node budget looking for shorter
// ones and keeping the shortest it finds.
//
// Determinism: the search budget is counted in nodes, never in wall time;
// the program reads no clock, no randomness and no environment value that
// could change its answers. Two runs on the same set write the same bytes.

import { mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

const INPUT_DIR = process.env.MAKEFUN_INPUT_DIR ?? '/input';
const OUTPUT_DIR = process.env.MAKEFUN_OUTPUT_DIR ?? '/output';

// How many search nodes the whole set may spend. The ten cubes share one
// pool, and each cube takes an equal share of what is left, so no cube can
// starve the ones after it; a cube that finishes early leaves its share
// behind, and every cube is still guaranteed a minimum. At the measured
// rate of about fifteen million nodes a second, this budget runs the set in
// roughly twenty seconds locally — well inside the sixty-second wall, with
// room for a slower grader.
const TOTAL_NODE_BUDGET = 200000000;
const MIN_NODES_PER_CUBE = 1000000;

// ------------------------------------------------------------------ the cube

const FACE_NAMES = 'URFDLB';

// The six clockwise quarter turns, as cubie permutations and orientation
// changes. Corners are numbered URF UFL ULB UBR DFR DLF DBL DRB, edges
// UR UF UL UB DR DF DL DB FR FL BL BR. A move sends the cubie at position
// `to` to the cubie that used to sit at CP[face][to]; the orientation
// change at `to` is CO[face][to] (corners, mod 3) and EO[face][to]
// (edges, mod 2). These are the cube's own geometry, written out by hand.
const CP = [
  [3, 0, 1, 2, 4, 5, 6, 7], // U
  [4, 1, 2, 0, 7, 5, 6, 3], // R
  [1, 5, 2, 3, 0, 4, 6, 7], // F
  [0, 1, 2, 3, 5, 6, 7, 4], // D
  [0, 2, 6, 3, 4, 1, 5, 7], // L
  [0, 1, 3, 7, 4, 5, 2, 6], // B
];
const CO = [
  [0, 0, 0, 0, 0, 0, 0, 0],
  [2, 0, 0, 1, 1, 0, 0, 2],
  [1, 2, 0, 0, 2, 1, 0, 0],
  [0, 0, 0, 0, 0, 0, 0, 0],
  [0, 1, 2, 0, 0, 2, 1, 0],
  [0, 0, 1, 2, 0, 0, 2, 1],
];
const EP = [
  [3, 0, 1, 2, 4, 5, 6, 7, 8, 9, 10, 11], // U
  [8, 1, 2, 3, 11, 5, 6, 7, 4, 9, 10, 0], // R
  [0, 9, 2, 3, 4, 8, 6, 7, 1, 5, 10, 11], // F
  [0, 1, 2, 3, 5, 6, 7, 4, 8, 9, 10, 11], // D
  [0, 1, 10, 3, 4, 5, 9, 7, 8, 2, 6, 11], // L
  [0, 1, 2, 11, 4, 5, 6, 10, 8, 9, 3, 7], // B
];
const EO = [
  [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0],
  [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0],
  [0, 1, 0, 0, 0, 1, 0, 0, 1, 1, 0, 0],
  [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0],
  [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0],
  [0, 0, 0, 1, 0, 0, 0, 1, 0, 0, 1, 1],
];

// A cube in cubie form: cp/co (8 corners), ep/eo (12 edges).
function freshCube() {
  return {
    cp: [0, 1, 2, 3, 4, 5, 6, 7],
    co: [0, 0, 0, 0, 0, 0, 0, 0],
    ep: [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11],
    eo: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0],
  };
}

function resetCube(c) {
  for (let i = 0; i < 8; i++) { c.cp[i] = i; c.co[i] = 0; }
  for (let i = 0; i < 12; i++) { c.ep[i] = i; c.eo[i] = 0; }
}

// One clockwise quarter turn of face `f` (0..5), applied in place.
function turnFace(c, f) {
  const cp = c.cp, co = c.co, ep = c.ep, eo = c.eo;
  const ncp = new Array(8), nco = new Array(8);
  for (let to = 0; to < 8; to++) {
    const from = CP[f][to];
    ncp[to] = cp[from];
    nco[to] = (co[from] + CO[f][to]) % 3;
  }
  const nep = new Array(12), neo = new Array(12);
  for (let to = 0; to < 12; to++) {
    const from = EP[f][to];
    nep[to] = ep[from];
    neo[to] = (eo[from] + EO[f][to]) % 2;
  }
  c.cp = ncp; c.co = nco; c.ep = nep; c.eo = neo;
}

// Move numbers are face * 3 + power: power 0 a quarter turn, 1 a half,
// 2 a counter-quarter. Applies move `m` to the cube in place.
function applyMove(c, m) {
  const f = (m / 3) | 0;
  const times = (m % 3) + 1;
  for (let k = 0; k < times; k++) turnFace(c, f);
}

function moveName(m) {
  return FACE_NAMES[(m / 3) | 0] + ['', '2', "'"][m % 3];
}

// ------------------------------------------------------- facelets <-> cubies

// Kociemba's facelet order: faces U, R, F, D, L, B, nine facelets each, row
// by row as seen from outside with U up. Corner facelets are listed with
// the U/D facelet first; edge facelets with the U/D (or F/B, for the
// middle-slice edges) facelet first.
const CORNER_FACELET = [
  [8, 9, 20], [6, 18, 38], [0, 36, 47], [2, 45, 11],
  [29, 26, 15], [27, 44, 24], [33, 53, 42], [35, 17, 51],
];
const CORNER_COLOR = ['URF', 'UFL', 'ULB', 'UBR', 'DFR', 'DLF', 'DBL', 'DRB'];
const EDGE_FACELET = [
  [5, 10], [7, 19], [3, 37], [1, 46],
  [32, 16], [28, 25], [30, 43], [34, 52],
  [23, 12], [21, 41], [50, 39], [48, 14],
];
const EDGE_COLOR = ['UR', 'UF', 'UL', 'UB', 'DR', 'DF', 'DL', 'DB', 'FR', 'FL', 'BL', 'BR'];

// The cube a 54-letter facelet string names, or null when it names no cube
// a real cube can be in. A corner's orientation is the slot holding its
// U/D colour; an edge is flipped when its colours run the other way round.
function fromFacelets(s) {
  if (typeof s !== 'string' || !/^[URFDLB]{54}$/.test(s)) return null;
  for (let i = 0; i < 6; i++) if (s[9 * i + 4] !== FACE_NAMES[i]) return null;
  const c = freshCube();
  const seenC = new Set();
  for (let i = 0; i < 8; i++) {
    let ori = 0;
    while (ori < 3 && s[CORNER_FACELET[i][ori]] !== 'U' && s[CORNER_FACELET[i][ori]] !== 'D') ori++;
    if (ori === 3) return null;
    const col1 = s[CORNER_FACELET[i][(ori + 1) % 3]];
    const col2 = s[CORNER_FACELET[i][(ori + 2) % 3]];
    const j = CORNER_COLOR.findIndex(
      (cc) => cc[0] === s[CORNER_FACELET[i][ori]] && cc[1] === col1 && cc[2] === col2,
    );
    if (j < 0 || seenC.has(j)) return null;
    seenC.add(j);
    c.cp[i] = j;
    c.co[i] = ori;
  }
  const seenE = new Set();
  for (let i = 0; i < 12; i++) {
    const a = s[EDGE_FACELET[i][0]];
    const b = s[EDGE_FACELET[i][1]];
    let j = EDGE_COLOR.findIndex((ec) => ec[0] === a && ec[1] === b);
    let o = 0;
    if (j < 0) {
      j = EDGE_COLOR.findIndex((ec) => ec[0] === b && ec[1] === a);
      o = 1;
    }
    if (j < 0 || seenE.has(j)) return null;
    seenE.add(j);
    c.ep[i] = j;
    c.eo[i] = o;
  }
  if (toFacelets(c) !== s) return null;
  return c;
}

function toFacelets(c) {
  const out = new Array(54);
  for (let i = 0; i < 6; i++) out[9 * i + 4] = FACE_NAMES[i];
  for (let i = 0; i < 8; i++) {
    for (let n = 0; n < 3; n++) out[CORNER_FACELET[i][(n + c.co[i]) % 3]] = CORNER_COLOR[c.cp[i]][n];
  }
  for (let i = 0; i < 12; i++) {
    for (let n = 0; n < 2; n++) out[EDGE_FACELET[i][(n + c.eo[i]) % 2]] = EDGE_COLOR[c.ep[i]][n];
  }
  return out.join('');
}

// ------------------------------------------------------------- coordinates

const N_TWIST = 2187; // 3^7
const N_FLIP = 2048; // 2^11
const N_SLICE = 495; // C(12,4)
const N_FRTOBR = 11880; // 495 * 24
const N_URFTODLF = 20160; // C(8,6) * 6!
const N_URTOUL = 1320; // C(12,3) * 3!
const N_UBTODF = 1320;
const N_URTODF = 20160; // C(8,6) * 6!, inside the subgroup only

const FACT = [1, 1, 2, 6, 24, 120, 720];

function cnk(n, k) {
  if (k < 0 || k > n) return 0;
  if (k > n - k) k = n - k;
  let r = 1;
  for (let i = 0; i < k; i++) r = (r * (n - i)) / (i + 1);
  return r;
}

// Corner twist: the first seven corners' orientations as a base-3 number.
function twistOf(c) {
  let v = 0;
  for (let i = 0; i < 7; i++) v = v * 3 + c.co[i];
  return v;
}
function setTwist(c, v) {
  resetCube(c);
  let sum = 0;
  for (let i = 6; i >= 0; i--) {
    c.co[i] = v % 3;
    sum += c.co[i];
    v = (v / 3) | 0;
  }
  c.co[7] = (3 - (sum % 3)) % 3;
}

// Edge flip: the first eleven edges' orientations as bits.
function flipOf(c) {
  let v = 0;
  for (let i = 0; i < 11; i++) v = v * 2 + c.eo[i];
  return v;
}
function setFlip(c, v) {
  resetCube(c);
  let sum = 0;
  for (let i = 10; i >= 0; i--) {
    c.eo[i] = v % 2;
    sum += c.eo[i];
    v >>= 1;
  }
  c.eo[11] = sum % 2;
}

// Where the four middle-slice edges (FR FL BL BR) sit, and in what order:
// a combination index (which four of the twelve slots) times 24 plus the
// permutation of the four, as a Lehmer code. The combination is ranked from
// the top of the cube, so the solved state — the slice edges in the four
// middle slots — is index 0, which is what the pruning tables need: their
// breadth-first search starts at 0 and measures distance from solved.
function frToBrOf(c) {
  let comb = 0;
  const pos = [];
  const seq = [];
  for (let p = 0; p < 12; p++) {
    if (c.ep[p] >= 8) {
      pos.push(p);
      seq.push(c.ep[p]);
    }
  }
  for (let k = 0; k < 4; k++) comb += cnk(11 - pos[3 - k], k + 1);
  let perm = 0;
  for (let k = 0; k < 4; k++) {
    let smaller = 0;
    for (let j = k + 1; j < 4; j++) if (seq[j] < seq[k]) smaller++;
    perm += smaller * FACT[3 - k];
  }
  return comb * 24 + perm;
}
function setFrToBr(c, idx) {
  resetCube(c);
  let comb = (idx / 24) | 0;
  let perm = idx % 24;
  const q = new Array(4);
  for (let k = 3; k >= 0; k--) {
    let qq = 11;
    while (cnk(qq, k + 1) > comb) qq--;
    q[k] = qq;
    comb -= cnk(qq, k + 1);
  }
  const pos = [11 - q[3], 11 - q[2], 11 - q[1], 11 - q[0]];
  const rest = [8, 9, 10, 11];
  const seq = new Array(4);
  for (let k = 0; k < 4; k++) {
    const f = FACT[3 - k];
    const d = (perm / f) | 0;
    perm %= f;
    seq[k] = rest.splice(d, 1)[0];
  }
  let other = 0;
  for (let p = 0; p < 12; p++) {
    if (pos.includes(p)) continue;
    c.ep[p] = other++;
  }
  for (let k = 0; k < 4; k++) c.ep[pos[k]] = seq[k];
}

// Which six of the eight corner slots hold corners URF..DLF, and in what
// order: a combination index times 720 plus the permutation (Lehmer code).
function urfToDlfOf(c) {
  let comb = 0, seen = 0;
  const seq = [];
  for (let p = 0; p < 8; p++) {
    if (c.cp[p] <= 5) {
      comb += cnk(p, seen + 1);
      seq.push(c.cp[p]);
      seen++;
    }
  }
  let perm = 0;
  for (let k = 0; k < 6; k++) {
    let smaller = 0;
    for (let j = k + 1; j < 6; j++) if (seq[j] < seq[k]) smaller++;
    perm += smaller * FACT[5 - k];
  }
  return comb * 720 + perm;
}
function setUrfToDlf(c, idx) {
  resetCube(c);
  let comb = (idx / 720) | 0;
  let perm = idx % 720;
  const pos = new Array(6);
  for (let k = 5; k >= 0; k--) {
    let p = 7;
    while (cnk(p, k + 1) > comb) p--;
    pos[k] = p;
    comb -= cnk(p, k + 1);
  }
  const rest = [0, 1, 2, 3, 4, 5];
  const seq = new Array(6);
  for (let k = 0; k < 6; k++) {
    const f = FACT[5 - k];
    const d = (perm / f) | 0;
    perm %= f;
    seq[k] = rest.splice(d, 1)[0];
  }
  let other = 6;
  for (let p = 0; p < 8; p++) {
    if (pos.includes(p)) continue;
    c.cp[p] = other++;
  }
  for (let k = 0; k < 6; k++) c.cp[pos[k]] = seq[k];
}

// Which three of the twelve edge slots hold edges UR UF UL (URtoUL) or
// UB DR DF (UBtoDF), and in what order.
function edgeTrioOf(c, lo, hi) {
  let comb = 0, seen = 0;
  const seq = [];
  for (let p = 0; p < 12; p++) {
    if (c.ep[p] >= lo && c.ep[p] <= hi) {
      comb += cnk(p, seen + 1);
      seq.push(c.ep[p]);
      seen++;
    }
  }
  let perm = 0;
  for (let k = 0; k < 3; k++) {
    let smaller = 0;
    for (let j = k + 1; j < 3; j++) if (seq[j] < seq[k]) smaller++;
    perm += smaller * FACT[2 - k];
  }
  return comb * 6 + perm;
}
function setEdgeTrio(c, idx, lo) {
  resetCube(c);
  let comb = (idx / 6) | 0;
  let perm = idx % 6;
  const pos = new Array(3);
  for (let k = 2; k >= 0; k--) {
    let p = 11;
    while (cnk(p, k + 1) > comb) p--;
    pos[k] = p;
    comb -= cnk(p, k + 1);
  }
  const rest = [lo, lo + 1, lo + 2];
  const seq = new Array(3);
  for (let k = 0; k < 3; k++) {
    const f = FACT[2 - k];
    const d = (perm / f) | 0;
    perm %= f;
    seq[k] = rest.splice(d, 1)[0];
  }
  const others = [];
  for (let e = 0; e < 12; e++) if (e < lo || e > lo + 2) others.push(e);
  let oi = 0;
  for (let p = 0; p < 12; p++) {
    if (pos.includes(p)) continue;
    c.ep[p] = others[oi++];
  }
  for (let k = 0; k < 3; k++) c.ep[pos[k]] = seq[k];
}

// Which six of the eight U/D edge slots hold edges UR..DF, and in what
// order. Only meaningful inside the subgroup, where those six edges never
// leave the eight U/D slots.
function urToDfOf(c) {
  let comb = 0, seen = 0;
  const seq = [];
  for (let p = 0; p < 8; p++) {
    if (c.ep[p] <= 5) {
      comb += cnk(p, seen + 1);
      seq.push(c.ep[p]);
      seen++;
    }
  }
  let perm = 0;
  for (let k = 0; k < 6; k++) {
    let smaller = 0;
    for (let j = k + 1; j < 6; j++) if (seq[j] < seq[k]) smaller++;
    perm += smaller * FACT[5 - k];
  }
  return comb * 720 + perm;
}
function setUrToDf(c, idx) {
  resetCube(c);
  let comb = (idx / 720) | 0;
  let perm = idx % 720;
  const pos = new Array(6);
  for (let k = 5; k >= 0; k--) {
    let p = 7;
    while (cnk(p, k + 1) > comb) p--;
    pos[k] = p;
    comb -= cnk(p, k + 1);
  }
  const rest = [0, 1, 2, 3, 4, 5];
  const seq = new Array(6);
  for (let k = 0; k < 6; k++) {
    const f = FACT[5 - k];
    const d = (perm / f) | 0;
    perm %= f;
    seq[k] = rest.splice(d, 1)[0];
  }
  const others = [6, 7, 8, 9, 10, 11];
  let oi = 0;
  for (let p = 0; p < 12; p++) {
    if (p < 8 && pos.includes(p)) continue;
    c.ep[p] = others[oi++];
  }
  for (let k = 0; k < 6; k++) c.ep[pos[k]] = seq[k];
}

// Parity of the corner permutation: 0 even, 1 odd.
function parityOf(c) {
  let s = 0;
  for (let i = 7; i >= 1; i--) {
    for (let j = i - 1; j >= 0; j--) if (c.cp[j] > c.cp[i]) s++;
  }
  return s % 2;
}

// ------------------------------------------------------------------- tables

// Phase 2's moves: U, U2, U', R2, F2, D, D2, D', L2, B2.
const MOVES2 = [0, 1, 2, 4, 7, 9, 10, 11, 13, 16];
const IS_PHASE2_MOVE = new Uint8Array(18);
for (const m of MOVES2) IS_PHASE2_MOVE[m] = 1;

// Moves allowed after a move of face `last` (6 = start): never the same
// face twice running, and opposite faces only in the order U then D,
// R then L, F then B, so commuting pairs are tried once.
function allowedMoves(last, phase2) {
  const out = [];
  for (let f = 0; f < 6; f++) {
    if (f === last) continue;
    if (last < 6 && last >= 3 && f === last - 3) continue;
    for (let p = 0; p < 3; p++) {
      const m = f * 3 + p;
      if (phase2 && !IS_PHASE2_MOVE[m]) continue;
      out.push(m);
    }
  }
  return Int8Array.from(out);
}
const NEXT1 = Array.from({ length: 7 }, (_, last) => allowedMoves(last, false));
const NEXT2 = Array.from({ length: 7 }, (_, last) => allowedMoves(last, true));

// A move table for one coordinate: table[i * 18 + m] is the coordinate
// after move m from a cube whose coordinate is i. Built by setting a
// representative cube, turning each face three times in a row and reading
// the coordinate after each turn (the fourth turn restores the
// representative, so each face costs one setup).
function buildMoveTable(size, setFn, getFn) {
  const table = new Int32Array(size * 18);
  const c = freshCube();
  for (let i = 0; i < size; i++) {
    setFn(c, i);
    for (let f = 0; f < 6; f++) {
      for (let k = 0; k < 3; k++) {
        turnFace(c, f);
        table[i * 18 + f * 3 + k] = getFn(c);
      }
      turnFace(c, f);
    }
  }
  return table;
}

// The URtoDF table only ever answers phase-2 moves, so only those are
// filled (each from a fresh representative).
function buildUrToDfMoveTable() {
  const table = new Int32Array(N_URTODF * 18);
  const c = freshCube();
  for (let i = 0; i < N_URTODF; i++) {
    for (const m of MOVES2) {
      setUrToDf(c, i);
      applyMove(c, m);
      table[i * 18 + m] = urToDfOf(c);
    }
  }
  return table;
}

// Breadth-first search over a coordinate space: table[j] is the fewest
// moves from the solved coordinate to j. The queue is shared and sized for
// the largest table, so no allocation happens inside the search.
const BFS_QUEUE = new Int32Array(N_TWIST * N_FLIP);
function bfsPruning(size, moves, next) {
  const table = new Uint8Array(size).fill(255);
  table[0] = 0;
  BFS_QUEUE[0] = 0;
  let head = 0, tail = 1;
  while (head < tail) {
    const i = BFS_QUEUE[head++];
    const d = table[i];
    for (let k = 0; k < moves.length; k++) {
      const j = next(i, moves[k]);
      if (table[j] === 255) {
        table[j] = d + 1;
        BFS_QUEUE[tail++] = j;
      }
    }
  }
  return table;
}

// Builds every move and pruning table once. Returns them all in one object.
function buildTables() {
  const twistMove = buildMoveTable(N_TWIST, setTwist, twistOf);
  const flipMove = buildMoveTable(N_FLIP, setFlip, flipOf);
  const frToBrMove = buildMoveTable(N_FRTOBR, setFrToBr, frToBrOf);
  const urfToDlfMove = buildMoveTable(N_URFTODLF, setUrfToDlf, urfToDlfOf);
  const urToUlMove = buildMoveTable(N_URTOUL, (c, i) => setEdgeTrio(c, i, 0), (c) => edgeTrioOf(c, 0, 2));
  const ubToDfMove = buildMoveTable(N_UBTODF, (c, i) => setEdgeTrio(c, i, 3), (c) => edgeTrioOf(c, 3, 5));
  const urToDfMove = buildUrToDfMoveTable();

  // The slice coordinate after a move, from a representative whose
  // within-slice order is the identity: the slice only depends on which
  // slots the slice edges occupy, never on their order.
  const sliceNext = new Int32Array(N_SLICE * 18);
  for (let s = 0; s < N_SLICE; s++) {
    for (let m = 0; m < 18; m++) sliceNext[s * 18 + m] = (frToBrMove[s * 24 * 18 + m] / 24) | 0;
  }
  // The within-slice order after a phase-2 move, from a representative
  // whose slice is already solved: phase-2 moves keep the slice solved.
  const slicePermNext = new Int32Array(24 * 18);
  for (let s = 0; s < 24; s++) {
    for (let m = 0; m < 18; m++) slicePermNext[s * 18 + m] = frToBrMove[s * 18 + m] % 24;
  }

  // Merging the two three-edge coordinates into the six-edge one: the
  // table is only ever read inside the subgroup, where both trios sit in
  // the eight U/D slots, so it is built over the 336 values that can occur
  // there. -1 marks a clash that no real cube reaches. The merged cube is
  // built from the two trios alone — the representatives' filler edges
  // must not leak in, or an edge would appear twice and the six-edge
  // coordinate would read wrong.
  const merge = new Int32Array(336 * 336);
  const a = freshCube();
  const b = freshCube();
  const merged = freshCube();
  for (let x = 0; x < 336; x++) {
    for (let y = 0; y < 336; y++) {
      setEdgeTrio(a, x, 0);
      setEdgeTrio(b, y, 3);
      let clash = false;
      const ep = new Array(12).fill(-1);
      for (let p = 0; p < 12; p++) {
        if (a.ep[p] <= 2) {
          if (b.ep[p] >= 3 && b.ep[p] <= 5) { clash = true; break; }
          ep[p] = a.ep[p];
        } else if (b.ep[p] >= 3 && b.ep[p] <= 5) {
          ep[p] = b.ep[p];
        }
      }
      if (clash) { merge[x * 336 + y] = -1; continue; }
      let rest = 6;
      for (let p = 0; p < 8; p++) if (ep[p] === -1) ep[p] = rest++;
      rest = 8;
      for (let p = 8; p < 12; p++) if (ep[p] === -1) ep[p] = rest++;
      merged.ep = ep;
      merge[x * 336 + y] = urToDfOf(merged);
    }
  }

  const ALL_MOVES = Array.from({ length: 18 }, (_, m) => m);
  // Phase 1: the exact distance in the combined (twist, flip) space, and
  // the two slice-coupled distances. The heuristic is their maximum.
  const twistFlip = bfsPruning(N_TWIST * N_FLIP, ALL_MOVES, (i, m) => {
    const tw = i >> 11, fl = i & 2047;
    return (twistMove[tw * 18 + m] << 11) | flipMove[fl * 18 + m];
  });
  const sliceTwist = bfsPruning(N_SLICE * N_TWIST, ALL_MOVES, (i, m) => {
    const tw = (i / N_SLICE) | 0, sl = i % N_SLICE;
    return twistMove[tw * 18 + m] * N_SLICE + sliceNext[sl * 18 + m];
  });
  const sliceFlip = bfsPruning(N_SLICE * N_FLIP, ALL_MOVES, (i, m) => {
    const fl = (i / N_SLICE) | 0, sl = i % N_SLICE;
    return flipMove[fl * 18 + m] * N_SLICE + sliceNext[sl * 18 + m];
  });
  // Phase 2: the corner and the edge permutation, each coupled with the
  // within-slice order and the corner parity.
  const sliceUrfToDlfParity = bfsPruning(N_URFTODLF * 24 * 2, MOVES2, (i, m) => {
    const parity = i & 1;
    const t = i >> 1;
    const s24 = t % 24;
    const coord = (t / 24) | 0;
    return (urfToDlfMove[coord * 18 + m] * 24 + slicePermNext[s24 * 18 + m]) * 2
      + (parity ^ ((m % 3 === 1) ? 0 : 1));
  });
  const sliceUrToDfParity = bfsPruning(N_URTODF * 24 * 2, MOVES2, (i, m) => {
    const parity = i & 1;
    const t = i >> 1;
    const s24 = t % 24;
    const coord = (t / 24) | 0;
    return (urToDfMove[coord * 18 + m] * 24 + slicePermNext[s24 * 18 + m]) * 2
      + (parity ^ ((m % 3 === 1) ? 0 : 1));
  });

  return {
    twistMove, flipMove, frToBrMove, urfToDlfMove, urToUlMove, ubToDfMove, urToDfMove,
    sliceNext, slicePermNext, merge,
    twistFlip, sliceTwist, sliceFlip, sliceUrfToDlfParity, sliceUrToDfParity,
  };
}

// ------------------------------------------------------------------ the search

function makeSolver(T) {
  const { twistMove, flipMove, frToBrMove, urfToDlfMove, urToUlMove, ubToDfMove, urToDfMove } = T;
  const { sliceNext, slicePermNext, merge } = T;
  const { twistFlip, sliceTwist, sliceFlip, sliceUrfToDlfParity, sliceUrToDfParity } = T;

  // Phase 1's distance to the subgroup: the strongest of the three tables.
  function dist1(flip, twist, slice) {
    const a = twistFlip[(twist << 11) | flip];
    const b = sliceTwist[twist * N_SLICE + slice];
    const c = sliceFlip[flip * N_SLICE + slice];
    return a > b ? (a > c ? a : c) : (b > c ? b : c);
  }
  // Phase 2's distance to solved, inside the subgroup.
  function dist2(urtodf, urftodlf, s24, parity) {
    const a = sliceUrToDfParity[(urtodf * 24 + s24) * 2 + parity];
    const b = sliceUrfToDlfParity[(urftodlf * 24 + s24) * 2 + parity];
    return a > b ? a : b;
  }

  // The shortest solution of one cube within `nodeBudget` search nodes.
  // Phase 1 is tried at increasing depth; every time it reaches the
  // subgroup, phase 2 is run for the shortest finish that can still beat
  // the best solution found so far. Nothing here reads the clock: the
  // budget is a node count, so the answer is the same on every run.
  function solveCube(cube, nodeBudget) {
    const flip0 = flipOf(cube);
    const twist0 = twistOf(cube);
    const frtobr0 = frToBrOf(cube);
    const slice0 = (frtobr0 / 24) | 0;
    const parity0 = parityOf(cube);
    const urftodlf0 = urfToDlfOf(cube);
    const urtoul0 = edgeTrioOf(cube, 0, 2);
    const ubtodf0 = edgeTrioOf(cube, 3, 5);

    const path = new Int8Array(32);
    let best = null;
    let bestLen = 23; // accept at most 22 moves
    let spent = 0;
    let stop = false;

    function phase2(depth, togo, urtodf, urftodlf, s24, parity, lastFace) {
      if (++spent > nodeBudget) { stop = true; return false; }
      const d = dist2(urtodf, urftodlf, s24, parity);
      if (togo === 0) return d === 0;
      if (d > togo) return false;
      const next = NEXT2[lastFace];
      for (let k = 0; k < next.length; k++) {
        const m = next[k];
        path[depth] = m;
        if (phase2(
          depth + 1, togo - 1,
          urToDfMove[urtodf * 18 + m],
          urfToDlfMove[urftodlf * 18 + m],
          slicePermNext[s24 * 18 + m],
          parity ^ ((m % 3 === 1) ? 0 : 1),
          (m / 3) | 0,
        )) return true;
        if (stop) return false;
      }
      return false;
    }

    function startPhase2(d1) {
      let urftodlf = urftodlf0;
      let frtobr = frtobr0;
      let urtoul = urtoul0;
      let ubtodf = ubtodf0;
      let parity = parity0;
      for (let i = 0; i < d1; i++) {
        const m = path[i];
        urftodlf = urfToDlfMove[urftodlf * 18 + m];
        frtobr = frToBrMove[frtobr * 18 + m];
        urtoul = urToUlMove[urtoul * 18 + m];
        ubtodf = ubToDfMove[ubtodf * 18 + m];
        parity ^= (m % 3 === 1) ? 0 : 1;
      }
      const urtodf = merge[urtoul * 336 + ubtodf];
      const s24 = frtobr % 24;
      const lastFace = d1 === 0 ? 6 : (path[d1 - 1] / 3) | 0;
      const d2min = dist2(urtodf, urftodlf, s24, parity);
      for (let d2 = d2min; d1 + d2 < bestLen; d2++) {
        if (phase2(d1, d2, urtodf, urftodlf, s24, parity, lastFace)) {
          best = Array.from(path.subarray(0, d1 + d2));
          bestLen = d1 + d2;
          return;
        }
        if (stop) return;
      }
    }

    function phase1(depth, togo, flip, twist, slice, lastFace) {
      if (++spent > nodeBudget) { stop = true; return; }
      const d = dist1(flip, twist, slice);
      if (togo === 0) {
        // In the subgroup, and the last phase-1 move is not itself a
        // phase-2 move: that endpoint would also be reached with a
        // shorter phase 1, so trying it again would only repeat work.
        if (d === 0 && (depth === 0 || !IS_PHASE2_MOVE[path[depth - 1]])) startPhase2(depth);
        return;
      }
      if (d > togo) return;
      const next = NEXT1[lastFace];
      for (let k = 0; k < next.length; k++) {
        const m = next[k];
        path[depth] = m;
        phase1(
          depth + 1, togo - 1,
          flipMove[flip * 18 + m],
          twistMove[twist * 18 + m],
          sliceNext[slice * 18 + m],
          (m / 3) | 0,
        );
        if (stop) return;
      }
    }

    for (let d1 = 0; d1 < bestLen && !stop; d1++) {
      phase1(0, d1, flip0, twist0, slice0, 6);
    }
    return { moves: best, nodes: spent };
  }

  return solveCube;
}

// ------------------------------------------------------------------ the driver

const T = buildTables();
const solveCube = makeSolver(T);

const ids = readdirSync(INPUT_DIR).sort();
let pool = TOTAL_NODE_BUDGET;
for (let k = 0; k < ids.length; k++) {
  const id = ids[k];
  const text = readFileSync(join(INPUT_DIR, id, 'cube.txt'), 'utf8').trim();
  const cube = fromFacelets(text);
  if (cube === null) throw new Error(`${id}/cube.txt names no cube`);
  const remain = ids.length - k - 1;
  // An equal share of the pool that is left: the first cube takes a tenth,
  // and whatever it does not spend rolls on to the cubes after it.
  const budget = Math.max(MIN_NODES_PER_CUBE, Math.floor(pool / (remain + 1)));
  const { moves, nodes } = solveCube(cube, budget);
  pool -= nodes;
  mkdirSync(join(OUTPUT_DIR, id), { recursive: true });
  writeFileSync(
    join(OUTPUT_DIR, id, 'solution.txt'),
    (moves === null ? '' : moves.map(moveName).join(' ')) + '\n',
  );
}
