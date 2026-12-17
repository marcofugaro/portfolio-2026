// What the light sees of the bunny, shown as a picture: what each pixel remembers, and the squares that let a
// line skip across empty space.
import * as THREE from 'three'
import { MeshBVH } from 'three-mesh-bvh'
import { CORAL, INK, PAPER, YELLOW, follow, loadBunny, panel } from '../../../src/articles/soft-shadows/common.js'

const SIZE = 320 // the photo's pixels, across and down
const EYE = new THREE.Vector3(-1.25, 1.9, -0.85) // the middle of the light
const TARGET = new THREE.Vector3(0, 0.42, 0)
const SQUARES = [1, 2, 4, 8, 16, 32, 64]

const rgb = (hex) => [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16))
const mixColour = (a, b, t) => a.map((v, i) => Math.round(v + (b[i] - v) * t))

// For every pixel: where the first surface starts and ends, and where the next one starts. NaN where there is none.
// The photo is framed to fit the bunny.
export function takePhoto(geometry) {
  const bvh = new MeshBVH(geometry)
  const forward = TARGET.clone().sub(EYE).normalize()
  const right = new THREE.Vector3().crossVectors(forward, new THREE.Vector3(0, 1, 0)).normalize()
  const up = new THREE.Vector3().crossVectors(right, forward)
  const ray = new THREE.Ray(EYE.clone(), new THREE.Vector3())
  const cast = (u, v) => {
    ray.direction.copy(forward).addScaledVector(right, u).addScaledVector(up, v).normalize()
    return bvh.raycast(ray, THREE.DoubleSide).map((h) => h.distance).sort((a, b) => a - b)
  }

  // A coarse look at a wide view finds where the bunny is
  const wide = 0.5
  const coarse = 48
  let [left, rightmost, bottom, top] = [Infinity, -Infinity, Infinity, -Infinity]
  for (let j = 0; j < coarse; j++) {
    for (let i = 0; i < coarse; i++) {
      const u = (((i + 0.5) / coarse) * 2 - 1) * wide
      const v = (1 - ((j + 0.5) / coarse) * 2) * wide
      if (!cast(u, v).length) continue
      left = Math.min(left, u)
      rightmost = Math.max(rightmost, u)
      bottom = Math.min(bottom, v)
      top = Math.max(top, v)
    }
  }
  const centre = [(left + rightmost) / 2, (bottom + top) / 2]
  const reach = (Math.max(rightmost - left, top - bottom) / 2) * 1.12

  const near = new Float32Array(SIZE * SIZE).fill(NaN)
  const far = new Float32Array(SIZE * SIZE).fill(NaN)
  const next = new Float32Array(SIZE * SIZE).fill(NaN)
  const castAt = (x, y) => cast(centre[0] + ((x / SIZE) * 2 - 1) * reach, centre[1] + (1 - (y / SIZE) * 2) * reach)
  for (let j = 0; j < SIZE; j++) {
    for (let i = 0; i < SIZE; i++) {
      const hits = castAt(i + 0.5, j + 0.5)
      if (!hits.length) continue
      const k = j * SIZE + i
      near[k] = hits[0]
      far[k] = hits[1] ?? hits[0]
      if (hits.length > 2) next[k] = hits[2]
    }
  }

  // Anti-aliasing: pixels on the silhouette take four more samples, and keep the share that hit as `cover`. A pixel
  // the centre missed but a sample hit borrows that sample's distances, only to be drawn, faded by its cover.
  const cover = new Float32Array(SIZE * SIZE)
  const shown = { near: near.slice(), far: far.slice(), next: next.slice() }
  const SAMPLES = [[0.375, 0.125], [0.875, 0.375], [0.125, 0.625], [0.625, 0.875]]
  const hit = (i, j) => i >= 0 && j >= 0 && i < SIZE && j < SIZE && !Number.isNaN(near[j * SIZE + i])
  for (let j = 0; j < SIZE; j++) {
    for (let i = 0; i < SIZE; i++) {
      const k = j * SIZE + i
      const inside = hit(i, j)
      let edge = false
      for (let dj = -1; dj <= 1 && !edge; dj++) for (let di = -1; di <= 1; di++) if (hit(i + di, j + dj) !== inside) edge = true
      if (!edge) {
        cover[k] = inside ? 1 : 0
        continue
      }
      let covered = 0
      for (const [x, y] of SAMPLES) {
        const hits = castAt(i + x, j + y)
        if (!hits.length) continue
        covered++
        if (inside || !Number.isNaN(shown.near[k])) continue
        shown.near[k] = hits[0]
        shown.far[k] = hits[1] ?? hits[0]
        if (hits.length > 2) shown.next[k] = hits[2]
      }
      cover[k] = covered / SAMPLES.length
    }
  }
  return { near, far, next, cover, shown }
}

