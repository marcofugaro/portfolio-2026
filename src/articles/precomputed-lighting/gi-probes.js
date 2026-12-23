// The same two rooms' bounced light from three's LightProbeGrid, filled again as the sun moves by its voxel baker, the
// quickest of three's ways for a single sun: it traces rays from every probe through a voxel copy of the rooms.
//   const probes = new SunProbes(set)
//   for (const mesh of set.lit) mesh.material.lightMapNode = probes.irradiance
//   probes.update(renderer) // before each render: it traces only when the sun moved
import * as THREE from 'three/webgpu'
import { normalWorld, positionWorld, texture3D, uniform, vec3 } from 'three/tsl'
import { LightProbeGrid } from 'three/addons/lighting/LightProbeGrid.js'
import { LightProbeGridVoxelBaker } from 'three/addons/lighting/LightProbeGridVoxelBaker.js'
import { evaluateGridIrradiance } from 'three/addons/tsl/lighting/LightProbeGridNode.js'

const ROOMS = new THREE.Box3(new THREE.Vector3(-5, 0, -2.7), new THREE.Vector3(5.25, 2.7, 3.1))
// Points in the air of both rooms: a probe that can't be reached from them takes its neighbours' light
const AIR = [
  [1, 1.5, 1.4],
  [-2, 1.5, 1.4],
]

export class SunProbes {
  #set
  #live
  #back
  #baker
  #world = new THREE.Scene()
  #sun
  #all
  #slices = 1
  #steps = 0 // of a fill, one a layer of probes a bounce
  #last = new THREE.Vector3()

  constructor(set, { probes = [14, 4, 8], voxelSize = 0.05, rays = 512, bounces = 4 } = {}) {
    this.#set = set
    // Filled in `back`, read from `live` once all its bounces are in
    const size = ROOMS.getSize(new THREE.Vector3())
    ;[this.#live, this.#back] = [0, 1].map(() => {
      const grid = new LightProbeGrid(...size, ...probes)
      ROOMS.getCenter(grid.position)
      grid.updateBoundingBox()
      return grid
    })
    // Its first pass is the first bounce
    this.#baker = new LightProbeGridVoxelBaker(this.#back, { voxelSize, rays, bounces: bounces - 1, layersPerFrame: 1, seeds: AIR })
    // The screens light nothing, on either side
    const glow = new Map(set.lit.map(({ material }) => [material, material.emissiveIntensity]))
    for (const material of glow.keys()) material.emissiveIntensity = 0
    this.#baker.voxelizeScene(set.scene, { exclude: new Set([set.sky]) })
    for (const [material, intensity] of glow) material.emissiveIntensity = intensity

    this.#sun = new THREE.DirectionalLight(set.sun.color, set.intensity)
    this.#sun.castShadow = true
    this.#world.add(this.#sun, this.#sun.target)
    this.steps = probes[1] * bounces
    this.count = probes[0] * probes[1] * probes[2]
    const { width, height, depth } = this.#back.texture.image
    this.#all = new THREE.Box3(new THREE.Vector3(), new THREE.Vector3(width, height, depth))
    this.irradiance = this.at(positionWorld, normalWorld)
  }

  /** LightProbeGrid's own lookup, half a cell off the surface, as a node a material can use in place of its light. */
  at(position, normal) {
    const { boundingBox, resolution, texture } = this.#live
    const probes = uniform(resolution)
    const size = uniform(boundingBox.getSize(new THREE.Vector3()))
    const half = vec3(0.5).div(probes)
    const uvw = position.add(normal.mul(size).div(probes).mul(0.5)).sub(uniform(boundingBox.min)).div(size)
    return evaluateGridIrradiance(texture3D(texture), uvw.clamp(half, half.oneMinus()), probes, normal)
  }

  /** The frames a fill is spread over. */
  get slices() {
    return this.#slices
  }
  set slices(n) {
    this.#slices = Math.min(Math.max(n, 1), this.steps)
    this.#steps = 0
    this.#last.set(0, 0, 0)
  }

  /** The oldest sun the probes can show, in frames: a fill's start to the end of the next. */
  get behind() {
    return 2 * (this.#slices - 1)
  }

  get settled() {
    return !this.#steps && this.#set.sun.position.equals(this.#last)
  }

  /** One frame's share of a fill. */
  update(renderer) {
    if (this.settled) return
    if (!this.#steps) {
      // The sun stands still during a fill, or its probes would disagree
      this.#last.copy(this.#set.sun.position)
      this.#sun.position.copy(this.#last)
      this.#sun.target.position.copy(this.#set.sun.target.position)
      this.#baker.startBake(renderer, this.#world)
    }
    const share = Math.ceil(this.steps / this.#slices)
    for (let i = 0; i < share && this.#steps < this.steps; i++, this.#steps++) this.#baker.step(renderer)
    if (this.#steps < this.steps) return
    this.#steps = 0
    renderer.copyTextureToTexture(this.#back.texture, this.#live.texture, this.#all)
  }

  dispose() {
    for (const each of [this.#live, this.#back, this.#baker, this.#sun]) each.dispose()
  }
}
