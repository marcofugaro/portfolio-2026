/**
 * PrecomputedRadiosityCodec: PrecomputedRadiosityV2's transfer data (one tier, as bakeAsync() resolves it) as a PRT2
 * file, and back. The decoded data is bit-exact: every array of the data is either stored or rebuilt from what is.
 *
 *   const bytes = await encodePrecomputedRadiosity(data) // gzip'd Uint8Array
 *   const data = await decodePrecomputedRadiosity(bytes, { worker: true }) // gunzip + decode in a worker
 *   const raw = packPrecomputedRadiosity(data) // the same, not gzip'd; unpackPrecomputedRadiosity(raw)
 *
 * The file (little-endian, gzip'd whole): u32 magic 'PRT2', u32 format 1, u32 header bytes, the header as JSON
 * (meta, lattices, bounceScale, quantization, counts, the grids without their index), then sections, each a u32 byte
 * count and its bytes. Rows are stored as per-row counts, node ids as varint deltas (the first from the previous
 * row's first, zigzag; the rest from the previous id) and their log8 codes; quantized positions as zigzag deltas in
 * byte planes; halves in byte planes; offsets the data derives (row and texel starts, sector tables, patch receiver
 * starts, probe faces) are rebuilt. Imports nothing: the file is also its own decode worker.
 */

const MAGIC = 0x32545250 // 'PRT2'
const FORMAT = 1
const PROBE_FLAG = 0x80000000
const DECODE_OPTIONS = ['worker']

// ======== Byte streams ========

class Writer {
  bytes = new Uint8Array(1 << 16)
  length = 0

  #reserve(n) {
    if (this.length + n <= this.bytes.length) return
    let size = this.bytes.length
    while (size < this.length + n) size *= 2
    const grown = new Uint8Array(size)
    grown.set(this.bytes.subarray(0, this.length))
    this.bytes = grown
  }

  byte(value) {
    this.#reserve(1)
    this.bytes[this.length++] = value
  }

  varint(value) {
    this.#reserve(5)
    let v = value >>> 0
    while (v >= 0x80) {
      this.bytes[this.length++] = (v & 0x7f) | 0x80
      v >>>= 7
    }
    this.bytes[this.length++] = v
  }

  signed(value) {
    this.varint(((value << 1) ^ (value >> 31)) >>> 0)
  }

  array(bytes) {
    this.#reserve(bytes.length)
    this.bytes.set(bytes, this.length)
    this.length += bytes.length
  }

  result() {
    return this.bytes.slice(0, this.length)
  }
}

class Reader {
  offset = 0

  constructor(bytes) {
    this.bytes = bytes
  }

  byte() {
    return this.bytes[this.offset++]
  }

  varint() {
    let value = 0
    let shift = 0
    for (;;) {
      const b = this.bytes[this.offset++]
      value += (b & 0x7f) * 2 ** shift
      if (b < 0x80) return value >>> 0
      shift += 7
    }
  }

  signed() {
    const v = this.varint()
    return (v >>> 1) ^ -(v & 1)
  }
}

// Each value's byte 0, then each value's byte 1: gzip finds the runs
function planes(values, bytesPer) {
  const out = new Uint8Array(values.length * bytesPer)
  for (let b = 0; b < bytesPer; b++) {
    const shift = b * 8
    const base = b * values.length
    for (let i = 0; i < values.length; i++) out[base + i] = (values[i] >>> shift) & 0xff
  }
  return out
}

function fromPlanes(bytes, count, bytesPer, Type) {
  const out = new Type(count)
  for (let b = 0; b < bytesPer; b++) {
    const shift = b * 8
    const base = b * count
    for (let i = 0; i < count; i++) out[i] |= bytes[base + i] << shift
  }
  return out
}

// u16 values as zigzag deltas from the previous
function deltas16(values) {
  const out = new Uint16Array(values.length)
  let previous = 0
  for (let i = 0; i < values.length; i++) {
    // the step wrapped to 16 bits, which undeltas16 adds back modulo 2^16: a zigzag of the full step would need 17
    const d = ((values[i] - previous) << 16) >> 16
    out[i] = ((d << 1) ^ (d >> 15)) & 0xffff
    previous = values[i]
  }
  return out
}

