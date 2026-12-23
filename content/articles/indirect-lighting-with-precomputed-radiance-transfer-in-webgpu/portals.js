// Portal culling on the ship: what the camera sees through the doorways is drawn, the rest is left out. The camera's
// picture is the same either way, so beside it the meshes drawn for it show from above, cut below the ceilings.
import * as THREE from 'three/webgpu'
import { Fn, If, attribute, float, luminance, materialColor, materialEmissive, materialMetalness, materialRoughness, max, mix, output, pmremTexture, positionViewDirection, positionWorld, reflect, normalView, cameraViewMatrix, interleavedGradientNoise, sRGBTransferEOTF, screenCoordinate, screenUV, smoothstep, texture, texture3D, uniform, vec2, vec3, vec4 } from 'three/tsl'
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js'
import { MeshoptDecoder } from 'three/addons/libs/meshopt_decoder.module.js'
import { RoomEnvironment } from 'three/addons/environments/RoomEnvironment.js'
import { bloom } from 'three/addons/tsl/display/BloomNode.js'
import { createRenderer, panel } from '../../../src/articles/precomputed-lighting/common.js'
import { PortalCulling } from '../../../src/articles/precomputed-lighting/portal-culling.js'
import { planOverlay } from '../../../src/articles/precomputed-lighting/portals-plan.js'
import { SETTLE, upscaled } from '../../../src/articles/upscaled.js'

const MODEL = new URL('ship.rooms', import.meta.url)
const PLAN = new URL('ship.json', import.meta.url)
const LIGHTMAPS = new URL('ship-light.avif', import.meta.url)
const LOOK = new URL('ship.look', import.meta.url)

const EYE_HEIGHT = 1.62
// In the archive, where the middles of its two doorways' corridors cross, looking straight down one of them
const START = { x: -5.9, z: 5.47, yaw: 0, pitch: 0 }
const SWAY = Math.PI / 2 // the idle view turns to look straight down the other, and back
// The lamps in and around the archive: where each is and shines, its half angle, colour and candela
const LAMPS = [
  { name: 'desk lamp', from: [-4.89, 2.61, 7.75], to: [-6.58, 0.86, 6.39], angle: 0.5, color: '#ffc48a', candela: 20 },
  { name: 'aisle lamp', from: [-6.33, 2.4, 4.33], to: [-6.9, 0, 5], angle: 0.8, color: '#ffa860', candela: 2 },
  { name: 'shelf lamp', from: [-6.33, 2.4, 11], to: [-6.33, 0.6, 9.8], angle: 1, color: '#ffa860', candela: 4 },
  { name: 'pump room lamp', from: [-11.3, 1.9, 4.83], to: [-8, 0, 5.8], angle: 0.6, color: '#bfe0ee', candela: 25 },
]
// How bright each room's picture is: some rooms are lived in, the rest are on standby
const EXPOSURE = { Relay: 0.37, 'Relay-Clinic': 0.52, Clinic: 1.1, 'Clinic-Spine': 0.7, Spine: 0.44, Return: 0.58, Den: 0.62, Hatch: 0.8, Lounge: 1.25, Transfer: 0.76, Airlock: 5, Berths: 1.4, Pumps: 0.9, Archive: 0.75 }
const DIM = 0.9
const VIGNETTE = 0.6
const HAZE = 0.023
// The rooms with windows: the camera's white balance, warmer, and a thinner haze
const SUNNY = { rooms: ['Den', 'Lounge'], white: [1.075, 1, 0.76], haze: 0.004 }
const GLOSS = 0.6 // of the lightmap's light, what metal and gloss mirror
// The view from above: its height is set by the pane's size, and its near plane cuts the ship at CUT (m)
const ABOVE = { fov: 16, cut: 2.1, exposure: 1.6 }
const SAMPLE = 10 // one frame in this many times the culling mode that isn't on

async function unpack(url) {
  const response = await fetch(url)
  if (!response.ok) throw new Error(`${url}: ${response.status}`)
  return new Response(response.body.pipeThrough(new DecompressionStream('gzip'))).arrayBuffer()
}

