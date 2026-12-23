// Shared by the lighting article's demos: a WebGPU renderer, and a line that splits the picture.
import * as THREE from 'three/webgpu'

export { CORAL, INK, PAPER, YELLOW, follow, panel, tilt } from '../shared.js'

// The game's near-black, behind every demo
export const DECK = '#0d0f0e'

export async function createRenderer(canvas, options = {}) {
  const unsupported = new Error('it needs a browser with WebGPU, such as a recent Chrome, Edge or Safari')
  if (!navigator.gpu) throw unsupported
  const renderer = new THREE.WebGPURenderer({ canvas, antialias: true, ...options })
  await renderer.init()
  if (!renderer.backend.isWebGPUBackend) throw unsupported
  return renderer
}

// A line that divides the picture in two, under a label for each side. `split` is an object with the line's place as
// its value, 0 to 1 across, such as the uniform a shader reads.
export function divider(stage, split, label) {
  const element = (tag, className, props) => stage.appendChild(Object.assign(document.createElement(tag), { className, ...props }))
  const line = element('i', 'demo-split-line')
  const left = element('span', 'demo-label')
  const right = element('span', 'demo-label right')
  const range = element('input', 'demo-split', { type: 'range', min: 0, max: 100, step: 1 })
  range.setAttribute('aria-label', label)
  function move(x) {
    split.value = Math.min(1, Math.max(0, x))
    line.style.left = `${100 * split.value}%`
    range.value = 100 * split.value
  }
  range.addEventListener('input', () => {
    move(range.value / 100)
    stage.dispatchEvent(new Event('pointermove'))
  })
  return { left, right, move }
}
