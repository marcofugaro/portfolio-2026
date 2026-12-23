// textureBSpline: a texture read through the cubic B-spline of its texels (level 0), for smooth lookups of a coarse
// grid such as a lightmap lattice: no texel staircase, and C² across texels.
//
//   const lightmap = textureBSpline(lightTexture, uv(2)) // vec4: 4 hardware-bilinear fetches
//   const exact = textureBSpline(lightTexture, uv(2), { taps: 16 }) // vec4: 16 texel loads, no filter precision loss
//
// `taps: 4` folds each axis's four cubic weights into two bilinear fetches (Sigg & Hadwiger, GPU Gems 2 ch. 20): it
// needs a linear filter. `taps: 16` loads the 4 × 4 texels and weighs them in the shader, with indices clamped to the
// texture. Both read the same footprint, so they agree up to the hardware's sub-texel weight precision (often 8 bits).
// The texture needs no mips (they bleed across atlas charts) and ClampToEdge wrapping. Linear weights keep any
// premultiplied pair linear, so a ratio such as Σw·(x·v) / Σw·v stays exact. See textureBSpline.md.
import { LinearFilter } from 'three/webgpu'
import { float, ivec2, nodeObject, texture, textureLoad, uv, vec2, vec4 } from 'three/tsl'

const OPTIONS = ['taps']
const TAPS = [4, 16]

/** The cubic B-spline of `tex` at `uvNode`, level 0: a vec4 node. `tex` is a Texture (or a texture node). */
export function textureBSpline(tex, uvNode = uv(), options = {}) {
  for (const key of Object.keys(options)) {
    if (!OPTIONS.includes(key)) console.warn(`textureBSpline: unknown option "${key}". Options: ${OPTIONS.join(', ')}.`)
  }
  const { taps = 4 } = options
  if (!TAPS.includes(taps)) throw new TypeError(`textureBSpline: taps is 4 or 16, not ${taps}.`)
  const map = tex?.isNode ? tex.value : tex
  const width = map?.image?.width
  const height = map?.image?.height
  if (!(width > 0 && height > 0)) throw new TypeError('textureBSpline: the texture needs an image with a size.')
  if (taps === 4 && (map.magFilter !== LinearFilter || map.minFilter !== LinearFilter)) {
    console.warn(`textureBSpline: "${map.name}" needs LinearFilter for taps: 4.`)
  }
  const size = vec2(width, height)
  const at = vec2(nodeObject(uvNode)).mul(size).sub(0.5).toVar()
  const base = at.floor().toVar()
  const f = at.sub(base).toVar()
  const f2 = f.mul(f)
  const f3 = f2.mul(f)
  const g = float(1).sub(f)
  // the cubic B-spline's weights per axis
  const w0 = g.mul(g).mul(g).div(6).toVar()
  const w1 = f3.mul(3).sub(f2.mul(6)).add(4).div(6).toVar()
  const w2 = f3.mul(-3).add(f2.mul(3)).add(f.mul(3)).add(1).div(6).toVar()
  const w3 = f3.div(6).toVar()
  if (taps === 4) {
    // per axis, two fetches between texels −1, 0 and 1, 2 at the offsets that give their weights' ratios
    const s0 = w0.add(w1).toVar()
    const s1 = w2.add(w3).toVar()
    const o0 = w1.div(s0).sub(1)
    const o1 = w3.div(s1).add(1)
    const centre = base.add(0.5)
    const p0 = centre.add(o0).div(size).toVar()
    const p1 = centre.add(o1).div(size).toVar()
    const fetch = (x, y) => texture(map, vec2(x, y)).level(0)
    return fetch(p0.x, p0.y)
      .mul(s0.x.mul(s0.y))
      .add(fetch(p1.x, p0.y).mul(s1.x.mul(s0.y)))
      .add(fetch(p0.x, p1.y).mul(s0.x.mul(s1.y)))
      .add(fetch(p1.x, p1.y).mul(s1.x.mul(s1.y)))
  }
  const wx = [w0.x, w1.x, w2.x, w3.x]
  const wy = [w0.y, w1.y, w2.y, w3.y]
  // an expression, not an accumulator: it builds outside a Fn too
  const xs = wx.map((_, i) => base.x.add(i - 1).clamp(0, width - 1).toInt().toVar())
  let sum = null
  for (let j = 0; j < 4; j++) {
    const y = base.y.add(j - 1).clamp(0, height - 1).toInt().toVar()
    let row = null
    for (let i = 0; i < 4; i++) {
      const tap = textureLoad(map, ivec2(xs[i], y)).mul(wx[i])
      row = row ? row.add(tap) : tap
    }
    sum = sum ? sum.add(row.mul(wy[j])) : row.mul(wy[j])
  }
  return vec4(sum)
}