// The rooms' lightmaps, one above the other in the picture, as the layers of one texture
async function loadLightmaps(url, layers) {
  const image = new Image()
  image.src = url
  await image.decode()
  const size = image.width
  const canvas = Object.assign(document.createElement('canvas'), { width: size, height: size * layers })
  const context = canvas.getContext('2d', { willReadFrequently: true })
  context.drawImage(image, 0, 0)
  const map = new THREE.DataArrayTexture(new Uint8Array(context.getImageData(0, 0, size, size * layers).data.buffer), size, size, layers)
  return Object.assign(map, { name: 'lightmaps', colorSpace: THREE.SRGBColorSpace, minFilter: THREE.LinearFilter, magFilter: THREE.LinearFilter, needsUpdate: true })
}

// The game's look: AgX with more contrast and a cool white balance, over log2 of the light from 2^-10 to 2^6
const LOOK_SIZE = 33
async function loadLook(url) {
  const colours = new Uint8Array(await unpack(url))
  const data = new Uint8Array(4 * LOOK_SIZE ** 3).fill(255)
  for (let i = 0; i < LOOK_SIZE ** 3; i++) data.set(colours.subarray(3 * i, 3 * i + 3), 4 * i)
  const look = new THREE.Data3DTexture(data, LOOK_SIZE, LOOK_SIZE, LOOK_SIZE)
  return Object.assign(look, { name: 'look', minFilter: THREE.LinearFilter, magFilter: THREE.LinearFilter, needsUpdate: true })
}

