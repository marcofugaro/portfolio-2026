// Guessing how much light a point gets by testing a few lines toward the light.
import * as THREE from 'three'
import { CORAL, YELLOW, diagramRenderer, floorDot, panel, rayScene } from '../../../src/articles/soft-shadows/common.js'
import { frameOn, glow } from '../../../src/articles/soft-shadows/set.js'

const MAX = 64

// One volley, in seconds: the rays leave one after another, fly, rest, then pull away into where they landed
const STAGGER = 0.2
const SHOOT = 0.6
const REST = 0.5
const LEAVE = 0.4
const LANDED = STAGGER + SHOOT // every ray has arrived
const CYCLE = LANDED + REST + LEAVE

const clamp = (v) => Math.min(1, Math.max(0, v))
const easeOut = (t) => 1 - (1 - t) ** 3
const easeInOut = (t) => (t < 0.5 ? 4 * t ** 3 : 1 - (-2 * t + 2) ** 3 / 2)
const pop = (t) => (t <= 0 ? 0 : 1 + 2.7 * (t - 1) ** 3 + 1.7 * (t - 1) ** 2) // a little past full size, and back

export default async function ({ canvas, stage }) {
  const { renderer, view } = diagramRenderer(canvas)
  const { scene, floor, onLight, blocker, visibility, subject } = await rayScene(stage, renderer)
  const camera = new THREE.PerspectiveCamera(36, 1, 0.1, 30)

  // Each ray is a thin rod with a bright head while it flies, and a mark where it lands.
  const rod = new THREE.CylinderGeometry(1, 1, 1, 8, 1, true).translate(0, 0.5, 0).rotateX(Math.PI / 2)
  const ball = new THREE.SphereGeometry(1, 16, 12)
  const yellow = new THREE.Color(YELLOW)
  const coral = new THREE.Color(CORAL)
  const rays = Array.from({ length: MAX }, () => {
    const material = new THREE.MeshBasicMaterial({ toneMapped: false })
    const parts = { line: new THREE.Mesh(rod, material), head: new THREE.Mesh(ball, material), mark: new THREE.Mesh(ball, material) }
    // A faint wider sleeve round the rod, and a glow where it lands
    const haze = new THREE.MeshBasicMaterial({ transparent: true, opacity: 0.06, blending: THREE.AdditiveBlending, depthWrite: false, toneMapped: false })
    haze.color = material.color
    const sleeve = new THREE.Mesh(rod, haze)
    sleeve.scale.set(3, 3, 1)
    parts.line.add(sleeve)
    const spark = glow(YELLOW, 1, 0.25)
    spark.material.color = material.color
    parts.mark.add(spark)
    spark.scale.setScalar(6)
    scene.add(parts.line, parts.head, parts.mark)
    return { ...parts, material, aim: [0.5, 0.5], end: new THREE.Vector3(), blocked: false }
  })

  const ui = panel(stage)
  let count = 4
  let pattern = 'spread'
  let history = []
  let truth = 0
  let clock = 0
  let recorded = false
  let volley = true // pick new spots to aim at
  let retrace = true // the dot moved: the same spots, from somewhere else
  const restart = () => {
    history = []
    volley = retrace = true
  }
  const dot = floorDot(scene, camera, canvas, floor, () => {
    history = []
    retrace = true
  })
  ui.slider('Rays each time', { min: 0, max: 3, value: 1, format: (i) => String([1, 4, 16, 64][i]) }, (i) => {
    count = [1, 4, 16, 64][i]
    restart()
  })
  ui.slider('Move the dot', { min: 0, max: 1, step: 0.005, value: 0.5, format: () => '' }, (t) => {
    dot.along(t)
    history = []
    retrace = true
  })
  ui.choice('Where to aim', [['Anywhere', 'random'], ['Spread out', 'spread']], pattern, (v) => {
    pattern = v
    restart()
  })
  const readout = ui.readout()

  // Spread out: one ray per cell of a grid over the light, at a random spot in its cell
  function aim(i) {
    if (pattern === 'random') return [Math.random(), Math.random()]
    const columns = Math.ceil(Math.sqrt(count))
    const rows = Math.ceil(count / columns)
    return [((i % columns) + Math.random()) / columns, (Math.floor(i / columns) + Math.random()) / rows]
  }

  function trace() {
    rays.slice(0, count).forEach((ray) => {
      onLight(...ray.aim, ray.end)
      const hit = blocker(dot.position, ray.end)
      ray.blocked = Boolean(hit)
      if (hit) ray.end.copy(hit)
    })
  }

  // Counts the volley once every ray has landed
  function record() {
    const share = rays.slice(0, count).filter((ray) => !ray.blocked).length / count
    history.push(share)
    if (history.length > 16) history.shift()
    const average = history.reduce((a, b) => a + b, 0) / history.length
    const swatch = (name, v) =>
      `<span class="demo-swatch"><i style="--v:${v.toFixed(3)}"></i>${name} <strong>${Math.round(v * 100)}%</strong></span>`
    readout(swatch('This try', share) + swatch(`Average of ${history.length}`, average) + swatch('True answer', truth))
  }

  const at = new THREE.Vector3()
  function pose() {
    const thickness = count > 16 ? 0.003 : 0.0075
    rays.forEach((ray, i) => {
      const { line, head, mark, material, end, blocked } = ray
      const local = clock - (i / count) * STAGGER
      const front = easeOut(clamp(local / SHOOT))
      const back = easeInOut(clamp((local - SHOOT - REST) / LEAVE))
      const shown = i < count && front > back
      line.visible = shown
      head.visible = shown && front < 1
      // A ray flies yellow and turns red as it meets the bunny
      material.color.copy(yellow)
      if (blocked) material.color.lerp(coral, clamp((local - SHOOT * 0.6) / 0.2))
      mark.visible = i < count && local > SHOOT * 0.6 && back < 1
      mark.position.copy(end)
      mark.scale.setScalar(thickness * 3.5 * pop(clamp((local - SHOOT * 0.6) / 0.3)) * (1 - back))
      if (!shown) return
      head.position.lerpVectors(dot.position, end, front)
      head.scale.setScalar(thickness * 2.5)
      line.position.lerpVectors(dot.position, end, back)
      line.lookAt(at.lerpVectors(dot.position, end, front))
      line.scale.set(thickness, thickness, dot.position.distanceTo(end) * (front - back))
    })
  }

  await renderer.compileAsync(scene, camera)

  let size = { width: 1, height: 1 }
  return {
    resize(width, height, pixelRatio) {
      size = { width, height }
      const narrow = width < 560
      stage.style.aspectRatio = narrow ? '4 / 5' : ''
      renderer.setPixelRatio(pixelRatio)
      renderer.setSize(width, height, false)
      // On a narrow screen, seen from further round, so the light stands over the dot
      camera.position.set(...(narrow ? [2.2, 3.4, 4.3] : [0.7, 3.2, 5]))
      camera.lookAt(-0.2, 0.8, 0)
      const margin = narrow ? 16 : 36
      frameOn(camera, subject, width, height, { top: margin, right: margin, bottom: margin, left: margin })
    },
    frame(time, delta) {
      clock += delta
      if (clock >= CYCLE) volley = retrace = true
      if (volley) {
        volley = false
        clock = 0
        recorded = false
        rays.forEach((ray, i) => (ray.aim = aim(i % count)))
      }
      if (retrace) {
        retrace = false
        recorded = false
        trace()
        truth = visibility(dot.position, 24)
        // A paused demo shows every ray where it lands
        if (!delta) clock = LANDED
      }
      if (!recorded && clock >= LANDED) {
        recorded = true
        record()
      }
      pose()
      view(scene, camera, 0, 0, size.width, size.height, size.height)
    },
  }
}
