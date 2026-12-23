// Drawn over the portals demo's view from above: every room's outline and name, the eye, and what it sees through the
// doorways. A click or tap on it picks a place on the ship.
import { INK, PAPER, YELLOW } from './common.js'

const PAD = 14

export function planOverlay(stage, { cells, doors, bounds: [x0, z0, x1, z1] }, onPick) {
  const canvas = document.createElement('canvas')
  canvas.style.cursor = 'crosshair'
  canvas.style.touchAction = 'pan-y'
  stage.append(canvas)
  const c = canvas.getContext('2d')
  const mono = getComputedStyle(document.documentElement).getPropertyValue('--mono') || 'ui-monospace, monospace'
  const action = matchMedia('(pointer: coarse)').matches ? 'tap to move' : 'click to move'
  // The passages go unnamed, for lack of room
  const rooms = cells.filter(({ name }) => !doors.some(({ a }) => a === name))
  const [mx, mz] = [(x0 + x1) / 2, (z0 + z1) / 2]
  let [width, height, k] = [0, 0, 1] // k: px a metre
  const toPlan = (x, z) => [width / 2 + (x - mx) * k, height / 2 + (z - mz) * k]

  canvas.addEventListener('click', (event) => {
    const x = (event.offsetX - width / 2) / k + mx
    const z = (event.offsetY - height / 2) / k + mz
    if (x > x0 && x < x1 && z > z0 && z < z1) onPick(x, z)
  })

  return {
    canvas,

    // The pane's size in px; returns the plan's scale, in px a metre
    resize(w, h, pixelRatio) {
      ;[width, height] = [w, h]
      Object.assign(canvas, { width: Math.round(w * pixelRatio), height: Math.round(h * pixelRatio) })
      k = Math.min((w - 2 * PAD) / (x1 - x0), (h - 2 * PAD) / (z1 - z0))
      return k
    },

    // `drawn`: the names of the cells drawn. `seen`: cell → { sights }, the bearings the camera sees each cell through,
    // or null for its whole view, `sight`.
    draw({ eye, sight, seen, drawn }) {
      const scale = canvas.width / width
      c.setTransform(scale, 0, 0, scale, 0, 0)
      c.clearRect(0, 0, width, height)
      const outline = (cell) => {
        c.beginPath()
        for (const [a, b, u, v] of cell.rects) c.rect(...toPlan(a, b), (u - a) * k, (v - b) * k)
      }

      // The walls: every cell's outline, without the edges inside it
      c.strokeStyle = '#8b8d85'
      c.lineWidth = 2
      for (const cell of cells) {
        outline(cell)
        c.stroke()
      }
      c.globalCompositeOperation = 'destination-out'
      for (const cell of cells) {
        outline(cell)
        c.fill()
      }
      c.globalCompositeOperation = 'source-over'
      // A room that isn't drawn stays blank, whatever its neighbours' floors run into it
      c.fillStyle = '#0a0c0b'
      for (const cell of cells) {
        if (drawn.has(cell.name)) continue
        outline(cell)
        c.fill()
      }

      const [ex, ey] = toPlan(eye.x, eye.z)
      const fan = ({ mid, half }) => {
        c.beginPath()
        c.moveTo(ex, ey)
        c.arc(ex, ey, width + height, mid - half, mid + half)
        c.closePath()
        c.fill()
      }
      c.fillStyle = YELLOW
      c.globalAlpha = seen ? 0.35 : 0.2
      if (seen) {
        for (const cell of cells) {
          c.save()
          outline(cell)
          c.clip()
          for (const through of seen.get(cell.name)?.sights ?? []) fan(through)
          c.restore()
        }
      } else fan(sight)
      c.globalAlpha = 1

      c.font = `500 ${k > 13 ? 10 : 9}px ${mono}`
      c.lineJoin = 'round'
      c.lineWidth = 3
      c.strokeStyle = '#0d0f0e'
      c.fillStyle = PAPER
      for (const { name, rects } of rooms) {
        const [x, y] = toPlan(rects[0][0], rects[0][3])
        c.globalAlpha = drawn.has(name) ? 1 : 0.5
        c.strokeText(name, x + 5, y - 6)
        c.fillText(name, x + 5, y - 6)
      }
      c.globalAlpha = 0.6
      c.fillText(action, PAD, height - PAD)
      c.globalAlpha = 1

      // The eye, and the way it faces
      c.strokeStyle = YELLOW
      c.lineWidth = 2
      c.beginPath()
      c.moveTo(ex, ey)
      c.lineTo(ex + Math.cos(sight.mid) * 14, ey + Math.sin(sight.mid) * 14)
      c.stroke()
      c.fillStyle = YELLOW
      c.strokeStyle = INK
      c.beginPath()
      c.arc(ex, ey, 5, 0, 2 * Math.PI)
      c.fill()
      c.stroke()
    },
  }
}
