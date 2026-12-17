// The set of the diagram demos: a dark room, a painted floor with the bunny's soft shadow, a softbox, and the framing.
import * as THREE from 'three'

const HORIZON = '#2c2924'
const ZENITH = '#161514'
const REGION = 8 // m of floor, centred on the bunny, that gets its shadow

function canvasTexture(size, paint) {
  const canvas = document.createElement('canvas')
  canvas.width = canvas.height = size
  paint(canvas.getContext('2d'), size)
  const texture = new THREE.CanvasTexture(canvas)
  texture.colorSpace = THREE.SRGBColorSpace
  return texture
}

// Seamless clouds of tone, as on a painted backdrop
function cloth() {
  const texture = canvasTexture(512, (context, size) => {
    let seed = 7
    const random = () => (seed = (seed * 48271) % 2147483647) / 2147483647
    const octaves = [[4, 0.5], [9, 0.25], [23, 0.14], [128, 0.11]].map(([cells, weight]) => ({
      cells,
      weight,
      values: Array.from({ length: cells * cells }, random),
    }))
    const smooth = (t) => t * t * (3 - 2 * t)
    const image = context.createImageData(size, size)
    for (let y = 0; y < size; y++) {
      for (let x = 0; x < size; x++) {
        let tone = 0
        for (const { cells, weight, values } of octaves) {
          const u = (x / size) * cells
          const v = (y / size) * cells
          const [i, j] = [Math.floor(u), Math.floor(v)]
          const [s, t] = [smooth(u - i), smooth(v - j)]
          const at = (a, b) => values[(b % cells) * cells + (a % cells)]
          const top = at(i, j) + (at(i + 1, j) - at(i, j)) * s
          const bottom = at(i, j + 1) + (at(i + 1, j + 1) - at(i, j + 1)) * s
          tone += (top + (bottom - top) * t) * weight
        }
        image.data.set([255, 255, 255, 255].map((c, k) => (k === 3 ? c : 128 + tone * 127)), (y * size + x) * 4)
      }
    }
    context.putImageData(image, 0, 0)
  })
  texture.wrapS = texture.wrapT = THREE.RepeatWrapping
  texture.anisotropy = 8
  return texture
}

// What the floor sees of the light (red) and of the room around (green), found by flattening the bunny onto the floor
// from many points of each and averaging the silhouettes.
async function bakeFloor(renderer, geometry, onLight) {
  const half = REGION / 2
  const camera = new THREE.OrthographicCamera(-half, half, half, -half, 0.1, 10)
  camera.position.y = 5
  camera.rotation.x = -Math.PI / 2

  const options = { depthBuffer: false }
  const mask = new THREE.WebGLRenderTarget(1024, 1024, options)
  const sum = new THREE.WebGLRenderTarget(1024, 1024, { ...options, type: THREE.HalfFloatType })

  const flat = new THREE.Mesh(geometry, new THREE.MeshBasicMaterial({ color: 'black', side: THREE.DoubleSide, fog: false }))
  flat.matrixAutoUpdate = flat.matrixWorldAutoUpdate = flat.frustumCulled = false
  const add = new THREE.Mesh(
    new THREE.PlaneGeometry(REGION, REGION).rotateX(-Math.PI / 2),
    new THREE.MeshBasicMaterial({ map: mask.texture, blending: THREE.AdditiveBlending, transparent: true, depthTest: false, toneMapped: false })
  )

  // Compiled for a render target, as the draws below use them
  renderer.setRenderTarget(mask)
  await renderer.compileAsync(flat, camera)
  await renderer.compileAsync(add, camera)

  const clear = renderer.getClearColor(new THREE.Color())
  const alpha = renderer.getClearAlpha()
  const autoClear = renderer.autoClear
  renderer.autoClear = false
  renderer.setClearColor('black', 1)
  renderer.setRenderTarget(sum)
  renderer.clear()

  // Onto the floor from (x, y, z, 1), a point, or along (x, y, z, 0), a direction
  function cast(x, y, z, w, channel) {
    flat.matrixWorld.set(y, -x, 0, 0, 0, 0, 0, 0, 0, -z, y, 0, 0, -w, 0, y)
    renderer.setClearColor('white', 1)
    renderer.setRenderTarget(mask)
    renderer.clear()
    renderer.render(flat, camera)
    add.material.color.setRGB(...channel)
    renderer.setRenderTarget(sum)
    renderer.render(add, camera)
  }

  const p = new THREE.Vector3()
  for (let i = 0; i < 12; i++) {
    for (let j = 0; j < 9; j++) {
      onLight((i + 0.5) / 12, (j + 0.5) / 9, p)
      cast(p.x, p.y, p.z, 1, [1 / 108, 0, 0])
    }
  }
  const SKY = 96
  for (let i = 0; i < SKY; i++) {
    const r = Math.sqrt((i + 0.5) / SKY) * 0.95
    const angle = i * 2.399963
    cast(r * Math.cos(angle), Math.sqrt(1 - r * r), r * Math.sin(angle), 0, [0, 1 / SKY, 0])
  }

  renderer.setRenderTarget(null)
  renderer.setClearColor(clear, alpha)
  renderer.autoClear = autoClear
  mask.dispose()
  return sum.texture
}

