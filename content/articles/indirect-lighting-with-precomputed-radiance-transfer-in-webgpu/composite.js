// The recorded frame before and after its composite pass, split by a line that the reader drags.
import { divider, follow } from '../../../src/articles/precomputed-lighting/common.js'
import { outputRatio } from '../../../src/articles/upscaled.js'

const load = async (name) => {
  const image = new Image()
  image.src = new URL(name, import.meta.url).href
  await image.decode()
  return image
}

export default async function ({ canvas, stage }) {
  const [before, after] = await Promise.all([load('./composite-off.webp'), load('./composite-on.webp')])
  const context = canvas.getContext('2d')

  const split = { value: 0.5 }
  const { left, right, move } = divider(stage, split, 'Divider between the frame before and after the composite')
  left.textContent = 'Before the composite'
  right.textContent = 'After'

  canvas.style.cursor = 'ew-resize'
  follow(canvas, (x, y, event) => {
    if (event.pointerType === 'touch' || event.buttons) move(x)
  })
  canvas.addEventListener('pointerdown', (event) => {
    if (event.pointerType === 'touch' || event.button) return
    move((event.clientX - canvas.getBoundingClientRect().left) / canvas.clientWidth)
  })
  move(0.5)

  return {
    resize(width, height, pixelRatio) {
      canvas.width = Math.round(width * outputRatio(pixelRatio))
      canvas.height = Math.round(height * outputRatio(pixelRatio))
    },
    frame() {
      const { width, height } = canvas
      const x = split.value * after.width
      context.drawImage(before, 0, 0, width, height)
      if (x < after.width) context.drawImage(after, x, 0, after.width - x, after.height, split.value * width, 0, (1 - split.value) * width, height)
    },
  }
}
