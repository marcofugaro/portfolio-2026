// The same two rooms by their own lamps, on three circuits. One line divides the picture: left of it the bounced light
// is one lightmap, baked with every lamp on; right of it, one layer per circuit, added at the lamps' live levels. The
// lamps' direct light is the same on both sides.
import * as THREE from 'three/webgpu'
import { Fn, If, attribute, ivec2, output, pass, screenCoordinate, screenUV, textureLoad, uniform, vec3, vec4 } from 'three/tsl'
import { bloom } from 'three/addons/tsl/display/BloomNode.js'
import { DECK, createRenderer, divider, follow, panel } from '../../../src/articles/precomputed-lighting/common.js'
import { LAMPS, PENUMBRA } from '../../../src/articles/precomputed-lighting/deck-lamps.js'
import { loadRooms } from '../../../src/articles/precomputed-lighting/gi-set.js'
import { PrecomputedRadiosityV2 } from '../../../src/articles/precomputed-lighting/lib/PrecomputedRadiosityV2.js'

const ROOMS = new URL('rooms.glb', import.meta.url)
const LAYERS = new URL('rooms.layers', import.meta.url)

const EXPOSURE = { full: 2.6, indirect: 4.5 }
const VIEW = [[4.55, 1.5, 1.55], [0, 1.12, -0.75]]
const WARM = [1, 0.76, 0.5]
const RED = [1, 0.012, 0.006]
// What feeds the ship: each circuit's colour and candela, in the order of LAMPS
const POWER = {
  normal: [[WARM, 26], [WARM, 14], [[1, 0.62, 0.32], 7]],
  alarm: [[RED, 36], [RED, 26], [[1, 0.62, 0.32], 1]],
  failure: [[WARM, 0], [WARM, 0], [[1, 0.62, 0.32], 7]],
}
const DEN = 1 // the circuit read on its own rather than folded, so its flashes cost one uniform
const EASE = 6 // how fast the lamps change over, per second

// The alarm: snaps on, holds, then dies away to almost nothing. Red flashes stay well under 3 a second, the limit for
// photosensitive viewers.
const PERIOD = 0.8
const pulse = (t) => {
  const s = t % PERIOD
  return 0.03 + 0.97 * Math.min(1, s / 0.05) * Math.exp(-14 * Math.max(0, s - 0.24))
}

// The baked layers as textures of (irradiance × weight, weight), each lit by 1 cd of white
async function loadLayers(url) {
  const response = await fetch(url)
  if (!response.ok) throw new Error(`${url}: ${response.status}`)
  const file = await response.arrayBuffer()
  const data = await new Response(new Blob([file]).stream().pipeThrough(new DecompressionStream('gzip'))).arrayBuffer()
  const [size, receivers, count] = new Uint32Array(data, 0, 3)
  const map = new Uint16Array(data, 12, size * size)
  const weights = new Uint16Array(data, 12 + 2 * map.length, receivers)
  const light = new Uint16Array(data, 12 + 2 * (map.length + receivers), 3 * count * receivers)
  const { fromHalfFloat, toHalfFloat } = THREE.DataUtils
  const layers = Array.from({ length: count }, (_, l) => {
    const texels = new Uint16Array(4 * size * size)
    let receiver = 0
    for (let i = 0; i < map.length; i++) {
      receiver = (receiver + map[i]) & 0xffff
      if (!receiver) continue
      const weight = fromHalfFloat(weights[receiver - 1])
      for (let c = 0; c < 3; c++) texels[4 * i + c] = toHalfFloat(weight * fromHalfFloat(light[(3 * l + c) * receivers + receiver - 1]))
      texels[4 * i + 3] = weights[receiver - 1]
    }
    const texture = new THREE.DataTexture(texels, size, size, THREE.RGBAFormat, THREE.HalfFloatType)
    Object.assign(texture, { name: `${LAMPS[l].name} layer`, minFilter: THREE.LinearFilter, magFilter: THREE.LinearFilter, needsUpdate: true })
    return texture
  })
  return { layers, size, bytes: file.byteLength }
}

