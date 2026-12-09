import { readFileSync } from 'node:fs'

// Intrinsic size of a PNG, JPEG, GIF, WebP, AVIF or SVG file, read from its header and turned the way browsers show
// it (EXIF orientation, AVIF irot); null if unknown.
export function imageSize(file) {
  let b
  try {
    b = readFileSync(file)
  } catch {
    return null
  }
  let size
  try {
    size = read(b)
  } catch {
    return null
  }
  if (!(size?.width > 0 && size.height > 0)) return null
  return size.turned ? { width: size.height, height: size.width } : { width: size.width, height: size.height }
}

function read(b) {
  if (b.readUInt32BE(0) === 0x89504e47) return { width: b.readUInt32BE(16), height: b.readUInt32BE(20) }
  if (b.toString('ascii', 0, 3) === 'GIF') return { width: b.readUInt16LE(6), height: b.readUInt16LE(8) }
  if (b[0] === 0xff && b[1] === 0xd8) {
    let o = 2
    let turned = null
    while (o + 9 < b.length) {
      if (b[o] !== 0xff) {
        o++
        continue
      }
      const marker = b[o + 1]
      if (marker === 0xff) {
        o++
        continue
      }
      if (marker === 0xe1 && b.toString('ascii', o + 4, o + 10) === 'Exif\0\0') turned ??= orientation(b, o + 10) >= 5
      if (marker >= 0xc0 && marker <= 0xcf && ![0xc4, 0xc8, 0xcc].includes(marker)) {
        return { width: b.readUInt16BE(o + 7), height: b.readUInt16BE(o + 5), turned }
      }
      o += 2 + b.readUInt16BE(o + 2)
    }
    return null
  }
  if (b.toString('ascii', 0, 4) === 'RIFF' && b.toString('ascii', 8, 12) === 'WEBP') {
    const chunk = b.toString('ascii', 12, 16)
    if (chunk === 'VP8X') return { width: 1 + b.readUIntLE(24, 3), height: 1 + b.readUIntLE(27, 3) }
    if (chunk === 'VP8 ') return { width: b.readUInt16LE(26) & 0x3fff, height: b.readUInt16LE(28) & 0x3fff }
    if (chunk === 'VP8L') {
      const bits = b.readUInt32LE(21)
      return { width: (bits & 0x3fff) + 1, height: ((bits >> 14) & 0x3fff) + 1 }
    }
    return null
  }
  if (b.toString('ascii', 4, 8) === 'ftyp') {
    const i = b.indexOf('ispe')
    const r = b.indexOf('irot')
    return i > 0 ? { width: b.readUInt32BE(i + 8), height: b.readUInt32BE(i + 12), turned: r > 0 && (b[r + 4] & 1) === 1 } : null
  }
  const tag = /<svg\b[^>]*>/.exec(b.toString('utf8', 0, 65536))?.[0]
  if (!tag) return null
  const attr = (name) => +(new RegExp(String.raw`\s${name}\s*=\s*["']\s*([\d.]+)(?:px)?\s*["']`).exec(tag)?.[1] ?? NaN)
  const vb = /\sviewBox\s*=\s*["']\s*[-\d.]+[\s,]+[-\d.]+[\s,]+([\d.]+)[\s,]+([\d.]+)/.exec(tag)
  let width = attr('width')
  let height = attr('height')
  if (vb && !(width && height)) {
    const ratio = vb[1] / vb[2]
    if (width) height = width / ratio
    else if (height) width = height * ratio
    else [width, height] = [+vb[1], +vb[2]]
  }
  return { width: Math.round(width), height: Math.round(height) }
}

// EXIF orientation from the TIFF header at `t`: 5 to 8 turn the image a quarter.
function orientation(b, t) {
  const le = b.toString('ascii', t, t + 2) === 'II'
  const u16 = (o) => (le ? b.readUInt16LE(o) : b.readUInt16BE(o))
  try {
    const ifd = t + (le ? b.readUInt32LE(t + 4) : b.readUInt32BE(t + 4))
    for (let i = 0, n = u16(ifd); i < n; i++) {
      const e = ifd + 2 + i * 12
      if (u16(e) === 0x0112) return u16(e + 8)
    }
  } catch {}
  return 1
}
