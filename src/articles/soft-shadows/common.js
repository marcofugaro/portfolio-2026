// Shared by the article's demos: the bunny, the look, the controls under a demo and the small ray-traced scene.
import * as THREE from 'three'
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js'
import { MeshBVH } from 'three-mesh-bvh'
import { Line2 } from 'three/addons/lines/Line2.js'
import { LineGeometry } from 'three/addons/lines/LineGeometry.js'
import { LineMaterial } from 'three/addons/lines/LineMaterial.js'
import { RectAreaLightUniformsLib } from 'three/addons/lights/RectAreaLightUniformsLib.js'
import { glow, paintedFloor, room, softbox } from './set.js'

export const INK = '#21201f'
export const YELLOW = '#f2c744'
export const PAPER = '#ede4cb'
export const CORAL = '#ff7a59'

// Caps each hole of an indexed mesh with a fan of triangles. The scanned bunny is open underneath, and a ray that
// leaves through a hole never finds where the body ends.
export function closeHoles(source) {
  const { position } = source.attributes
  const index = Array.from(source.index.array)
  // Vertices at the same place count as one, so a seam isn't taken for a hole
  const places = new Map()
  const place = (i) => {
    const key = `${position.getX(i)},${position.getY(i)},${position.getZ(i)}`
    if (!places.has(key)) places.set(key, i)
    return places.get(key)
  }
  const edges = new Set()
  for (let t = 0; t < index.length; t += 3) {
    for (let e = 0; e < 3; e++) edges.add(`${place(index[t + e])} ${place(index[t + ((e + 1) % 3)])}`)
  }
  // An edge without its opposite lies on a hole's rim
  const rim = new Map()
  for (const edge of edges) {
    const [a, b] = edge.split(' ').map(Number)
    if (!edges.has(`${b} ${a}`)) rim.set(a, [...(rim.get(a) ?? []), b])
  }
  const loops = []
  for (const [start, next] of rim) {
    while (next.length) {
      const loop = [start]
      for (let at = next.pop(); at !== start && at !== undefined; at = rim.get(at)?.pop()) loop.push(at)
      loops.push(loop)
    }
  }

  // One more vertex in the middle of each hole, averaging its rim's
  const geometry = new THREE.BufferGeometry()
  for (const [name, attribute] of Object.entries(source.attributes)) {
    const { itemSize, count } = attribute
    const values = new Float32Array((count + loops.length) * itemSize)
    for (let i = 0; i < count; i++) for (let k = 0; k < itemSize; k++) values[i * itemSize + k] = attribute.getComponent(i, k)
    loops.forEach((loop, l) => {
      for (const i of loop) for (let k = 0; k < itemSize; k++) values[(count + l) * itemSize + k] += attribute.getComponent(i, k) / loop.length
    })
    geometry.setAttribute(name, new THREE.BufferAttribute(values, itemSize))
  }
  loops.forEach((loop, l) => loop.forEach((a, i) => index.push(loop[(i + 1) % loop.length], a, position.count + l)))
  return geometry.setIndex(index)
}

let geometry
// The Stanford Bunny, 1 unit tall, standing on the ground at the origin. One download serves every demo.
export function loadBunny(stage) {
  geometry ??= new GLTFLoader()
    .loadAsync(new URL('bunny.glb', new URL(stage.dataset.demo, location.href)).href)
    .then((gltf) => closeHoles(gltf.scene.getObjectByName('bunny').geometry))
  return geometry
}