// The nearest and the farthest depth in each square of `size` × `size` pixels. NaN for a square with nothing in it.
export function squaresOf({ near, far }, size) {
  const across = SIZE / size
  const lowest = new Float32Array(across * across).fill(NaN)
  const highest = new Float32Array(across * across).fill(NaN)
  for (let j = 0; j < SIZE; j++) {
    for (let i = 0; i < SIZE; i++) {
      const k = j * SIZE + i
      if (Number.isNaN(near[k])) continue
      const s = Math.floor(j / size) * across + Math.floor(i / size)
      if (!(lowest[s] <= near[k])) lowest[s] = near[k]
      if (!(highest[s] >= far[k])) highest[s] = far[k]
    }
  }
  return { across, lowest, highest }
}

export default async function ({ canvas, stage }) {
  const geometry = (await loadBunny(stage)).clone()
  geometry.applyMatrix4(new THREE.Matrix4().makeRotationY(0.5))
  const photo = takePhoto(geometry)
  const ctx = canvas.getContext('2d')

  const filled = (values) => values.filter((d) => !Number.isNaN(d))
  const closest = Math.min(...filled(photo.near))
  const farthest = Math.max(...filled(photo.far))
  const thickest = Math.max(...photo.near.map((d, k) => (Number.isNaN(d) ? 0 : photo.far[k] - d)))
  const distanceShare = (d) => (d - closest) / (farthest - closest)

  const EMPTY = rgb(INK)
  const NEAR = { first: rgb('#fff1a8'), second: rgb('#ffffff'), thick: rgb(CORAL) }
  const FAR = { first: rgb('#6a5418'), second: rgb('#5d5a52'), thick: rgb('#3a2a24') }
  const ramp = (kind, t) => mixColour(NEAR[kind], FAR[kind], Math.min(1, Math.max(0, t)))

  const views = [
    ['Depth', 'first'],
    ['Thickness', 'thick'],
    ['Depth peel', 'second'],
    ['Min/max pyramid', 'squares'],
  ]
  const state = { view: 'first', size: 16, hover: null }

  // The picture of the current view, one pixel per photo pixel
  const picture = new OffscreenCanvas(SIZE, SIZE)
  const pictureContext = picture.getContext('2d')
  const image = pictureContext.createImageData(SIZE, SIZE)
  function paint() {
    const { data } = image
    const put = (k, colour) => {
      data[k * 4] = colour[0]
      data[k * 4 + 1] = colour[1]
      data[k * 4 + 2] = colour[2]
      data[k * 4 + 3] = 255
    }
    const { cover } = photo
    const { near, far, next } = photo.shown
    if (state.view === 'squares') {
      const { across, lowest, highest } = squaresOf(photo, state.size)
      for (let j = 0; j < SIZE; j++) {
        for (let i = 0; i < SIZE; i++) {
          const s = Math.floor(j / state.size) * across + Math.floor(i / state.size)
          // Each square keeps two numbers: its nearest on the left half, its farthest on the right
          const left = state.size === 1 || i % state.size < state.size / 2
          if (Number.isNaN(lowest[s])) put(j * SIZE + i, EMPTY)
          else put(j * SIZE + i, ramp('first', distanceShare(left ? lowest[s] : highest[s])))
        }
      }
    } else {
      for (let k = 0; k < SIZE * SIZE; k++) {
        if (Number.isNaN(near[k]) || cover[k] === 0) put(k, EMPTY)
        else {
          let colour
          if (state.view === 'first') colour = ramp('first', distanceShare(near[k]))
          else if (state.view === 'thick') colour = ramp('thick', 1 - (far[k] - near[k]) / thickest)
          // Behind the first surface: a dim copy of it, and the second layer in white
          else if (Number.isNaN(next[k])) colour = mixColour(EMPTY, ramp('first', distanceShare(near[k])), 0.22)
          else colour = ramp('second', distanceShare(next[k]))
          put(k, mixColour(EMPTY, colour, cover[k]))
        }
      }
    }
    pictureContext.putImageData(image, 0, 0)
  }

  // The bunny is 1 unit tall here, and the real Stanford Bunny 15.4 cm
  const cm = (units) => `${(units * 15.4).toFixed(1)} cm`
  // What each view says, about itself and about the pixel or square under the pointer
  const TEXT = {
    first: {
      intro: '<strong>The light took a photo of the bunny.</strong> Each pixel stores one number: how far away the first thing is. Brighter is closer. Point at it.',
      pixel: (near) => `<strong>This pixel:</strong> the first part of the bunny is ${cm(near)} from the light.`,
    },
    thick: {
      intro: '<strong>A distance says where something starts, not where it ends.</strong> A second picture, of the back faces, adds where it ends. Redder is thicker.',
      pixel: (near, far) => `<strong>This pixel:</strong> the bunny starts ${cm(near)} away and ends ${cm(far)} away: ${cm(far - near)} thick.`,
    },
    second: {
      intro: '<strong>A pixel can hide more than one thing.</strong> The white pixels have a second part of the bunny behind the first, like an ear behind a head.',
      pixel: (next) => `<strong>This pixel:</strong> a second part of the bunny hides behind the first, ${cm(next)} from the light.`,
    },
    squares: {
      intro: '<strong>Squares of pixels, each remembering its nearest and its farthest.</strong> Left half: nearest. Right half: farthest. Make the squares bigger, and point at one.',
      empty: '<strong>This square is empty.</strong> A line crossing it needs one look, and skips every pixel inside.',
      square: (low, high) => `<strong>This square:</strong> the bunny in it is between ${cm(low)} and ${cm(high)} away. A line passing in front of ${cm(low)}, or behind ${cm(high)}, skips the whole square at once.`,
    },
  }
  function words() {
    const { hover, view } = state
    const text = TEXT[view]
    if (view === 'squares') {
      if (!hover) return text.intro
      const { across, lowest, highest } = squaresOf(photo, state.size)
      const s = Math.floor(hover.j / state.size) * across + Math.floor(hover.i / state.size)
      return Number.isNaN(lowest[s]) ? text.empty : text.square(lowest[s], highest[s])
    }
    const k = hover ? hover.j * SIZE + hover.i : -1
    if (k < 0 || Number.isNaN(photo.near[k])) return text.intro
    if (view === 'first') return text.pixel(photo.near[k])
    if (view === 'thick') return text.pixel(photo.near[k], photo.far[k])
    return Number.isNaN(photo.next[k]) ? text.intro : text.pixel(photo.next[k])
  }

  const ui = panel(stage)
  // Any distance will do to size the texts: they all print as long
  const readout = ui.readout(Object.values(TEXT).flatMap((t) => Object.values(t).map((v) => (typeof v === 'function' ? v(2, 3) : v))))
  ui.choice('Look at', views, 'first', (view) => {
    state.view = view
    sizeControl.style.visibility = view === 'squares' ? '' : 'hidden'
    paint()
  })
  ui.slider('Square size', { min: 0, max: SQUARES.length - 1, value: 4, format: (v) => `${SQUARES[v]} × ${SQUARES[v]}` }, (v) => {
    state.size = SQUARES[v]
    paint()
  })
  // The slider only matters on the squares
  const sizeControl = stage.nextElementSibling.lastElementChild
  sizeControl.style.visibility = 'hidden'

  let size = { width: 1, height: 1, ratio: 1 }
  const layout = () => {
    const side = Math.max(1, Math.floor(Math.min(size.width - 24, size.height - 62)))
    return { side, x: Math.round((size.width - side) / 2), y: 12 }
  }
  follow(canvas, (u, v) => {
    const { side, x, y } = layout()
    const i = Math.floor(((u * size.width - x) / side) * SIZE)
    const j = Math.floor(((v * size.height - y) / side) * SIZE)
    state.hover = i >= 0 && j >= 0 && i < SIZE && j < SIZE ? { i, j } : null
  })
  canvas.addEventListener('pointerleave', () => (state.hover = null))

  function draw() {
    const { width, height, ratio } = size
    const { side, x, y } = layout()
    ctx.setTransform(ratio, 0, 0, ratio, 0, 0)
    ctx.fillStyle = INK
    ctx.fillRect(0, 0, width, height)
    ctx.imageSmoothingEnabled = false
    ctx.drawImage(picture, x, y, side, side)
    const cell = side / SIZE
    ctx.strokeStyle = 'rgb(237 228 203 / .35)'
    ctx.lineWidth = 1
    ctx.strokeRect(x - 0.5, y - 0.5, side + 1, side + 1)

    // The squares' edges, and what is under the pointer
    if (state.view === 'squares' && state.size >= 4) {
      ctx.strokeStyle = 'rgb(237 228 203 / .28)'
      ctx.beginPath()
      for (let i = 0; i <= SIZE; i += state.size) {
        ctx.moveTo(x + i * cell, y)
        ctx.lineTo(x + i * cell, y + side)
        ctx.moveTo(x, y + i * cell)
        ctx.lineTo(x + side, y + i * cell)
      }
      ctx.stroke()
    }
    if (state.hover) {
      const span = state.view === 'squares' ? state.size : 1
      const i = Math.floor(state.hover.i / span) * span
      const j = Math.floor(state.hover.j / span) * span
      ctx.strokeStyle = state.view === 'squares' ? YELLOW : PAPER
      ctx.lineWidth = 2
      ctx.strokeRect(x + i * cell, y + j * cell, span * cell, span * cell)
    }

    // The scale under the picture
    const kind = state.view === 'thick' ? 'thick' : state.view === 'second' ? 'second' : 'first'
    const barWidth = Math.min(180, side * 0.6)
    const barY = y + side + 12
    const bar = ctx.createLinearGradient(x, 0, x + barWidth, 0)
    bar.addColorStop(0, `rgb(${ramp(kind, 0).join(' ')})`)
    bar.addColorStop(1, `rgb(${ramp(kind, 1).join(' ')})`)
    ctx.fillStyle = bar
    ctx.fillRect(x, barY, barWidth, 8)
    ctx.fillStyle = 'rgb(237 228 203 / .75)'
    ctx.font = `${width < 500 ? 10 : 12}px "Geist Mono", monospace`
    const [first, last] = kind === 'thick' ? ['thick', 'thin'] : ['near', 'far']
    ctx.textAlign = 'left'
    ctx.fillText(first, x, barY + 22)
    ctx.textAlign = 'right'
    ctx.fillText(last, x + barWidth, barY + 22)
    readout(words())
  }

  paint()
  return {
    resize(width, height, ratio) {
      size = { width, height, ratio }
      stage.style.aspectRatio = width < 560 ? '1' : ''
      canvas.width = Math.round(width * ratio)
      canvas.height = Math.round(height * ratio)
    },
    frame: draw,
  }
}
