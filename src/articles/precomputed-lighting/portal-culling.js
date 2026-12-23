// Portal culling on a floor plan. `cells`: { name, rects: [[x0, z0, x1, z1]] }; `doors`: { a, b, ends: [[x, z], [x, z]] }
// between two of them.
//   const culling = new PortalCulling(cells, doors)
//   const seen = culling.trace(eye, camera) // Map: cell → { sights }, the bearings the camera sees it through
//   culling.shows(sights, mesh.box) // whether a box in that cell is in one of them
// Every bearing is an angle in the plan, atan2(z, x). A range of them is { mid, half }.
import * as THREE from 'three/webgpu'

const wrap = (a) => Math.atan2(Math.sin(a), Math.cos(a))
const MARGIN = 0.15 // in a doorway, the eye is in both rooms (m)

export class PortalCulling {
  #eye = { x: 0, z: 0 }
  #corner = new THREE.Vector3()

  constructor(cells, doors) {
    this.cells = new Map(cells.map((cell) => [cell.name, { ...cell, doors: [] }]))
    for (const door of doors) for (const name of [door.a, door.b]) this.cells.get(name).doors.push(door)
  }

  cellAt(x, z) {
    for (const cell of this.cells.values()) if (cell.rects.some((r) => x >= r[0] && x <= r[2] && z >= r[1] && z <= r[3])) return cell
    return null
  }

  // The bearings the camera sees, from the corners of its view
  cameraSight(camera, eye) {
    const middle = this.#corner.set(0, 0, -1).applyQuaternion(camera.quaternion)
    const mid = Math.atan2(middle.z, middle.x)
    let half = 0
    for (const [x, y] of [[-1, -1], [1, -1], [1, 1], [-1, 1]]) {
      const corner = this.#corner.set(x, y, 0.5).unproject(camera)
      half = Math.max(half, Math.abs(wrap(Math.atan2(corner.z - eye.z, corner.x - eye.x) - mid)))
    }
    return { mid, half }
  }

  // Every cell the doorways lead to from the eye, all around it. One the camera sees has `sights`.
  trace(eye, camera) {
    this.#eye = eye
    const seen = new Map()
    const here = this.cellAt(eye.x, eye.z)
    if (here) this.#walk(here, { mid: 0, half: Math.PI }, this.cameraSight(camera, eye), [], seen)
    return seen
  }

  // Narrows two ranges to each doorway's span: `reach`, from all around, and `sight`, from the camera's view
  #walk(cell, reach, sight, path, seen) {
    if (!seen.has(cell.name)) seen.set(cell.name, { sights: [] })
    if (sight) seen.get(cell.name).sights.push(sight)
    for (const door of cell.doors) {
      const next = this.cells.get(door.a === cell.name ? door.b : door.a)
      if (path.includes(next) || next === cell) continue
      const onward = [...path, cell]
      if (this.#distance(door.ends) < MARGIN) {
        this.#walk(next, reach, sight, onward, seen)
        continue
      }
      const span = this.#span(door.ends)
      const through = reach.half >= Math.PI ? span : this.#clip(reach, span)
      if (!through) continue
      this.#walk(next, through, sight && this.#clip(sight, span), onward, seen)
    }
  }

  // Whether a box { x0, z0, x1, z1 } shows within any of the ranges
  shows(sights, box) {
    const { x, z } = this.#eye
    if (x > box.x0 && x < box.x1 && z > box.z0 && z < box.z1) return true
    const mid = Math.atan2((box.z0 + box.z1) / 2 - z, (box.x0 + box.x1) / 2 - x)
    let half = 0
    for (const u of [box.x0, box.x1]) for (const v of [box.z0, box.z1]) half = Math.max(half, Math.abs(wrap(Math.atan2(v - z, u - x) - mid)))
    return sights.some((sight) => this.#clip(sight, { mid, half }))
  }

  #distance([[x0, z0], [x1, z1]]) {
    const { x, z } = this.#eye
    const { clamp } = THREE.MathUtils
    return Math.hypot(clamp(x, Math.min(x0, x1), Math.max(x0, x1)) - x, clamp(z, Math.min(z0, z1), Math.max(z0, z1)) - z)
  }

  #span([[x0, z0], [x1, z1]]) {
    const a = Math.atan2(z0 - this.#eye.z, x0 - this.#eye.x)
    const width = wrap(Math.atan2(z1 - this.#eye.z, x1 - this.#eye.x) - a)
    return { mid: a + width / 2, half: Math.abs(width) / 2 + 0.01 }
  }

  // What two ranges share, or null
  #clip(sight, other) {
    const offset = wrap(other.mid - sight.mid)
    const low = Math.max(-sight.half, offset - other.half)
    const high = Math.min(sight.half, offset + other.half)
    return high > low ? { mid: sight.mid + (low + high) / 2, half: (high - low) / 2 } : null
  }
}