// Controls under the demo. Every change also redraws a paused demo.
export function panel(stage) {
  const root = document.createElement('div')
  root.className = 'demo-controls'
  stage.after(root)
  const redraw = () => stage.dispatchEvent(new Event('pointermove'))

  function slider(label, { min, max, step = 1, value, format = String }, onInput) {
    const wrap = document.createElement('label')
    const text = document.createElement('span')
    const input = document.createElement('input')
    const output = document.createElement('output')
    Object.assign(input, { type: 'range', min, max, step, value })
    text.textContent = label
    output.textContent = format(value)
    input.addEventListener('input', () => {
      output.textContent = format(+input.value)
      onInput(+input.value)
      redraw()
    })
    wrap.append(text, input, output)
    root.append(wrap)
    return {
      set(v) {
        input.value = v
        output.textContent = format(v)
      },
    }
  }

  function choice(label, options, value, onPick) {
    const group = document.createElement('div')
    group.className = 'demo-choice'
    group.setAttribute('role', 'group')
    group.setAttribute('aria-label', label)
    const text = document.createElement('span')
    text.textContent = label
    group.append(text)
    for (const [name, v] of options) {
      const button = document.createElement('button')
      button.type = 'button'
      button.textContent = name
      button.setAttribute('aria-pressed', v === value)
      button.addEventListener('click', () => {
        for (const b of group.querySelectorAll('button')) b.setAttribute('aria-pressed', b === button)
        onPick(v)
        redraw()
      })
      group.append(button)
    }
    root.append(group)
  }

  // `longest` holds texts to leave room for, so the controls stay put as the readout changes.
  function readout(longest = []) {
    const p = document.createElement('p')
    p.className = 'demo-readout'
    const [live, ...sizers] = ['', ...longest].map((html) => {
      const span = document.createElement('span')
      span.innerHTML = html
      return span
    })
    for (const sizer of sizers) sizer.className = 'demo-sizer'
    p.append(live, ...sizers)
    root.append(p)
    return (html) => {
      if (live.innerHTML !== html) live.innerHTML = html
    }
  }

  return { slider, choice, readout, redraw }
}

// Follows the pointer over an element: a mouse or pen by moving, a finger by dragging sideways or tapping, so an up or
// down swipe still scrolls the page. `onPoint` gets the place from 0 to 1 across and down, and the event.
export function follow(element, onPoint) {
  element.style.touchAction = 'pan-y'
  let touch = null
  const clamp = (v) => Math.min(1, Math.max(0, v))
  const point = (event) => {
    const rect = element.getBoundingClientRect()
    onPoint(clamp((event.clientX - rect.left) / rect.width), clamp((event.clientY - rect.top) / rect.height), event)
  }
  element.addEventListener('pointerdown', (event) => {
    if (event.pointerType === 'touch') touch = { x: event.clientX, y: event.clientY, far: false, dragging: false }
  })
  element.addEventListener('pointermove', (event) => {
    if (event.pointerType !== 'touch') return point(event)
    if (!touch) return
    const across = Math.abs(event.clientX - touch.x)
    const down = Math.abs(event.clientY - touch.y)
    touch.far ||= across > 6 || down > 6
    touch.dragging ||= across > 6 && across > down
    if (touch.dragging) point(event)
  })
  element.addEventListener('pointerup', (event) => {
    if (touch && !touch.far) point(event)
    touch = null
  })
  element.addEventListener('pointercancel', () => (touch = null))
}

// On a phone, tilting it left or right: `onTilt` gets 0 to 1, with 0.5 held level. Some browsers, iPhones' among them,
// ask for permission, which only a tap can request, so there a button shows until readings arrive.
export function tilt(stage, onTilt) {
  if (!matchMedia('(pointer: coarse)').matches || !window.DeviceOrientationEvent) return
  let button = null
  window.addEventListener('deviceorientation', (event) => {
    if (event.gamma === null) return
    button?.remove()
    // Which angle is left and right depends on how the screen is turned
    const turned = screen.orientation?.angle ?? 0
    const degrees = turned === 90 ? event.beta : turned === 270 ? -event.beta : event.gamma
    onTilt(Math.min(1, Math.max(0, 0.5 + degrees / 50)))
  })
  if (typeof DeviceOrientationEvent.requestPermission !== 'function') return
  button = document.createElement('button')
  button.type = 'button'
  button.className = 'demo-tilt'
  button.textContent = 'Tilt to move'
  button.addEventListener('click', async () => {
    await DeviceOrientationEvent.requestPermission().catch(() => 'denied')
    button.remove()
  })
  stage.append(button)
}