export function room(scene) {
  scene.background = new THREE.Color(HORIZON)
  scene.fog = new THREE.Fog(HORIZON, 6, 14)
  // Darker overhead
  const sky = new THREE.SphereGeometry(20, 32, 24)
  const [low, high] = [new THREE.Color(HORIZON), new THREE.Color(ZENITH)]
  const colors = Array.from({ length: sky.attributes.position.count }, (_, i) =>
    low.clone().lerp(high, THREE.MathUtils.smoothstep(sky.attributes.position.getY(i) / 20, 0, 0.3)).toArray()
  )
  sky.setAttribute('color', new THREE.Float32BufferAttribute(colors.flat(), 3))
  scene.add(new THREE.Mesh(sky, new THREE.MeshBasicMaterial({ vertexColors: true, side: THREE.BackSide, fog: false, toneMapped: false })))
}

export async function paintedFloor(renderer, geometry, onLight, color) {
  const map = cloth()
  map.repeat.set(14, 14)
  const material = new THREE.MeshStandardMaterial({ color, map, roughness: 1 })
  const shadow = { value: await bakeFloor(renderer, geometry, onLight) }
  material.onBeforeCompile = (shader) => {
    shader.uniforms.floorShadow = shadow
    shader.vertexShader = shader.vertexShader
      .replace('#include <common>', '#include <common>\nvarying vec2 floorUv;')
      .replace(
        '#include <project_vertex>',
        `#include <project_vertex>\nfloorUv = vec2(position.x, -position.z) / ${REGION.toFixed(1)} + 0.5;`
      )
    shader.fragmentShader = shader.fragmentShader
      .replace('#include <common>', '#include <common>\nuniform sampler2D floorShadow;\nvarying vec2 floorUv;')
      .replace(
        '#include <lights_fragment_end>',
        `#include <lights_fragment_end>
        vec2 inside = step(abs(floorUv - 0.5), vec2(0.5));
        vec2 open = mix(vec2(1.0), texture2D(floorShadow, floorUv).rg, inside.x * inside.y);
        reflectedLight.directDiffuse *= open.r;
        reflectedLight.directSpecular *= open.r;
        reflectedLight.indirectDiffuse *= open.g * open.g;`
      )
  }
  return new THREE.Mesh(new THREE.PlaneGeometry(80, 80).rotateX(-Math.PI / 2), material)
}

