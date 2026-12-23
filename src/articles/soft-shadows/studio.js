// The bunny under one rectangle of light, shadowed by the ray-traced soft shadow from three-advanced-techniques.
import * as THREE from 'three/webgpu'
import {
  color,
  fwidth,
  max,
  mix,
  mx_fractal_noise_float,
  mx_noise_float,
  pass,
  renderOutput,
  screenUV,
  select,
  smoothstep,
  texture,
  uniform,
  uv,
  vec2,
  vec3,
  vec4,
} from 'three/tsl'
import { RoomEnvironment } from 'three/addons/environments/RoomEnvironment.js'
import { FastRectAreaLight } from '../../vendor/three-advanced-techniques/rendering/area-light/FastRectAreaLight.js'
import { RectAreaLightShadow } from '../../vendor/three-advanced-techniques/rendering/area-light/RectAreaLightShadow.js'
import { RectAreaLightWrap } from '../../vendor/three-advanced-techniques/rendering/area-light/RectAreaLightWrap.js'
import { follow, loadBunny } from './common.js'

// The set, the light and the camera are those of the library's area light demo
const SAND = '#c3b6a6'
const POWER = 70 // the light's brightness × area, so every size of light lights the bunny alike
export const TARGET = [-0.09, 0.6, -0.25] // what the camera looks at

export async function createRenderer(canvas, options = {}) {
  const unsupported = new Error('it needs a browser with WebGPU, such as a recent Chrome, Edge or Safari')
  if (!navigator.gpu) throw unsupported
  const renderer = new THREE.WebGPURenderer({ canvas, ...options })
  renderer.toneMapping = THREE.AgXToneMapping
  await renderer.init()
  if (!renderer.backend.isWebGPUBackend) throw unsupported
  return renderer
}

export function createCamera() {
  const camera = new THREE.PerspectiveCamera(30, 16 / 9, 0.05, 100)
  camera.position.set(2.88, 1.34, 3.68)
  camera.lookAt(...TARGET)
  // A screen narrower than it is tall widens the view, so the bunny and its shadow still fit across it
  camera.userData.fit = (width, height) => {
    camera.aspect = width / height
    const across = Math.tan(THREE.MathUtils.degToRad(34 / 2)) / camera.aspect
    camera.fov = Math.max(30, THREE.MathUtils.radToDeg(2 * Math.atan(across)))
    camera.updateProjectionMatrix()
  }
  return camera
}

// The sweep: painted muslin, a floor that bends up into a wall behind the bunny.
function sweepGeometry() {
  const SWEEP = { width: 60, front: 30, back: -1.2, radius: 2, height: 7 }
  const profile = [[SWEEP.back - SWEEP.radius, SWEEP.height]] // z, y: from the wall's top to the floor's front
  for (let i = 0; i <= 24; i++) {
    const t = (1 - i / 24) * (Math.PI / 2)
    profile.push([SWEEP.back - SWEEP.radius * Math.sin(t), SWEEP.radius * (1 - Math.cos(t))])
  }
  profile.push([SWEEP.front, 0])
  const along = [0] // m down the profile, for a texture without stretch
  for (let row = 1; row < profile.length; row++) {
    along.push(along[row - 1] + Math.hypot(profile[row][0] - profile[row - 1][0], profile[row][1] - profile[row - 1][1]))
  }
  const foot = along.at(-2) // the cove's foot, where the floor starts
  const geometry = new THREE.PlaneGeometry(SWEEP.width, 1, 1, profile.length - 1)
  const { position, uv } = geometry.attributes
  for (let i = 0; i < position.count; i++) {
    const row = Math.floor(i / 2) // two vertices a row, rows top to bottom
    const [z, y] = profile[row]
    position.setY(i, y)
    position.setZ(i, z)
    uv.setXY(i, position.getX(i), foot - along[row]) // m across, and up from the cove's foot
  }
  geometry.computeVertexNormals()
  return geometry
}