// Bunny, floor and a rectangle of light, with exact ray tests against the bunny.
export async function rayScene(stage, renderer) {
  const source = await loadBunny(stage)
  const bunnyGeometry = source.clone()
  bunnyGeometry.applyMatrix4(new THREE.Matrix4().makeRotationY(0.5))
  const bvh = new MeshBVH(bunnyGeometry)

  const scene = new THREE.Scene()
  room(scene)
  const bunny = new THREE.Mesh(bunnyGeometry, new THREE.MeshStandardMaterial({ color: '#bdb49f', roughness: 0.65 }))
  // A cool light from behind picks out the bunny's far edge
  const rim = new THREE.DirectionalLight('#aebfe0', 0.8)
  rim.position.set(1.5, 1.2, -2.5)
  scene.add(bunny, rim, new THREE.HemisphereLight('#fff1dc', '#3a3228', 0.55))

  const light = { center: new THREE.Vector3(-1.25, 1.9, -0.85), width: 1.2, height: 0.9 }
  const panelMesh = new THREE.Mesh(
    new THREE.PlaneGeometry(1, 1),
    new THREE.MeshBasicMaterial({ color: '#fff3cf', side: THREE.DoubleSide, toneMapped: false })
  )
  panelMesh.position.copy(light.center)
  panelMesh.lookAt(0, 0.35, 0)
  panelMesh.scale.set(light.width, light.height, 1)
  panelMesh.updateMatrixWorld()
  scene.add(panelMesh)
  // A thin frame, set off from the light's face
  const frame = line(
    [[-1, -1], [1, -1], [1, 1], [-1, 1], [-1, -1]].map(([x, y]) => new THREE.Vector3(x * 0.54, y * 0.555, 0)),
    { color: YELLOW, width: 1.25, opacity: 0.7 }
  )
  panelMesh.add(frame)

  softbox(scene, panelMesh)
  const halo = glow('#ffdc8a', 2.6, 0.2)
  halo.position.copy(light.center)
  scene.add(halo)

  RectAreaLightUniformsLib.init()
  const lamp = new THREE.RectAreaLight('#ffe9c2', 7, light.width, light.height)
  lamp.position.copy(light.center)
  lamp.lookAt(0, 0.35, 0)
  // An even light from the same side, so the shadow stands out as far as it reaches
  const key = new THREE.DirectionalLight('#ffe9c2', 1.7)
  key.position.copy(light.center)
  scene.add(lamp, key)

  // A point on the light: u and v from 0 to 1 across it.
  const onLight = (u, v, target = new THREE.Vector3()) => target.set(u - 0.5, v - 0.5, 0).applyMatrix4(panelMesh.matrixWorld)
  const floor = await paintedFloor(renderer, bunnyGeometry, onLight, '#b7a282')
  scene.add(floor)

  // Points that a camera has to keep in view: the light's frame, the bunny and the dot's path
  const subject = [[-0.05, -0.05], [1.05, -0.05], [1.05, 1.05], [-0.05, 1.05]].map(([u, v]) => onLight(u, v))
  const { position } = bunnyGeometry.attributes
  for (let i = 0; i < position.count; i += 37) subject.push(new THREE.Vector3().fromBufferAttribute(position, i))
  for (const [x, z] of [[0.22, 0.4], [1.45, 1.25], [1.65, 1.05]]) subject.push(new THREE.Vector3(x, 0, z))

  const ray = new THREE.Ray()
  // Where the straight line from `from` to `to` first meets the bunny, or null.
  function blocker(from, to) {
    ray.origin.copy(from)
    ray.direction.copy(to).sub(from)
    const length = ray.direction.length()
    ray.direction.divideScalar(length)
    const hit = bvh.raycastFirst(ray, THREE.DoubleSide)
    return hit && hit.distance < length ? hit.point : null
  }

  // The share of the light a floor point sees, over an n × n grid of rays.
  const p = new THREE.Vector3()
  function visibility(from, n = 20) {
    let seen = 0
    for (let i = 0; i < n; i++) {
      for (let j = 0; j < n; j++) if (!blocker(from, onLight((i + 0.5) / n, (j + 0.5) / n, p))) seen++
    }
    return seen / (n * n)
  }

  return { scene, floor, bunny, panel: panelMesh, light, onLight, blocker, visibility, subject }
}

