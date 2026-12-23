// The shadow before and after its two kinds of clean-up: averaging frames and smoothing neighbours.
import { panel } from '../../../src/articles/soft-shadows/common.js'
import { createCamera, createRenderer, createStudio, splitView } from '../../../src/articles/soft-shadows/studio.js'

const LEFT = {
  none: { name: 'Raw', temporalAccumulation: false, blurEnabled: false },
  average: { name: 'Accumulate only', temporalAccumulation: true, blurEnabled: false },
  blur: { name: 'Denoise only', temporalAccumulation: false, blurEnabled: true },
}

export default async function ({ canvas, stage }) {
  // No TAAU, which would average away the noise this shows
  const renderer = await createRenderer(canvas, { antialias: true })
  const camera = createCamera()
  const studios = [await createStudio(renderer, stage), await createStudio(renderer, stage)]
  const [left] = studios
  const apply = (key) => {
    const { temporalAccumulation, blurEnabled } = LEFT[key]
    Object.assign(left.shadow, { temporalAccumulation, blurEnabled })
  }
  apply('none')
  const view = splitView(renderer, camera, stage, studios, [LEFT.none.name, 'Both'])

  const ui = panel(stage)
  let moving = false
  let clock = 0
  ui.choice('Left side', [['Raw', 'none'], ['Accumulate only', 'average'], ['Denoise only', 'blur']], 'none', (key) => {
    apply(key)
    view.rename(0, LEFT[key].name)
  })
  ui.choice('Show', [['The picture', false], ['Just the shadow', true]], false, view.showShadowOnly)
  ui.choice('Light', [['Still', false], ['Moving', true]], false, (v) => (moving = v))

  camera.userData.fit(16, 9)
  for (const studio of studios) await studio.shadow.compileAsync(renderer, studio.scene, camera)
  await view.compileAsync()

  return {
    resize(width, height, pixelRatio) {
      // One pixel per CSS pixel, even on a retina screen, keeps two shadows and their clean-up passes smooth
      renderer.setPixelRatio(1)
      renderer.setSize(width, height, false)
      camera.userData.fit(width, height)
    },
    frame(time, delta) {
      if (moving && delta) {
        clock += delta
        const around = -30 + 35 * Math.sin(clock * 0.9)
        for (const studio of studios) studio.place({ around })
      }
      // Without averaging, one frame is all there is
      studios.forEach((studio) => studio.update(renderer, camera, !delta && studio.shadow.temporalAccumulation))
      view.render()
    },
  }
}