// A soft round glow
export function glow(color, size, opacity) {
  const map = canvasTexture(128, (context, s) => {
    const gradient = context.createRadialGradient(s / 2, s / 2, 0, s / 2, s / 2, s / 2)
    for (let i = 0; i <= 8; i++) gradient.addColorStop(i / 8, `rgba(255,255,255,${(1 - i / 8) ** 2})`)
    context.fillStyle = gradient
    context.fillRect(0, 0, s, s)
  })
  const sprite = new THREE.Sprite(
    new THREE.SpriteMaterial({ map, color, opacity, blending: THREE.AdditiveBlending, depthWrite: false, depthTest: false, toneMapped: false })
  )
  sprite.scale.setScalar(size)
  return sprite
}

// The softbox behind the light's face, on its stand
export function softbox(scene, panel) {
  const dark = new THREE.MeshStandardMaterial({ color: '#34312c', roughness: 0.6, side: THREE.DoubleSide, flatShading: true })
  const metal = new THREE.MeshStandardMaterial({ color: '#8d867a', roughness: 0.35, metalness: 0.6 })

  // In the panel's own units, where its face is 1 × 1
  const rim = [[-0.54, -0.555], [0.54, -0.555], [0.54, 0.555], [-0.54, 0.555]]
  const points = []
  rim.forEach(([x, y], i) => {
    const [u, v] = rim[(i + 1) % 4]
    const front = [[x, y, -0.006], [u, v, -0.006]]
    const back = [[x * 0.4, y * 0.4, -0.34], [u * 0.4, v * 0.4, -0.34]]
    points.push(front[0], back[0], front[1], front[1], back[0], back[1])
    points.push([0, 0, -0.34], back[1], back[0])
  })
  const shell = new THREE.BufferGeometry().setAttribute('position', new THREE.Float32BufferAttribute(points.flat(), 3))
  shell.computeVertexNormals()
  panel.add(new THREE.Mesh(shell, dark))

  const rod = (from, to, radius) => {
    const mesh = new THREE.Mesh(new THREE.CylinderGeometry(radius, radius, from.distanceTo(to), 12), metal)
    mesh.position.lerpVectors(from, to, 0.5)
    mesh.quaternion.setFromUnitVectors(new THREE.Vector3(0, 1, 0), to.clone().sub(from).normalize())
    scene.add(mesh)
  }
  // A boom reaches back from the softbox, so the pole stays clear of its lit face
  const mount = panel.localToWorld(new THREE.Vector3(0, 0, -0.34))
  const back = new THREE.Vector3(panel.position.x, 0, panel.position.z).normalize()
  const elbow = mount.clone().addScaledVector(back, 0.55)
  const foot = new THREE.Vector3(elbow.x, 0.28, elbow.z)
  rod(mount, elbow, 0.022)
  rod(elbow, foot, 0.022)
  for (let i = 0; i < 3; i++) {
    const angle = (i / 3) * Math.PI * 2 + 0.5
    rod(foot, new THREE.Vector3(foot.x + 0.34 * Math.cos(angle), 0.01, foot.z + 0.34 * Math.sin(angle)), 0.016)
  }
}

// Zooms and shifts the camera, already aimed, so the points fill the view inside its margins, at any shape of screen.
export function frameOn(camera, points, width, height, { top = 0, right = 0, bottom = 0, left = 0 } = {}) {
  camera.updateMatrixWorld()
  const box = new THREE.Box2()
  const p = new THREE.Vector3()
  for (const point of points) {
    p.copy(point).applyMatrix4(camera.matrixWorldInverse)
    box.expandByPoint(new THREE.Vector2(p.x / -p.z, p.y / -p.z))
  }
  const size = box.getSize(new THREE.Vector2())
  const middle = box.getCenter(new THREE.Vector2())
  const scale = Math.min((width - left - right) / size.x, (height - top - bottom) / size.y) // pixels per unit of slope
  camera.fov = 2 * THREE.MathUtils.radToDeg(Math.atan(height / 2 / scale))
  camera.aspect = width / height
  const x = width / 2 + middle.x * scale - (left + width - right) / 2
  const y = height / 2 - middle.y * scale - (top + height - bottom) / 2
  camera.setViewOffset(width, height, x, y, width, height)
}