// The cloth's clouds of tone, painted once over the part in view, and the soft light from all round.
const sets = new WeakMap()
async function paintSet(renderer) {
  if (sets.has(renderer)) return sets.get(renderer)
  const paint = new THREE.RenderTarget(2048, 1536, {
    depthBuffer: false,
    generateMipmaps: true,
    minFilter: THREE.LinearMipmapLinearFilter,
    anisotropy: 8,
  })
  const min = vec2(-12, -12)
  const size = vec2(24, 18)
  const at = min.add(uv().mul(size))
  const clouds = mx_fractal_noise_float(vec3(at.mul(0.45), 4.7), 5, 2, 0.55)
  const blotches = mx_fractal_noise_float(vec3(at.mul(2.2), 9.3), 3, 2, 0.5)
  const tone = clouds.mul(0.38).add(blotches.mul(0.1)).add(0.5).saturate()
  const quad = new THREE.QuadMesh(new THREE.MeshBasicNodeMaterial({ fragmentNode: vec4(tone, 0, 0, 1) }))
  renderer.setRenderTarget(paint)
  await renderer.compileAsync(quad, quad.camera)
  quad.render(renderer)
  renderer.setRenderTarget(null)
  quad.material.dispose()

  const room = new RoomEnvironment()
  const pmrem = new THREE.PMREMGenerator(renderer)
  const environment = pmrem.fromScene(room, 0.04).texture
  pmrem.dispose()
  room.dispose()

  // The cloth's tooth is drawn per pixel, fading where it would shimmer
  const p = uv()
  const aliasing = max(fwidth(p.x), fwidth(p.y)).mul(70)
  const tooth = mx_noise_float(vec3(p.mul(70), 2.2)).mul(smoothstep(0.5, 0.15, aliasing))
  const shade = texture(paint.texture, p.sub(min).div(size)).r.add(tooth.mul(0.035))
  const cloth = mix(color('#b3a38c'), color('#ddd1c0'), smoothstep(0.08, 0.92, shade))

  const set = { geometry: sweepGeometry(), cloth, environment }
  sets.set(renderer, set)
  return set
}

export async function createStudio(renderer, stage) {
  const geometry = await loadBunny(stage)
  const set = await paintSet(renderer)
  const scene = new THREE.Scene()
  scene.background = new THREE.Color(SAND)
  scene.fog = new THREE.Fog(SAND, 7, 22)
  scene.environment = set.environment
  scene.environmentIntensity = 0.03

  const muslin = new THREE.MeshStandardNodeMaterial({ roughness: 0.92 })
  muslin.colorNode = set.cloth
  const sweep = new THREE.Mesh(set.geometry, muslin)

  const light = new FastRectAreaLight('#fff1de')
  const plaster = new THREE.MeshStandardNodeMaterial({ color: '#e6dfd4', roughness: 0.3 })
  // Light that reaches further round the bunny, for a softer shading
  new RectAreaLightWrap(light, { amount: 0.44, strength: 0.3 }).apply(plaster)
  const bunny = new THREE.Mesh(geometry, plaster)
  bunny.scale.setScalar(1.6)
  bunny.rotation.y = Math.PI / 6
  bunny.castShadow = true
  scene.add(sweep, bunny, light)

  const state = { size: 4, around: -30, height: 2.4 }
  function place(next = {}) {
    Object.assign(state, next)
    const angle = THREE.MathUtils.degToRad(state.around)
    light.position.set(Math.sin(angle) * 3.6, state.height, Math.cos(angle) * 3.6)
    light.lookAt(0, 0.72, 0)
    light.width = light.height = state.size
    light.intensity = POWER / (state.size * state.size)
  }
  place()

  const shadow = new RectAreaLightShadow(light)

  // One frame of the shadow. A still picture gets several, so its noise averages away.
  function update(renderer, camera, still) {
    for (let i = still ? 12 : 1; i > 0; i--) shadow.render(renderer, scene, camera)
  }

  return { scene, light, shadow, state, place, update }
}

// Two studios in one view, left and right of a divider that the reader drags.
export function splitView(renderer, camera, stage, [left, right], names) {
  const split = uniform(0.5)
  const shadowOnly = uniform(0)
  const passes = [left, right].map((studio) => pass(studio.scene, camera))
  const side = (studio, scene) => mix(renderOutput(scene.getTextureNode()), studio.shadow.getDebugNode('mask'), shadowOnly)
  const pipeline = new THREE.RenderPipeline(renderer)
  pipeline.outputColorTransform = false
  pipeline.outputNode = select(screenUV.x.lessThan(split), side(left, passes[0]), side(right, passes[1]))

  const element = (tag, className, text = '') => {
    const node = document.createElement(tag)
    node.className = className
    node.textContent = text
    stage.append(node)
    return node
  }
  const line = element('i', 'demo-split-line')
  const labels = names.map((name, i) => element('span', `demo-label ${i ? 'right' : ''}`, name))
  const range = element('input', 'demo-split')
  Object.assign(range, { type: 'range', min: 0, max: 100, value: 50 })
  range.setAttribute('aria-label', `Divider between “${names[0]}” and “${names[1]}”`)
  const show = () => {
    split.value = range.value / 100
    line.style.left = `${range.value}%`
  }
  // The slider takes the keyboard; the pointer moves the divider from anywhere on the picture
  range.addEventListener('input', show)
  renderer.domElement.style.cursor = 'ew-resize'
  const move = (x) => {
    range.value = x * 100
    show()
  }
  follow(renderer.domElement, move)

  return {
    move,
    // Both scenes' shaders, as their passes draw them; one at a time, as each sets the renderer's target
    async compileAsync() {
      for (const scene of passes) await scene.compileAsync(renderer)
    },
    render: () => pipeline.render(),
    rename: (i, name) => (labels[i].textContent = name),
    showShadowOnly: (on) => (shadowOnly.value = on ? 1 : 0),
  }
}
