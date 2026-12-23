// The same two rooms' bounced light from three's voxel GI (VXGI): the rooms as voxels that hold the light they
// reflect, and cones traced through them from every pixel.
//   const voxels = new SunVoxels(set)
//   for (const mesh of set.lit) mesh.material.lightMapNode = voxels.irradiance
//   voxels.update(renderer) // before each render: it lights the voxels only when the sun moved
// VXGINode traces the same cones from a depth and normal pass, with noise for TRAA to average. Traced in the materials
// instead, they start from the surface itself and need no noise, so the picture's multisampling still holds.
import * as THREE from 'three/webgpu'
import { Fn, Loop, cross, float, normalWorld, normalize, positionWorld, vec3 } from 'three/tsl'
import { VXGIVolume } from 'three/addons/lighting/vxgi/VXGIVolume.js'
import { createConeTracer } from 'three/addons/lighting/vxgi/VXGIConeTracer.js'

const ROOMS = new THREE.Box3(new THREE.Vector3(-5, 0, -2.7), new THREE.Vector3(5.25, 2.7, 3.1))
const MIDDLE = ROOMS.getCenter(new THREE.Vector3())
const OUTSIDE = 0.6 // how far towards the sun the frame around the window stands, past all of the hull (m)
const CONE = Math.PI / 3 // how wide each cone is, and how far the ring leans from the normal
const REACH = ROOMS.getSize(new THREE.Vector3()).length() / 2 + 0.1

export class SunVoxels {
  #set
  #volume
  #world = new THREE.Scene()
  #casters = new THREE.Scene()
  #sun
  #frame
  #view
  #last = new THREE.Vector3()

  constructor(set, { resolution = 128, bounces = 4, stepScale = 1, shadowSize = 1024 } = {}) {
    this.#set = set
    const volume = (this.#volume = new VXGIVolume(resolution))
    volume.bounds.copy(ROOMS)
    // The cones a pixel traces are the last bounce, and the lit voxels the first
    volume.bounces = bounces - 1
    volume.directionalRadiance = true
    volume.stepScale.value = stepScale

    const place = (scene, mesh, material) => {
      const copy = new THREE.Mesh(mesh.geometry, material)
      copy.matrixAutoUpdate = false
      copy.matrix.copy(mesh.matrixWorld)
      copy.matrixWorldNeedsUpdate = true
      scene.add(copy)
      return copy
    }
    for (const mesh of set.lit) place(this.#world, mesh, mesh.material)

    // Its sun, with a shadow map over both rooms: a voxel outside the map would count as lit
    const depth = new THREE.MeshBasicNodeMaterial({ side: THREE.DoubleSide, colorWrite: false })
    for (const mesh of set.lit) place(this.#casters, mesh, depth)
    this.#frame = place(this.#casters, set.frame, depth)
    // From behind the frame's farthest corner
    this.#view = new THREE.OrthographicCamera(-REACH, REACH, REACH, -REACH, -4, 2 * REACH)
    this.#view.coordinateSystem = THREE.WebGPUCoordinateSystem
    this.#view.updateProjectionMatrix()
    this.#sun = new THREE.DirectionalLight(set.sun.color, set.intensity)
    this.#sun.castShadow = true
    const { shadow } = this.#sun
    shadow.map = new THREE.RenderTarget(shadowSize, shadowSize)
    shadow.map.depthTexture = new THREE.DepthTexture(shadowSize, shadowSize)
    shadow.camera = this.#view
    shadow.bias = 0.0005
    this.#world.add(this.#sun, this.#sun.target)

    this.irradiance = Fn(() => this.at(positionWorld, normalWorld))()
  }

  /** The light around a point on a surface, from one cone along its normal and a ring of five. Call it within an `Fn`. */
  at(position, normal) {
    const volume = this.#volume
    const trace = createConeTracer(volume, { radianceNode: volume.radianceNode, directionalNode: volume.directionalNode })
    const origin = position.add(normal.mul(volume.voxelSizeNode.mul(1.5))).toConst()
    // Askew, so the ring turns smoothly with a normal map on every floor and wall
    const tangent = normalize(cross(normal, vec3(0.36, 0.48, 0.8))).toConst()
    const bitangent = cross(normal, tangent).toConst()
    const light = vec3(0).toVar()
    Loop(6, ({ i }) => {
      const angle = float(i).mul((2 * Math.PI) / 5)
      const ring = tangent.mul(angle.cos()).add(bitangent.mul(angle.sin())).mul(Math.sin(CONE))
      const along = i.equal(5).select(normal, normal.mul(Math.cos(CONE)).add(ring)).toConst()
      const { color } = trace(origin, along, float(Math.tan(CONE / 2)), volume.traceDistanceNode)
      light.addAssign(color.mul(i.equal(5).select(1 / 4, 3 / 20)))
    })
    return light.mul(Math.PI)
  }

  /** The voxels, lit again if the sun moved. */
  update(renderer) {
    const { sun } = this.#set
    if (sun.position.equals(this.#last)) return
    this.#last.copy(sun.position)
    const from = this.#sun.position.subVectors(sun.position, sun.target.position).setLength(REACH)
    // Moved along the light, the frame lets the same beam in, and shades the hull's outside, which would leak through
    this.#frame.matrix.copy(this.#set.frame.matrixWorld).setPosition(from.clone().setLength(OUTSIDE).add(this.#set.frame.position))
    this.#frame.matrixWorldNeedsUpdate = true
    from.add(MIDDLE)
    this.#sun.target.position.copy(MIDDLE)
    this.#view.position.copy(from)
    this.#view.lookAt(MIDDLE)
    this.#view.updateMatrixWorld()

    const target = renderer.getRenderTarget()
    renderer.setRenderTarget(this.#sun.shadow.map)
    renderer.render(this.#casters, this.#view)
    renderer.setRenderTarget(target)
    // From the world to the map, 0 to 1 across, up and deep
    const { matrix } = this.#sun.shadow
    matrix.set(0.5, 0, 0, 0.5, 0, 0.5, 0, 0.5, 0, 0, 1, 0, 0, 0, 0, 1)
    matrix.multiply(this.#view.projectionMatrix).multiply(this.#view.matrixWorldInverse)

    const volume = this.#volume
    if (!volume.needsUpdate) return volume.update(renderer, this.#world)
    // The screens light nothing, on either side
    const glow = new Map(this.#set.lit.map(({ material }) => [material, material.emissiveIntensity]))
    for (const material of glow.keys()) material.emissiveIntensity = 0
    volume.update(renderer, this.#world)
    for (const [material, intensity] of glow) material.emissiveIntensity = intensity
  }

  dispose() {
    this.#volume.dispose()
    this.#sun.dispose()
  }
}