// A smooth line of a set width in screen pixels, through some points.
export function line(points, { color, width = 1, opacity = 1 }) {
  const geometry = new LineGeometry()
  const material = new LineMaterial({ color, linewidth: width, transparent: true, opacity, depthWrite: false })
  const mesh = new Line2(geometry, material)
  mesh.frustumCulled = false
  mesh.userData.set = (next) => geometry.setPositions(next.flatMap((p) => [p.x, p.y, p.z]))
  mesh.userData.set(points)
  return mesh
}

// The floor dot: follows the pointer over the floor, or slides along a line from the bunny's feet out of its shadow.
export function floorDot(scene, camera, canvas, floor, onMove) {
  const near = new THREE.Vector3(0.22, 0, 0.2)
  const far = new THREE.Vector3(1.45, 0, 1.05)
  const position = new THREE.Vector3()
  // A flat target on the floor: a point, a ring and a faint halo
  const flat = (geometry, opacity) =>
    new THREE.Mesh(
      geometry.rotateX(-Math.PI / 2),
      new THREE.MeshBasicMaterial({ color: CORAL, transparent: true, opacity, depthWrite: false, toneMapped: false })
    )
  const dot = flat(new THREE.CircleGeometry(0.035, 32), 1)
  dot.add(flat(new THREE.RingGeometry(0.085, 0.097, 64), 1), flat(new THREE.CircleGeometry(0.2, 48), 0.14))
  scene.add(dot)
  const raycaster = new THREE.Raycaster()
  const set = (p) => {
    position.copy(p).setY(0.005)
    dot.position.copy(position)
  }
  function pick(event) {
    const rect = canvas.getBoundingClientRect()
    const viewport = dot.userData.viewport ?? { x: 0, y: 0, width: rect.width, height: rect.height }
    const x = ((event.clientX - rect.left - viewport.x) / viewport.width) * 2 - 1
    const y = -((event.clientY - rect.top - viewport.y) / viewport.height) * 2 + 1
    if (Math.abs(x) > 1 || Math.abs(y) > 1) return
    // Not through a window laid over the view
    const over = dot.userData.window
    const [px, py] = [event.clientX - rect.left, event.clientY - rect.top]
    if (over && px > over.x && px < over.x + over.width && py > over.y && py < over.y + over.height) return
    raycaster.setFromCamera({ x, y }, camera)
    const hit = raycaster.intersectObject(floor)[0]
    if (!hit || hit.point.length() > 4) return
    set(hit.point)
    onMove()
  }
  canvas.style.cursor = 'crosshair'
  follow(canvas, (x, y, event) => pick(event))
  const along = (t) => set(new THREE.Vector3().lerpVectors(near, far, t))
  along(0.5)
  return { mesh: dot, position, along }
}

export function diagramRenderer(canvas) {
  const renderer = new THREE.WebGLRenderer({ canvas, antialias: true })
  renderer.setScissorTest(true)
  // Viewports here are in CSS pixels from the top left, as the canvas is laid out.
  const view = (scene, camera, x, y, width, height, canvasHeight) => {
    renderer.setViewport(x, canvasHeight - y - height, width, height)
    renderer.setScissor(x, canvasHeight - y - height, width, height)
    camera.aspect = width / height
    camera.updateProjectionMatrix()
    renderer.render(scene, camera)
  }
  return { renderer, view }
}
