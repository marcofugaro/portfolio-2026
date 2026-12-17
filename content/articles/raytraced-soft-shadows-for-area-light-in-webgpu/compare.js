// The real-time shadow against Blender's path tracer: one scene rendered by both, split by a divider that the reader
// moves with a mouse over it, or drags or taps with a finger.
import { follow } from '../../../src/articles/soft-shadows/common.js'

const NAMES = ['Real time', 'Blender Cycles']

const load = async (name) => {
  const image = new Image()
  image.src = new URL(name, import.meta.url).href
  await image.decode()
  return image
}

export default async function ({ canvas, stage }) {
  const [realtime, blender] = await Promise.all([load('./compare-realtime.webp'), load('./compare-blender.webp')])
  const context = canvas.getContext('2d')

  const element = (tag, className, text = '') => {
    const node = document.createElement(tag)
    node.className = className
    node.textContent = text
    stage.append(node)
    return node
  }
  const line = element('i', 'demo-split-line')
  NAMES.forEach((name, i) => element('span', `demo-label ${i ? 'right' : ''}`, name))
  const range = element('input', 'demo-split')
  Object.assign(range, { type: 'range', min: 0, max: 100, value: 50 })
  range.setAttribute('aria-label', `Divider between “${NAMES[0]}” and “${NAMES[1]}”`)

  // Every change also redraws a paused demo
  const redraw = () => stage.dispatchEvent(new Event('pointermove'))
  const move = (x) => {
    range.value = x * 100
    redraw()
  }
  range.addEventListener('input', redraw)
  canvas.style.cursor = 'ew-resize'
  follow(canvas, move)

  return {
    resize(width, height, ratio) {
      canvas.width = Math.round(width * ratio)
      canvas.height = Math.round(height * ratio)
    },
    frame() {
      const { width, height } = canvas
      const split = range.value / 100
      line.style.left = `${range.value}%`
      context.drawImage(realtime, 0, 0, width, height)
      const x = split * blender.width
      context.drawImage(blender, x, 0, blender.width - x, blender.height, split * width, 0, (1 - split) * width, height)
    },
  }
}
