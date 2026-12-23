// Two rooms of the ship, lit only by the sun through a window. One line divides the picture: right of it the bounced
// light comes from the precomputed transfer, left of it from three's LightProbeGrid or voxel GI. The sun is the same.
import * as THREE from 'three/webgpu'
import { Fn, If, output, pass, screenUV, uniform, vec3, vec4 } from 'three/tsl'
import { bloom } from 'three/addons/tsl/display/BloomNode.js'
import { DECK, createRenderer, divider, follow, panel } from '../../../src/articles/precomputed-lighting/common.js'
import { SunProbes } from '../../../src/articles/precomputed-lighting/gi-probes.js'
import { loadSet } from '../../../src/articles/precomputed-lighting/gi-set.js'
import { SunVoxels } from '../../../src/articles/precomputed-lighting/gi-voxels.js'

const ROOMS = new URL('rooms.glb', import.meta.url)
const TRANSFER = new URL('rooms.transfer', import.meta.url)

const EXPOSURE = { full: 6, indirect: 8.5 }
// Cameras: where from, at what
const PLACES = {
  hatch: [[4.55, 1.5, 1.55], [0, 0.95, -0.75]],
  window: [[0.6, 1.5, 1.45], [4.4, 0.85, -0.85]],
}
// The sun's sweep as the ship turns, in degrees round from straight out of the window and above the deck: the middle,
// how far to each side, and the seconds there and back
const AZIMUTH = [6, 34, 14]
const ELEVATION = [20, 8, 22]
const NAMES = { grid: 'LightProbeGrid', voxels: 'Voxel GI', transfer: 'Precomputed transfer' }
const SMOOTH = 7 // how fast the view eases, per second
const SLICE_MS = 8 // the most a frame may spend on filling probes

