/**
 * PrecomputedRadiosityV2: moving lights bouncing off a whole static level, precomputed as Enlighten does. The level's
 * lightmap texels and a grid of probe faces are the receivers; the transfer from patches of the level's surface to
 * each receiver is baked once from the geometry (rows of form factors cut through a tree of the patches), and the
 * bounce under any set of point, spot and directional lights is a few sparse gathers on the GPU, written straight into one lattice
 * texture per room, beside the level's baked lightmap.
 *
 *   // offline, in workers: traces once, emits every tier
 *   const byTier = await PrecomputedRadiosityV2.bakeAsync(input, { tiers: [{ name: 'desktop', patchPitch: 0.7,
 *     receiverEntries: 32, patchEntries: 32 }], rays: 512 })
 *   const bytes = await encodePrecomputedRadiosity(byTier.desktop) // PrecomputedRadiosityCodec.js
 *   // at runtime
 *   const data = await decodePrecomputedRadiosity(bytes, { worker: true })
 *   const transfer = new PrecomputedRadiosityV2(data, { bounces: 2, smoothing: 0.05, distanceField })
 *   transfer.addLight(torch, { intensity: () => params.torchIntensity })
 *   transfer.setClient(0, player.position)
 *   material.contextNode = context({ getGI: () => baked.add(transfer.irradianceNode('hall')) })
 *   character.contextNode = context({ getGI: () => transfer.ambientCubeNode(0) })
 *   // or read ahead of the data: the lattice texture and amplitude made first, the transfer built over them later
 *   const map = PrecomputedRadiosityV2.latticeTexture(512, 'hall'), amplitude = uniform(1)
 *   const ahead = PrecomputedRadiosityV2.latticeRead(map, amplitude) // the same node irradianceNode('hall') gives
 *   const later = new PrecomputedRadiosityV2(data, { lattices: { hall: map }, amplitude })
 *   await transfer.compileAsync(renderer)
 *   renderer.setAnimationLoop(() => {
 *     transfer.update(renderer) // recomputes when a light changed, at most once per minInterval
 *     renderer.render(scene, camera)
 *   })
 *
 * The update, in irradiance (outgoing radiance = ρ/π · E), on the sectors near a light only:
 *   direct  per patch, the lights' irradiance averaged over its sample receivers (three's falloff, range window and
 *           cone), × each light's soft visibility marched through a level distance field; B0 = ρ ⊙ E
 *   tree    per sector, the inner nodes' area-weighted means, height by height; then the top tree over the sectors
 *   step    bounces − 1 times, B ← B0 + ρ ⊙ Σ f·B (rows of patches), each followed by the trees
 *   gather  per receiver, E = bounceScale · Σ f·B + the lattice lights' direct at the receiver, × the region fade,
 *           low-passed over time, written as (E·v, v) to the receiver's lattice texels (v its validity weight)
 *   clients per client, an ambient cube from the 4 probes around it
 * Imports only three. The bake runs in PrecomputedRadiosityV2.worker.js (three-mesh-bvh, V1's worker helpers), loaded
 * only by bakeAsync(). See PrecomputedRadiosityV2.md and PrecomputedRadiosityV2_PLAN.md.
 */
import {
  ClampToEdgeWrapping,
  HalfFloatType,
  LinearFilter,
  RGBAFormat,
  StorageBufferAttribute,
  StorageTexture,
  Vector3,
  Vector4,
} from 'three/webgpu'
import {
  Break,
  Fn,
  If,
  Loop,
  exp2,
  float,
  int,
  ivec2,
  ivec3,
  localId,
  max,
  min,
  mix,
  normalWorld,
  normalWorldGeometry,
  select,
  smoothstep,
  storage,
  storageBarrier,
  texture,
  texture3D,
  textureStore,
  uint,
  uniform,
  uniformArray,
  unpackHalf2x16,
  uv,
  vec3,
  vec4,
  workgroupId,
} from 'three/tsl'
import { executeWorker } from './executeWorker.js'
import { textureBSpline } from './textureBSpline.js'

const NAME = 'PrecomputedRadiosityV2'
const OPTION_KEYS = [
  'name',
  'bounces',
  'amplitude',
  'smoothing',
  'settleTime',
  'maxLights',
  'maxClients',
  'maxActiveSectors',
  'distanceField',
  'softness',
  'marchSteps',
  'marchOffset',
  'marchFloor',
  'marchMinStep',
  'margin',
  'reach',
  'minInterval',
  'splitFrames',
  'moveThreshold',
  'turnThreshold',
  'intensityThreshold',
  'lattices',
  'patchLight',
  'relief',
]
const BAKE_KEYS = ['tiers', 'rays', 'sectorReceivers', 'tMin', 'workers', 'onProgress']
const TIER_KEYS = ['name', 'patchPitch', 'receiverEntries', 'patchEntries']
const SOLVE_KEYS = [
  'bounces',
  'distanceField',
  'softness',
  'marchSteps',
  'marchOffset',
  'marchFloor',
  'marchMinStep',
  'margin',
  'reach',
  'region',
  'share',
]
const LIGHT_KEYS = ['intensity', 'lattice', 'rate']
const READ_KEYS = ['uv', 'taps']
const UPDATE_KEYS = ['force', 'time']
const PROBE_FLAG = 0x80000000
const NO_LATTICE = 255
const MAX_BOUNCES = 8
const MAX_LATTICES = 4 // storage textures per stage
const WORKGROUP = 64
const TREE_WORKGROUP = 256
// The march's distance floor at its ends (m)
const MARCH_MIN_T = 0.05
// A light's fields compared exactly for dirtiness: range, decay, cos outer, cos inner, lattice share
const EXACT_FIELDS = [3, 7, 11, 12, 13]
// The scalar settings #settingsChanged() compares, before the bounce scales
const SETTINGS = 8
// Δt of the smoothing is at most this (s): after a pause the first gather doesn't jump
const MAX_SMOOTHING_STEP = 0.1
// Clients move this far (m) before their cube is gathered again
const CLIENT_MOVE = 0.01

let _id = 0

const _position = /* @__PURE__ */ new Vector3()
const _target = /* @__PURE__ */ new Vector3()

// ======== CPU helpers shared by solve() and the uniforms ========

function checkOptions(options, keys, method) {
  if (options === null || typeof options !== 'object' || Array.isArray(options)) {
    throw new TypeError(`${NAME}: ${method}'s last argument is an options object, { ${keys.join(', ')} }.`)
  }
  for (const key in options) {
    if (!keys.includes(key)) console.warn(`${NAME}: unknown ${method} option "${key}" ignored.`)
  }
}

function halfToNumber(h) {
  const exponent = (h >>> 10) & 0x1f
  const mantissa = h & 0x3ff
  const value =
    exponent === 0 ? mantissa * 2 ** -24 : exponent === 31 ? Infinity : (1 + mantissa / 1024) * 2 ** (exponent - 15)
  return h & 0x8000 ? -value : value
}

function octahedral(bits, out, at) {
  let x = ((bits & 0xff) / 255) * 2 - 1
  let y = (((bits >>> 8) & 0xff) / 255) * 2 - 1
  const z = 1 - Math.abs(x) - Math.abs(y)
  if (z < 0) {
    const px = (1 - Math.abs(y)) * (x >= 0 ? 1 : -1)
    const py = (1 - Math.abs(x)) * (y >= 0 ? 1 : -1)
    x = px
    y = py
  }
  const length = Math.hypot(x, y, z) || 1
  out[at] = x / length
  out[at + 1] = y / length
  out[at + 2] = z / length
}

const fractionOfCode = (code) => (code === 0 ? 0 : 2 ** ((code - 255) / 16))
const FRACTIONS = /* @__PURE__ */ Float64Array.from({ length: 256 }, (_, code) => fractionOfCode(code))

// The data's packed geometry as numbers, once per data object
const unpackedCache = new WeakMap()
function unpacked(data) {
  let result = unpackedCache.get(data)
  if (result) return result
  const { origin, step } = data.quantization
  const R = data.receivers.count
  const P = data.patches.count
  const g = data.receivers.geometry
  const position = new Float64Array(R * 3)
  const normal = new Float64Array(R * 3)
  const weight = new Float64Array(R)
  const lattice = new Uint8Array(R)
  const room = new Uint8Array(R)
  for (let i = 0; i < R; i++) {
    const w0 = g[i * 4]
    const w1 = g[i * 4 + 1]
    const w2 = g[i * 4 + 2]
    position[i * 3] = origin[0] + (w0 & 0xffff) * step
    position[i * 3 + 1] = origin[1] + (w0 >>> 16) * step
    position[i * 3 + 2] = origin[2] + (w1 & 0xffff) * step
    octahedral(w1 >>> 16, normal, i * 3)
    weight[i] = halfToNumber(w2 & 0xffff)
    lattice[i] = (w2 >>> 16) & 0xff
    room[i] = w2 >>> 24
  }
  const pg = data.patches.geometry
  const patchPosition = new Float64Array(P * 3)
  const patchNormal = new Float64Array(P * 3)
  const patchAlbedo = new Float64Array(P * 3)
  const patchRadius = new Float64Array(P)
  for (let p = 0; p < P; p++) {
    const o = p * 8
    patchPosition[p * 3] = origin[0] + (pg[o] & 0xffff) * step
    patchPosition[p * 3 + 1] = origin[1] + (pg[o] >>> 16) * step
    patchPosition[p * 3 + 2] = origin[2] + (pg[o + 1] & 0xffff) * step
    octahedral(pg[o + 1] >>> 16, patchNormal, p * 3)
    patchAlbedo[p * 3] = halfToNumber(pg[o + 2] & 0xffff)
    patchAlbedo[p * 3 + 1] = halfToNumber(pg[o + 2] >>> 16)
    patchAlbedo[p * 3 + 2] = halfToNumber(pg[o + 3] & 0xffff)
    patchRadius[p] = halfToNumber(pg[o + 3] >>> 16)
  }
  result = { position, normal, weight, lattice, room, patchPosition, patchNormal, patchAlbedo, patchRadius }
  unpackedCache.set(data, result)
  return result
}

// A light as 16 numbers, the uniforms' layout: position, range | colour × intensity, decay | direction, cos outer |
// cos inner, lattice share, 1 if directional, 0. A point light's cone never cuts. A directional light holds the unit
// vector toward it in place of its position.
function packLight(out, at, { type, position, direction, color, distance = 0, decay = 2, angle, penumbra, lattice }) {
  const get = (v, i) => (Array.isArray(v) || ArrayBuffer.isView(v) ? v[i] : v[['x', 'y', 'z'][i]])
  const rgb = (v, i) => (Array.isArray(v) || ArrayBuffer.isView(v) ? v[i] : v[['r', 'g', 'b'][i]])
  if (type === 'directional') {
    const away = { x: get(direction, 0), y: get(direction, 1), z: get(direction, 2) }
    return writeDirectional(out, at, away, rgb(color, 0), rgb(color, 1), rgb(color, 2), lattice)
  }
  const spot = type === 'spot'
  const p = { x: get(position, 0), y: get(position, 1), z: get(position, 2) }
  const d = spot ? { x: get(direction, 0), y: get(direction, 1), z: get(direction, 2) } : p
  const shape = { distance, decay, angle, penumbra }
  writeLight(out, at, spot, p, d, rgb(color, 0), rgb(color, 1), rgb(color, 2), shape, lattice)
}

// packLight's layout from a position and direction ({ x, y, z }), the colour × intensity and the light's distance,
// decay, angle and penumbra: no allocation, as update() reads every light each frame
function writeLight(out, at, spot, p, d, r, g, b, { distance, decay, angle, penumbra }, lattice) {
  out[at] = p.x
  out[at + 1] = p.y
  out[at + 2] = p.z
  out[at + 3] = Math.max(0, distance)
  out[at + 4] = r
  out[at + 5] = g
  out[at + 6] = b
  out[at + 7] = decay
  if (spot) {
    const dx = d.x
    const dy = d.y
    const dz = d.z
    const length = Math.hypot(dx, dy, dz) || 1
    out[at + 8] = dx / length
    out[at + 9] = dy / length
    out[at + 10] = dz / length
    out[at + 11] = Math.cos(angle ?? Math.PI / 3)
    // smoothstep needs distinct edges
    out[at + 12] = Math.max(Math.cos((angle ?? Math.PI / 3) * (1 - (penumbra ?? 0))), out[at + 11] + 1e-5)
  } else {
    out[at + 8] = 0
    out[at + 9] = -1
    out[at + 10] = 0
    out[at + 11] = -2
    out[at + 12] = -1.5
  }
  out[at + 13] = Math.min(1, Math.max(0, lattice ?? 0))
  out[at + 14] = 0
  out[at + 15] = 0
}

// A directional light shining along d ({ x, y, z })
function writeDirectional(out, at, d, r, g, b, lattice) {
  const length = Math.hypot(d.x, d.y, d.z) || 1
  out[at] = out[at + 8] = -d.x / length
  out[at + 1] = out[at + 9] = -d.y / length
  out[at + 2] = out[at + 10] = -d.z / length
  out[at + 3] = 0
  out[at + 4] = r
  out[at + 5] = g
  out[at + 6] = b
  out[at + 7] = 0
  out[at + 11] = -2
  out[at + 12] = -1.5
  out[at + 13] = Math.min(1, Math.max(0, lattice ?? 0))
  out[at + 14] = 1
  out[at + 15] = 0
}

const lumaAt = (v, k) => 0.2126 * v[k] + 0.7152 * v[k + 1] + 0.0722 * v[k + 2]

const smooth = (e0, e1, x) => {
  const t = Math.min(1, Math.max(0, (x - e0) / (e1 - e0)))
  return t * t * (3 - 2 * t)
}

