// Dependency-free QR Code generator (byte mode, error-correction level M, QR versions 1–10).
//
// WHY hand-rolled instead of a dependency: Pricekin pins every dependency and vets the supply
// chain; the only thing we need a QR for is the 2FA enrollment `otpauth://` URI (≈70–120 bytes),
// which comfortably fits in a low version. A full 40-version encoder is unnecessary, so this is a
// faithful, trimmed port of the standard Reed–Solomon QR algorithm (kazuhikoarase's public-domain
// reference) covering exactly the range we use. Output is a boolean module matrix plus an SVG
// string, so nothing renders to a canvas and it is safe to run in a "use client" component.
//
// Scope note: versions 1–10 at EC level M hold up to 216 data codewords — far beyond any otpauth
// URI — so callers never hit the ceiling. If a caller ever exceeds v10, {@link buildMatrix} throws
// rather than silently truncating.

/* ── Galois field GF(256) log/antilog tables (primitive polynomial 0x11d) ──── */
const EXP: number[] = new Array(256);
const LOG: number[] = new Array(256);
(function initGaloisField() {
  for (let i = 0; i < 8; i++) EXP[i] = 1 << i;
  for (let i = 8; i < 256; i++) EXP[i] = EXP[i - 4]! ^ EXP[i - 5]! ^ EXP[i - 6]! ^ EXP[i - 8]!;
  for (let i = 0; i < 255; i++) LOG[EXP[i]!] = i;
})();

/** GF(256) antilog with exponent wrap-around. @param {number} n @returns {number} */
function gexp(n: number): number {
  while (n < 0) n += 255;
  while (n >= 255) n -= 255;
  return EXP[n]!;
}

/** GF(256) log. @param {number} n @returns {number} */
function glog(n: number): number {
  if (n < 1) throw new Error(`glog(${n})`);
  return LOG[n]!;
}

/* ── Reed–Solomon block layout for EC level M, versions 1–10 ────────────────
 * Each entry is one or more [blockCount, totalCodewords, dataCodewords] triples
 * (mixed-size blocks for v8–v10). Source: ISO/IEC 18004 Table 9 (level M). */
const RS_BLOCKS_M = [
  [1, 26, 16],
  [1, 44, 28],
  [1, 70, 44],
  [2, 50, 32],
  [2, 67, 43],
  [4, 43, 27],
  [4, 49, 31],
  [2, 60, 38, 2, 61, 39],
  [3, 58, 36, 2, 59, 37],
  [4, 69, 43, 1, 70, 44],
];

type Block = { totalCount: number; dataCount: number };
type Grid = (boolean | null)[][];

/* Alignment-pattern centre coordinates per version (empty for v1). */
const ALIGN_POSITIONS = [
  [],
  [6, 18],
  [6, 22],
  [6, 26],
  [6, 30],
  [6, 34],
  [6, 22, 38],
  [6, 24, 42],
  [6, 26, 46],
  [6, 28, 50],
];

const MODE_BYTE = 4; // byte-mode indicator
const EC_LEVEL_M = 0; // level-M code used in the format bits
const G15 = 0b10100110111; // BCH generator for the 15-bit format info
const G18 = 0b1111100100101; // BCH generator for the 18-bit version info
const G15_MASK = 0b101010000010010; // format-info XOR mask

/* ── minimal polynomial over GF(256) ───────────────────────────────────────── */
/**
 * A polynomial over GF(256), used to compute Reed–Solomon EC codewords.
 * @param {number[]} num coefficients (high-order first)
 * @param {number} shift number of trailing zero coefficients to append
 */
class Poly {
  num: number[];
  constructor(num: number[], shift: number) {
    let offset = 0;
    while (offset < num.length && num[offset] === 0) offset++;
    this.num = new Array(num.length - offset + shift).fill(0);
    for (let i = 0; i < num.length - offset; i++) this.num[i] = num[i + offset]!;
  }
  get(i: number): number { return this.num[i]!; }
  len(): number { return this.num.length; }
  multiply(e: Poly): Poly {
    const num: number[] = new Array(this.len() + e.len() - 1).fill(0);
    for (let i = 0; i < this.len(); i++)
      for (let j = 0; j < e.len(); j++)
        num[i + j]! ^= gexp(glog(this.get(i)) + glog(e.get(j)));
    return new Poly(num, 0);
  }
  mod(e: Poly): Poly {
    if (this.len() - e.len() < 0) return this;
    const ratio = glog(this.get(0)) - glog(e.get(0));
    const num = this.num.slice();
    for (let i = 0; i < e.len(); i++) num[i]! ^= gexp(glog(e.get(i)) + ratio);
    return new Poly(num, 0).mod(e);
  }
}

