// Loads two rooms of the game with a sun outside their window, and the baked transfer of its bounced light:
//   const set = await loadSet(new URL('rooms.glb', import.meta.url), new URL('rooms.transfer', import.meta.url))
//   scene.add(set.scene, set.sun, set.sun.target)
//   for (const mesh of set.lit) mesh.material.lightMapNode = set.irradiance // the bounced light, as three's irradiance
//   await set.compileAsync(renderer)
//   set.turn(20, 24) // the sun, in degrees: round from straight out of the window, and above the deck
//   set.update(renderer) // before each render: it computes only when the sun moved
import * as THREE from 'three/webgpu'
import { Fn, attribute, float, normalWorldGeometry, positionWorld, reference, texture, uniform, varying, vec2 } from 'three/tsl'
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js'
import { MeshoptDecoder } from 'three/addons/libs/meshopt_decoder.module.js'
import { DirectionalPatchLight } from './lib/DirectionalPatchLight.js'
import { decodePrecomputedRadiosity } from './lib/PrecomputedRadiosityCodec.js'
import { PrecomputedRadiosityV2 } from './lib/PrecomputedRadiosityV2.js'

// The hole in the hull the sun enters by: its plane, its middle and half its size
const WINDOW = new THREE.Vector3(5.27, 1.33, 0.08)
const HALF_WINDOW = [0.83, 1.18]
const BORDER = 0.06 // around it in the shadow map (m)
const BIAS = 0.006 // how far off a surface its shadow is looked up (m)
const SOFTNESS = 1.5 // between a shadow's lookups, in texels
const DEPTH = 15 // the sun reaches no farther from the window
// The sky's distance, and the sun's height painted on it
const SKY_RADIUS = 40
const SKY_SUN = 24
const RADIANS = Math.PI / 180

// The two rooms, lit by nothing: what light reaches (`lit`), and the sky outside on a pivot at the window
export async function loadRooms(model) {
  const { scene } = await new GLTFLoader().setMeshoptDecoder(MeshoptDecoder).loadAsync(String(model))
  const lit = []
  let sky
  scene.traverse((mesh) => {
    if (!mesh.isMesh) return
    const { material } = mesh
    // The sky glows and is lit by nothing
    if (material.name === 'View') {
      sky = mesh
      return
    }
    // Meshes without a texture have the lightmap's coordinates as their only uv
    if (!mesh.geometry.attributes.uv1) mesh.geometry.setAttribute('uv1', mesh.geometry.attributes.uv)
    mesh.castShadow = mesh.receiveShadow = true
    // The walls are single sheets: light must be stopped by either side
    material.shadowSide = THREE.DoubleSide
    lit.push(mesh)
  })
  // Its own transform unpacks its vertices: it is placed by a parent
  const skyPivot = new THREE.Group()
  sky.parent.add(skyPivot)
  skyPivot.add(sky)
  skyPivot.position.copy(WINDOW)
  skyPivot.scale.setScalar(SKY_RADIUS)
  sky.frustumCulled = false
  scene.updateMatrixWorld(true)
  return { scene, lit, sky, skyPivot }
}