// three's punctual falloff: 1 / max(d^decay, 0.01) × the range window; `clamped` is d for the falloff
function falloff(d, clamped, range, decay) {
  let f = 1 / Math.max(clamped ** decay, 0.01)
  if (range > 0) {
    const x = d / range
    const w = Math.min(1, Math.max(0, 1 - x * x * x * x))
    f *= w * w
  }
  return f
}

// A light's irradiance at a point and normal (no visibility), scalar factor × the light's rgb
function lightFactor(L, at, px, py, pz, nx, ny, nz, clampDistance) {
  if (L[at + 14] === 1) return Math.max(0, L[at] * nx + L[at + 1] * ny + L[at + 2] * nz)
  const lx = L[at] - px
  const ly = L[at + 1] - py
  const lz = L[at + 2] - pz
  const d = Math.hypot(lx, ly, lz)
  if (!(d > 1e-6)) return 0
  const cos = (lx * nx + ly * ny + lz * nz) / d
  if (!(cos > 0)) return 0
  const range = L[at + 3]
  if (range > 0 && d >= range) return 0
  const spotCos = -(lx * L[at + 8] + ly * L[at + 9] + lz * L[at + 10]) / d
  const spot = smooth(L[at + 11], L[at + 12], spotCos)
  return spot * falloff(d, Math.max(d, clampDistance), range, L[at + 7]) * cos
}

// The distance field on the CPU: halves (or floats) over `size` cells spanning `box`
function cpuField(distanceField) {
  if (!distanceField) return null
  const { texture: fieldTexture, box } = distanceField
  let { data, size } = distanceField
  if (fieldTexture) {
    data = fieldTexture.image.data
    size = [fieldTexture.image.width, fieldTexture.image.height, fieldTexture.image.depth]
  }
  const min = Array.isArray(box?.min) ? box.min : [box.min.x, box.min.y, box.min.z]
  const max = Array.isArray(box?.max) ? box.max : [box.max.x, box.max.y, box.max.z]
  const values = data instanceof Uint16Array ? Float32Array.from(data, halfToNumber) : Float32Array.from(data)
  const cell = [0, 1, 2].map((a) => (max[a] - min[a]) / size[a])
  return { values, size, min, cell }
}

function sampleField(field, x, y, z) {
  const { values, size, min, cell } = field
  const [nx, ny, nz] = size
  const g = [x, y, z].map((v, a) => Math.min(size[a] - 1, Math.max(0, (v - min[a]) / cell[a] - 0.5)))
  const i0 = g.map((v, a) => Math.min(Math.floor(v), Math.max(0, size[a] - 2)))
  const f = g.map((v, a) => v - i0[a])
  const at = (i, j, k) => values[(Math.min(k, nz - 1) * ny + Math.min(j, ny - 1)) * nx + Math.min(i, nx - 1)]
  let sum = 0
  for (let dz = 0; dz < 2; dz++) {
    for (let dy = 0; dy < 2; dy++) {
      for (let dx = 0; dx < 2; dx++) {
        const w = (dx ? f[0] : 1 - f[0]) * (dy ? f[1] : 1 - f[1]) * (dz ? f[2] : 1 - f[2])
        sum += w * at(i0[0] + dx, i0[1] + dy, i0[2] + dz)
      }
    }
  }
  return sum
}

// The soft visibility from a point (on a surface: `surface` and its normal; a probe: not) to a light; see the .md
function marchCPU(field, settings, ox, oy, oz, nx, ny, nz, surface, lx, ly, lz) {
  const dx0 = lx - ox
  const dy0 = ly - oy
  const dz0 = lz - oz
  const D = Math.hypot(dx0, dy0, dz0)
  if (!(D > 1e-4)) return 1
  const dx = dx0 / D
  const dy = dy0 / D
  const dz = dz0 / D
  const dn = dx * nx + dy * ny + dz * nz
  const cell = Math.max(field.cell[0], field.cell[1], field.cell[2])
  const minStep = settings.marchMinStep * cell
  let res = 1
  let t = 0
  for (let i = 0; i < settings.marchSteps; i++) {
    if (t >= D) break
    const h = sampleField(field, ox + dx * t, oy + dy * t, oz + dz * t)
    const height = surface ? settings.marchOffset + t * dn : cell
    const he = h + Math.max(0, cell - height) + Math.max(0, 0.5 * cell - (D - t))
    res = Math.min(res, (settings.softness * (he - settings.marchFloor)) / Math.max(Math.min(t, D - t), MARCH_MIN_T))
    if (res <= 0) return 0
    t += Math.max(h, minStep)
  }
  const v = Math.min(1, res)
  return v * v * (3 - 2 * v)
}

// The sectors a light set reaches: box ∩ sphere(position, range + margin); every sector for a light of range 0.
// `cone`: a spot reaches only the sectors whose bounding sphere meets its cone (its direct is 0 outside it)
function reachedSectors(data, L, lightCount, margin, cone = false) {
  const S = data.sectors.count
  const box = data.sectors.box
  const reached = new Uint8Array(S)
  for (let l = 0; l < lightCount; l++) {
    const at = l * 16
    const range = L[at + 3]
    // a spot's cos outer is in [−1, 1], a point light's −2
    const angle = cone && L[at + 11] >= -1 ? Math.acos(Math.min(1, L[at + 11])) : null
    for (let s = 0; s < S; s++) {
      if (reached[s]) continue
      if (angle !== null && !sphereInCone(box, s, L, at, angle)) continue
      if (!(range > 0)) {
        reached[s] = 1
        continue
      }
      let d2 = 0
      for (let a = 0; a < 3; a++) {
        const v = L[at + a]
        const lo = box[s * 6 + a]
        const hi = box[s * 6 + 3 + a]
        const e = v < lo ? lo - v : v > hi ? v - hi : 0
        d2 += e * e
      }
      const r = range + margin
      if (d2 <= r * r) reached[s] = 1
    }
  }
  return reached
}

// Whether sector s's bounding sphere meets the cone of half-angle `angle` of the spot at L[at]: the angle to its centre
// ≤ angle + its angular radius asin(r / d)
function sphereInCone(box, s, L, at, angle) {
  const o = s * 6
  const vx = (box[o] + box[o + 3]) / 2 - L[at]
  const vy = (box[o + 1] + box[o + 4]) / 2 - L[at + 1]
  const vz = (box[o + 2] + box[o + 5]) / 2 - L[at + 2]
  const r = Math.hypot(box[o + 3] - box[o], box[o + 4] - box[o + 1], box[o + 5] - box[o + 2]) / 2
  const d = Math.hypot(vx, vy, vz)
  if (d <= r) return true
  const limit = angle + Math.asin(r / d)
  if (limit >= Math.PI) return true
  return (vx * L[at + 8] + vy * L[at + 9] + vz * L[at + 10]) / d >= Math.cos(limit)
}

// A receiver's fade at distance d from a light of range R: 1 inside R + reach − margin, 0 past R + reach
function fadeOf(d, range, margin, reach) {
  if (!(range > 0) || reach === Infinity) return 1
  const start = range + reach - margin
  return 1 - smooth(start, start + Math.max(margin, 1e-3), d)
}

function maxBouncesOf(data) {
  return data.patches.rows.length > 0 ? MAX_BOUNCES : 1
}

// ======== The bake's assembly ========

function runWorker(message) {
  // One expression, so Vite sees the worker and bundles its imports
  return executeWorker(
    () => new Worker(new URL('./PrecomputedRadiosityV2.worker.js', import.meta.url), { type: 'module' }),
    message,
  ).then((reply) => {
    if (reply?.error) throw new Error(`${NAME}: a worker failed: ${reply.error}`)
    return reply
  })
}