function undeltas16(coded) {
  const out = new Uint16Array(coded.length)
  let previous = 0
  for (let i = 0; i < coded.length; i++) {
    const z = coded[i]
    const d = (z >>> 1) ^ -(z & 1)
    previous = (previous + d) & 0xffff
    out[i] = previous
  }
  return out
}

// Rows: counts (u8), ids as varint deltas, codes (u8)
function writeRows(index, stride, startAt, endAt, entries, count) {
  const counts = new Uint8Array(count)
  const ids = new Writer()
  const codes = new Writer()
  let previousFirst = 0
  for (let i = 0; i < count; i++) {
    const start = index[i * stride + startAt]
    const end = index[i * stride + endAt]
    const n = end - start
    if (n > 255) throw new RangeError(`PrecomputedRadiosityCodec: a row of ${n} entries (255 at most).`)
    counts[i] = n
    let previous = 0
    for (let k = start; k < end; k++) {
      const node = entries[k] >>> 8
      if (k === start) {
        ids.signed(node - previousFirst)
        previousFirst = node
      } else {
        ids.varint(node - previous - 1)
      }
      previous = node
      codes.byte(entries[k] & 0xff)
    }
  }
  return [counts, ids.result(), codes.result()]
}

function readRows(counts, idBytes, codeBytes, out, at) {
  const ids = new Reader(idBytes)
  let previousFirst = 0
  let c = 0
  let cursor = at
  for (let i = 0; i < counts.length; i++) {
    let previous = 0
    for (let k = 0; k < counts[i]; k++) {
      let node
      if (k === 0) {
        node = previousFirst + ids.signed()
        previousFirst = node
      } else {
        node = previous + ids.varint() + 1
      }
      previous = node
      out[cursor++] = ((node << 8) | codeBytes[c++]) >>> 0
    }
  }
  return cursor
}

// ======== Pack ========