export async function loadSet(model, transferFile, options = {}) {
  let transferBytes
  const [{ scene, lit, sky, skyPivot }, data] = await Promise.all([
    loadRooms(model),
    fetch(transferFile).then(async (response) => {
      if (!response.ok) throw new Error(`${transferFile}: ${response.status}`)
      const bytes = new Uint8Array(await response.arrayBuffer())
      transferBytes = bytes.length
      // The site's build bundles no worker
      return decodePrecomputedRadiosity(bytes, { worker: false })
    }),
  ])
  // Multisampling extrapolates a position past a triangle's edge, out of its shadow: read at the centroid, it stays in
  const centroid = varying(positionWorld, 'centroidWorld')
  centroid.setInterpolation(THREE.InterpolationSamplingType.PERSPECTIVE, THREE.InterpolationSamplingMode.CENTROID)
  const lift = varying(normalWorldGeometry, 'centroidNormal')
  // The shadow map covers just the beam. What is beside it reads the map's border, which the hull shades.
  const beam = { right: uniform(new THREE.Vector3()), up: uniform(new THREE.Vector3()), toSun: uniform(new THREE.Vector3()), low: uniform(new THREE.Vector2()), high: uniform(new THREE.Vector2()) }
  const shadowPosition = Fn(() => {
    // Lifted off the surface itself, not off its normal map: a rough cloth's shadow keeps a clean edge
    const lifted = centroid.add(lift.mul(BIAS))
    const from = lifted.sub(uniform(WINDOW))
    const at = vec2(from.dot(beam.right), from.dot(beam.up)).toVar()
    const by = at.clamp(beam.low, beam.high).sub(at).toVar()
    // and stands behind it, wherever it is
    const behind = by.abs().dot(vec2(1)).greaterThan(0).select(2, 0)
    return lifted.add(beam.right.mul(by.x)).add(beam.up.mul(by.y)).sub(beam.toSun.mul(behind))
  })()
  for (const { material } of lit) material.receivedShadowPositionNode = shadowPosition

  // The hull widened around the window, so that the beam's whole border is in its shadow
  const frame = visor()
  scene.add(frame)

  const sun = new THREE.DirectionalLight(new THREE.Color(1, 0.95, 0.88), 12)
  sun.name = 'sun'
  sun.castShadow = true
  sun.shadow.mapSize.set(2048, 2048)
  sun.shadow.filterNode = evenShadow
  Object.assign(sun.shadow.camera, { near: 0, far: DEPTH + 3 })
  sun.target.position.copy(WINDOW)
  sun.target.updateMatrixWorld()

  // The sun's own view, down the beam
  const view = new THREE.OrthographicCamera(-1, 1, 1, -1, 0, DEPTH + 3)
  view.coordinateSystem = THREE.WebGPUCoordinateSystem
  const patchLight = new DirectionalPatchLight([...lit, frame], data)
  const transfer = new PrecomputedRadiosityV2(data, {
    name: 'rooms',
    bounces: 4,
    reach: Infinity,
    moveThreshold: 0.0005,
    intensityThreshold: 0.001,
    patchLight,
    relief: true,
    ...options,
  })
  // The sun's view and its shadow map, fitted to the window seen from the sun
  const corner = new THREE.Vector3()
  function aim() {
    view.position.copy(sun.position)
    view.lookAt(WINDOW)
    view.updateMatrixWorld()
    beam.right.value.setFromMatrixColumn(view.matrixWorld, 0)
    beam.up.value.setFromMatrixColumn(view.matrixWorld, 1)
    beam.toSun.value.setFromMatrixColumn(view.matrixWorld, 2)
    let across = 0
    let up = 0
    for (const z of [-1, 1]) {
      corner.set(0, HALF_WINDOW[0], z * HALF_WINDOW[1])
      across = Math.max(across, Math.abs(corner.dot(beam.right.value)))
      up = Math.max(up, Math.abs(corner.dot(beam.up.value)))
    }
    beam.high.value.set(across + BORDER / 2, up + BORDER / 2)
    beam.low.value.copy(beam.high.value).negate()
    for (const camera of [view, sun.shadow.camera]) {
      Object.assign(camera, { left: -across - BORDER, right: across + BORDER, top: up + BORDER, bottom: -up - BORDER })
      camera.updateProjectionMatrix()
    }
  }

  // What the transfer bounces: kept apart from the light's own, so a view can leave the direct light out
  const set = {
    scene,
    lit,
    frame,
    sky,
    sun,
    transfer,
    data,
    transferBytes,
    intensity: sun.intensity,
    irradiance: transfer.irradianceNode(0, { uv: attribute('uv1', 'vec2') }),
    turn(azimuth, elevation) {
      const a = azimuth * RADIANS
      const e = elevation * RADIANS
      sun.position.set(Math.cos(e) * Math.cos(a), Math.sin(e), Math.cos(e) * Math.sin(a)).multiplyScalar(3).add(WINDOW)
      sun.updateMatrixWorld()
      aim()
      // The sky turns with the sun: round the deck's vertical, then up or down across it
      skyPivot.rotation.set(0, -a, (elevation - SKY_SUN) * RADIANS, 'YZX')
      moved = true
    },
    async compileAsync(renderer) {
      await patchLight.compileAsync(renderer, view)
      await transfer.compileAsync(renderer)
    },
    update(renderer) {
      if (moved) patchLight.update(renderer, view)
      moved = false
      return transfer.update(renderer)
    },
    // The transfer's textures and buffers, and the count of the light it starts from
    get gpuBytes() {
      return transfer.stats.gpuBytes + patchLight.gpuBytes
    },
    dispose() {
      patchLight.dispose()
      transfer.dispose()
    },
  }
  let moved = true
  transfer.addLight(sun, { intensity: () => set.intensity })
  set.turn(0, SKY_SUN)
  return set
}

// A frame around the window in the hull's plane, facing out: from inside nothing sees it
function visor() {
  const shape = new THREE.Shape([[-4, -4], [4, -4], [4, 4], [-4, 4]].map((p) => new THREE.Vector2(...p)))
  const [y, z] = HALF_WINDOW
  shape.holes.push(new THREE.Path([[-z, -y], [-z, y], [z, y], [z, -y]].map((p) => new THREE.Vector2(...p))))
  const mesh = new THREE.Mesh(new THREE.ShapeGeometry(shape), new THREE.MeshBasicNodeMaterial({ name: 'visor', shadowSide: THREE.DoubleSide }))
  mesh.name = 'visor'
  mesh.castShadow = true
  mesh.position.copy(WINDOW)
  mesh.rotation.y = Math.PI / 2
  mesh.updateMatrixWorld()
  return mesh
}

// A shadow's edge without grain: 16 filtered lookups on an even grid, the same for every pixel
const evenShadow = Fn(({ depthTexture, shadowCoord, shadow }) => {
  const step = float(SOFTNESS).div(reference('mapSize', 'vec2', shadow))
  let sum = float(0)
  for (let y = -1.5; y <= 1.5; y++) for (let x = -1.5; x <= 1.5; x++) sum = sum.add(texture(depthTexture, shadowCoord.xy.add(step.mul(vec2(x, y)))).compare(shadowCoord.z))
  return sum.div(16)
})
