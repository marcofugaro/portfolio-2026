import { readFileSync } from 'node:fs'

// Intrinsic size of a PNG, JPEG, GIF, WebP, AVIF or SVG file, read from its header; null if unknown.
export function imageSize(file) {
  let b
  try {
    b = readFileSync(file)
  } catch {
    return null
  }
  if (b.length > 24 && b.readUInt32BE(0) === 0x89504e47) return { width: b.readUInt32BE(16), height: b.readUInt32BE(20) }
  if (b.toString('ascii', 0, 3) === 'GIF') return { width: b.readUInt16LE(6), height: b.readUInt16LE(8) }
  if (b[0] === 0xff && b[1] === 0xd8) {
    let o = 2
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
      if (marker >= 0xc0 && marker <= 0xcf && ![0xc4, 0xc8, 0xcc].includes(marker)) {
        return { width: b.readUInt16BE(o + 7), height: b.readUInt16BE(o + 5) }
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
    return i > 0 ? { width: b.readUInt32BE(i + 8), height: b.readUInt32BE(i + 12) } : null
  }
  const svg = b.toString('utf8', 0, 2048)
  const tag = /<svg\b[^>]*>/.exec(svg)?.[0]
  if (tag) {
    const w = /\swidth=["']([\d.]+)(?:px)?["']/.exec(tag)
    const h = /\sheight=["']([\d.]+)(?:px)?["']/.exec(tag)
    if (w && h) return { width: Math.round(+w[1]), height: Math.round(+h[1]) }
    const vb = /viewBox=["']\s*[-\d.]+[\s,]+[-\d.]+[\s,]+([\d.]+)[\s,]+([\d.]+)/.exec(tag)
    if (vb) return { width: Math.round(+vb[1]), height: Math.round(+vb[2]) }
  }
  return null
}