/** The data as PRT2 bytes, not gzip'd. */
export function packPrecomputedRadiosity(data) {
  if (data?.format !== 'PRT2') throw new TypeError('PrecomputedRadiosityCodec: not PrecomputedRadiosityV2 data.')
  const { receivers, patches, nodes, sectors, probes } = data
  const R = receivers.count
  const P = patches.count
  const S = sectors.count
  const Q = probes.count
  const sections = []
  const g = receivers.geometry
  // Receivers: positions, normals, validity, lattice and room
  const field = (word, shift, mask) => Uint16Array.from({ length: R }, (_, i) => (g[i * 4 + word] >>> shift) & mask)
  for (const values of [field(0, 0, 0xffff), field(0, 16, 0xffff), field(1, 0, 0xffff)]) {
    sections.push(planes(deltas16(values), 2))
  }
  sections.push(planes(field(1, 16, 0xffff), 2))
  sections.push(planes(field(2, 0, 0xffff), 2))
  sections.push(planes(field(2, 16, 0xffff), 2))
  // Receivers: input order
  const input = new Writer()
  let previous = 0
  for (let i = 0; i < R; i++) {
    input.signed(receivers.input[i] - previous)
    previous = receivers.input[i]
  }
  sections.push(input.result())
  // Receivers: rows and texels
  sections.push(...writeRows(receivers.index, 4, 0, 1, receivers.entries, R))
  const texelCounts = new Uint8Array(R)
  const texels = new Writer()
  let previousTexel = 0
  for (let i = 0; i < R; i++) {
    const start = receivers.index[i * 4 + 2]
    const end = receivers.index[i * 4 + 3]
    if (end - start > 255) throw new RangeError('PrecomputedRadiosityCodec: a receiver writes more than 255 texels.')
    texelCounts[i] = end - start
    for (let k = start; k < end; k++) {
      const texel = receivers.entries[k]
      if (k === start) {
        texels.signed(texel - previousTexel)
        previousTexel = texel
      } else {
        texels.signed(texel - receivers.entries[start])
      }
    }
  }
  sections.push(texelCounts, texels.result())
  // Patches
  const pg = patches.geometry
  const patchField = (word, shift, mask) =>
    Uint16Array.from({ length: P }, (_, p) => (pg[p * 8 + word] >>> shift) & mask)
  for (const values of [patchField(0, 0, 0xffff), patchField(0, 16, 0xffff), patchField(1, 0, 0xffff)]) {
    sections.push(planes(deltas16(values), 2))
  }
  for (const [word, shift] of [
    [1, 16],
    [2, 0],
    [2, 16],
    [3, 0],
    [3, 16],
  ]) {
    sections.push(planes(patchField(word, shift, 0xffff), 2))
  }
  const patchCounts = new Writer()
  const sampleCounts = new Uint8Array(P)
  for (let p = 0; p < P; p++) {
    patchCounts.varint(pg[p * 8 + 5] >>> 8)
    sampleCounts[p] = pg[p * 8 + 5] & 0xff
  }
  sections.push(patchCounts.result(), sampleCounts)
  sections.push(...writeRows(pg, 8, 6, 7, patches.rows, P))
  // Nodes
  const children = new Writer()
  const inner = Math.max(0, P - 1)
  for (let rank = 0; rank < inner; rank++) {
    children.varint(P + rank - nodes.children[rank * 2])
    children.varint(P + rank - nodes.children[rank * 2 + 1])
  }
  sections.push(children.result())
  sections.push(planes(Uint16Array.from(nodes.leftWeight, toHalfBits), 2))
  // Sectors
  const sectorStream = new Writer()
  for (let s = 0; s < S; s++) {
    const t = sectors.table
    sectorStream.varint(t[s * 12 + 1])
    sectorStream.varint(t[s * 12 + 5])
    sectorStream.varint(t[s * 12 + 9])
    const offset = t[s * 12 + 8]
    for (let h = 0; h <= t[s * 12 + 9]; h++) sectorStream.varint(sectors.levels[offset + h])
  }
  sectorStream.varint(sectors.topLevels.length)
  for (const value of sectors.topLevels) sectorStream.varint(value)
  sections.push(sectorStream.result())
  sections.push(new Uint8Array(sectors.box.buffer.slice(sectors.box.byteOffset, sectors.box.byteOffset + S * 24)))
  // Probe grids
  const grids = new Writer()
  for (const grid of probes.grids) {
    let last = 0
    for (const value of grid.index) {
      grids.signed(value + 1 - last)
      last = value + 1
    }
  }
  sections.push(grids.result())

  const header = {
    meta: data.meta,
    lattices: data.lattices.map(({ name, size }) => ({ name, size })),
    bounceScale: Array.from(data.bounceScale),
    quantization: data.quantization,
    counts: {
      receivers: R,
      surfaceReceivers: receivers.surfaceCount,
      patches: P,
      sectors: S,
      probes: Q,
      rows: receivers.index[R * 4 - 3] ?? 0,
      entries: receivers.entries.length,
      patchRows: patches.rows.length,
    },
    root: sectors.root,
    grids: probes.grids.map(({ name, origin, spacing, size }) => ({ name, origin, spacing, size })),
  }
  const json = new TextEncoder().encode(JSON.stringify(header))
  const headerBytes = 12 + ((json.length + 3) & ~3)
  let total = headerBytes
  for (const section of sections) total += 4 + section.length
  const bytes = new Uint8Array(total)
  const view = new DataView(bytes.buffer)
  view.setUint32(0, MAGIC, true)
  view.setUint32(4, FORMAT, true)
  view.setUint32(8, json.length, true)
  bytes.set(json, 12)
  let offset = headerBytes
  for (const section of sections) {
    view.setUint32(offset, section.length, true)
    bytes.set(section, offset + 4)
    offset += 4 + section.length
  }
  return bytes
}

// ======== Unpack ========