/** Build the RS generator polynomial for a given number of EC codewords. @param {number} ecCount */
function ecPolynomial(ecCount: number): Poly {
  let a = new Poly([1], 0);
  for (let i = 0; i < ecCount; i++) a = a.multiply(new Poly([1, gexp(i)], 0));
  return a;
}

/* ── bit buffer ─────────────────────────────────────────────────────────────── */
/** Growable big-endian bit buffer used to assemble the data codeword stream. */
class BitBuffer {
  buffer: number[] = [];
  length = 0;
  putBit(bit: boolean): void {
    const i = Math.floor(this.length / 8);
    if (this.buffer.length <= i) this.buffer.push(0);
    if (bit) this.buffer[i]! |= 0x80 >>> (this.length % 8);
    this.length++;
  }
  put(num: number, len: number): void {
    for (let i = 0; i < len; i++) this.putBit(((num >>> (len - i - 1)) & 1) === 1);
  }
}

/** Parse {@link RS_BLOCKS_M} into a flat list of {dataCount,totalCount} blocks. @param {number} version */
function rsBlocks(version: number): Block[] {
  const spec = RS_BLOCKS_M[version - 1];
  const out: Block[] = [];
  for (let i = 0; i < spec!.length; i += 3) {
    const [count, total, data] = [spec![i], spec![i + 1], spec![i + 2]] as [number, number, number];
    for (let c = 0; c < count; c++) out.push({ totalCount: total, dataCount: data });
  }
  return out;
}

/** Char-count indicator width for byte mode (8 bits for v1–9, 16 for v10+). @param {number} version */
function byteLengthBits(version: number): number { return version < 10 ? 8 : 16; }

/**
 * Assemble the padded data-codeword bit stream for the given payload + version.
 * @param {number} version @param {number[]} bytes payload bytes @param {{dataCount:number}[]} blocks
 * @returns {BitBuffer}
 */
function createData(version: number, bytes: number[], blocks: Block[]): BitBuffer {
  const buf = new BitBuffer();
  buf.put(MODE_BYTE, 4);
  buf.put(bytes.length, byteLengthBits(version));
  for (const b of bytes) buf.put(b, 8);

  const totalDataBits = blocks.reduce((n, b) => n + b.dataCount, 0) * 8;
  if (buf.length + 4 <= totalDataBits) buf.put(0, 4); // terminator
  while (buf.length % 8 !== 0) buf.putBit(false); // pad to byte boundary
  while (buf.length < totalDataBits) { // pad codewords 0xEC / 0x11
    buf.put(0xec, 8);
    if (buf.length >= totalDataBits) break;
    buf.put(0x11, 8);
  }
  return buf;
}

/**
 * Interleave data + Reed–Solomon EC codewords across all blocks (final codeword stream).
 * @param {BitBuffer} buffer @param {{totalCount:number,dataCount:number}[]} blocks @returns {number[]}
 */
function createBytes(buffer: BitBuffer, blocks: Block[]): number[] {
  let offset = 0, maxDc = 0, maxEc = 0;
  const dc: number[][] = [], ec: number[][] = [];
  for (let r = 0; r < blocks.length; r++) {
    const dcCount = blocks[r]!.dataCount;
    const ecCount = blocks[r]!.totalCount - dcCount;
    maxDc = Math.max(maxDc, dcCount);
    maxEc = Math.max(maxEc, ecCount);
    dc[r] = new Array(dcCount);
    for (let i = 0; i < dcCount; i++) dc[r]![i] = 0xff & buffer.buffer[i + offset]!;
    offset += dcCount;

    const rsPoly = ecPolynomial(ecCount);
    const modPoly = new Poly(dc[r]!, rsPoly.len() - 1).mod(rsPoly);
    ec[r] = new Array(rsPoly.len() - 1);
    for (let i = 0; i < ec[r]!.length; i++) {
      const idx = i + modPoly.len() - ec[r]!.length;
      ec[r]![i] = idx >= 0 ? modPoly.get(idx) : 0;
    }
  }

  const total = blocks.reduce((n, b) => n + b.totalCount, 0);
  const data: number[] = new Array(total);
  let k = 0;
  for (let i = 0; i < maxDc; i++) for (let r = 0; r < blocks.length; r++) if (i < dc[r]!.length) data[k++] = dc[r]![i]!;
  for (let i = 0; i < maxEc; i++) for (let r = 0; r < blocks.length; r++) if (i < ec[r]!.length) data[k++] = ec[r]![i]!;
  return data;
}