function toHalfBits(x) {
  const f32 = new Float32Array([x])
  const bits = new Uint32Array(f32.buffer)[0]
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

function encodeOct(x, y, z) {
  const s = Math.abs(x) + Math.abs(y) + Math.abs(z) || 1
  let u = x / s
  let v = y / s
  if (z < 0) {
    const pu = (1 - Math.abs(v)) * (u >= 0 ? 1 : -1)
    const pv = (1 - Math.abs(u)) * (v >= 0 ? 1 : -1)
    u = pu
    v = pv
  }
  const qu = Math.min(255, Math.max(0, Math.round((u * 0.5 + 0.5) * 255)))
  const qv = Math.min(255, Math.max(0, Math.round((v * 0.5 + 0.5) * 255)))
  return qu | (qv << 8)
}

function assembleTier(input, prepared, tier, sectorRows, t, { rays, roomOfProbe }) {
  const { receivers } = input
  const { origin, step } = prepared.quantization
  const S = prepared.sectors
  const R = receivers.position.length / 3
  const P = tier.patchCount
  const Q = tier.probeOrder.length
  const quantize = (v, a) => Math.min(65535, Math.max(0, Math.round((v - origin[a]) / step)))
  // Rows in internal order (sector-major), then texels
  let rowsTotal = 0
  let texelsTotal = 0
  let patchRowsTotal = 0
  for (let s = 0; s < S; s++) {
    rowsTotal += sectorRows[s].tiers[t].receiverRows.length
    patchRowsTotal += sectorRows[s].tiers[t].patchRows.length
  }
  for (let i = 0; i < R; i++) {
    const r = tier.order[i]
    texelsTotal += receivers.texelStart[r + 1] - receivers.texelStart[r]
  }
  const entries = new Uint32Array(rowsTotal + texelsTotal)
  const index = new Uint32Array(R * 4)
  const patchRows = new Uint32Array(patchRowsTotal)
  const patchRowStart = new Uint32Array(P + 1)
  let rowCursor = 0
  let patchCursor = 0
  for (let s = 0; s < S; s++) {
    const { receiverCounts, receiverRows, patchCounts, patchRows: rows } = sectorRows[s].tiers[t]
    entries.set(receiverRows, rowCursor)
    const start = tier.sectorReceiverStart[s]
    let offset = rowCursor
    for (let k = 0; k < receiverCounts.length; k++) {
      index[(start + k) * 4] = offset
      offset += receiverCounts[k]
      index[(start + k) * 4 + 1] = offset
    }
    rowCursor = offset
    patchRows.set(rows, patchCursor)
    let patchOffset = patchCursor
    for (let k = 0; k < patchCounts.length; k++) {
      patchRowStart[tier.patchStart[s] + k] = patchOffset
      patchOffset += patchCounts[k]
    }
    patchCursor = patchOffset
  }
  patchRowStart[P] = patchCursor
  let texelCursor = rowsTotal
  const geometry = new Uint32Array(R * 4)
  for (let i = 0; i < R; i++) {
    const r = tier.order[i]
    index[i * 4 + 2] = texelCursor
    for (let k = receivers.texelStart[r]; k < receivers.texelStart[r + 1]; k++) {
      entries[texelCursor++] = receivers.texels[k]
    }
    index[i * 4 + 3] = texelCursor
    const qx = quantize(receivers.position[r * 3], 0)
    const qy = quantize(receivers.position[r * 3 + 1], 1)
    const qz = quantize(receivers.position[r * 3 + 2], 2)
    const oct = encodeOct(receivers.normal[r * 3], receivers.normal[r * 3 + 1], receivers.normal[r * 3 + 2])
    const lattice = receivers.lattice[r]
    const patch = tier.receiverPatch[i]
    const room = lattice !== NO_LATTICE ? lattice : roomOfProbe[patch & ~PROBE_FLAG & 0x7fffffff] ?? NO_LATTICE
    geometry[i * 4] = (qx | (qy << 16)) >>> 0
    geometry[i * 4 + 1] = (qz | (oct << 16)) >>> 0
    geometry[i * 4 + 2] = (toHalfBits(receivers.weight[r]) | (lattice << 16) | (room << 24)) >>> 0
    geometry[i * 4 + 3] = patch
  }
  const patchGeometry = new Uint32Array(P * 8)
  for (let p = 0; p < P; p++) {
    const o = p * 8
    const c = tier.patchCentroid
    const n = tier.patchNormal
    const albedo = tier.patchAlbedo
    patchGeometry[o] = (quantize(c[p * 3], 0) | (quantize(c[p * 3 + 1], 1) << 16)) >>> 0
    patchGeometry[o + 1] = (quantize(c[p * 3 + 2], 2) | (encodeOct(n[p * 3], n[p * 3 + 1], n[p * 3 + 2]) << 16)) >>> 0
    patchGeometry[o + 2] = (toHalfBits(albedo[p * 3]) | (toHalfBits(albedo[p * 3 + 1]) << 16)) >>> 0
    const radius = 0.5 * Math.sqrt(tier.patchArea[p])
    patchGeometry[o + 3] = (toHalfBits(albedo[p * 3 + 2]) | (toHalfBits(radius) << 16)) >>> 0
    patchGeometry[o + 4] = tier.patchReceiverStart[p]
    patchGeometry[o + 5] = (tier.patchSampleCount[p] | (tier.patchReceiverCount[p] << 8)) >>> 0
    patchGeometry[o + 6] = patchRowStart[p]
    patchGeometry[o + 7] = patchRowStart[p + 1]
  }
  const table = new Uint32Array(S * 12)
  for (let s = 0; s < S; s++) {
    const o = s * 12
    const patches = tier.patchStart[s + 1] - tier.patchStart[s]
    const probes = tier.probeStart[s + 1] - tier.probeStart[s]
    table.set(
      [
        tier.patchStart[s],
        patches,
        tier.sectorReceiverStart[s],
        tier.sectorSurfaceCount[s],
        tier.probeStart[s],
        probes,
        tier.innerStart[s],
        tier.innerStart[s + 1] - tier.innerStart[s],
        tier.sectorLevelOffset[s],
        tier.sectorLevelCount[s],
        tier.sectorRoot[s],
        tier.sectorSurfaceCount[s] + 6 * probes,
      ],
      o,
    )
  }
  // Grids over the internal probe numbering
  const probeInternal = new Int32Array(Q)
  tier.probeOrder.forEach((q, k) => {
    probeInternal[q] = k
  })
  const grids = (input.probes?.grids ?? []).map(({ name, origin: gridOrigin, spacing, size, index: gridIndex }) => ({
    name,
    origin: [...gridOrigin],
    spacing,
    size: [...size],
    index: Int32Array.from(gridIndex, (q) => (q >= 0 ? probeInternal[q] : -1)),
  }))
  return {
    format: 'PRT2',
    meta: {
      tier: tier.name,
      patchPitch: tier.patchPitch,
      rays,
      receiverEntries: tier.receiverEntries,
      patchEntries: tier.patchEntries,
      source: null,
    },
    lattices: input.lattices.map(({ name, size }) => ({ name, size })),
    bounceScale: new Float32Array(input.lattices.length).fill(1),
    quantization: { origin: [...origin], step },
    receivers: { count: R, surfaceCount: prepared.surfaceCount, geometry, index, entries, input: tier.order },
    patches: { count: P, geometry: patchGeometry, rows: patchRows },
    nodes: { count: 2 * P - 1, children: tier.nodeChildren, leftWeight: tier.nodeLeftWeight },
    sectors: {
      count: S,
      table,
      levels: tier.levels,
      box: prepared.sectorBox,
      topStart: tier.topStart,
      topLevels: tier.topLevels,
      root: tier.root,
    },
    probes: { count: Q, faceStart: tier.probeFaceStart, grids },
  }
}

function validateInput(input) {
  const need = (value, Type, what) => {
    if (!(value instanceof Type)) throw new TypeError(`${NAME}.bakeAsync: input.${what} must be a ${Type.name}.`)
  }
  need(input?.position, Float32Array, 'position')
  need(input.normal, Float32Array, 'normal')
  need(input.uv, Float32Array, 'uv')
  need(input.index, Uint32Array, 'index')
  need(input.triangleLattice, Uint8Array, 'triangleLattice')
  need(input.triangleMaterial, Uint8Array, 'triangleMaterial')
  if (!Array.isArray(input.materials)) throw new TypeError(`${NAME}.bakeAsync: input.materials is [[r, g, b]].`)
  if (!Array.isArray(input.lattices) || input.lattices.length > MAX_LATTICES) {
    throw new TypeError(`${NAME}.bakeAsync: input.lattices is 1 … ${MAX_LATTICES} [{ name, size, texelReceiver }].`)
  }
  const r = input.receivers
  need(r?.position, Float32Array, 'receivers.position')
  need(r.normal, Float32Array, 'receivers.normal')
  need(r.area, Float32Array, 'receivers.area')
  need(r.weight, Float32Array, 'receivers.weight')
  need(r.triangle, Uint32Array, 'receivers.triangle')
  need(r.lattice, Uint8Array, 'receivers.lattice')
  need(r.texelStart, Uint32Array, 'receivers.texelStart')
  need(r.texels, Uint32Array, 'receivers.texels')
  const R = r.position.length / 3
  if (r.texelStart.length !== R + 1) throw new TypeError(`${NAME}.bakeAsync: receivers.texelStart needs R + 1 values.`)
}

// ======== The class ========

export class PrecomputedRadiosityV2 {
  /**
   * Bakes the transfer of a level, in workers: traces once, emits every tier. Resolves to `{ [tier.name]: data }`;
   * each data is structured-cloneable typed arrays (PrecomputedRadiosityCodec stores it). See the .md for `input`.
   *
   * @param {object} input - The level and its receivers, world space, metres (the .md's Bake input).
   * @param {object} [options]
   * @param {Array<{ name: string, patchPitch: number, receiverEntries: number, patchEntries: number }>} [options.tiers]
   * @param {number} [options.rays=512] - Cosine-weighted rays per receiver.
   * @param {number} [options.sectorReceivers=2048] - Receivers per sector at most.
   * @param {number} [options.tMin=1e-3] - Hits nearer than this are ignored (m).
   * @param {number} [options.workers=8] - Trace workers.
   * @param {?(message: string) => void} [options.onProgress=null]
   */
  static async bakeAsync(input, options = {}) {
    checkOptions(options, BAKE_KEYS, 'bakeAsync')
    const {
      tiers = [{ name: 'desktop', patchPitch: 0.7, receiverEntries: 32, patchEntries: 32 }],
      rays = 512,
      sectorReceivers = 2048,
      tMin = 1e-3,
      workers = 8,
      onProgress = null,
    } = options
    validateInput(input)
    if (typeof Worker === 'undefined') throw new Error(`${NAME}.bakeAsync needs Web Workers (a global Worker class).`)
    for (const tier of tiers) {
      checkOptions(tier, TIER_KEYS, 'bakeAsync tier')
      if (!(tier.receiverEntries >= 1 && tier.receiverEntries <= 255)) {
        throw new TypeError(`${NAME}.bakeAsync: a tier's receiverEntries is 1 … 255.`)
      }
      if (!(tier.patchEntries >= 0 && tier.patchEntries <= 255)) {
        throw new TypeError(`${NAME}.bakeAsync: a tier's patchEntries is 0 … 255.`)
      }
    }
    const start = performance.now()
    const R = input.receivers.position.length / 3
    onProgress?.(`Sectors and patches for ${R.toLocaleString()} receivers…`)
    const prepared = await runWorker({ type: 'prepare', input, tiers, sectorReceivers })
    const prepareMs = performance.now() - start
    const S = prepared.sectors
    // Sectors dealt to workers by receiver count, largest first
    const sizes = prepared.sectorSurfaceLists.map((list, s) => list.length + 6 * prepared.sectorProbeLists[s].length)
    const count = Math.max(1, Math.min(workers, S))
    const parts = Array.from({ length: count }, () => ({ sectors: [], load: 0 }))
    for (const s of [...sizes.keys()].sort((a, b) => sizes[b] - sizes[a] || a - b)) {
      const part = parts.reduce((best, p) => (p.load < best.load ? p : best))
      part.sectors.push(s)
      part.load += sizes[s]
    }
    onProgress?.(`Tracing ${R.toLocaleString()} receivers × ${rays} rays on ${count} workers…`)
    let diagonal = 0
    {
      const b = prepared.sectorBox
      const min = [Infinity, Infinity, Infinity]
      const max = [-Infinity, -Infinity, -Infinity]
      for (let s = 0; s < S; s++) {
        for (let a = 0; a < 3; a++) {
          min[a] = Math.min(min[a], b[s * 6 + a])
          max[a] = Math.max(max[a], b[s * 6 + 3 + a])
        }
      }
      diagonal = Math.hypot(max[0] - min[0], max[1] - min[1], max[2] - min[2])
    }
    const shared = {
      type: 'trace',
      rootBuffer: prepared.rootBuffer,
      soup: prepared.soup,
      soupTriangle: prepared.soupTriangle,
      index: input.index,
      uv: input.uv,
      triangleLattice: input.triangleLattice,
      lattices: input.lattices.map(({ size, texelReceiver }) => ({ size, texelReceiver })),
      receivers: { position: input.receivers.position, normal: input.receivers.normal },
      sectorSurfaceLists: prepared.sectorSurfaceLists,
      sectorProbeLists: prepared.sectorProbeLists,
      probeFaceStartInput: input.probes?.faceStart ?? new Uint32Array(0),
      tiers: prepared.tiers.map((tier) => ({
        patchCount: tier.patchCount,
        receiverEntries: tier.receiverEntries,
        patchEntries: tier.patchEntries,
        order: tier.order,
        receiverPatch: tier.receiverPatch,
        receiverPatchOfInput: tier.receiverPatchOfInput,
        receiverWeight: tier.receiverWeight,
        patchStart: tier.patchStart,
        patchReceiverStart: tier.patchReceiverStart,
        patchReceiverCount: tier.patchReceiverCount,
        sectorReceiverStart: tier.sectorReceiverStart,
        sectorSurfaceCount: tier.sectorSurfaceCount,
        nodeChildren: tier.nodeChildren,
        nodeFirst: tier.nodeFirst,
        nodeEnd: tier.nodeEnd,
        nodeArea: tier.nodeArea,
        root: tier.root,
      })),
      rays,
      tMin,
      tMax: 2 * diagonal + 1,
    }
    const traceStart = performance.now()
    const replies = await Promise.all(parts.map((part) => runWorker({ ...shared, sectors: part.sectors })))
    const traceMs = performance.now() - traceStart
    const sectorRows = new Array(S)
    for (const reply of replies) for (const result of reply.results) sectorRows[result.sector] = result
    // A probe face's room: the lattice named as its grid
    const roomOfProbe = new Uint8Array(prepared.tiers[0]?.probeOrder.length ?? 0).fill(NO_LATTICE)
    const result = {}
    prepared.tiers.forEach((tier, t) => {
      roomOfProbe.fill(NO_LATTICE)
      const probeInternal = new Int32Array(tier.probeOrder.length)
      tier.probeOrder.forEach((q, k) => {
        probeInternal[q] = k
      })
      for (const grid of input.probes?.grids ?? []) {
        const room = input.lattices.findIndex((lattice) => lattice.name === grid.name)
        if (room < 0) continue
        for (const q of grid.index) if (q >= 0) roomOfProbe[probeInternal[q]] = room
      }
      const data = assembleTier(input, prepared, tier, sectorRows, t, { rays, roomOfProbe })
      const stats = replies.reduce(
        (sum, reply) => {
          for (const key of Object.keys(reply.stats)) sum[key] = (sum[key] ?? 0) + reply.stats[key]
          const e = reply.sumErrors[t]
          sum.rowSums.rows += e.rows
          sum.rowSums.over += e.over
          sum.rowSums.worst = Math.max(sum.rowSums.worst, e.worst)
          return sum
        },
        { rowSums: { rows: 0, over: 0, worst: 0 } },
      )
      data.meta.bake = {
        ms: performance.now() - start,
        prepareMs,
        traceMs,
        workers: count,
        sectors: S,
        ...stats,
      }
      result[tier.name] = data
    })
    return result
  }

  /**
   * The update's arithmetic on the CPU (unsmoothed): the reference the GPU is checked against, and a way to light a
   * level without WebGPU. `lights`: [{ type: 'point'|'spot', position, direction, color (linear rgb × intensity),
   * distance, decay, angle, penumbra, lattice }]. Receivers in the input's order: (E rgb, w); patches: B.
   *
   * @param {object} data - One tier's data.
   * @param {Array<object>} lights
   * @param {object} [options]
   * @param {number} [options.bounces=1]
   * @param {?object} [options.distanceField=null] - As the constructor's, or { data, size, box }.
   * @param {number} [options.softness=6]
   * @param {number} [options.marchSteps=24]
   * @param {number} [options.marchOffset=0.25] - As the constructor's.
   * @param {number} [options.marchFloor=0.05]
   * @param {number} [options.marchMinStep=0.2]
   * @param {number} [options.margin=4]
   * @param {?number} [options.reach=null] - As the constructor's (null: margin).
   * @param {boolean} [options.region=true] - Only the sectors the lights reach, as update() does.
   * @param {?function} [options.share=null] - (light, patch) → the share of its irradiance on a patch, as `patchLight`
   *   counts it.
   * @returns {{ receivers: Float32Array, patches: Float32Array }}
   */
  static solve(data, lights, options = {}) {
    checkOptions(options, SOLVE_KEYS, 'solve')
    const {
      bounces = 1,
      distanceField = null,
      softness = 6,
      marchSteps = 24,
      marchOffset = 0.25,
      marchFloor = 0.05,
      marchMinStep = 0.2,
      margin = 4,
      reach = null,
      region = true,
      share = null,
    } = options
    const L = new Float64Array(lights.length * 16)
    for (let l = 0; l < lights.length; l++) packLight(L, l * 16, lights[l])
    const bounceCount = Math.min(Math.max(1, bounces | 0), maxBouncesOf(data))
    return solveCPU(data, L, lights.length, {
      bounces: bounceCount,
      field: cpuField(distanceField),
      settings: { softness, marchSteps, marchOffset, marchFloor, marchMinStep },
      margin,
      reach: Math.max(margin, reach ?? margin),
      region,
      share,
    })
  }

  isPrecomputedRadiosityV2 = true
  type = NAME
  name = ''
  /** Bounces off the level, 1 … the data's (1 without patch rows). */
  bounces = 1
  /** The low-pass time constant of each receiver (s); 0 snaps. */
  smoothing = 0
  /** Updates keep running for settleTime × smoothing after the last change. */
  settleTime = 3
  /**
   * The march's softness k (iq's soft shadow) and its steps: enough to reach the farthest light, since a march that
   * runs out of steps reads the rest of the way as clear.
   */
  softness = 6
  marchSteps = 24
  /** The march's start off a patch along its normal (m). */
  marchOffset = 0.25
  /** The clearance under which a sample occludes (m). */
  marchFloor = 0.05
  /** The march's least step, × the field's cell. */
  marchMinStep = 0.2
  /** Sectors within a light's distance + margin get the patch passes (m). */
  margin = 4
  /**
   * Sectors within a light's distance + reach get the bounce (step, trees, gather); receivers fade out over its last
   * `margin` metres. null: margin (the bounce stops where the patch passes do); Infinity: every sector, no fade.
   */
  reach = null
  /** The least time between patch updates (s); the phone's 1/30. */
  minInterval = 0
  /** Patches in one frame, the gather in the next. */
  splitFrames = false
  /** A light is dirty past these: moved (m), turned (°), its transfer intensity changed (relative). */
  moveThreshold = 0.05
  turnThreshold = 2
  intensityThreshold = 0.02
  /** Set to true to recompute at the next update(). */
  needsUpdate = false

  #id = _id++
  #data
  #maxLights
  #maxClients
  #maxActiveSectors
  #distanceField
  #patchLight
  #relief = null
  #lights = new Map() // light → entry
  #lightOrder = [] // entries in add order
  #clients = []
  #clientsDirty = true
  #amplitude = uniform(1)
  #given // lattice textures made ahead, by name
  #disposed = false
  #renderers = []
  #warned = new Set()
  #stats = {
    updates: 0,
    lastUpdateMs: 0,
    activeSectors: 0,
    activePatches: 0,
    activeReceivers: 0,
    litSectors: 0,
    litPatches: 0,
    dispatches: 0,
    gpuBytes: 0,
  }

  // GPU state
  #attributes = {}
  #textures = []
  #nodes = {}
  #uniforms = {}
  #kernels = null
  #batches = new Map()
  #batch = [] // update()'s list of passes, refilled each call
  #lastBatch = null
  #initialized = false
  // The update's state
  #snapshot // Float64Array 16 × maxLights: the lights as the transfer last ran them
  #snapshotCount = 0
  #active = [] // sectors the bounce ran on at the last patch update
  #lit = [] // sectors the patch passes ran on, a subset
  #seen // per sector, the last time a light's reach covered it
  #seenLit // and its distance + margin
  #pendingGather = false
  #lastPatches = -Infinity
  #lastGather = -Infinity
  #lastClients = -Infinity
  #cubesZero = true // the clients' cubes are all 0: no client pass is needed while nothing is lit
  #settleUntil = -Infinity
  #settings // [now, last]: the settings that recompute when changed, and the bounce scales
  #maxSector = { patches: 0, items: 0, receivers: 0, inner: 0, clear: 0 }

  /**
   * @param {object} data - One tier's transfer: bakeAsync()'s, or decodePrecomputedRadiosity()'s.
   * @param {object} [options] - The settings above, and:
   * @param {number|UniformNode} [options.amplitude=1] - The read's multiplier (`amplitude`, a uniform): a number, or
   *   a float uniform it reads as its own (one latticeRead() took ahead).
   * @param {?Object<string, StorageTexture>} [options.lattices=null] - Lattice textures made ahead (latticeTexture(),
   *   by name) it writes in place of its own, of the data's sizes; their maker disposes them.
   * @param {number} [options.maxLights=8] - Lights at most (a multiple of 4).
   * @param {number} [options.maxClients=8] - Ambient-cube clients at most.
   * @param {number} [options.maxActiveSectors=64]
   * @param {?{ texture: THREE.Data3DTexture, box: THREE.Box3 }} [options.distanceField=null] - The level's signed
   *   distance in metres (+ air, ≤ 0 inside), r16float, its cell centres at box.min + (i + ½) · cell; null: every
   *   light is visible from everywhere.
   * @param {?DirectionalPatchLight} [options.patchLight=null] - How much of the directional light lands on each patch
   *   (DirectionalPatchLight.js), current at each update(). null: the light is visible from everywhere.
   * @param {boolean} [options.relief=false] - A second texture per lattice, of how each texel's light changes as its
   *   normal tilts, so that irradianceNode() shows normal maps.
   */
  constructor(data, options = {}) {
    checkOptions(options, OPTION_KEYS, 'constructor')
    if (data?.format !== 'PRT2') throw new TypeError(`${NAME}: needs PRT2 data (bakeAsync() or the codec's).`)
    if (data.lattices.length > MAX_LATTICES) throw new TypeError(`${NAME}: ${MAX_LATTICES} lattices at most.`)
    const {
      name = '',
      bounces = 1,
      amplitude = 1,
      smoothing = 0,
      settleTime = 3,
      maxLights = 8,
      maxClients = 8,
      maxActiveSectors = 64,
      distanceField = null,
      softness = 6,
      marchSteps = 24,
      marchOffset = 0.25,
      marchFloor = 0.05,
      marchMinStep = 0.2,
      margin = 4,
      reach = null,
      minInterval = 0,
      splitFrames = false,
      moveThreshold = 0.05,
      turnThreshold = 2,
      intensityThreshold = 0.02,
      lattices = null,
      patchLight = null,
      relief = false,
    } = options
    if (!(Number.isInteger(maxLights) && maxLights >= 4 && maxLights % 4 === 0)) {
      throw new TypeError(`${NAME}: maxLights is a multiple of 4 (got ${maxLights}).`)
    }
    if (!(Number.isInteger(maxClients) && maxClients >= 1 && maxClients * 6 <= WORKGROUP)) {
      throw new TypeError(`${NAME}: maxClients is 1 … ${WORKGROUP / 6} (got ${maxClients}).`)
    }
    if (distanceField !== null && !(distanceField.texture?.isData3DTexture && distanceField.box)) {
      throw new TypeError(`${NAME}: distanceField is { texture: Data3DTexture, box: Box3 } or null.`)
    }
    this.#data = data
    this.name = name
    this.bounces = bounces
    if (amplitude?.isNode === true) this.#amplitude = amplitude
    else this.#amplitude.value = amplitude
    for (const { name, size } of data.lattices) {
      const map = lattices?.[name]
      if (map && !(map.isStorageTexture === true && map.image.width === size && map.image.height === size)) {
        throw new TypeError(`${NAME}: lattices.${name} is a StorageTexture of ${size}² texels (latticeTexture()).`)
      }
    }
    this.#given = lattices ?? {}
    this.smoothing = smoothing
    this.settleTime = settleTime
    this.#maxLights = maxLights
    this.#maxClients = maxClients
    this.#maxActiveSectors = maxActiveSectors
    this.#distanceField = distanceField
    this.#patchLight = patchLight
    this.#relief = relief ? data.lattices.map(({ size, name }) => PrecomputedRadiosityV2.latticeTexture(size, `${name} relief`)) : null
    this.softness = softness
    this.marchSteps = marchSteps
    this.marchOffset = marchOffset
    this.marchFloor = marchFloor
    this.marchMinStep = marchMinStep
    this.margin = margin
    this.reach = reach
    this.minInterval = minInterval
    this.splitFrames = splitFrames
    this.moveThreshold = moveThreshold
    this.turnThreshold = turnThreshold
    this.intensityThreshold = intensityThreshold
    this.#snapshot = new Float64Array(maxLights * 16)
    this.#settings = [0, 1].map(() => new Float64Array(SETTINGS + data.bounceScale.length).fill(Number.NaN))
    this.#seen = new Float64Array(data.sectors.count).fill(-Infinity)
    this.#seenLit = new Float64Array(data.sectors.count).fill(-Infinity)
    this.#clients = Array.from({ length: maxClients }, () => ({
      position: null,
      probes: [0, 0, 0, 0],
      weights: [0, 0, 0, 0],
    }))
    this.#build()
  }

  /** The transfer data (read-only by convention). */
  get data() {
    return this.#data
  }

  /** The read's multiplier: a uniform node. */
  get amplitude() {
    return this.#amplitude
  }

  /** A StorageTexture per lattice: (E·v, v), rgba16float, linear, clamped, no mips. */
  get textures() {
    return this.#textures
  }

  get lightCount() {
    return this.#lightOrder.length
  }

  /**
   * { updates, lastUpdateMs (CPU), activeSectors, activePatches, activeReceivers (within reach), litSectors,
   * litPatches (within distance + margin), dispatches, gpuBytes }
   */
  get stats() {
    return this.#stats
  }

  /** The sectors the last patch update's bounce ran on (within reach). */
  get activeSectors() {
    return this.#active
  }

  /** The sectors the last patch update's direct ran on (within distance + margin), a subset of activeSectors. */
  get litSectors() {
    return this.#lit
  }

  /**
   * Adds a light to the transfer's inputs. Its matrixWorld (and a spot's target's) is read at each update; the owner
   * keeps them current.
   *
   * @param {THREE.PointLight|THREE.SpotLight|THREE.DirectionalLight} light
   * @param {object} [options]
   * @param {?(number|(() => number))} [options.intensity=null] - Read instead of light.intensity.
   * @param {number} [options.lattice=0] - The share of its direct the gather adds at each receiver (0 … 1).
   * @param {number} [options.rate=0] - Hz cap on its changes making the transfer dirty (0: every change).
   */
  addLight(light, options = {}) {
    checkOptions(options, LIGHT_KEYS, 'addLight')
    if (!(light?.isPointLight || light?.isSpotLight || light?.isDirectionalLight)) {
      throw new TypeError(`${NAME}: addLight() takes a Point, Spot or DirectionalLight.`)
    }
    if (this.#lights.has(light)) return this.setLight(light, options)
    if (this.#lightOrder.length >= this.#maxLights) {
      throw new RangeError(`${NAME}: ${this.#maxLights} lights at most (maxLights).`)
    }
    const { intensity = null, lattice = 0, rate = 0 } = options
    const entry = { light, intensity, lattice, rate, accepted: -Infinity }
    this.#lights.set(light, entry)
    this.#lightOrder.push(entry)
    this.needsUpdate = true
    return this
  }

  /** Changes a light's options (those given). */
  setLight(light, options = {}) {
    checkOptions(options, LIGHT_KEYS, 'setLight')
    const entry = this.#lights.get(light)
    if (!entry) throw new Error(`${NAME}: setLight() of a light not added.`)
    for (const key of LIGHT_KEYS) if (options[key] !== undefined) entry[key] = options[key]
    return this
  }

  removeLight(light) {
    const entry = this.#lights.get(light)
    if (!entry) return this
    this.#lights.delete(light)
    this.#lightOrder.splice(this.#lightOrder.indexOf(entry), 1)
    this.needsUpdate = true
    return this
  }

  /** A client's position (Vector3), or null to turn it off: it gets an ambient cube at each update. */
  setClient(index, position) {
    if (!(index >= 0 && index < this.#maxClients)) {
      throw new RangeError(`${NAME}: client ${index} of ${this.#maxClients}.`)
    }
    const client = this.#clients[index]
    if (position === null) {
      if (client.position !== null) {
        client.position = null
        this.#clientsDirty = true
      }
      return this
    }
    if (client.position === null || client.position.distanceTo(position) > CLIENT_MOVE) {
      client.position = (client.position ?? new Vector3()).copy(position)
      this.#placeClient(client)
      this.#clientsDirty = true
    }
    return this
  }

  /**
   * The bounce irradiance at a fragment of a lattice (vec3, getGI units): Σw·(E·v) / Σw·v × amplitude, read through
   * the cubic B-spline (taps 4) or hardware bilinear (taps 1). Σw·v is floored at a quarter of the smallest validity
   * a texel holds (2^-14): a footprint that only grazes written texels fades out rather than divide by a half-float
   * filter result rounded to 0, a hot pixel in one channel.
   *
   * @param {number|string} lattice - Its index or name.
   * @param {object} [options]
   */
  irradianceNode(lattice, options = {}) {
    checkOptions(options, READ_KEYS, 'irradianceNode')
    const { uv: coords = uv(2), taps = 4 } = options
    const index = typeof lattice === 'string' ? this.#data.lattices.findIndex((l) => l.name === lattice) : lattice
    const map = this.#textures[index]
    if (!map) throw new RangeError(`${NAME}: no lattice ${lattice}.`)
    const flat = PrecomputedRadiosityV2.latticeRead(map, this.#amplitude, { uv: coords, taps })
    if (!this.#relief) return flat
    // To the first order in the tilt of the normal map
    const tilt = PrecomputedRadiosityV2.latticeRead(this.#relief[index], float(1), { uv: coords, taps })
    return flat.mul(tilt.dot(normalWorld.sub(normalWorldGeometry)).add(1).clamp(0, 2.5))
  }

  /** A lattice texture made ahead of its transfer (the constructor's `lattices`): size² texels, not yet written. */
  static latticeTexture(size, name = '') {
    const map = new StorageTexture(size, size)
    map.name = `${NAME} ${name}`
    map.type = HalfFloatType
    map.format = RGBAFormat
    map.generateMipmaps = false
    map.wrapS = map.wrapT = ClampToEdgeWrapping
    map.minFilter = map.magFilter = LinearFilter
    return map
  }

  /**
   * irradianceNode() over a lattice texture and an amplitude uniform, before the transfer that writes them exists
   * (the constructor's `lattices` and `amplitude`): the same node, so materials built ahead share its shader.
   */
  static latticeRead(map, amplitude, options = {}) {
    checkOptions(options, READ_KEYS, 'latticeRead')
    const { uv: coords = uv(2), taps = 4 } = options
    if (![1, 4].includes(taps)) throw new TypeError(`${NAME}: taps is 1 or 4, not ${taps}.`)
    const pair = (taps === 4 ? textureBSpline(map, coords, { taps: 4 }) : texture(map, coords).level(0)).toVar()
    return pair.rgb.div(pair.a.max(2 ** -16)).mul(amplitude)
  }

  /**
   * A client's ambient irradiance toward a normal (vec3, getGI units): the 6 faces of its cube weighted by the
   * normal's squares, × amplitude. `client` is a number or an int node.
   */
  ambientCubeNode(client, normal = normalWorld) {
    const clients = this.#nodes.clientsRead
    const base = (typeof client === 'number' ? uint(client) : uint(client)).mul(6).toVar()
    const n = vec3(normal).normalize().toVar()
    const n2 = n.mul(n)
    const face = (positive, negative, component) =>
      select(
        component.greaterThanEqual(0),
        clients.element(base.add(positive)).xyz,
        clients.element(base.add(negative)).xyz,
      )
    return face(0, 1, n.x)
      .mul(n2.x)
      .add(face(2, 3, n.y).mul(n2.y))
      .add(face(4, 5, n.z).mul(n2.z))
      .mul(this.#amplitude)
  }

  /**
   * Recomputes when an input changed: a light added, removed, moved past moveThreshold, turned past turnThreshold
   * or its intensity past intensityThreshold (each at most `rate` Hz), `needsUpdate`, or a setting. Call it every
   * frame before the render; a still frame costs a comparison. Returns what ran: 'full' (patches and gather),
   * 'patches' (splitFrames: the gather follows next frame), 'gather' (the settling low-pass), 'clients' (a client
   * moved) or 'none'.
   *
   * @param {THREE.WebGPURenderer} renderer
   * @param {object} [options]
   * @param {boolean} [options.force=false] - Recompute now, past minInterval and the split.
   * @param {number} [options.time] - Seconds; default performance.now() / 1000.
   */
  update(renderer, options = {}) {
    checkOptions(options, UPDATE_KEYS, 'update')
    if (this.#disposed) throw new Error(`${NAME}: update() after dispose().`)
    const start = performance.now()
    const { force = false, time = start / 1000 } = options
    if (renderer && !this.#renderers.includes(renderer)) this.#renderers.push(renderer)
    const kernels = this.#kernels
    const batch = this.#batch
    batch.length = 0
    if (!this.#initialized) {
      batch.push(kernels.init)
      this.#initialized = true
    }
    let ran = 'none'
    if (this.#pendingGather && !force) {
      this.#pushGather(batch, time)
      this.#pendingGather = false
      ran = 'gather'
    } else {
      const dirty = this.#readLights(time) || this.needsUpdate || this.#settingsChanged() || force
      if (dirty && (force || time - this.#lastPatches >= this.minInterval)) {
        this.needsUpdate = false
        this.#acceptLights(time)
        this.#pushPatches(batch, time)
        this.#lastPatches = time
        this.#settleUntil = time + Math.max(0, this.settleTime * this.smoothing)
        if (this.splitFrames && !force) {
          this.#pendingGather = true
          ran = 'patches'
        } else {
          this.#pushGather(batch, time)
          ran = 'full'
        }
      } else if (time < this.#settleUntil && time - this.#lastGather >= this.minInterval && this.#active.length > 0) {
        this.#pushGather(batch, time)
        ran = 'gather'
      } else if (this.#clientsDirty && time - this.#lastClients >= this.minInterval) {
        this.#writeClients()
        // in the dark every cube reads 0 wherever its client is
        if (!(this.#cubesZero && this.#active.length === 0)) {
          this.#pushClients(batch, time)
          ran = 'clients'
        }
      }
    }
    if (batch.length > 0) {
      renderer.compute(this.#reuse(batch))
      this.#stats.dispatches = batch.length
      if (ran !== 'clients') this.#stats.updates++
      this.#stats.lastUpdateMs = performance.now() - start
    } else {
      this.#stats.dispatches = 0
    }
    return ran
  }

  /**
   * Builds every pass's pipeline (renderer.compileComputeAsync, one at a time): no update() builds one after. `step`
   * runs each kernel's compile call (its node build) and resolves with what it returns, for a caller pacing its main
   * thread: `{ step: (work) => budget.run(work) }`.
   */
  async compileAsync(renderer, { step = (work) => work() } = {}) {
    // its buffers exist from here: dispose() frees them
    if (!this.#renderers.includes(renderer)) this.#renderers.push(renderer)
    for (const kernel of this.#allKernels()) await step(() => renderer.compileComputeAsync(kernel))
  }

  /** The receivers' smoothed irradiance and fade, (E rgb, w), in the input's order. */
  async readReceiversAsync(renderer) {
    const internal = new Float32Array(await renderer.getArrayBufferAsync(this.#attributes.state))
    const input = this.#data.receivers.input
    const out = new Float32Array(internal.length)
    for (let i = 0; i < input.length; i++) out.set(internal.subarray(i * 4, i * 4 + 4), input[i] * 4)
    return out
  }

  /** The clients' cubes: maxClients × 6 faces (+x −x +y −y +z −z) × (E rgb, 0). */
  async readClientsAsync(renderer) {
    return new Float32Array(await renderer.getArrayBufferAsync(this.#attributes.clients))
  }

  /** Frees the passes, the storage buffers and the textures. A material must not read the transfer after. */
  dispose() {
    if (this.#disposed) return
    this.#disposed = true
    for (const kernel of this.#allKernels()) kernel.dispose()
    for (const renderer of this.#renderers) {
      for (const attribute of Object.values(this.#attributes)) freeAttribute(renderer, attribute)
    }
    for (const map of this.#textures) if (!Object.values(this.#given).includes(map)) map.dispose()
    for (const map of this.#relief ?? []) map.dispose()
    this.#renderers = []
  }

  // ---- Internals: lights ----

  // The light's current transfer state into out[at …]
  #lightState(entry, out, at) {
    const { light } = entry
    _position.setFromMatrixPosition(light.matrixWorld)
    const intensity =
      typeof entry.intensity === 'function'
        ? entry.intensity()
        : typeof entry.intensity === 'number'
          ? entry.intensity
          : light.intensity
    const c = light.color
    const spot = light.isSpotLight === true
    if (spot || light.isDirectionalLight) {
      if (light.target.parent === null) light.target.updateMatrixWorld()
      _target.setFromMatrixPosition(light.target.matrixWorld).sub(_position)
    }
    const k = intensity
    if (light.isDirectionalLight) return writeDirectional(out, at, _target, c.r * k, c.g * k, c.b * k, entry.lattice)
    writeLight(out, at, spot, _position, _target, c.r * k, c.g * k, c.b * k, light, entry.lattice)
  }

  // Whether any light changed past its thresholds (and its rate allows it)
  #readLights(time) {
    const order = this.#lightOrder
    if (order.length !== this.#snapshotCount) return true
    const current = this.#current
    const turnCos = Math.cos((this.turnThreshold * Math.PI) / 180)
    for (let l = 0; l < order.length; l++) {
      const entry = order[l]
      if (entry.rate > 0 && time - entry.accepted < 1 / entry.rate) continue
      this.#lightState(entry, current, 0)
      const s = this.#snapshot
      const o = l * 16
      if (s[o + 15] !== this.#entryId(entry)) return true
      const moved = Math.hypot(current[0] - s[o], current[1] - s[o + 1], current[2] - s[o + 2])
      if (moved > this.moveThreshold) return true
      const dot = current[8] * s[o + 8] + current[9] * s[o + 9] + current[10] * s[o + 10]
      if (dot < turnCos) return true
      const before = lumaAt(s, o + 4)
      const after = lumaAt(current, 4)
      if (Math.abs(after - before) > this.intensityThreshold * Math.max(before, 1e-6)) return true
      // a hue change at the same luma
      if (before > 0 && after > 0) {
        for (let k = 4; k < 7; k++) {
          if (Math.abs(current[k] / after - s[o + k] / before) > this.intensityThreshold) return true
        }
      }
      for (const k of EXACT_FIELDS) if (current[k] !== s[o + k]) return true
    }
    return false
  }

  #entryId(entry) {
    entry.id ??= ++_id
    return entry.id
  }

  // The lights as they are now become the transfer's
  #acceptLights(time) {
    const order = this.#lightOrder
    const s = this.#snapshot
    s.fill(0)
    order.forEach((entry, l) => {
      this.#lightState(entry, s, l * 16)
      s[l * 16 + 15] = this.#entryId(entry)
      entry.accepted = time
    })
    this.#snapshotCount = order.length
    const lights = this.#uniforms.lights.array
    for (let l = 0; l < this.#maxLights; l++) {
      for (let k = 0; k < 4; k++) {
        const o = l * 16 + k * 4
        lights[l * 4 + k].set(s[o], s[o + 1], s[o + 2], s[o + 3])
      }
    }
    this.#uniforms.lightCount.value = order.length
  }

  #settingsChanged() {
    const now = this.#settings[0]
    const last = this.#settings[1]
    now[0] = this.bounces
    now[1] = this.softness
    now[2] = this.marchSteps
    now[3] = this.marchOffset
    now[4] = this.marchFloor
    now[5] = this.marchMinStep
    now[6] = this.margin
    now[7] = this.reach ?? -1
    const scale = this.#data.bounceScale
    for (let i = 0; i < scale.length; i++) now[SETTINGS + i] = scale[i]
    let changed = false
    for (let i = 0; i < now.length; i++) if (now[i] !== last[i]) changed = true
    if (changed) last.set(now)
    return changed
  }

  // ---- Internals: dispatch ----

  // One array per distinct list of passes: three keeps its compute state per array. The last frame's list is reused
  // without a key
  #reuse(batch) {
    const last = this.#lastBatch
    if (last !== null && last.length === batch.length) {
      let same = true
      for (let i = 0; i < batch.length && same; i++) same = last[i] === batch[i]
      if (same) return last
    }
    const key = batch.map((node) => node.id).join(',')
    let array = this.#batches.get(key)
    if (array === undefined) {
      if (this.#batches.size >= 64) this.#batches.clear()
      array = batch.slice()
      this.#batches.set(key, array)
    }
    this.#lastBatch = array
    return array
  }

  // The sectors within reach and those lit (within distance + margin), each lingering settleTime × smoothing
  #pickSectors(time) {
    const data = this.#data
    const S = data.sectors.count
    const linger = Math.max(0, this.settleTime * this.smoothing)
    const reach = Math.max(this.margin, this.reach ?? this.margin)
    const within = reachedSectors(data, this.#snapshot, this.#snapshotCount, reach)
    const near = reachedSectors(data, this.#snapshot, this.#snapshotCount, this.margin, true)
    const lit = []
    const active = []
    for (let s = 0; s < S; s++) {
      if (within[s]) this.#seen[s] = time
      if (near[s]) this.#seenLit[s] = time
      const isLit = time - this.#seenLit[s] <= linger
      if (isLit) lit.push(s)
      if (isLit || time - this.#seen[s] <= linger) active.push(s)
      else this.#seen[s] = this.#seenLit[s] = -Infinity
      if (!isLit) this.#seenLit[s] = -Infinity
    }
    // Nothing lit: no bounce anywhere
    if (lit.length === 0) active.length = 0
    if (active.length > this.#maxActiveSectors) {
      const most = this.#maxActiveSectors
      this.#warnOnce('sectors', `${NAME}: ${active.length} sectors within reach, maxActiveSectors is ${most}.`)
      // Lit sectors first, nearest the lights' order otherwise kept
      const kept = [...lit.slice(0, this.#maxActiveSectors)]
      for (const s of active) if (kept.length < this.#maxActiveSectors && !kept.includes(s)) kept.push(s)
      active.length = 0
      active.push(...kept.sort((a, b) => a - b))
      lit.length = Math.min(lit.length, this.#maxActiveSectors)
    }
    return { lit, active }
  }

  #pushPatches(batch, time) {
    const data = this.#data
    const u = this.#uniforms
    const k = this.#kernels
    const { lit, active } = this.#pickSectors(time)
    const cleared = this.#active.filter((s) => !active.includes(s))
    const unlit = this.#lit.filter((s) => !lit.includes(s) && active.includes(s))
    const table = data.sectors.table
    let patches = 0
    let receivers = 0
    let litPatches = 0
    for (const s of active) {
      patches += table[s * 12 + 1]
      receivers += table[s * 12 + 11]
    }
    for (const s of lit) litPatches += table[s * 12 + 1]
    Object.assign(this.#stats, {
      activeSectors: active.length,
      activePatches: patches,
      activeReceivers: receivers,
      litSectors: lit.length,
      litPatches,
    })
    this.#active = active
    this.#lit = lit
    const list = (uniformList, sectors) => {
      uniformList.array.fill(0)
      sectors.forEach((sector, i) => {
        uniformList.array[i] = sector
      })
    }
    list(u.active, active)
    list(u.lit, lit)
    list(u.cleared, cleared)
    list(u.unlit, unlit)
    const reach = Math.max(this.margin, this.reach ?? this.margin)
    u.softness.value = this.softness
    u.marchSteps.value = Math.max(1, Math.round(this.marchSteps))
    u.marchOffset.value = this.marchOffset
    u.marchFloor.value = this.marchFloor
    u.marchMinStep.value = this.marchMinStep
    u.margin.value = Math.max(this.margin, 1e-3)
    u.fadeStart.value = reach === Infinity ? -1 : reach - this.margin
    const scale = u.bounceScale.array
    for (let i = 0; i < scale.length; i++) scale[i] = data.bounceScale[i] ?? 1
    const size = this.#maxSector
    if (cleared.length > 0) {
      k.clear.dispatchSize = [Math.ceil(size.clear / WORKGROUP), cleared.length, 1]
      batch.push(k.clear)
    }
    if (unlit.length > 0) {
      k.clearLit.dispatchSize = [Math.ceil(size.clear / WORKGROUP), unlit.length, 1]
      batch.push(k.clearLit)
    }
    if (active.length === 0) {
      this.#gatherBuffer = 0
      return
    }
    k.direct.dispatchSize = [Math.ceil(size.items / WORKGROUP), lit.length, 1]
    k.trees[0].dispatchSize = [1, lit.length, 1]
    batch.push(k.direct, k.trees[0], k.tops[0])
    const bounces = this.#bounceCount()
    let buffer = 0
    for (let b = 1; b < bounces; b++) {
      const step = k.steps[b === 1 ? 0 : b % 2 === 0 ? 1 : 2]
      step.node.dispatchSize = [Math.ceil(size.patches / WORKGROUP), active.length, 1]
      buffer = step.target
      k.trees[buffer].dispatchSize = [1, active.length, 1]
      batch.push(step.node, k.trees[buffer], k.tops[buffer])
    }
    this.#gatherBuffer = buffer
  }

  #gatherBuffer = 0
  #current = new Float64Array(16)

  #pushGather(batch, time) {
    const k = this.#kernels
    const dt = Math.min(MAX_SMOOTHING_STEP, Math.max(0, time - this.#lastGather))
    const smooth = this.smoothing > 0 && Number.isFinite(this.#lastGather)
    this.#uniforms.alpha.value = smooth ? 1 - Math.exp(-dt / this.smoothing) : 1
    this.#lastGather = time
    if (this.#active.length > 0) {
      const gather = k.gathers[this.#gatherBuffer]
      gather.dispatchSize = [Math.ceil(this.#maxSector.receivers / WORKGROUP), this.#active.length, 1]
      batch.push(gather)
    }
    // Clients only when one is on, or the last one just went off
    if (this.#clientsDirty || this.#clientsOn()) {
      this.#writeClients()
      this.#pushClients(batch, time)
    }
  }

  #pushClients(batch, time) {
    batch.push(this.#kernels.clients)
    this.#lastClients = time
    // the states are 0 once no sector is active: the cleared ones were zeroed before this pass
    this.#cubesZero = this.#active.length === 0
  }

  #clientsOn() {
    for (const client of this.#clients) if (client.position !== null) return true
    return false
  }

  #bounceCount() {
    const most = maxBouncesOf(this.#data)
    const bounces = Math.max(1, Math.round(this.bounces))
    if (bounces > most) this.#warnOnce('bounces', `${NAME}: ${bounces} bounces asked, the data holds ${most}.`)
    return Math.min(bounces, most)
  }

  #warnOnce(key, message) {
    if (this.#warned.has(key)) return
    this.#warned.add(key)
    console.warn(message)
  }

  // ---- Internals: clients ----

  // The 4 probes around a client in its room's grid, bilinear in x, z; missing probes drop out
  #placeClient(client) {
    const { x, z } = client.position
    const grids = this.#data.probes.grids
    let best = null
    let bestOutside = Infinity
    for (const grid of grids) {
      const fx = (x - grid.origin[0]) / grid.spacing
      const fz = (z - grid.origin[1]) / grid.spacing
      const ox = Math.max(0, -fx, fx - (grid.size[0] - 1))
      const oz = Math.max(0, -fz, fz - (grid.size[1] - 1))
      const outside = Math.hypot(ox, oz)
      if (outside < bestOutside) {
        bestOutside = outside
        best = { grid, fx, fz }
      }
    }
    client.weights = [0, 0, 0, 0]
    client.probes = [0, 0, 0, 0]
    if (!best) return
    const { grid } = best
    const [nx, nz] = grid.size
    const fx = Math.min(nx - 1, Math.max(0, best.fx))
    const fz = Math.min(nz - 1, Math.max(0, best.fz))
    const i0 = Math.min(Math.max(0, nx - 2), Math.floor(fx))
    const j0 = Math.min(Math.max(0, nz - 2), Math.floor(fz))
    const tx = Math.min(1, fx - i0)
    const tz = Math.min(1, fz - j0)
    const faceStart = this.#data.probes.faceStart
    let total = 0
    let k = 0
    for (let dj = 0; dj < 2; dj++) {
      for (let di = 0; di < 2; di++) {
        const i = Math.min(nx - 1, i0 + di)
        const j = Math.min(nz - 1, j0 + dj)
        const probe = grid.index[j * nx + i]
        const w = (di ? tx : 1 - tx) * (dj ? tz : 1 - tz)
        if (probe >= 0 && w > 0) {
          client.probes[k] = faceStart[probe]
          client.weights[k++] = w
          total += w
        }
      }
    }
    if (total > 0) {
      for (let m = 0; m < k; m++) client.weights[m] /= total
      return
    }
    // None around it: the nearest probe of the grid
    let nearest = -1
    let nearestDistance = Infinity
    for (let j = 0; j < nz; j++) {
      for (let i = 0; i < nx; i++) {
        const probe = grid.index[j * nx + i]
        if (probe < 0) continue
        const d = (i - fx) ** 2 + (j - fz) ** 2
        if (d < nearestDistance) {
          nearestDistance = d
          nearest = probe
        }
      }
    }
    if (nearest >= 0) {
      client.probes[0] = faceStart[nearest]
      client.weights[0] = 1
    }
  }

  #writeClients() {
    const probes = this.#uniforms.clientProbes.array
    const weights = this.#uniforms.clientWeights.array
    this.#clients.forEach((client, c) => {
      const on = client.position !== null
      probes[c].set(...client.probes)
      weights[c].set(...(on ? client.weights : [0, 0, 0, 0]))
    })
    this.#clientsDirty = false
  }

  // ---- Internals: GPU ----

  #allKernels() {
    const k = this.#kernels
    if (!k) return []
    const most = maxBouncesOf(this.#data)
    const buffers = most > 1 ? [0, 1, 2] : [0]
    const list = [k.init, k.clear, k.clearLit, k.direct, k.clients]
    for (const b of buffers) list.push(k.trees[b], k.tops[b], k.gathers[b])
    if (most > 1) for (const step of k.steps) list.push(step.node)
    return list
  }

  #build() {
    const data = this.#data
    const { receivers, patches, nodes, sectors, probes } = data
    const R = receivers.count
    const P = patches.count
    const Q = probes.count
    const S = sectors.count
    const N = Math.max(1, nodes.count)
    const maxLights = this.#maxLights
    const visPerItem = maxLights / 4
    const attributes = this.#attributes
    const attribute = (array, itemSize, name) => {
      const padded = array.length > 0 ? array : new array.constructor(itemSize)
      const a = new StorageBufferAttribute(padded, itemSize)
      a.name = `${NAME} ${name}`
      attributes[name] = a
      return a
    }
    const read = (a, type) => storage(a, type, a.count).toReadOnly()
    const write = (a, type) => storage(a, type, a.count)
    // Receivers: geometry and index interleaved
    const receiverArray = new Uint32Array(R * 8)
    for (let i = 0; i < R; i++) {
      receiverArray.set(receivers.geometry.subarray(i * 4, i * 4 + 4), i * 8)
      receiverArray.set(receivers.index.subarray(i * 4, i * 4 + 4), i * 8 + 4)
    }
    const receiverRead = read(attribute(receiverArray, 4, 'receivers'), 'uvec4')
    const entriesRead = read(attribute(receivers.entries, 1, 'entries'), 'uint')
    const patchRead = read(attribute(patches.geometry, 4, 'patches'), 'uvec4')
    const patchRowsRead = read(attribute(patches.rows, 1, 'patchRows'), 'uint')
    const childrenRead = read(attribute(nodes.children, 1, 'children'), 'uint')
    const leftRead = read(attribute(nodes.leftWeight, 1, 'leftWeight'), 'float')
    const levelArray = new Uint32Array(sectors.levels.length + sectors.topLevels.length)
    levelArray.set(sectors.levels)
    levelArray.set(sectors.topLevels, sectors.levels.length)
    const levelsRead = read(attribute(levelArray, 1, 'levels'), 'uint')
    const sectorRead = read(attribute(sectors.table, 4, 'sectors'), 'uvec4')
    // Buffers 1 and 2 hold the bounces past the first: data without patch rows has none
    const nodeBuffers = (maxBouncesOf(data) > 1 ? [0, 1, 2] : [0]).map((b) => {
      const a = attribute(new Float32Array(N * 4), 4, `nodes${b}`)
      return { read: read(a, 'vec4'), write: write(a, 'vec4') }
    })
    const visAttribute = attribute(new Float32Array((P + Q) * visPerItem * 4), 4, 'visibility')
    const visRead = read(visAttribute, 'vec4')
    const visWrite = write(visAttribute, 'vec4')
    const stateAttribute = attribute(new Float32Array(R * 4), 4, 'state')
    const stateWrite = write(stateAttribute, 'vec4')
    const stateRead = read(stateAttribute, 'vec4')
    const clientsAttribute = attribute(new Float32Array(this.#maxClients * 6 * 4), 4, 'clients')
    this.#nodes.clientsRead = read(clientsAttribute, 'vec4')
    const clientsWrite = write(clientsAttribute, 'vec4')
    // Each node's middle: its patches' mean, weighted as the tree weighs their light
    let centresRead = null
    if (this.#relief) {
      const centres = new Float32Array(N * 4)
      const { patchPosition } = unpacked(data)
      for (let p = 0; p < P; p++) centres.set(patchPosition.subarray(p * 3, p * 3 + 3), p * 4)
      const { children, leftWeight } = nodes
      const done = new Uint8Array(N).fill(1, 0, P)
      const middle = (n) => {
        if (done[n]) return
        done[n] = 1
        const left = children[(n - P) * 2]
        const right = children[(n - P) * 2 + 1]
        middle(left)
        middle(right)
        const w = leftWeight[n - P]
        for (let c = 0; c < 3; c++) centres[n * 4 + c] = w * centres[left * 4 + c] + (1 - w) * centres[right * 4 + c]
      }
      for (let n = P; n < N; n++) middle(n)
      centresRead = read(attribute(centres, 4, 'centres'), 'vec4')
    }
    // Lattice textures
    this.#textures = data.lattices.map(
      ({ name, size }) => this.#given[name] ?? PrecomputedRadiosityV2.latticeTexture(size, `${this.name || name} ${name}`),
    )
    // Uniforms
    const u = this.#uniforms
    u.lights = uniformArray(
      Array.from({ length: maxLights * 4 }, () => new Vector4()),
      'vec4',
    )
    u.lightCount = uniform(0, 'uint')
    const sectorList = () => uniformArray(new Array(this.#maxActiveSectors).fill(0), 'uint')
    u.active = sectorList()
    u.lit = sectorList()
    u.cleared = sectorList()
    u.unlit = sectorList()
    u.bounceScale = uniformArray(new Array(Math.max(1, data.lattices.length)).fill(1), 'float')
    u.alpha = uniform(1)
    u.softness = uniform(this.softness)
    u.marchSteps = uniform(24, 'uint')
    u.marchOffset = uniform(this.marchOffset)
    u.marchFloor = uniform(this.marchFloor)
    u.marchMinStep = uniform(this.marchMinStep)
    u.margin = uniform(this.margin)
    u.fadeStart = uniform(0)
    u.clientProbes = uniformArray(Array.from({ length: this.#maxClients }, () => new Vector4()), 'vec4')
    u.clientWeights = uniformArray(Array.from({ length: this.#maxClients }, () => new Vector4()), 'vec4')

    // Sizes per sector
    const t = sectors.table
    const maxSector = this.#maxSector
    let maxInnerHeight = 0
    for (let s = 0; s < S; s++) {
      const o = s * 12
      maxSector.patches = Math.max(maxSector.patches, t[o + 1])
      maxSector.items = Math.max(maxSector.items, t[o + 1] + t[o + 5])
      maxSector.receivers = Math.max(maxSector.receivers, t[o + 11])
      maxSector.inner = Math.max(maxSector.inner, t[o + 7])
      maxSector.clear = Math.max(maxSector.clear, t[o + 11], t[o + 1] + t[o + 5], t[o + 7])
      maxInnerHeight = Math.max(maxInnerHeight, t[o + 9])
    }
    const topHeights = sectors.topLevels.length - 1
    // The data's own sizes are uniforms, not constants: transfers of one structure (lattices, bounces, a field, the
    // limits) build equal shaders and share their pipelines
    const { origin, step } = data.quantization
    u.receiverCount = uniform(R, 'uint')
    u.patchCount = uniform(P, 'uint')
    u.treeEnd = uniform(maxInnerHeight + 1, 'uint')
    u.topEnd = uniform(topHeights + 1, 'uint')
    u.topLevelOffset = uniform(sectors.levels.length, 'uint')
    u.topStart = uniform(sectors.topStart, 'uint')
    u.origin = uniform(new Vector3(...origin))
    u.step = uniform(step)
    u.latticeSizes = data.lattices.map(({ size }) => uniform(size, 'uint'))

    // ---- TSL helpers ----
    const unpackPosition = (w0, w1) =>
      vec3(float(w0.bitAnd(uint(0xffff))), float(w0.shiftRight(uint(16))), float(w1.bitAnd(uint(0xffff))))
        .mul(u.step)
        .add(u.origin)
    const unpackNormal = (w1) => {
      const u0 = float(w1.shiftRight(uint(16)).bitAnd(uint(0xff))).div(255).mul(2).sub(1).toVar()
      const v0 = float(w1.shiftRight(uint(24))).div(255).mul(2).sub(1).toVar()
      const z = float(1).sub(u0.abs()).sub(v0.abs()).toVar()
      const fold = z.lessThan(0)
      const x = select(fold, float(1).sub(v0.abs()).mul(select(u0.greaterThanEqual(0), 1, -1)), u0)
      const y = select(fold, float(1).sub(u0.abs()).mul(select(v0.greaterThanEqual(0), 1, -1)), v0)
      return vec3(x, y, z).normalize()
    }
    const half = (word) => unpackHalf2x16(word).x
    const halfHigh = (word) => unpackHalf2x16(word).y
    const lightAt = (l) => {
      const base = l.mul(4)
      return {
        a: u.lights.element(base).toVar(),
        b: u.lights.element(base.add(1)).toVar(),
        c: u.lights.element(base.add(2)).toVar(),
        d: u.lights.element(base.add(3)).toVar(),
      }
    }
    // three's falloff (range window included) × cone × cos at a point; `clampDistance` floors d in the falloff
    const lightFactorNode = (light, p, n, clampDistance) => {
      const toLight = light.a.xyz.sub(p.mul(light.d.z.oneMinus())).toVar()
      const d = toLight.length().max(1e-6).toVar()
      const dir = toLight.div(d).toVar()
      const cos = n.dot(dir).max(0)
      const range = light.a.w
      const fd = clampDistance ? d.max(clampDistance) : d
      const fall = float(1).div(fd.pow(light.b.w).max(0.01)).toVar()
      const x = d.div(range.max(1e-6))
      const x4 = x.mul(x).mul(x).mul(x)
      const windowed = float(1).sub(x4).clamp(0, 1)
      const win = select(range.greaterThan(0), windowed.mul(windowed), float(1))
      const spot = smoothstep(light.c.w, light.d.x, dir.negate().dot(light.c.xyz))
      return spot.mul(fall).mul(win).mul(cos)
    }

    // The share of the directional light's full irradiance on patch p: its lit pixels over its area,
    // of which its radius is half the root
    const patchLight = this.#patchLight
    const litShare = patchLight
      ? (() => {
          const counts = read(patchLight.counts, 'uint')
          return (p, radius) => float(counts.element(p)).mul(patchLight.pixelArea).div(radius.mul(radius).mul(4).max(1e-6)).min(2)
        })()
      : null

    // The field: manual trilinear over texel loads (exact weights, as the CPU's)
    const field = this.#distanceField
    let marchNode = null
    if (field) {
      const tex = field.texture
      const size = [tex.image.width, tex.image.height, tex.image.depth]
      const boxMin = [field.box.min.x, field.box.min.y, field.box.min.z]
      const boxMax = [field.box.max.x, field.box.max.y, field.box.max.z]
      const cell = [0, 1, 2].map((a) => (boxMax[a] - boxMin[a]) / size[a])
      u.fieldMin = uniform(new Vector3(...boxMin))
      u.fieldCell = uniform(new Vector3(...cell))
      u.fieldCellMax = uniform(Math.max(...cell))
      u.fieldTop = uniform(new Vector3(size[0] - 1, size[1] - 1, size[2] - 1))
      u.fieldTopCorner = uniform(new Vector3(...size.map((n) => Math.max(0, n - 2))))
      const cellMax = u.fieldCellMax
      const top = u.fieldTop
      const fieldNode = texture3D(tex)
      const load = (i, j, k) => fieldNode.load(ivec3(i, j, k)).setSampler(false).x
      const sample = (p) => {
        const g = p.sub(u.fieldMin).div(u.fieldCell).sub(0.5).clamp(vec3(0), top).toVar()
        const i0 = g.floor().min(u.fieldTopCorner).toVar()
        const f = g.sub(i0).toVar()
        const ix = int(i0.x).toVar()
        const iy = int(i0.y).toVar()
        const iz = int(i0.z).toVar()
        const jx = min(ix.add(1), int(top.x)).toVar()
        const jy = min(iy.add(1), int(top.y)).toVar()
        const jz = min(iz.add(1), int(top.z)).toVar()
        const x00 = mix(load(ix, iy, iz), load(jx, iy, iz), f.x)
        const x10 = mix(load(ix, jy, iz), load(jx, jy, iz), f.x)
        const x01 = mix(load(ix, iy, jz), load(jx, iy, jz), f.x)
        const x11 = mix(load(ix, jy, jz), load(jx, jy, jz), f.x)
        return mix(mix(x00, x10, f.y), mix(x01, x11, f.y), f.z)
      }
      // Soft visibility from o (a surface point with normal n, or a probe) to the light; see marchCPU
      marchNode = (o, n, surface, lightPosition) => {
        const toLight = lightPosition.sub(o).toVar()
        const D = toLight.length().toVar()
        const dir = toLight.div(D.max(1e-6)).toVar()
        const dn = surface ? dir.dot(n).toVar() : null
        const res = float(1).toVar()
        const t = float(0).toVar()
        If(D.greaterThan(1e-4), () => {
          Loop({ start: uint(0), end: u.marchSteps, type: 'uint', condition: '<' }, () => {
            If(t.greaterThanEqual(D), () => {
              Break()
            })
            const h = sample(o.add(dir.mul(t))).toVar()
            const height = surface ? t.mul(dn).add(u.marchOffset) : cellMax
            const he = h
              .add(cellMax.sub(height).max(0))
              .add(cellMax.mul(0.5).sub(D.sub(t)).max(0))
              .toVar()
            res.assign(min(res, u.softness.mul(he.sub(u.marchFloor)).div(min(t, D.sub(t)).max(MARCH_MIN_T))))
            If(res.lessThanEqual(0), () => {
              Break()
            })
            t.addAssign(h.max(u.marchMinStep.mul(cellMax)))
          })
        })
        const v = res.clamp(0, 1)
        return v.mul(v).mul(v.mul(-2).add(3))
      }
    }

    // Σ over a row of f(code) × buffer[node]
    const gatherRow = (rows, start, end, buffer, visit = null) => {
      const sum = vec3(0).toVar()
      Loop({ start, end, type: 'uint', condition: '<' }, ({ i }) => {
        const word = rows.element(i).toVar()
        const code = word.bitAnd(uint(0xff))
        const f = select(code.equal(uint(0)), float(0), exp2(float(code).sub(255).div(16)))
        const node = word.shiftRight(uint(8)).toVar()
        const light = buffer.element(node).xyz.mul(f).toVar()
        sum.addAssign(light)
        visit?.(node, light)
      })
      return sum
    }
    const sectorOf = (list) => {
      const sector = list.element(workgroupId.y).toVar()
      const base = sector.mul(3)
      return {
        a: sectorRead.element(base).toVar(),
        b: sectorRead.element(base.add(1)).toVar(),
        c: sectorRead.element(base.add(2)).toVar(),
      }
    }
    const localIndex = () => workgroupId.x.mul(WORKGROUP).add(localId.x).toVar()
    const lattices = data.lattices
    // Writes (value, v) to a receiver's texels in its lattice
    const writeTexels = (index, lattice, value, textures = this.#textures) => {
      Loop({ start: index.z, end: index.w, type: 'uint', condition: '<' }, ({ i }) => {
        const texel = entriesRead.element(i).toVar()
        lattices.forEach((_, L) => {
          If(lattice.equal(uint(L)), () => {
            const size = u.latticeSizes[L]
            const coord = ivec2(int(texel.mod(size)), int(texel.div(size)))
            textureStore(textures[L], coord, value)
          })
        })
      })
    }
    const visIndex = (item, l) => item.mul(visPerItem).add(l.div(uint(4)))

    // ---- Kernels ----
    const init = Fn(() => {
      const r = workgroupId.x.mul(WORKGROUP).add(localId.x).toVar()
      If(r.lessThan(u.receiverCount), () => {
        const g = receiverRead.element(r.mul(2)).toVar()
        const index = receiverRead.element(r.mul(2).add(1)).toVar()
        stateWrite.element(r).assign(vec4(0))
        const v = half(g.z)
        writeTexels(index, g.z.shiftRight(uint(16)).bitAnd(uint(0xff)), vec4(0, 0, 0, v))
      })
    })()
      .computeKernel([WORKGROUP])
      .setName(`${NAME}.init`)
    init.dispatchSize = [Math.max(1, Math.ceil(R / WORKGROUP)), 1, 1]

    // A sector leaving the reach: its patches, nodes, visibility, smoothing history and texels; leaving the lit set
    // only: its direct (nodes of buffer 0) and visibility
    const clearKernel = (list, all, name) =>
      Fn(() => {
        const { a, b, c } = sectorOf(list)
        const i = localIndex()
        const buffers = all ? nodeBuffers : [nodeBuffers[0]]
        If(i.lessThan(a.y), () => {
          const p = a.x.add(i)
          for (const buffer of buffers) buffer.write.element(p).assign(vec4(0))
          for (let k = 0; k < visPerItem; k++) visWrite.element(p.mul(visPerItem).add(k)).assign(vec4(0))
        })
        If(i.lessThan(b.w), () => {
          const n = b.z.add(i).add(u.patchCount)
          for (const buffer of buffers) buffer.write.element(n).assign(vec4(0))
        })
        If(i.lessThan(b.y), () => {
          const q = b.x.add(i).add(u.patchCount)
          for (let k = 0; k < visPerItem; k++) visWrite.element(q.mul(visPerItem).add(k)).assign(vec4(0))
        })
        if (all) {
          If(i.lessThan(c.w), () => {
            const r = a.z.add(i).toVar()
            const g = receiverRead.element(r.mul(2)).toVar()
            const index = receiverRead.element(r.mul(2).add(1)).toVar()
            stateWrite.element(r).assign(vec4(0))
            writeTexels(index, g.z.shiftRight(uint(16)).bitAnd(uint(0xff)), vec4(0, 0, 0, half(g.z)))
          })
        }
      })()
        .computeKernel([WORKGROUP])
        .setName(`${NAME}.${name}`)
    const clear = clearKernel(u.cleared, true, 'clear')
    const clearLit = clearKernel(u.unlit, false, 'clearLit')

    // direct: per patch E = Σ_l vis_l · mean over samples of I·falloff·cone·cos, B0 = ρ ⊙ E; per probe its vis
    const S0 = nodeBuffers[0]
    const direct = Fn(() => {
      const { a, b } = sectorOf(u.lit)
      const i = localIndex()
      If(i.lessThan(a.y), () => {
        const p = a.x.add(i).toVar()
        const g0 = patchRead.element(p.mul(2)).toVar()
        const g1 = patchRead.element(p.mul(2).add(1)).toVar()
        const centre = unpackPosition(g0.x, g0.y).toVar()
        const normal = unpackNormal(g0.y).toVar()
        const radius = halfHigh(g0.w).toVar()
        const samples = g1.y.bitAnd(uint(0xff)).toVar()
        const E = vec3(0).toVar()
        Loop({ start: uint(0), end: u.lightCount, type: 'uint', condition: '<', name: 'l' }, ({ l }) => {
          const light = lightAt(l)
          const sum = float(0).toVar()
          const sampled = () =>
            Loop({ start: uint(0), end: samples, type: 'uint', condition: '<', name: 'k' }, ({ k }) => {
              const r = g1.x.add(k)
              const rg = receiverRead.element(r.mul(2)).toVar()
              sum.addAssign(lightFactorNode(light, unpackPosition(rg.x, rg.y), unpackNormal(rg.y), radius))
            })
          if (litShare) {
            If(light.d.z.greaterThan(0), () => {
              sum.assign(litShare(p, radius).mul(float(samples).max(1)))
            }).Else(sampled)
          } else sampled()
          const factor = sum.div(float(samples).max(1)).toVar()
          const vis = float(1).toVar()
          if (marchNode) {
            // No march where the light can't reach: past its range (every receiver of the patch), behind the patch
            // or outside a spot's cone at every sample
            const reach = light.a.w.add(radius.mul(2))
            const far = light.a.w
              .greaterThan(0)
              .and(light.a.xyz.sub(centre).length().greaterThan(reach))
              .or(factor.lessThanEqual(0))
            If(far, () => {
              vis.assign(0)
            }).ElseIf(light.d.z.equal(0), () => {
              vis.assign(marchNode(centre.add(normal.mul(u.marchOffset)), normal, true, light.a.xyz))
            })
          }
          E.addAssign(light.b.xyz.mul(factor.mul(vis)))
          const slot = visIndex(p, l)
          const stored = visWrite.element(slot).toVar()
          stored.element(l.mod(uint(4))).assign(vis)
          visWrite.element(slot).assign(stored)
        })
        const albedo = vec3(half(g0.z), halfHigh(g0.z), half(g0.w))
        S0.write.element(p).assign(vec4(E.mul(albedo), 0))
      }).ElseIf(i.lessThan(a.y.add(b.y)), () => {
        const q = b.x.add(i.sub(a.y)).toVar()
        const face = a.z.add(a.w).add(i.sub(a.y).mul(6))
        const rg = receiverRead.element(face.mul(2)).toVar()
        const position = unpackPosition(rg.x, rg.y).toVar()
        Loop({ start: uint(0), end: u.lightCount, type: 'uint', condition: '<', name: 'l' }, ({ l }) => {
          const light = lightAt(l)
          const vis = float(1).toVar()
          if (marchNode) {
            const far = light.a.w.greaterThan(0).and(light.a.xyz.sub(position).length().greaterThan(light.a.w))
            If(far, () => {
              vis.assign(0)
            }).ElseIf(light.d.z.equal(0), () => {
              vis.assign(marchNode(position, null, false, light.a.xyz))
            })
          }
          const slot = visIndex(q.add(u.patchCount), l)
          const stored = visWrite.element(slot).toVar()
          stored.element(l.mod(uint(4))).assign(vis)
          visWrite.element(slot).assign(stored)
        })
      })
    })()
      .computeKernel([WORKGROUP])
      .setName(`${NAME}.direct`)

    // tree: per active sector, its inner nodes' means, height by height (a barrier between heights)
    const tree = (buffer, list, name) =>
      Fn(() => {
        const { b, c } = sectorOf(list)
        const local = localId.x
        Loop({ start: uint(1), end: u.treeEnd, type: 'uint', condition: '<', name: 'h' }, ({ h }) => {
          const levels = select(h.lessThanEqual(c.y), uint(1), uint(0))
          // past the sector's height the range is empty, and its reads stay in bounds
          const at = c.x.add(max(min(h, c.y), uint(1))).toVar()
          const first = levelsRead.element(at.sub(1)).add(b.z).add(local).mul(levels)
          const end = levelsRead.element(at).add(b.z).mul(levels)
          const range = { start: first, end, type: 'uint', condition: '<', update: TREE_WORKGROUP, name: 'rank' }
          Loop(range, ({ rank }) => {
            const left = buffer.write.element(childrenRead.element(rank.mul(2))).xyz
            const right = buffer.write.element(childrenRead.element(rank.mul(2).add(1))).xyz
            buffer.write.element(rank.add(u.patchCount)).assign(vec4(mix(right, left, leftRead.element(rank)), 0))
          })
          storageBarrier()
        })
      })()
        .computeKernel([TREE_WORKGROUP])
        .setName(`${NAME}.${name}`)
    const top = (buffer, name) => {
      const node = Fn(() => {
        const local = localId.x
        Loop({ start: uint(1), end: u.topEnd, type: 'uint', condition: '<', name: 'h' }, ({ h }) => {
          const at = u.topLevelOffset.add(h).toVar()
          const first = levelsRead.element(at.sub(1)).add(u.topStart).add(local)
          const end = levelsRead.element(at).add(u.topStart)
          Loop({ start: first, end, type: 'uint', condition: '<', update: WORKGROUP, name: 'rank' }, ({ rank }) => {
            const left = buffer.write.element(childrenRead.element(rank.mul(2))).xyz
            const right = buffer.write.element(childrenRead.element(rank.mul(2).add(1))).xyz
            buffer.write.element(rank.add(u.patchCount)).assign(vec4(mix(right, left, leftRead.element(rank)), 0))
          })
          storageBarrier()
        })
      })()
        .computeKernel([WORKGROUP])
        .setName(`${NAME}.${name}`)
      node.dispatchSize = [1, 1, 1]
      return node
    }
    // step: B_to = S + ρ_p ⊙ Σ f·B_from
    const stepKernel = (from, to, name) =>
      Fn(() => {
        const { a } = sectorOf(u.active)
        const i = localIndex()
        If(i.lessThan(a.y), () => {
          const p = a.x.add(i).toVar()
          const g0 = patchRead.element(p.mul(2)).toVar()
          const g1 = patchRead.element(p.mul(2).add(1)).toVar()
          const gathered = gatherRow(patchRowsRead, g1.z, g1.w, from)
          const albedo = vec3(half(g0.z), halfHigh(g0.z), half(g0.w))
          to.write.element(p).assign(vec4(S0.read.element(p).xyz.add(gathered.mul(albedo)), 0))
        })
      })()
        .computeKernel([WORKGROUP])
        .setName(`${NAME}.${name}`)
    // gather: E = scale · Σ f·B + Σ_l share · direct · vis, × fade; low-passed; written to the texels
    const gather = (from, name) =>
      Fn(() => {
        const { a, c } = sectorOf(u.active)
        const i = localIndex()
        If(i.lessThan(c.w), () => {
          const r = a.z.add(i).toVar()
          const g = receiverRead.element(r.mul(2)).toVar()
          const index = receiverRead.element(r.mul(2).add(1)).toVar()
          const position = unpackPosition(g.x, g.y).toVar()
          const normal = unpackNormal(g.y).toVar()
          const room = g.z.shiftRight(uint(24)).toVar()
          const scale = select(room.lessThan(uint(lattices.length)), u.bounceScale.element(room), float(1))
          // E's change with the normal n, over E: Σ light · direction / cos
          const tilt = centresRead ? vec4(0).toVar() : null
          const lean = (node, light) => {
            const toward = centresRead.element(node).xyz.sub(position).normalize().toVar()
            const cos = toward.dot(normal).toVar()
            const l = light.dot(vec3(0.2126, 0.7152, 0.0722)).toVar()
            tilt.addAssign(vec4(select(cos.greaterThan(0.15), toward.div(cos), normal).mul(l), l))
          }
          const E = gatherRow(entriesRead, index.x, index.y, from, tilt && lean).mul(scale).toVar()
          const probe = g.w.bitAnd(uint(PROBE_FLAG)).notEqual(uint(0))
          const item = select(probe, g.w.bitAnd(uint(0x7fffffff)).add(u.patchCount), g.w).toVar()
          const fade = float(0).toVar()
          Loop({ start: uint(0), end: u.lightCount, type: 'uint', condition: '<', name: 'l' }, ({ l }) => {
            const light = lightAt(l)
            const range = light.a.w
            const d = light.a.xyz.sub(position).length()
            const start = range.add(u.fadeStart)
            const fades = range.greaterThan(0).and(u.fadeStart.greaterThanEqual(0))
            fade.assign(max(fade, select(fades, float(1).sub(smoothstep(start, start.add(u.margin), d)), float(1))))
            If(light.d.y.greaterThan(0), () => {
              const vis = visRead.element(visIndex(item, l)).element(l.mod(uint(4)))
              E.addAssign(light.b.xyz.mul(lightFactorNode(light, position, normal, null).mul(vis).mul(light.d.y)))
            })
          })
          const previous = stateWrite.element(r).toVar()
          const value = previous.xyz.add(E.mul(fade).sub(previous.xyz).mul(u.alpha)).toVar()
          stateWrite.element(r).assign(vec4(value, fade))
          const v = half(g.z)
          const lattice = g.z.shiftRight(uint(16)).bitAnd(uint(0xff))
          writeTexels(index, lattice, vec4(value.mul(v), v))
          if (tilt) writeTexels(index, lattice, vec4(tilt.xyz.div(tilt.w.max(1e-9)).mul(v), v), this.#relief)
        })
      })()
        .computeKernel([WORKGROUP])
        .setName(`${NAME}.${name}`)
    const clients = Fn(() => {
      const t2 = localId.x
      If(t2.lessThan(uint(this.#maxClients * 6)), () => {
        const client = t2.div(uint(6))
        const face = t2.mod(uint(6))
        const probes4 = u.clientProbes.element(client).toVar()
        const weights = u.clientWeights.element(client).toVar()
        const sum = vec3(0).toVar()
        for (let k = 0; k < 4; k++) {
          const w = weights.element(k)
          If(w.greaterThan(0), () => {
            sum.addAssign(stateRead.element(uint(probes4.element(k)).add(face)).xyz.mul(w))
          })
        }
        clientsWrite.element(t2).assign(vec4(sum, 0))
      })
    })()
      .computeKernel([WORKGROUP])
      .setName(`${NAME}.clients`)
    clients.dispatchSize = [1, 1, 1]

    // One name per kind, not per buffer: the name is in the WGSL, and the buffers' kernels are otherwise the same code,
    // which the device then compiles once
    this.#kernels = {
      init,
      clear,
      clearLit,
      direct,
      trees: nodeBuffers.map((buffer, b) => tree(buffer, b === 0 ? u.lit : u.active, 'tree')),
      tops: nodeBuffers.map((buffer) => top(buffer, 'top')),
      steps:
        nodeBuffers.length > 1
          ? [
              { node: stepKernel(nodeBuffers[0].read, nodeBuffers[1], 'step'), target: 1 },
              { node: stepKernel(nodeBuffers[1].read, nodeBuffers[2], 'step'), target: 2 },
              { node: stepKernel(nodeBuffers[2].read, nodeBuffers[1], 'step'), target: 1 },
            ]
          : [],
      gathers: nodeBuffers.map((buffer) => gather(buffer.read, 'gather')),
      clients,
    }
    let bytes = 0
    for (const a of Object.values(attributes)) bytes += a.array.byteLength
    for (const { size } of data.lattices) bytes += size * size * (this.#relief ? 16 : 8)
    this.#stats.gpuBytes = bytes
  }
}

// ======== CPU solve ========

function solveCPU(data, L, lightCount, { bounces, field, settings, margin, reach, region, share }) {
  const { receivers, patches, nodes, sectors, probes } = data
  const R = receivers.count
  const P = patches.count
  const Q = probes.count
  const S = sectors.count
  const N = Math.max(1, nodes.count)
  const u = unpacked(data)
  const reached = region ? reachedSectors(data, L, lightCount, reach) : new Uint8Array(S).fill(1)
  const lit = region ? reachedSectors(data, L, lightCount, margin, true) : reached
  let anyLit = false
  for (let s = 0; s < S; s++) if (lit[s]) anyLit = true
  if (!anyLit) reached.fill(0)
  const table = sectors.table
  const pg = patches.geometry
  const vis = new Float64Array((P + Q) * Math.max(1, lightCount))
  const source = new Float64Array(N * 3)
  const activePatch = new Uint8Array(P)
  const visibility = (ox, oy, oz, nx, ny, nz, surface, at, reach) => {
    if (!field) return 1
    const range = L[at + 3]
    if (range > 0 && Math.hypot(L[at] - ox, L[at + 1] - oy, L[at + 2] - oz) > reach) return 0
    const sx = surface ? ox + nx * settings.marchOffset : ox
    const sy = surface ? oy + ny * settings.marchOffset : oy
    const sz = surface ? oz + nz * settings.marchOffset : oz
    return marchCPU(field, settings, sx, sy, sz, nx, ny, nz, surface, L[at], L[at + 1], L[at + 2])
  }
  for (let s = 0; s < S; s++) {
    if (!reached[s]) continue
    const o = s * 12
    for (let p = table[o]; p < table[o] + table[o + 1]; p++) activePatch[p] = 1
    if (!lit[s]) continue
    for (let p = table[o]; p < table[o] + table[o + 1]; p++) {
      const cx = u.patchPosition[p * 3]
      const cy = u.patchPosition[p * 3 + 1]
      const cz = u.patchPosition[p * 3 + 2]
      const nx = u.patchNormal[p * 3]
      const ny = u.patchNormal[p * 3 + 1]
      const nz = u.patchNormal[p * 3 + 2]
      const radius = u.patchRadius[p]
      const first = pg[p * 8 + 4]
      const samples = pg[p * 8 + 5] & 0xff
      const E = [0, 0, 0]
      for (let l = 0; l < lightCount; l++) {
        const at = l * 16
        let sum = 0
        for (let k = 0; k < samples; k++) {
          const r = first + k
          sum += lightFactor(
            L,
            at,
            u.position[r * 3],
            u.position[r * 3 + 1],
            u.position[r * 3 + 2],
            u.normal[r * 3],
            u.normal[r * 3 + 1],
            u.normal[r * 3 + 2],
            radius,
          )
        }
        const factor = share ? share(l, p) : sum / Math.max(samples, 1)
        const v = share ? 1 : factor > 0 ? visibility(cx, cy, cz, nx, ny, nz, true, at, L[at + 3] + 2 * radius) : field ? 0 : 1
        vis[p * lightCount + l] = v
        for (let c = 0; c < 3; c++) E[c] += L[at + 4 + c] * factor * v
      }
      for (let c = 0; c < 3; c++) source[p * 3 + c] = E[c] * u.patchAlbedo[p * 3 + c]
    }
    for (let k = 0; k < table[o + 5]; k++) {
      const q = table[o + 4] + k
      const face = table[o + 2] + table[o + 3] + k * 6
      for (let l = 0; l < lightCount; l++) {
        const at = l * 16
        vis[(P + q) * lightCount + l] = visibility(
          u.position[face * 3],
          u.position[face * 3 + 1],
          u.position[face * 3 + 2],
          0,
          0,
          0,
          false,
          at,
          L[at + 3],
        )
      }
    }
  }
  const fillTree = (buffer) => {
    for (let rank = 0; rank < P - 1; rank++) {
      const left = nodes.children[rank * 2]
      const right = nodes.children[rank * 2 + 1]
      const w = nodes.leftWeight[rank]
      for (let c = 0; c < 3; c++) {
        buffer[(P + rank) * 3 + c] = w * buffer[left * 3 + c] + (1 - w) * buffer[right * 3 + c]
      }
    }
    return buffer
  }
  const gatherRow = (rows, start, end, buffer, out) => {
    out[0] = 0
    out[1] = 0
    out[2] = 0
    for (let i = start; i < end; i++) {
      const word = rows[i]
      const f = FRACTIONS[word & 0xff]
      const node = word >>> 8
      out[0] += f * buffer[node * 3]
      out[1] += f * buffer[node * 3 + 1]
      out[2] += f * buffer[node * 3 + 2]
    }
    return out
  }
  let current = fillTree(source)
  const gathered = [0, 0, 0]
  for (let b = 1; b < bounces; b++) {
    const next = new Float64Array(N * 3)
    for (let p = 0; p < P; p++) {
      if (!activePatch[p]) continue
      gatherRow(patches.rows, pg[p * 8 + 6], pg[p * 8 + 7], current, gathered)
      for (let c = 0; c < 3; c++) next[p * 3 + c] = source[p * 3 + c] + u.patchAlbedo[p * 3 + c] * gathered[c]
    }
    current = fillTree(next)
  }
  const out = new Float32Array(R * 4)
  const index = receivers.index
  const g = receivers.geometry
  for (let s = 0; s < S; s++) {
    if (!reached[s]) continue
    const o = s * 12
    for (let i = table[o + 2]; i < table[o + 2] + table[o + 11]; i++) {
      gatherRow(receivers.entries, index[i * 4], index[i * 4 + 1], current, gathered)
      const room = u.room[i]
      const scale = room < data.lattices.length ? data.bounceScale[room] : 1
      const E = [gathered[0] * scale, gathered[1] * scale, gathered[2] * scale]
      const word = g[i * 4 + 3]
      const item = word & PROBE_FLAG ? (word & 0x7fffffff) + P : word
      const px = u.position[i * 3]
      const py = u.position[i * 3 + 1]
      const pz = u.position[i * 3 + 2]
      let fade = 0
      for (let l = 0; l < lightCount; l++) {
        const at = l * 16
        const range = L[at + 3]
        const d = Math.hypot(L[at] - px, L[at + 1] - py, L[at + 2] - pz)
        fade = Math.max(fade, fadeOf(d, range, margin, reach))
        const share = L[at + 13]
        if (share > 0) {
          const factor = lightFactor(L, at, px, py, pz, u.normal[i * 3], u.normal[i * 3 + 1], u.normal[i * 3 + 2], 0)
          const v = vis[item * lightCount + l]
          for (let c = 0; c < 3; c++) E[c] += L[at + 4 + c] * factor * v * share
        }
      }
      const at = receivers.input[i] * 4
      out[at] = E[0] * fade
      out[at + 1] = E[1] * fade
      out[at + 2] = E[2] * fade
      out[at + 3] = fade
    }
  }
  return { receivers: out, patches: Float32Array.from(current.subarray(0, P * 3)) }
}

// Destroys a storage attribute's GPU buffer (V1's freeAttribute)
function freeAttribute(renderer, attribute) {
  const { backend } = renderer
  if (!backend.has(attribute) || backend.get(attribute).buffer === undefined) return
  if (renderer._attributes?.has(attribute)) {
    renderer._attributes.delete(attribute)
  } else {
    backend.destroyAttribute(attribute)
    renderer.info.destroyAttribute(attribute)
  }
}
