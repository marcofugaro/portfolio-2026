/**
 * DirectionalPatchLight: how much of a directional light lands on each of PrecomputedRadiosityV2's patches. The set is
 * drawn from the light, every pixel holding the patch it falls on, and a compute pass counts each patch's pixels. A
 * pixel is a fixed bit of the beam, so the count is the patch's light: shadowed, foreshortened and antialiased by its
 * many pixels, it changes smoothly as the light turns.
 *
 *   const patchLight = new DirectionalPatchLight(meshes, data, { size: 512 })
 *   const transfer = new PrecomputedRadiosityV2(data, { patchLight })
 *   patchLight.update(renderer, camera) // after the light turned, before transfer.update()
 *
 * `meshes` are drawn at the matrixWorld they have now, those without a `uv1` only to cast shadows; the
 * OrthographicCamera looks along the light and covers all it reaches.
 */
import {
  DataTexture,
  DoubleSide,
  FloatType,
  Mesh,
  MeshBasicNodeMaterial,
  NearestFilter,
  NoBlending,
  RedFormat,
  RenderTarget,
  Scene,
  StorageBufferAttribute,
} from 'three/webgpu'
import { Fn, If, atomicAdd, atomicStore, attribute, frontFacing, globalId, instanceIndex, int, ivec2, storage, texture, uint, uniform, vec4 } from 'three/tsl'

/** Each texel's patch + 1, or 0: a texel no receiver writes takes a neighbour's. */
export function patchTexels({ receivers, lattices: [{ size }] }) {
  const { geometry, index, entries, surfaceCount } = receivers
  const own = new Float32Array(size * size)
  for (let r = 0; r < surfaceCount; r++) {
    for (let k = index[4 * r + 2]; k < index[4 * r + 3]; k++) own[entries[k]] = geometry[4 * r + 3] + 1
  }
  const all = own.slice()
  for (let i = 0; i < own.length; i++) {
    if (own[i]) continue
    for (const by of [-1, 1, -size, size, -size - 1, 1 - size, size - 1, size + 1]) all[i] ||= own[i + by] ?? 0
  }
  return all
}

export class DirectionalPatchLight {
  isDirectionalPatchLight = true
  /** The pixels of light on each patch. */
  counts
  /** A pixel's share of the beam (m²). */
  pixelArea = uniform(0)

  #scene = new Scene()
  #target
  #patches
  #materials
  #kernels

  constructor(meshes, data, { size = 512 } = {}) {
    const lattice = data.lattices[0].size
    this.#patches = new DataTexture(patchTexels(data), lattice, lattice, RedFormat, FloatType)
    this.#patches.name = 'Patch of each lightmap texel'
    this.#patches.needsUpdate = true
    const patch = texture(this.#patches).load(ivec2(attribute('uv1', 'vec2').mul(lattice).clamp(0, lattice - 1))).x
    // A back stops the light and bounces none
    const make = (name, value) =>
      Object.assign(new MeshBasicNodeMaterial({ name, side: DoubleSide, blending: NoBlending }), { fragmentNode: vec4(value, 0, 0, 1) })
    const lit = make('Patches from the light', frontFacing.select(patch, 0))
    const dark = make('Shadow casters from the light', 0)
    this.#materials = [lit, dark]
    this.#target = new RenderTarget(size, size, { format: RedFormat, type: FloatType, minFilter: NearestFilter, magFilter: NearestFilter })
    this.#target.texture.name = 'Patches from the light'
    for (const mesh of meshes) {
      const copy = new Mesh(mesh.geometry, mesh.geometry.attributes.uv1 ? lit : dark)
      copy.name = mesh.name
      copy.matrixAutoUpdate = false
      copy.matrix.copy(mesh.matrixWorld)
      this.#scene.add(copy)
    }

    const P = data.patches.count
    this.counts = new StorageBufferAttribute(new Uint32Array(P), 1)
    this.counts.name = 'Light on each patch'
    const counts = storage(this.counts, 'uint', P).toAtomic()
    const drawn = texture(this.#target.texture)
    this.#kernels = [
      Fn(() => {
        atomicStore(counts.element(instanceIndex), uint(0))
      })()
        .compute(P)
        .setName('DirectionalPatchLight.clear'),
      Fn(() => {
        const id = uint(drawn.load(ivec2(int(globalId.x), int(globalId.y))).x).toVar()
        If(id.greaterThan(0), () => {
          atomicAdd(counts.element(id.sub(1)), uint(1))
        })
      })()
        .computeKernel([8, 8])
        .setName('DirectionalPatchLight.count'),
    ]
    this.#kernels[1].dispatchSize = [Math.ceil(size / 8), Math.ceil(size / 8), 1]
  }

  /** Bytes on the GPU: the picture with its depth, the patch of each texel, the counts. */
  get gpuBytes() {
    return 8 * this.#target.width ** 2 + 4 * this.#patches.image.width ** 2 + 4 * this.counts.count
  }

  async compileAsync(renderer, camera) {
    const last = renderer.getRenderTarget()
    renderer.setRenderTarget(this.#target)
    await renderer.compileAsync(this.#scene, camera)
    renderer.setRenderTarget(last)
  }

  update(renderer, camera) {
    this.pixelArea.value = ((camera.right - camera.left) * (camera.top - camera.bottom)) / this.#target.width ** 2
    const last = renderer.getRenderTarget()
    renderer.setRenderTarget(this.#target)
    renderer.render(this.#scene, camera)
    renderer.setRenderTarget(last)
    renderer.compute(this.#kernels)
  }

  dispose() {
    this.#target.dispose()
    this.#patches.dispose()
    for (const each of [...this.#materials, ...this.#kernels]) each.dispose()
  }
}