/* ── BCH helpers for format + version info ─────────────────────────────────── */
/** Number of significant bits in `data`. @param {number} data */
function bchDigit(data: number): number { let n = 0; while (data !== 0) { n++; data >>>= 1; } return n; }
/** 15-bit BCH-encoded format information (EC level + mask). @param {number} data */
function bchFormat(data: number): number {
  let d = data << 10;
  while (bchDigit(d) - bchDigit(G15) >= 0) d ^= G15 << (bchDigit(d) - bchDigit(G15));
  return ((data << 10) | d) ^ G15_MASK;
}
/** 18-bit BCH-encoded version information (versions ≥7). @param {number} data */
function bchVersion(data: number): number {
  let d = data << 12;
  while (bchDigit(d) - bchDigit(G18) >= 0) d ^= G18 << (bchDigit(d) - bchDigit(G18));
  return (data << 12) | d;
}

/** The 8 QR mask predicates. @param {number} p pattern id @param {number} i row @param {number} j col */
function maskFn(p: number, i: number, j: number): boolean {
  switch (p) {
    case 0: return (i + j) % 2 === 0;
    case 1: return i % 2 === 0;
    case 2: return j % 3 === 0;
    case 3: return (i + j) % 3 === 0;
    case 4: return (Math.floor(i / 2) + Math.floor(j / 3)) % 2 === 0;
    case 5: return ((i * j) % 2) + ((i * j) % 3) === 0;
    case 6: return (((i * j) % 2) + ((i * j) % 3)) % 2 === 0;
    case 7: return (((i * j) % 3) + ((i + j) % 2)) % 2 === 0;
    default: throw new Error(`bad mask ${p}`);
  }
}

/* ── model: place all modules for one (mask) rendering ─────────────────────── */
/**
 * Build the module grid for a version with a specific mask, without penalty scoring.
 * @param {number} version @param {number[]} dataBytes final interleaved codewords @param {number} mask
 * @returns {(boolean|null)[][]} square grid; null = not yet set
 */
function makeImpl(version: number, dataBytes: number[], mask: number): Grid {
  const count = version * 4 + 17;
  const m: Grid = Array.from({ length: count }, () => new Array(count).fill(null));

  const probe = (row: number, col: number) => {
    for (let r = -1; r <= 7; r++) {
      if (row + r <= -1 || count <= row + r) continue;
      for (let c = -1; c <= 7; c++) {
        if (col + c <= -1 || count <= col + c) continue;
        const on = (0 <= r && r <= 6 && (c === 0 || c === 6)) ||
          (0 <= c && c <= 6 && (r === 0 || r === 6)) ||
          (2 <= r && r <= 4 && 2 <= c && c <= 4);
        m[row + r]![col + c] = on;
      }
    }
  };
  probe(0, 0);
  probe(count - 7, 0);
  probe(0, count - 7);

  // Alignment patterns.
  const pos = ALIGN_POSITIONS[version - 1];
  for (const row of pos!) for (const col of pos!) {
    if (m[row]![col] !== null) continue;
    for (let r = -2; r <= 2; r++) for (let c = -2; c <= 2; c++)
      m[row + r]![col + c] = r === -2 || r === 2 || c === -2 || c === 2 || (r === 0 && c === 0);
  }

  // Timing patterns.
  for (let i = 8; i < count - 8; i++) {
    if (m[i]![6] === null) m[i]![6] = i % 2 === 0;
    if (m[6]![i] === null) m[6]![i] = i % 2 === 0;
  }

  // Format info (two copies).
  const fmt = bchFormat((EC_LEVEL_M << 3) | mask);
  for (let i = 0; i < 15; i++) {
    const bit = ((fmt >> i) & 1) === 1;
    if (i < 6) m[i]![8] = bit; else if (i < 8) m[i + 1]![8] = bit; else m[count - 15 + i]![8] = bit;
    if (i < 8) m[8]![count - i - 1] = bit; else if (i < 9) m[8]![15 - i - 1 + 1] = bit; else m[8]![15 - i - 1] = bit;
  }
  m[count - 8]![8] = true; // dark module

  // Version info (v7+).
  if (version >= 7) {
    const bits = bchVersion(version);
    for (let i = 0; i < 18; i++) {
      const bit = ((bits >> i) & 1) === 1;
      m[Math.floor(i / 3)]![i % 3 + count - 8 - 3] = bit;
      m[i % 3 + count - 8 - 3]![Math.floor(i / 3)] = bit;
    }
  }

  // Data placement (zigzag) with the chosen mask.
  let inc = -1, row = count - 1, bitIndex = 7, byteIndex = 0;
  for (let col = count - 1; col > 0; col -= 2) {
    if (col === 6) col--; // skip the vertical timing column
    for (;;) {
      for (let c = 0; c < 2; c++) {
        if (m[row]![col - c] === null) {
          let dark = false;
          if (byteIndex < dataBytes.length) dark = ((dataBytes[byteIndex]! >>> bitIndex) & 1) === 1;
          if (maskFn(mask, row, col - c)) dark = !dark;
          m[row]![col - c] = dark;
          bitIndex--;
          if (bitIndex === -1) { byteIndex++; bitIndex = 7; }
        }
      }
      row += inc;
      if (row < 0 || count <= row) { row -= inc; inc = -inc; break; }
    }
  }
  return m;
}