export default async function ({ canvas, stage }) {
  const renderer = await createRenderer(canvas)
  renderer.toneMapping = THREE.AgXToneMapping
  renderer.shadowMap.enabled = true
  const queue = renderer.backend.device.queue
  const scene = new THREE.Scene()
  scene.background = new THREE.Color(DECK)
  const camera = new THREE.PerspectiveCamera(60, 16 / 9, 0.05, 60)

  const set = await loadSet(ROOMS, TRANSFER)
  const probes = new SunProbes(set)
  const voxels = new SunVoxels(set)
  scene.add(set.scene, set.sun, set.sun.target)
  set.sky.material.emissiveIntensity = 0.3

  // Every way reaches the materials as the same input, so nothing but the bounced light can differ
  const split = uniform(0.5)
  let other = 'grid'
  const traced = uniform(0)
  const bounced = Fn(() => {
    const light = vec3(0).toVar()
    If(screenUV.x.greaterThan(split), () => {
      light.assign(set.irradiance)
    })
      .ElseIf(traced.greaterThan(0), () => {
        light.assign(voxels.irradiance)
      })
      .Else(() => {
        light.assign(probes.irradiance)
      })
    return light
  })()
  for (const mesh of set.lit) mesh.material.lightMapNode = bounced

  // Sunlit edges are far brighter than the screen: squeezed into 0 to 1 while multisampled, so they come out smooth
  const squeezed = vec4(output.rgb.div(output.r.max(output.g).max(output.b).add(1)), output.a)
  for (const { material } of [...set.lit, set.sky]) material.outputNode = squeezed
  const picture = pass(scene, camera, { samples: 4 })
  const image = Fn(() => {
    const c = picture.rgb.toVar()
    return vec4(c.div(c.r.max(c.g).max(c.b).oneMinus().max(0.01)), 1)
  })()
  const pipeline = new THREE.RenderPipeline(renderer)
  pipeline.outputNode = image.add(bloom(image, 0.012, 0.5, 1))

  const sun = { azimuth: 0, elevation: 0 }
  let clock = 0
  function moveSun(delta) {
    clock += delta
    const wave = ([middle, reach, seconds], phase) => middle + reach * Math.sin((clock / seconds + phase) * 2 * Math.PI)
    const azimuth = wave(AZIMUTH, 0)
    const elevation = wave(ELEVATION, -0.25)
    if (azimuth === sun.azimuth && elevation === sun.elevation) return
    Object.assign(sun, { azimuth, elevation })
    set.turn(azimuth, elevation)
  }
  moveSun(0)

  // The camera leans with the pointer, which also carries the line while it's pressed
  let place = 'hatch'
  const lean = new THREE.Vector2()
  const eye = new THREE.Vector3(...PLACES[place][0])
  const look = new THREE.Vector3(...PLACES[place][1])
  const [toEye, toLook, side] = [0, 1, 2].map(() => new THREE.Vector3())
  function moveCamera(delta) {
    const k = delta ? 1 - Math.exp(-delta * SMOOTH * 0.5) : 1
    toEye.set(...PLACES[place][0])
    toLook.set(...PLACES[place][1])
    side.subVectors(toLook, toEye).cross(camera.up).normalize()
    toEye.addScaledVector(side, 0.12 * lean.x).y -= 0.06 * lean.y
    eye.lerp(toEye, k)
    look.lerp(toLook, k)
    camera.position.copy(eye)
    camera.lookAt(look)
  }

  // What each way costs here, finished on the GPU: a whole update for a sun that has moved, and a picture lit by it
  const cost = { grid: 0, voxels: 0, transfer: 0 }
  const draw = { ...cost }
  async function time() {
    const { azimuth, elevation } = sun
    const best = async (n, update) => {
      let least = Infinity
      for (let round = 0; round < 4; round++) {
        await queue.onSubmittedWorkDone()
        const start = performance.now()
        for (let i = 0; i < n; i++) {
          set.turn(azimuth + 0.5 * (i + round + 1), elevation)
          update()
        }
        await queue.onSubmittedWorkDone()
        least = Math.min(least, (performance.now() - start) / n)
      }
      return least
    }
    probes.slices = 1
    cost.grid = await best(1, () => probes.update(renderer))
    cost.voxels = await best(4, () => voxels.update(renderer))
    cost.transfer = await best(30, () => set.update(renderer))
    for (const way in draw) {
      split.value = way === 'transfer' ? 0 : 1
      traced.value = way === 'voxels' ? 1 : 0
      draw[way] = await best(4, () => picture.updateBefore({ renderer }))
    }
    traced.value = 0
    // Slower devices spread a fill over more frames
    probes.slices = Math.ceil(cost.grid / SLICE_MS)
    set.turn(azimuth, elevation)
  }

  function size(width, height, pixelRatio) {
    const narrow = width < 560
    stage.style.aspectRatio = narrow ? '4 / 5' : ''
    renderer.setPixelRatio(pixelRatio)
    renderer.setSize(width, height, false)
    camera.aspect = width / height
    camera.fov = narrow ? 72 : 60
    camera.updateProjectionMatrix()
  }

  const { left, right, move: divide } = divider(stage, split, 'Divider between the two ways of lighting')
  left.textContent = NAMES[other]
  right.textContent = NAMES.transfer

  canvas.style.cursor = 'ew-resize'
  follow(canvas, (x, y, event) => {
    if (event.pointerType === 'touch' || event.buttons) divide(x)
    else lean.set(2 * x - 1, 2 * y - 1)
  })
  canvas.addEventListener('pointerdown', (event) => {
    if (event.pointerType === 'touch' || event.button) return
    divide((event.clientX - canvas.getBoundingClientRect().left) / canvas.clientWidth)
  })

  const ui = panel(stage)
  const narrow = stage.clientWidth < 560
  let view = 'full'
  ui.choice(narrow ? 'With' : 'Compare with', [[NAMES.grid, 'grid'], [NAMES.voxels, 'voxels']], other, (v) => {
    other = v
    traced.value = v === 'voxels' ? 1 : 0
    left.textContent = NAMES[v]
  })
  ui.choice('Show', [['Full image', 'full'], ['Indirect only', 'indirect']], view, (v) => (view = v))
  ui.choice(narrow ? 'Look' : 'Look at', [['Hatch', 'hatch'], ['Window', 'window']], place, (v) => (place = v))

  const megabytes = (bytes) => `${(bytes / 1e6).toFixed(1)} MB`
  const ms = (t) => `<strong>${t.toFixed(t < 1 ? 2 : 1)} ms</strong>`
  const late = (frames) => (frames ? `${narrow ? '' : 'up to '}${frames} frames` : 'none')
  const rows = (table) => `<table>${table.map(([head, ...cells]) => `<tr><th>${head}</th>${cells.map((cell) => `<td>${cell}</td>`).join('')}</tr>`).join('')}</table>`
  const report = ui.readout([])

  // Everything compiled, and every way timed, before the first frame
  const taken = (update) => {
    const before = renderer.info.memory.total
    update(renderer)
    return renderer.info.memory.total - before
  }
  const memory = { grid: taken((r) => probes.update(r)), voxels: taken((r) => voxels.update(r)) }
  await set.compileAsync(renderer)
  set.update(renderer)
  moveCamera(0)
  const cull = (on) => scene.traverse((mesh) => (mesh.frustumCulled = on && mesh !== set.sky))
  cull(false) // what's behind the camera too
  await picture.compileAsync(renderer)
  size(stage.clientWidth || 640, stage.clientHeight || 360, Math.min(devicePixelRatio, 2))
  await time()
  probes.update(renderer)
  voxels.update(renderer)
  set.update(renderer)
  pipeline.render()
  cull(true)
  divide(0.5)
  report(
    rows([
      narrow ? ['Here', 'Probes', 'Voxels', 'Transfer'] : ['Here', NAMES.grid, NAMES.voxels, 'Transfer'],
      ['4 bounces', ms(cost.grid), ms(cost.voxels), ms(cost.transfer)],
      ['Each frame', ms(draw.grid), ms(draw.voxels), ms(draw.transfer)],
      ['Lag', late(probes.behind), late(0), late(0)],
      ['Download', 'none', 'none', megabytes(set.transferBytes)],
      ['Memory', megabytes(memory.grid), megabytes(memory.voxels), megabytes(set.gpuBytes)],
    ])
  )

  return {
    resize: size,
    frame(time, delta) {
      moveSun(delta)
      moveCamera(delta)
      set.sun.intensity = view === 'full' ? set.intensity : 0
      renderer.toneMappingExposure = EXPOSURE[view]
      set.update(renderer)
      if (other === 'voxels') voxels.update(renderer)
      else probes.update(renderer)
      // Standing still, it draws on until the fill is done
      if (!delta && other === 'grid' && !probes.settled) requestAnimationFrame(ui.redraw)
      pipeline.render()
    },
  }
}
