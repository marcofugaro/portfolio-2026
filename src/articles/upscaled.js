// A scene for a WebGPU demo, drawn at one pixel to each of the page's. TAAU smooths its edges, and upscales it to
// the screen's own pixels:
//   const picture = upscaled(scene, camera)
//   pipeline.outputNode = picture.color
//   await picture.compileAsync(renderer)
//   picture.resize(renderer, width, height, pixelRatio)
import { mrt, output, pass, velocity } from 'three/tsl'
import { taau } from 'three-advanced-techniques/rendering/taau/TAAUNode.js'

// How many frames a still picture takes to come out smooth
export const SETTLE = 64

export function upscaled(scene, camera) {
  const drawn = pass(scene, camera, { samples: 0 })
  drawn.setMRT(mrt({ output, velocity }))
  const [color, depth, motion] = ['output', 'depth', 'velocity'].map((name) => drawn.getTextureNode(name))
  const upscale = taau(color, depth, motion, camera, {
    edgeDetectTolerance: 0.015, // under the depth change that drops the history, so shallow steps keep smooth edges
  })
  return {
    drawn,
    color: upscale.getTextureNode(),
    async compileAsync(renderer) {
      await drawn.compileAsync(renderer)
      await upscale.compileAsync(renderer)
    },
    // To the renderer's current canvas
    resize(renderer, width, height, pixelRatio) {
      renderer.setPixelRatio(pixelRatio)
      renderer.setSize(width, height, false)
      drawn.setResolutionScale(1.0001 / pixelRatio) // the pass rounds its size down
    },
  }
}