/** Mask-penalty score (ISO 18004 §8.8) — lower is better. @param {(boolean|null)[][]} m */
function lostPoint(m: Grid): number {
  const n = m.length;
  let lost = 0;
  // Rule 1: runs of same-color modules in rows/cols.
  for (let row = 0; row < n; row++) for (let col = 0; col < n; col++) {
    let same = 0; const dark = m[row]![col];
    for (let r = -1; r <= 1; r++) { if (row + r < 0 || n <= row + r) continue;
      for (let c = -1; c <= 1; c++) { if (col + c < 0 || n <= col + c || (r === 0 && c === 0)) continue;
        if (dark === m[row + r]![col + c]) same++; } }
    if (same > 5) lost += 3 + same - 5;
  }
  // Rule 2: 2×2 same-color blocks.
  for (let row = 0; row < n - 1; row++) for (let col = 0; col < n - 1; col++) {
    let cnt = 0;
    if (m[row]![col]) cnt++; if (m[row + 1]![col]) cnt++; if (m[row]![col + 1]) cnt++; if (m[row + 1]![col + 1]) cnt++;
    if (cnt === 0 || cnt === 4) lost += 3;
  }
  // Rule 3: finder-like 1:1:3:1:1 patterns.
  for (let row = 0; row < n; row++) for (let col = 0; col < n - 6; col++) {
    if (m[row]![col] && !m[row]![col + 1] && m[row]![col + 2] && m[row]![col + 3] && m[row]![col + 4] && !m[row]![col + 5] && m[row]![col + 6]) lost += 40;
  }
  for (let col = 0; col < n; col++) for (let row = 0; row < n - 6; row++) {
    if (m[row]![col] && !m[row + 1]![col] && m[row + 2]![col] && m[row + 3]![col] && m[row + 4]![col] && !m[row + 5]![col] && m[row + 6]![col]) lost += 40;
  }
  // Rule 4: dark-module balance.
  let dark = 0;
  for (let row = 0; row < n; row++) for (let col = 0; col < n; col++) if (m[row]![col]) dark++;
  const ratio = Math.abs((100 * dark) / (n * n) - 50) / 5;
  lost += ratio * 10;
  return lost;
}

/**
 * Encode text into a QR module matrix (byte mode, EC level M). Picks the smallest fitting version
 * (1–10) and the lowest-penalty mask.
 * @param {string} text
 * @returns {boolean[][]} square matrix; true = dark module
 */
export function buildMatrix(text: string): boolean[][] {
  const bytes = Array.from(new TextEncoder().encode(text));
  // Smallest version whose data capacity holds the payload + header/terminator overhead.
  let version = 0, blocks: Block[] = [];
  for (let v = 1; v <= 10; v++) {
    const b = rsBlocks(v);
    const capacityBits = b.reduce((n, x) => n + x.dataCount, 0) * 8;
    const neededBits = 4 + byteLengthBits(v) + bytes.length * 8;
    if (neededBits <= capacityBits) { version = v; blocks = b; break; }
  }
  if (!version) throw new Error("QR payload too large for supported versions (1–10)");

  const dataBytes = createBytes(createData(version, bytes, blocks), blocks);

  // Choose the mask with the lowest penalty.
  let best: Grid = [], bestScore = Infinity;
  for (let mask = 0; mask < 8; mask++) {
    const grid = makeImpl(version, dataBytes, mask);
    const score = lostPoint(grid);
    if (score < bestScore) { bestScore = score; best = grid; }
  }
  return best.map((row) => row.map((cell) => cell === true));
}

/* qrSvg (an SVG-string builder) was removed with its last consumers: rendering its output required
   dangerouslySetInnerHTML. components/ui/QrCode.tsx now draws the matrix from buildMatrix() as real
   React elements, so this module stays framework-free and emits no markup at all. */