export default async function ({ canvas, stage }) {
  const renderer = await createRenderer(canvas)
  renderer.shadowMap.enabled = true

  const layout = await (await fetch(PLAN)).json()
  const [gltf, lightmaps, look] = await Promise.all([
    unpack(MODEL).then((data) => new GLTFLoader().setMeshoptDecoder(MeshoptDecoder).parseAsync(data, '')),
    loadLightmaps(LIGHTMAPS, layout.light.length),
    loadLook(LOOK),
  ])
  const scene = new THREE.Scene()
  scene.add(gltf.scene)
  scene.background = new THREE.Color('#020303')
  scene.fog = new THREE.FogExp2(0x1a1615, HAZE)
  scene.updateMatrixWorld(true)

  // Each mesh reads its own unit's lightmap, and mirrors a plain room as bright as the light that falls on it
  const pmrem = new THREE.PMREMGenerator(renderer)
  const surroundings = pmrem.fromScene(new RoomEnvironment(), 0.03).texture
  const unitOf = (mesh) => layout.light.findIndex(([name]) => name === mesh.userData.unit)
  const layer = uniform(0, 'int').onObjectUpdate(({ object }) => object.userData.layer)
  const most = uniform(1).onObjectUpdate(({ object }) => object.userData.most)
  // The rooms with windows: a gain on the baked light and daylight added to it, fading out over 80 cm past their walls
  const daylit = Fn(([light]) => {
    const share = float(0).toVar()
    const gain = float(0).toVar()
    const fill = vec3(0).toVar()
    for (const { box: [x0, z0, x1, z1], gain: own, fill: added } of Object.values(layout.sunny)) {
      const p = positionWorld
      const near = smoothstep(0, 0.8, max(p.x.negate().add(x0), p.x.sub(x1), p.z.negate().add(z0), p.z.sub(z1))).oneMinus()
      share.addAssign(near)
      gain.addAssign(near.mul(own - 1))
      fill.addAssign(near.mul(vec3(...added)))
    }
    share.assign(share.max(1))
    return light.mul(gain.div(share).add(1)).add(fill.div(share))
  })
  // Read through a cubic B-spline, in four filtered lookups, so the texels of a 1024² map don't show on a whole room
  const lattice = Fn(() => {
    const size = float(lightmaps.image.width)
    const at = attribute('uv1', 'vec2').mul(size).sub(0.5).toVar()
    const f = at.fract().toVar()
    const low = f.oneMinus().pow(3).add(f.pow(3).mul(3).sub(f.pow(2).mul(6)).add(4)).div(6).toVar()
    const w1 = f.pow(3).mul(3).sub(f.pow(2).mul(6)).add(4).div(6)
    const w3 = f.pow(3).div(6)
    const a = at.floor().sub(0.5).add(w1.div(low)).div(size)
    const b = at.floor().add(1.5).add(w3.div(low.oneMinus())).div(size)
    const read = (x, y) => texture(lightmaps, vec2(x, y)).depth(layer).level(0).rgb
    return mix(mix(read(b.x, b.y), read(a.x, b.y), low.x), mix(read(b.x, a.y), read(a.x, a.y), low.x), low.y).mul(most)
  })()
  // Small props carry their light at the vertices instead, and 1 in the fourth component
  const vertexLight = attribute('_light', 'vec4')
  const own = vertexLight.w.toVarying('vOwn')
  const ownLight = sRGBTransferEOTF(vertexLight.rgb).mul(most).toVarying('vOwnLight')
  const baked = Fn(() => {
    const light = vec3(ownLight).toVar()
    If(own.lessThan(0.5), () => {
      light.assign(lattice)
    })
    return daylit(light)
  })().toVar()
  const mirrored = Fn(() => {
    const direction = reflect(positionViewDirection.negate(), normalView).transformDirection(cameraViewMatrix.transpose())
    const tint = mix(vec3(0.04), materialColor.rgb, materialMetalness)
    return pmremTexture(surroundings, direction, materialRoughness).rgb.mul(tint).mul(mix(vec3(luminance(baked)), baked, 0.5)).mul(GLOSS)
  })()
  // From above, each room at its own exposure
  let above = false
  const gain = uniform(1).onObjectUpdate(({ object }) => (above ? object.userData.gain : 1))
  const lit = output.rgb.mul(gain).toVar()
  const squeezed = vec4(lit.div(lit.r.max(lit.g).max(lit.b).add(1)), output.a)

  const cells = new Map(layout.cells.map(({ name }) => [name, []]))
  const parts = []
  const box = new THREE.Box3()
  const prepared = []
  scene.traverse((mesh) => {
    if (!mesh.isMesh) return
    const { material, userData } = mesh
    userData.region ??= mesh.parent.userData.region
    userData.unit ??= mesh.parent.userData.unit
    userData.layer = unitOf(mesh)
    userData.most = layout.light[userData.layer][1]
    userData.gain = ABOVE.exposure * (EXPOSURE[userData.region] ?? DIM)
    mesh.castShadow = mesh.receiveShadow = true
    box.setFromObject(mesh)
    const part = {
      mesh,
      box: { x0: box.min.x, z0: box.min.z, x1: box.max.x, z1: box.max.z },
      triangles: (mesh.geometry.index ?? mesh.geometry.attributes.position).count / 3,
      seen: true, // through the doorways
      framed: true, // in the camera's frustum
    }
    parts.push(part)
    cells.get(userData.region).push(part)
    if (prepared.includes(material)) return
    prepared.push(material)
    material.shadowSide = THREE.DoubleSide
    material.lightMapNode = baked
    material.emissiveNode = materialEmissive.add(mirrored)
    material.outputNode = squeezed
  })

  for (const { name, from, to, angle, color, candela } of LAMPS) {
    const spot = new THREE.SpotLight(color, candela, 0, angle, 1)
    spot.name = name
    spot.position.set(...from)
    spot.target.position.set(...to)
    spot.castShadow = true
    spot.shadow.mapSize.set(1024, 1024)
    Object.assign(spot.shadow.camera, { near: 0.1, far: 12 })
    spot.shadow.bias = -0.0006
    spot.shadow.normalBias = 0.02
    spot.shadow.radius = 4
    // Nothing in the rooms moves: one drawing of each shadow map, with every room in it, lasts
    spot.shadow.autoUpdate = false
    spot.shadow.needsUpdate = true
    scene.add(spot, spot.target)
  }

  const camera = new THREE.PerspectiveCamera(60, 16 / 9, 0.05, 80)
  camera.rotation.order = 'YXZ'
  const picture = upscaled(scene, camera)
  const unsqueezed = Fn(([squeezed]) => {
    const c = squeezed.rgb.toVar()
    return vec4(c.div(c.r.max(c.g).max(c.b).oneMinus().max(0.01)), 1)
  })
  const image = unsqueezed(picture.color)
  const pipeline = new THREE.RenderPipeline(renderer)
  const exposure = uniform(1)
  const white = uniform(new THREE.Vector3(1, 1, 1))
  const developed = Fn(([light]) => {
    const at = light.max(2 ** -10).log2().add(10).div(16).min(1)
    const colour = texture3D(look, at.mul((LOOK_SIZE - 1) / LOOK_SIZE).add(0.5 / LOOK_SIZE)).rgb
    return vec4(colour.add(interleavedGradientNoise(screenCoordinate.xy).sub(0.5).div(255)), 1)
  })
  // Graded as the game is: a glow, darker corners, then the look, dithered so the dark doesn't band
  const graded = Fn(() => {
    const corners = smoothstep(0.35, 0.7, screenUV.sub(0.5).length()).mul(VIGNETTE).oneMinus()
    const light = image.rgb.add(bloom(image, 0.06, 0.5, 1).rgb).mul(corners).mul(exposure).mul(white)
    return developed(light)
  })
  pipeline.outputNode = graded()
  pipeline.outputColorTransform = false

  // The view from above, on a canvas of its own
  const overhead = document.createElement('canvas')
  stage.append(overhead)
  const front = renderer.getCanvasTarget()
  const back = new THREE.CanvasTarget(overhead)
  const topCamera = new THREE.PerspectiveCamera(ABOVE.fov, 1, 1, 100)
  topCamera.up.set(0, 0, -1)
  const topPicture = upscaled(scene, topCamera)
  const topPipeline = new THREE.RenderPipeline(renderer)
  topPipeline.outputNode = developed(unsqueezed(topPicture.color).rgb)
  topPipeline.outputColorTransform = false
  function drawAbove(draw) {
    const { density } = scene.fog
    scene.fog.density = 0
    above = true
    renderer.setCanvasTarget(back)
    const done = draw()
    renderer.setCanvasTarget(front)
    above = false
    scene.fog.density = density
    return done
  }

  const eye = { ...START }
  const params = { culling: true }
  const culling = new PortalCulling(layout.cells, layout.doors)

  // Which meshes the doorways let the camera see, and what each cell is seen through
  function cull() {
    const seen = culling.trace(eye, camera)
    for (const [name, own] of cells) {
      const sights = seen.get(name)?.sights ?? []
      for (const part of own) part.seen = sights.length > 0 && culling.shows(sights, part.box)
    }
    return seen
  }

  // What a frame draws with the portal culling (`on`) and with three's frustum culling alone (`off`)
  const frustum = new THREE.Frustum()
  const projection = new THREE.Matrix4()
  const drawn = new Set()
  function count() {
    projection.multiplyMatrices(camera.projectionMatrix, camera.matrixWorldInverse)
    frustum.setFromProjectionMatrix(projection, camera.coordinateSystem, camera.reversedDepth)
    const on = { cells: 0, draws: 0, triangles: 0 }
    const off = { cells: 0, draws: 0, triangles: 0 }
    drawn.clear()
    for (const [name, own] of cells) {
      const before = [on.draws, off.draws]
      for (const part of own) {
        part.framed = frustum.intersectsObject(part.mesh)
        if (!part.framed) continue
        for (const sum of part.seen ? [on, off] : [off]) {
          sum.draws++
          sum.triangles += part.triangles
        }
      }
      if (on.draws > before[0]) on.cells++
      if (off.draws > before[1]) off.cells++
      if (params.culling ? on.draws > before[0] : off.draws > before[1]) drawn.add(name)
    }
    return { on, off }
  }

  // Drag to look: across turns, and with a mouse or pen, down tilts. A finger's vertical swipe scrolls the page.
  let touched = false
  let drag = null
  canvas.style.touchAction = 'pan-y'
  canvas.style.cursor = 'grab'
  canvas.addEventListener('pointerdown', (event) => {
    if (!event.button) drag = { id: event.pointerId, x: event.clientX, y: event.clientY }
  })
  canvas.addEventListener('pointermove', (event) => {
    if (drag?.id !== event.pointerId) return
    const turn = 2.4 / canvas.clientWidth
    eye.yaw += (event.clientX - drag.x) * turn
    if (event.pointerType !== 'touch') eye.pitch = THREE.MathUtils.clamp(eye.pitch + (event.clientY - drag.y) * turn, -0.8, 0.8)
    Object.assign(drag, { x: event.clientX, y: event.clientY })
    touched = true
  })
  for (const type of ['pointerup', 'pointercancel', 'pointerleave']) canvas.addEventListener(type, () => (drag = null))

  const ui = panel(stage)
  // Click the plan to stand there, or at the nearest place clear of the furniture
  const { step, w, h, bits } = layout.stand
  const free = Uint8Array.from(atob(bits), (c) => c.charCodeAt(0))
  const [x0, z0] = layout.bounds
  const plan = planOverlay(stage, layout, (x, z) => {
    let nearest = Infinity
    for (let k = 0; k < w * h; k++) {
      if (!((free[k >> 3] >> (k & 7)) & 1)) continue
      const u = x0 + ((k % w) + 0.5) * step
      const v = z0 + (Math.floor(k / w) + 0.5) * step
      const d = Math.hypot(u - x, v - z)
      if (d < nearest) [nearest, eye.x, eye.z] = [d, u, v]
    }
    touched = true
    ui.redraw()
  })
  const toggle = (label, key) => ui.choice(label, [['On', true], ['Off', false]], true, (on) => (params[key] = on))
  toggle('Portal culling', 'culling')
  const table = ({ on, off }, ms) => {
    const rows = [
      ['This frame', 'Culling on', 'Culling off'],
      ['Rooms and passages', on.cells, off.cells],
      ['Draw calls', on.draws, off.draws],
      ['Triangles', ...[on, off].map(({ triangles }) => `${Math.round(triangles / 1000)}k`)],
      ['JavaScript', ...[true, false].map((mode) => `${ms(mode)?.toFixed(2) ?? '–'} ms`)],
    ]
    return `<table>${rows.map(([head, ...cells], r) => `<tr><th>${head}</th>${cells.map((cell, i) => `<td>${r && (i === 0) === params.culling ? `<strong>${cell}</strong>` : cell}</td>`).join('')}</tr>`).join('')}</table>`
  }
  const widest = { cells: 16, draws: 888, triangles: 888000 }
  const readout = ui.readout([table({ on: widest, off: widest }, () => 8.88)])
  const [seenLabel, drawnLabel] = ['What you see', "What's drawn"].map((textContent) =>
    stage.appendChild(Object.assign(document.createElement('span'), { className: 'demo-label', textContent })),
  )

  // The JavaScript of the culling and the render, by mode, averaged over about the last half second
  const times = new Map([[true, []], [false, []]])
  const ms = (mode) => (times.get(mode).length ? times.get(mode).reduce((a, b) => a + b, 0) / times.get(mode).length : null)
  function render(mode) {
    const start = performance.now()
    let seen = mode ? cull() : null
    for (const part of parts) part.mesh.visible = !mode || part.seen
    pipeline.render()
    const own = times.get(mode)
    own.push(performance.now() - start)
    while (own.length > (mode === params.culling ? 30 : 5)) own.shift()
    return seen ?? cull()
  }

  // The picture eases from one room's exposure, white balance and haze to the next's
  const wanted = new THREE.Vector3()
  function adapt(share) {
    const room = culling.cellAt(eye.x, eye.z)?.name
    const sunny = SUNNY.rooms.includes(room)
    exposure.value += ((EXPOSURE[room] ?? DIM) - exposure.value) * share
    white.value.lerp(sunny ? wanted.set(...SUNNY.white) : wanted.set(1, 1, 1), share)
    scene.fog.density += ((sunny ? SUNNY.haze : HAZE) - scene.fog.density) * share
  }
  function place() {
    camera.position.set(eye.x, EYE_HEIGHT, eye.z)
    camera.rotation.set(eye.pitch, eye.yaw, 0)
    camera.updateMatrixWorld()
  }

  // Every mesh drawn once now, in both views and in the shadow maps, so no toggle stalls on a first draw
  for (const { mesh } of parts) mesh.frustumCulled = false
  place()
  topCamera.position.set(0, 50, 0)
  topCamera.lookAt(0, 0, 0)
  back.setSize(64, 64, false)
  renderer.setSize(stage.clientWidth || 640, stage.clientHeight || 360, false)
  await picture.compileAsync(renderer)
  pipeline.render()
  await drawAbove(() => topPicture.compileAsync(renderer))
  drawAbove(() => topPipeline.render())
  for (const { mesh } of parts) mesh.frustumCulled = true
  adapt(1)
  let frames = 0
  let stale = SETTLE // frames the view from above still has to draw

  return {
    settle: SETTLE,
    resize(width, height, pixelRatio) {
      const narrow = width < 560
      // Side by side, or one above the other on a narrow stage
      const view = narrow ? { left: 0, top: 0, width, height: Math.round(0.45 * height) } : { left: 0, top: 0, width: Math.round(width / 2), height }
      const top = narrow ? { left: 0, top: view.height, width, height: height - view.height } : { left: view.width, top: 0, width: width - view.width, height }
      const fit = (element, pane) => {
        for (const [key, value] of Object.entries(pane)) element.style[key] = `${value}px`
      }
      fit(canvas, view)
      fit(overhead, top)
      fit(plan.canvas, top)
      Object.assign(drawnLabel.style, { left: `${top.left + 12}px`, top: `${top.top + 12}px` })

      picture.resize(renderer, view.width, view.height, pixelRatio)
      camera.fov = narrow ? 62 : 70
      camera.aspect = view.width / view.height
      camera.updateProjectionMatrix()

      // The renderer notices a new size only on the canvas it draws to
      renderer.setCanvasTarget(back)
      topPicture.resize(renderer, top.width, top.height, pixelRatio)
      renderer.setCanvasTarget(front)
      const scale = plan.resize(top.width, top.height, pixelRatio)
      const [x0, z0, x1, z1] = layout.bounds
      const altitude = top.height / 2 / scale / Math.tan(THREE.MathUtils.degToRad(ABOVE.fov / 2))
      topCamera.position.set((x0 + x1) / 2, altitude, (z0 + z1) / 2)
      topCamera.lookAt((x0 + x1) / 2, 0, (z0 + z1) / 2)
      Object.assign(topCamera, { aspect: top.width / top.height, near: altitude - ABOVE.cut, far: altitude + 6 })
      topCamera.updateProjectionMatrix()
      topCamera.updateMatrixWorld()
      stale = SETTLE
    },
    frame(time, delta) {
      if (!touched && delta) eye.yaw = START.yaw + (SWAY * (1 - Math.cos(time * 0.25))) / 2
      place()
      // The eye adapts as it moves from a dim room to a bright one
      adapt(delta ? 1 - Math.exp(-delta * 4) : 1)

      // Both modes draw the same picture, so now and then the other one draws it, to be timed
      const seen = render(++frames % SAMPLE === 0 ? !params.culling : params.culling)
      const counts = count()
      // The view from above changes only with what's drawn
      for (const part of parts) {
        const shows = part.framed && (part.seen || !params.culling)
        if (shows !== part.above) stale = SETTLE
        part.above = part.mesh.visible = shows
      }
      if (stale) drawAbove(() => topPipeline.render())
      stale = Math.max(0, stale - 1)

      plan.draw({ eye, sight: culling.cameraSight(camera, eye), seen: params.culling ? seen : null, drawn })
      readout(table(counts, ms))
    },
  }
}