/** PRT2 bytes (not gzip'd) as the data. */
export function unpackPrecomputedRadiosity(bytes) {
  if (!ArrayBuffer.isView(bytes)) bytes = new Uint8Array(bytes)
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength)
  if (bytes.byteLength < 12 || view.getUint32(0, true) !== MAGIC) {
    throw new TypeError('PrecomputedRadiosityCodec: not a PRT2 file (gunzip it first?).')
  }
  if (view.getUint32(4, true) !== FORMAT) throw new TypeError('PrecomputedRadiosityCodec: an unknown PRT2 format.')
  const jsonLength = view.getUint32(8, true)
  const header = JSON.parse(new TextDecoder().decode(bytes.subarray(12, 12 + jsonLength)))
  let offset = 12 + ((jsonLength + 3) & ~3)
  const next = () => {
    const length = view.getUint32(offset, true)
    const section = bytes.subarray(offset + 4, offset + 4 + length)
    offset += 4 + length
    return section
  }
  const { counts } = header
  const R = counts.receivers
  const P = counts.patches
  const S = counts.sectors
  const Q = counts.probes
  const qx = undeltas16(fromPlanes(next(), R, 2, Uint16Array))
  const qy = undeltas16(fromPlanes(next(), R, 2, Uint16Array))
  const qz = undeltas16(fromPlanes(next(), R, 2, Uint16Array))
  const octs = fromPlanes(next(), R, 2, Uint16Array)
  const halves = fromPlanes(next(), R, 2, Uint16Array)
  const latticeRoom = fromPlanes(next(), R, 2, Uint16Array)
  const inputReader = new Reader(next())
  const input = new Uint32Array(R)
  let previous = 0
  for (let i = 0; i < R; i++) {
    previous += inputReader.signed()
    input[i] = previous
  }
  const rowCounts = next()
  const rowIds = next()
  const rowCodes = next()
  const texelCounts = next()
  const texelReader = new Reader(next())
  // Patches
  const pqx = undeltas16(fromPlanes(next(), P, 2, Uint16Array))
  const pqy = undeltas16(fromPlanes(next(), P, 2, Uint16Array))
  const pqz = undeltas16(fromPlanes(next(), P, 2, Uint16Array))
  const patchWords = [1, 2, 3, 4, 5].map(() => fromPlanes(next(), P, 2, Uint16Array))
  const patchCountReader = new Reader(next())
  const sampleCounts = next()
  const patchRowCounts = next()
  const patchRowIds = next()
  const patchRowCodes = next()
  const childReader = new Reader(next())
  const leftHalves = fromPlanes(next(), Math.max(0, P - 1), 2, Uint16Array)
  const sectorReader = new Reader(next())
  const boxBytes = next()
  const gridReader = new Reader(next())

  // Sectors and their levels
  const table = new Uint32Array(S * 12)
  const levelList = []
  const sectorPatches = new Uint32Array(S)
  const sectorProbes = new Uint32Array(S)
  for (let s = 0; s < S; s++) {
    sectorPatches[s] = sectorReader.varint()
    sectorProbes[s] = sectorReader.varint()
    const levelCount = sectorReader.varint()
    table[s * 12 + 8] = levelList.length
    table[s * 12 + 9] = levelCount
    for (let h = 0; h <= levelCount; h++) levelList.push(sectorReader.varint())
  }
  const topLevels = new Uint32Array(sectorReader.varint())
  for (let h = 0; h < topLevels.length; h++) topLevels[h] = sectorReader.varint()
  // Patch receiver counts → receiver order, sector tables, probe faces
  const patchReceiverCount = new Uint32Array(P)
  for (let p = 0; p < P; p++) patchReceiverCount[p] = patchCountReader.varint()
  const patchGeometry = new Uint32Array(P * 8)
  const geometry = new Uint32Array(R * 4)
  const faceStart = new Uint32Array(Q)
  let receiverCursor = 0
  let patchCursor = 0
  let probeCursor = 0
  let innerCursor = 0
  for (let s = 0; s < S; s++) {
    const t = s * 12
    table[t] = patchCursor
    table[t + 1] = sectorPatches[s]
    table[t + 2] = receiverCursor
    for (let k = 0; k < sectorPatches[s]; k++) {
      const p = patchCursor++
      patchGeometry[p * 8 + 4] = receiverCursor
      for (let j = 0; j < patchReceiverCount[p]; j++) geometry[(receiverCursor + j) * 4 + 3] = p
      receiverCursor += patchReceiverCount[p]
    }
    table[t + 3] = receiverCursor - table[t + 2]
    table[t + 4] = probeCursor
    table[t + 5] = sectorProbes[s]
    table[t + 6] = innerCursor
    table[t + 7] = Math.max(0, sectorPatches[s] - 1)
    innerCursor += table[t + 7]
    for (let k = 0; k < sectorProbes[s]; k++) {
      faceStart[probeCursor] = receiverCursor
      for (let f = 0; f < 6; f++) geometry[(receiverCursor + f) * 4 + 3] = (PROBE_FLAG | probeCursor) >>> 0
      receiverCursor += 6
      probeCursor++
    }
    table[t + 10] = sectorPatches[s] === 1 ? table[t] : P + table[t + 6] + sectorPatches[s] - 2
    table[t + 11] = receiverCursor - table[t + 2]
  }
  for (let i = 0; i < R; i++) {
    geometry[i * 4] = (qx[i] | (qy[i] << 16)) >>> 0
    geometry[i * 4 + 1] = (qz[i] | (octs[i] << 16)) >>> 0
    geometry[i * 4 + 2] = (halves[i] | (latticeRoom[i] << 16)) >>> 0
  }
  // Rows then texels in one entries array
  let rowsTotal = 0
  for (let i = 0; i < R; i++) rowsTotal += rowCounts[i]
  let texelsTotal = 0
  for (let i = 0; i < R; i++) texelsTotal += texelCounts[i]
  const entries = new Uint32Array(rowsTotal + texelsTotal)
  readRows(rowCounts, rowIds, rowCodes, entries, 0)
  const index = new Uint32Array(R * 4)
  let rowCursor = 0
  let texelCursor = rowsTotal
  let previousTexel = 0
  for (let i = 0; i < R; i++) {
    index[i * 4] = rowCursor
    rowCursor += rowCounts[i]
    index[i * 4 + 1] = rowCursor
    index[i * 4 + 2] = texelCursor
    for (let k = 0; k < texelCounts[i]; k++) {
      if (k === 0) {
        previousTexel += texelReader.signed()
        entries[texelCursor++] = previousTexel
      } else {
        entries[texelCursor++] = previousTexel + texelReader.signed()
      }
    }
    index[i * 4 + 3] = texelCursor
  }
  // Patch geometry and rows
  let patchRowsTotal = 0
  for (let p = 0; p < P; p++) patchRowsTotal += patchRowCounts[p]
  const patchRows = new Uint32Array(patchRowsTotal)
  readRows(patchRowCounts, patchRowIds, patchRowCodes, patchRows, 0)
  let patchRowCursor = 0
  for (let p = 0; p < P; p++) {
    const o = p * 8
    patchGeometry[o] = (pqx[p] | (pqy[p] << 16)) >>> 0
    patchGeometry[o + 1] = (pqz[p] | (patchWords[0][p] << 16)) >>> 0
    patchGeometry[o + 2] = (patchWords[1][p] | (patchWords[2][p] << 16)) >>> 0
    patchGeometry[o + 3] = (patchWords[3][p] | (patchWords[4][p] << 16)) >>> 0
    patchGeometry[o + 5] = (sampleCounts[p] | (patchReceiverCount[p] << 8)) >>> 0
    patchGeometry[o + 6] = patchRowCursor
    patchRowCursor += patchRowCounts[p]
    patchGeometry[o + 7] = patchRowCursor
  }
  // Nodes
  const inner = Math.max(0, P - 1)
  const children = new Uint32Array(inner * 2)
  for (let rank = 0; rank < inner; rank++) {
    children[rank * 2] = P + rank - childReader.varint()
    children[rank * 2 + 1] = P + rank - childReader.varint()
  }
  const leftWeight = Float32Array.from(leftHalves, halfBitsToNumber)
  const box = new Float32Array(S * 6)
  new Uint8Array(box.buffer).set(boxBytes)
  const grids = header.grids.map(({ name, origin, spacing, size }) => {
    const gridIndex = new Int32Array(size[0] * size[1])
    let last = 0
    for (let k = 0; k < gridIndex.length; k++) {
      last += gridReader.signed()
      gridIndex[k] = last - 1
    }
    return { name, origin, spacing, size, index: gridIndex }
  })
  return {
    format: 'PRT2',
    meta: header.meta,
    lattices: header.lattices,
    bounceScale: Float32Array.from(header.bounceScale),
    quantization: header.quantization,
    receivers: { count: R, surfaceCount: counts.surfaceReceivers, geometry, index, entries, input },
    patches: { count: P, geometry: patchGeometry, rows: patchRows },
    nodes: { count: Math.max(0, 2 * P - 1), children, leftWeight },
    sectors: {
      count: S,
      table,
      levels: Uint32Array.from(levelList),
      box,
      topStart: innerCursor,
      topLevels,
      root: header.root,
    },
    probes: { count: Q, faceStart, grids },
  }
}

