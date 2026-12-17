// What a point on the floor sees when it looks up: the light, partly hidden behind the bunny.
import * as THREE from 'three'
import { CORAL, INK, PAPER, YELLOW, diagramRenderer, floorDot, line, panel, rayScene } from '../../../src/articles/soft-shadows/common.js'
import { frameOn } from '../../../src/articles/soft-shadows/set.js'

const COLUMNS = 5
const ROWS = 4
const LIGHT = '#fff3cf'
const AROUND = 1.5 // how much wider than the light the window looks
const EDGE = (AROUND - 1) / 2

export default async function ({ canvas, stage }) {
  const { renderer, view } = diagramRenderer(canvas)
  const { scene, floor, bunny, panel: lightPanel, light, onLight, blocker, visibility, subject } = await rayScene(stage, renderer)
  const camera = new THREE.PerspectiveCamera(34, 1, 0.1, 30)

  // The pyramid from the dot to the light's corners
  const corners = [[0, 0], [1, 0], [1, 1], [0, 1]].map(([u, v]) => onLight(u, v))
  const edges = corners.map(() => {
    const edge = line([new THREE.Vector3(), new THREE.Vector3()], { color: PAPER, opacity: 0.55 })
    scene.add(edge)
    return edge
  })
  const sides = new THREE.Mesh(
    new THREE.BufferGeometry().setAttribute('position', new THREE.Float32BufferAttribute(4 * 3 * 3, 3)),
    new THREE.MeshBasicMaterial({ color: YELLOW, transparent: true, opacity: 0.05, side: THREE.DoubleSide, depthWrite: false })
  )
  sides.frustumCulled = false
  scene.add(sides)

  // A few rays inside it, one per patch of the light: each stops where it meets the bunny
  const rays = Array.from({ length: COLUMNS * ROWS }, (_, i) => {
    const u = ((i % COLUMNS) + 0.5) / COLUMNS
    const v = (Math.floor(i / COLUMNS) + 0.5) / ROWS
    const path = line([new THREE.Vector3(), new THREE.Vector3()], { color: YELLOW, width: 1.5 })
    const end = new THREE.Mesh(new THREE.SphereGeometry(0.014, 12, 8), new THREE.MeshBasicMaterial({ color: CORAL, toneMapped: false }))
    scene.add(path, end)
    return { u, v, to: onLight(u, v), path, end }
  })

  // The window: the view from the dot, with that pyramid framed in the middle, so the light is always a rectangle there
  const seen = new THREE.Scene()
  seen.background = new THREE.Color('#2c2924')
  const face = new THREE.Mesh(
    lightPanel.geometry,
    new THREE.ShaderMaterial({
      side: THREE.DoubleSide,
      vertexShader: 'varying vec2 at; void main() { at = uv - 0.5; gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0); }',
      fragmentShader: 'varying vec2 at; void main() { gl_FragColor = vec4(mix(vec3(1.0, 0.97, 0.87), vec3(0.98, 0.86, 0.55), smoothstep(0.1, 0.7, length(at))), 1.0); }',
    })
  )
  lightPanel.matrixWorld.decompose(face.position, face.quaternion, face.scale)
  // The bunny against the light: dark, with its outline catching some
  const silhouette = new THREE.ShaderMaterial({
    side: THREE.DoubleSide,
    vertexShader: `varying vec3 n; varying vec3 p; void main() {
      vec4 view = modelViewMatrix * vec4(position, 1.0);
      n = normalMatrix * normal; p = view.xyz; gl_Position = projectionMatrix * view; }`,
    fragmentShader: `varying vec3 n; varying vec3 p; void main() {
      float edge = pow(1.0 - abs(dot(normalize(n), normalize(p))), 2.0);
      gl_FragColor = vec4(mix(vec3(0.17, 0.15, 0.12), vec3(0.68, 0.57, 0.36), edge), 1.0); }`,
  })
  seen.add(face, new THREE.Mesh(bunny.geometry, silhouette))
  const eye = new THREE.PerspectiveCamera()
  eye.quaternion.copy(lightPanel.quaternion)
  const right = new THREE.Vector3(1, 0, 0).applyQuaternion(eye.quaternion)
  const up = new THREE.Vector3(0, 1, 0).applyQuaternion(eye.quaternion)
  const out = new THREE.Vector3(0, 0, 1).applyQuaternion(eye.quaternion)
  const offset = new THREE.Vector3()
  function aimEye(from) {
    eye.position.copy(from)
    offset.copy(light.center).sub(from)
    const depth = Math.max(0.05, -offset.dot(out))
    const near = 0.01
    const k = near / depth
    const x = offset.dot(right)
    const y = offset.dot(up)
    const width = light.width * AROUND
    const height = light.height * AROUND
    eye.projectionMatrix.makePerspective((x - width / 2) * k, (x + width / 2) * k, (y + height / 2) * k, (y - height / 2) * k, near, depth + 3)
    eye.projectionMatrixInverse.copy(eye.projectionMatrix).invert()
  }

  const frame = document.createElement('div')
  frame.className = 'demo-window'
  frame.innerHTML = `<header><span>From the dot</span><strong></strong></header><svg viewBox="${-EDGE * COLUMNS} ${-EDGE * ROWS} ${AROUND * COLUMNS} ${AROUND * ROWS}" preserveAspectRatio="none"><rect width="${COLUMNS}" height="${ROWS}" fill="none" stroke="${YELLOW}" stroke-width=".04"/>${rays
    .map(({ u, v }) => `<circle cx="${u * COLUMNS}" cy="${(1 - v) * ROWS}" r=".1" stroke="${INK}" stroke-width=".04"/>`)
    .join('')}</svg>`
  stage.append(frame)
  const marks = frame.querySelectorAll('circle')
  const percent = frame.querySelector('strong')

  const ui = panel(stage)
  let touched = false
  let dirty = true
  const moved = () => {
    touched = true
    dirty = true
  }
  const dot = floorDot(scene, camera, canvas, floor, moved)
  const slide = ui.slider('Move the dot', { min: 0, max: 1, step: 0.005, value: 0.5, format: () => '' }, (t) => {
    dot.along(t)
    moved()
  })
  const readout = ui.readout()

  function update() {
    const from = dot.position
    corners.forEach((corner, i) => edges[i].userData.set([from, corner]))
    const positions = sides.geometry.attributes.position
    corners.forEach((corner, i) => {
      ;[from, corner, corners[(i + 1) % 4]].forEach((p, k) => positions.setXYZ(i * 3 + k, p.x, p.y, p.z))
    })
    positions.needsUpdate = true
    rays.forEach(({ to, path, end }, i) => {
      const hit = blocker(from, to)
      path.userData.set([from, hit ?? to])
      path.material.color.set(hit ? CORAL : YELLOW)
      path.material.opacity = hit ? 0.9 : 0.75
      end.visible = Boolean(hit)
      if (hit) end.position.copy(hit)
      marks[i].setAttribute('fill', hit ? CORAL : LIGHT)
    })
    aimEye(from)
    const share = Math.round(visibility(from) * 100)
    percent.textContent = `${share}%`
    readout(`The dot sees <strong>${share}%</strong> of the light, so it gets ${share}% of its brightness.`)
  }

  await renderer.compileAsync(scene, camera)
  await renderer.compileAsync(seen, eye)

  let size = { width: 1, height: 1 }
  let inset = { x: 0, y: 0, width: 1, height: 1 }

  return {
    resize(width, height, pixelRatio) {
      size = { width, height }
      const narrow = width < 560
      stage.style.aspectRatio = narrow ? '4 / 5' : ''
      renderer.setPixelRatio(pixelRatio)
      renderer.setSize(width, height, false)
      // Top right, in the light's own shape
      const w = Math.round(narrow ? width * 0.4 : width * 0.27)
      const h = Math.round((w * light.height) / light.width)
      const margin = narrow ? 12 : 20
      inset = { x: width - w - margin, y: margin + 22, width: w, height: h }
      Object.assign(frame.style, { left: `${inset.x - 1}px`, top: `${inset.y - 1}px`, width: `${w + 2}px`, height: `${h + 2}px` })
      camera.position.set(...(narrow ? [0.9, 3.6, 4.9] : [0.7, 3.2, 5]))
      camera.lookAt(-0.2, 0.8, 0)
      // On a narrow screen the light stands beside the window; on a wide one the whole scene does
      frameOn(camera, subject, width, height, narrow
        ? { top: 56, right: 10, bottom: 20, left: 10 }
        : { top: 34, right: w * 0.7, bottom: 16, left: 34 })
    },
    frame(time, delta) {
      if (!touched && delta) {
        const t = 0.5 - 0.42 * Math.sin(time * 0.5)
        dot.along(t)
        slide.set(t)
        dirty = true
      }
      if (dirty) {
        dirty = false
        update()
      }
      const { width, height } = size
      dot.mesh.userData.window = inset
      view(scene, camera, 0, 0, width, height, height)
      // The window keeps the light's shape, whatever the camera's own aspect
      renderer.setViewport(inset.x, height - inset.y - inset.height, inset.width, inset.height)
      renderer.setScissor(inset.x, height - inset.y - inset.height, inset.width, inset.height)
      renderer.render(seen, eye)
    },
  }
}
