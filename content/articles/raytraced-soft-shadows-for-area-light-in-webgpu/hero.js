// The finished effect: a bunny under a square light that follows the pointer. Dragging a mouse looks around.
import * as THREE from 'three/webgpu'
import { OrbitControls } from 'three/addons/controls/OrbitControls.js'
import { follow, panel, tilt } from '../../../src/articles/soft-shadows/common.js'
import { TARGET, createCamera, createRenderer, createStudio } from '../../../src/articles/soft-shadows/studio.js'
import { SETTLE, upscaled } from '../../../src/articles/upscaled.js'

export default async function ({ canvas, stage }) {
  const renderer = await createRenderer(canvas)
  const camera = createCamera()
  const studio = await createStudio(renderer, stage)
  const picture = upscaled(studio.scene, camera)
  const pipeline = new THREE.RenderPipeline(renderer)
  pipeline.outputNode = picture.color
  // A finger moves the light, so only a mouse or pen looks around; this has to hear the press before the controls do
  let controls
  canvas.addEventListener('pointerdown', (e) => (controls.enabled = e.pointerType !== 'touch'), true)
  controls = new OrbitControls(camera, canvas)
  controls.target.set(...TARGET)
  controls.enableDamping = true
  // The wheel and a vertical swipe scroll the page, and the camera stays above the floor
  controls.enableZoom = controls.enablePan = false
  controls.maxPolarAngle = 0.47 * Math.PI

  const ui = panel(stage)
  let swinging = true
  let clock = 0
  // The real Stanford Bunny is 15.4 cm tall, and the studio draws it 1.6 units tall
  const cm = (units) => `${Math.round((units * 15.4) / 1.6)} cm`
  ui.slider('Light size', { min: 0.2, max: 5.2, step: 0.1, value: 4, format: cm }, (size) => studio.place({ size }))
  const where = ui.slider(
    'Light position',
    { min: -180, max: 180, value: -30, format: (v) => `${Math.round(v)}°` },
    (around) => {
      swinging = false
      studio.place({ around })
    }
  )

  // Across moves the light round the bunny, as seen from where you look; down lowers it, for a longer shadow
  const swing = (x, y) => {
    swinging = false
    const around = THREE.MathUtils.radToDeg(controls.getAzimuthalAngle()) + (x - 0.5) * 240
    const wrapped = THREE.MathUtils.euclideanModulo(around + 180, 360) - 180
    studio.place({ around: wrapped, ...(y === undefined ? {} : { height: 3.8 - 2.6 * y }) })
    where.set(Math.round(wrapped))
  }
  follow(canvas, (x, y, event) => {
    if (event.pointerType !== 'touch' && event.buttons) return // looking around
    swing(x, y)
  })
  // Tilting a phone swings the light round, and keeps its height
  tilt(stage, swing)

  camera.userData.fit(16, 9)
  await studio.shadow.compileAsync(renderer, studio.scene, camera)
  await picture.compileAsync(renderer)

  return {
    settle: SETTLE,
    resize(width, height, pixelRatio) {
      picture.resize(renderer, width, height, pixelRatio)
      studio.shadow.resolutionScale = 0.5 / pixelRatio // half of the scene's own pixels
      camera.userData.fit(width, height)
    },
    frame(time, delta) {
      if (swinging && delta) {
        clock += delta
        const around = -30 + 30 * Math.sin(clock * 0.5)
        studio.place({ around })
        where.set(around)
      }
      controls.update()
      studio.update(renderer, camera, !delta)
      pipeline.render()
    },
  }
}