export default async function ({ canvas, stage }) {
  const renderer = await createRenderer(canvas)
  renderer.toneMapping = THREE.AgXToneMapping
  renderer.shadowMap.enabled = true
  const queue = renderer.backend.device.queue
  const scene = new THREE.Scene()
  scene.background = new THREE.Color(DECK)
  const camera = new THREE.PerspectiveCamera(60, 16 / 9, 0.05, 60)

  const [rooms, { layers, size, bytes }] = await Promise.all([loadRooms(ROOMS), loadLayers(LAYERS)])
  scene.add(rooms.scene)
  rooms.sky.material.emissiveIntensity = 0.3

  // The lamps: their live colour × candela, the light each throws, and its fixture's glow
  const levels = LAMPS.map(() => uniform(new THREE.Vector3()))
  const lamps = LAMPS.map(({ name, position: [x, y, z], angle, radius }, l) => {
    const light = new THREE.SpotLight(0xffffff, 1, 0, angle, PENUMBRA)
    light.name = name
    light.position.set(x, y, z)
    light.target.position.set(x, 0, z)
    light.castShadow = true
    light.shadow.mapSize.set(2048, 2048)
    light.shadow.radius = 3
    light.shadow.bias = -0.0005
    light.shadow.normalBias = 0.01
    Object.assign(light.shadow.camera, { near: 0.05, far: 8 })
    // Nothing in the rooms moves: one drawing of each shadow map lasts
    light.shadow.autoUpdate = false
    light.shadow.needsUpdate = true
    const lens = new THREE.Mesh(new THREE.CircleGeometry(radius, 48).rotateX(Math.PI / 2), new THREE.MeshBasicNodeMaterial({ name: `${name} lens` }))
    lens.material.colorNode = levels[l].mul(0.035)
    lens.name = `${name} lens`
    lens.position.set(x, y + 0.012, z)
    scene.add(light, light.target, lens)
    return { light, lens }
  })

  // The fold: one triangle over a lightmap's texels, summing the layers at their levels
  const target = (name) => {
    const map = new THREE.RenderTarget(size, size, { type: THREE.HalfFloatType, depthBuffer: false })
    map.texture.name = name
    return map
  }
  const foldOf = (which) => {
    const material = new THREE.NodeMaterial()
    material.name = 'fold'
    material.fragmentNode = Fn(() => {
      const sum = vec4(0).toVar()
      for (const l of which) {
        const layer = textureLoad(layers[l], ivec2(screenCoordinate.xy))
        sum.rgb.addAssign(layer.rgb.mul(levels[l]))
        sum.a.assign(layer.a)
      }
      return sum
    })()
    return new THREE.QuadMesh(material)
  }
  function fold(quad, map) {
    renderer.setRenderTarget(map)
    quad.render(renderer)
    renderer.setRenderTarget(null)
  }
  const every = foldOf(LAMPS.keys().toArray())
  const steady = foldOf(LAMPS.keys().toArray().filter((l) => l !== DEN))
  const lightmap = target('one lightmap')
  const folded = target('folded layers')

  const split = uniform(0.5)
  const at = { uv: attribute('uv1', 'vec2') }
  const read = (map) => PrecomputedRadiosityV2.latticeRead(map, 1, at)
  const bounced = Fn(() => {
    const light = vec3(0).toVar()
    If(screenUV.x.greaterThan(split), () => {
      light.assign(read(folded.texture).add(read(layers[DEN]).mul(levels[DEN])))
    }).Else(() => {
      light.assign(read(lightmap.texture))
    })
    return light
  })()
  for (const mesh of rooms.lit) mesh.material.lightMapNode = bounced

  // Lit edges are far brighter than the screen: squeezed into 0 to 1 while multisampled, so they come out smooth
  const squeezed = vec4(output.rgb.div(output.r.max(output.g).max(output.b).add(1)), output.a)
  for (const { material } of [...rooms.lit, rooms.sky, ...lamps.map(({ lens }) => lens)]) material.outputNode = squeezed
  const picture = pass(scene, camera, { samples: 4 })
  const image = Fn(() => {
    const c = picture.rgb.toVar()
    return vec4(c.div(c.r.max(c.g).max(c.b).oneMinus().max(0.01)), 1)
  })()
  const pipeline = new THREE.RenderPipeline(renderer)
  pipeline.outputNode = image.add(bloom(image, 0.03, 0.6, 1))

  // The lamps ease from one feed to another. The alarm flashes both rooms' ceilings.
  let power = 'alarm'
  let view = 'full'
  const feed = LAMPS.map(() => new THREE.Vector3())
  const goal = new THREE.Vector3()
  function setLamps(time, k) {
    LAMPS.forEach((_, l) => {
      const [color, candela] = POWER[power][l]
      feed[l].lerp(goal.set(...color).multiplyScalar(candela), k)
      // A still picture shows the alarm lit
      const beat = power !== 'alarm' || l === 2 || k === 1 ? 1 : pulse(time)
      levels[l].value.copy(feed[l]).multiplyScalar(beat)
      const { light, lens } = lamps[l]
      light.color.setRGB(...levels[l].value)
      light.intensity = view === 'full' ? 1 : 0
      lens.visible = view === 'full'
    })
  }

  // The camera leans with the pointer, which also carries the line while it's pressed
  const lean = new THREE.Vector2()
  const eased = new THREE.Vector2()
  const eye = new THREE.Vector3(...VIEW[0])
  const look = new THREE.Vector3(...VIEW[1])
  const side = new THREE.Vector3().subVectors(look, eye).cross(camera.up).normalize()
  function moveCamera(k) {
    eased.lerp(lean, k)
    camera.position.copy(eye).addScaledVector(side, 0.12 * eased.x).y -= 0.06 * eased.y
    camera.lookAt(look)
  }
  const { left, right, move } = divider(stage, split, 'Divider between a lightmap and precomputed transfer')
  left.textContent = 'Lightmap'
  right.textContent = 'Precomputed transfer'
  canvas.style.cursor = 'ew-resize'
  follow(canvas, (x, y, event) => {
    if (event.pointerType === 'touch' || event.buttons) move(x)
    else lean.set(2 * x - 1, 2 * y - 1)
  })
  canvas.addEventListener('pointerdown', (event) => {
    if (event.pointerType === 'touch' || event.button) return
    move((event.clientX - canvas.getBoundingClientRect().left) / canvas.clientWidth)
  })

  const ui = panel(stage)
  ui.choice('Power', [['Normal', 'normal'], ['Alarm', 'alarm'], ['Failure', 'failure']], power, (v) => (power = v))
  ui.choice('Show', [['Full image', 'full'], ['Indirect only', 'indirect']], view, (v) => (view = v))
  const report = ui.readout([])

  // The one lightmap: every lamp at its normal level, once
  POWER.normal.forEach(([color, candela], l) => levels[l].value.set(...color).multiplyScalar(candela))
  fold(every, lightmap)
  setLamps(0, 1)
  fold(steady, folded)
  moveCamera(1)
  const cull = (on) => scene.traverse((mesh) => (mesh.frustumCulled = on && mesh !== rooms.sky))
  cull(false) // what's behind the camera too
  await picture.compileAsync(renderer)
  pipeline.render()
  cull(true)
  // One fold here, finished on the GPU
  let cost = Infinity
  for (let round = 0; round < 4; round++) {
    await queue.onSubmittedWorkDone()
    const start = performance.now()
    for (let i = 0; i < 50; i++) fold(steady, folded)
    await queue.onSubmittedWorkDone()
    cost = Math.min(cost, (performance.now() - start) / 50)
  }
  move(0.5)
  const megabytes = (n) => `${(n / 1e6).toFixed(1)} MB`
  const texture = 8 * size * size
  const rows = [
    ['Here', 'Lightmap', 'Transfer'],
    ['A lamp changes', 'bake again', `<strong>${cost.toFixed(2)} ms</strong>`],
    ['A lamp flashes', 'bake again', '1 uniform'],
    ['GPU memory', megabytes(texture), megabytes(texture * (layers.length + 1))],
  ]
  report(`<table>${rows.map(([head, ...cells]) => `<tr><th>${head}</th>${cells.map((cell) => `<td>${cell}</td>`).join('')}</tr>`).join('')}</table>`)

  return {
    resize(width, height, pixelRatio) {
      const narrow = width < 560
      stage.style.aspectRatio = narrow ? '4 / 5' : ''
      renderer.setPixelRatio(pixelRatio)
      renderer.setSize(width, height, false)
      camera.aspect = width / height
      camera.fov = narrow ? 72 : 60
      camera.updateProjectionMatrix()
      move(split.value)
    },
    frame(time, delta) {
      setLamps(time, delta ? 1 - Math.exp(-delta * EASE) : 1)
      moveCamera(delta ? 1 - Math.exp(-delta * 3.5) : 1)
      renderer.toneMappingExposure = EXPOSURE[view]
      fold(steady, folded)
      pipeline.render()
    },
  }
}