// ======== gzip ========

async function pipe(bytes, stream) {
  const piped = new Blob([bytes]).stream().pipeThrough(stream)
  return new Uint8Array(await new Response(piped).arrayBuffer())
}

/** The data as a gzip'd PRT2 file. */
export async function encodePrecomputedRadiosity(data) {
  return pipe(packPrecomputedRadiosity(data), new CompressionStream('gzip'))
}

/**
 * A PRT2 file (gzip'd or plain) as the data. With `worker` (and Worker defined) the work runs in a one-shot worker
 * and `bytes.buffer` moves there: pass a copy to keep it.
 */
export async function decodePrecomputedRadiosity(bytes, options = {}) {
  for (const key of Object.keys(options)) {
    if (!DECODE_OPTIONS.includes(key)) console.warn(`decodePrecomputedRadiosity: unknown option "${key}".`)
  }
  const { worker = true } = options
  if (!ArrayBuffer.isView(bytes)) bytes = new Uint8Array(bytes)
  if (!worker || typeof Worker === 'undefined') return unpackPrecomputedRadiosity(await gunzipIfNeeded(bytes))
  // A view into a larger buffer (a pooled Node Buffer) moves a copy
  if (bytes.byteOffset !== 0 || bytes.byteLength !== bytes.buffer.byteLength) bytes = new Uint8Array(bytes)
  const data = await new Promise((resolve, reject) => {
    // One expression, so a bundler sees the worker
    const decoder = new Worker(new URL('./PrecomputedRadiosityCodec.js', import.meta.url), { type: 'module' })
    decoder.onmessage = ({ data: reply }) => {
      decoder.terminate()
      resolve(reply)
    }
    decoder.onerror = (error) => {
      decoder.terminate()
      reject(error)
    }
    decoder.postMessage({ bytes }, [bytes.buffer])
  })
  if (data.error) throw new Error(`decodePrecomputedRadiosity: ${data.error}`)
  return data
}

async function gunzipIfNeeded(bytes) {
  if (!(bytes[0] === 0x1f && bytes[1] === 0x8b)) return bytes
  return pipe(bytes, new DecompressionStream('gzip'))
}

/** A number's IEEE half-float bits, rounded to nearest even. */
export function toHalfBits(x) {
  _f32[0] = x
  const bits = _u32[0]
  const sign = (bits >>> 16) & 0x8000
  const exponent = ((bits >>> 23) & 0xff) - 112
  let mantissa = bits & 0x7fffff
  if (exponent >= 31) return sign | 0x7c00
  if (exponent <= 0) {
    if (exponent < -10) return sign
    mantissa |= 0x800000
    const shift = 14 - exponent
    let half = mantissa >>> shift
    const rest = mantissa & ((1 << shift) - 1)
    const halfway = 1 << (shift - 1)
    if (rest > halfway || (rest === halfway && half & 1)) half++
    return sign | half
  }
  let half = (exponent << 10) | (mantissa >>> 13)
  const rest = mantissa & 0x1fff
  if (rest > 0x1000 || (rest === 0x1000 && half & 1)) half++
  return sign | half
}

/** Half-float bits as a number. */
export function halfBitsToNumber(h) {
  const exponent = (h >>> 10) & 0x1f
  const mantissa = h & 0x3ff
  const value =
    exponent === 0 ? mantissa * 2 ** -24 : exponent === 31 ? Infinity : (1 + mantissa / 1024) * 2 ** (exponent - 15)
  return h & 0x8000 ? -value : value
}

const _f32 = new Float32Array(1)
const _u32 = new Uint32Array(_f32.buffer)

// The decode worker: { bytes } in, the data out with its buffers transferred, or { error }
if (typeof window === 'undefined' && typeof self !== 'undefined' && typeof self.postMessage === 'function') {
  self.onmessage = async ({ data: { bytes } }) => {
    try {
      const data = unpackPrecomputedRadiosity(await gunzipIfNeeded(bytes))
      const buffers = []
      const collect = (value) => {
        if (ArrayBuffer.isView(value)) {
          if (!buffers.includes(value.buffer)) buffers.push(value.buffer)
        } else if (value && typeof value === 'object') {
          for (const item of Object.values(value)) collect(item)
        }
      }
      collect(data)
      self.postMessage(data, buffers)
    } catch (error) {
      self.postMessage({ error: error?.message ?? String(error) })
    }
  }
}
