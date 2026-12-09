// Dev server: rebuilds on every change and reloads open pages. `PORT=5179 node scripts/dev.js`
import { spawnSync } from 'node:child_process'
import { createReadStream, statSync, watch } from 'node:fs'
import { createServer } from 'node:http'
import { extname, join, sep } from 'node:path'

const root = join(import.meta.dirname, '..')
const dist = join(root, 'dist')
const port = Number(process.env.PORT) || 5179

const TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.json': 'application/json',
  '.xml': 'application/xml; charset=utf-8',
  '.txt': 'text/plain; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.gif': 'image/gif',
  '.webp': 'image/webp',
  '.avif': 'image/avif',
  '.ico': 'image/x-icon',
  '.woff2': 'font/woff2',
  '.mp4': 'video/mp4',
  '.webm': 'video/webm',
  '.mov': 'video/quicktime',
  '.pdf': 'application/pdf',
}

const clients = new Set()

function build() {
  const start = performance.now()
  const { status } = spawnSync(process.execPath, [join(root, 'scripts/build.js'), '--dev', '--quiet'], { stdio: 'inherit' })
  if (status !== 0) return
  console.log(`rebuilt in ${Math.round(performance.now() - start)} ms`)
  for (const res of clients) res.write('data: reload\n\n')
}

build()

let timer
const schedule = () => {
  clearTimeout(timer)
  timer = setTimeout(build, 50)
}
for (const dir of ['content', 'src', 'public', 'scripts']) watch(join(root, dir), { recursive: true }, schedule)
watch(join(root, 'site.config.js'), schedule)

function send(req, res, file, status = 200) {
  const { size } = statSync(file)
  const headers = { 'content-type': TYPES[extname(file).toLowerCase()] ?? 'application/octet-stream', 'cache-control': 'no-store', 'accept-ranges': 'bytes' }
  const range = /^bytes=(\d*)-(\d*)$/.exec(req.headers.range ?? '')
  if (range && status === 200) {
    const start = range[1] ? Number(range[1]) : size - Number(range[2])
    const end = range[1] && range[2] ? Math.min(Number(range[2]), size - 1) : size - 1
    if (start >= size || start > end) {
      res.writeHead(416, { 'content-range': `bytes */${size}` }).end()
      return
    }
    res.writeHead(206, { ...headers, 'content-range': `bytes ${start}-${end}/${size}`, 'content-length': end - start + 1 })
    createReadStream(file, { start, end }).pipe(res)
    return
  }
  res.writeHead(status, { ...headers, 'content-length': size })
  if (req.method === 'HEAD') res.end()
  else createReadStream(file).pipe(res)
}

const server = createServer((req, res) => {
  const url = new URL(req.url, 'http://localhost')
  if (url.pathname === '/__reload') {
    res.writeHead(200, { 'content-type': 'text/event-stream', 'cache-control': 'no-store' })
    res.write(': connected\n\n')
    clients.add(res)
    req.on('close', () => clients.delete(res))
    return
  }
  let path
  try {
    path = decodeURIComponent(url.pathname)
  } catch {
    res.writeHead(400).end()
    return
  }
  const file = join(dist, path)
  if (file !== dist && !file.startsWith(dist + sep)) {
    res.writeHead(403).end()
    return
  }
  try {
    const stat = statSync(file)
    if (stat.isDirectory()) {
      if (!path.endsWith('/')) {
        res.writeHead(301, { location: `${url.pathname}/${url.search}` }).end()
        return
      }
      send(req, res, join(file, 'index.html'))
    } else send(req, res, file)
  } catch {
    try {
      send(req, res, join(dist, '404.html'), 404)
    } catch {
      res.writeHead(404).end('Not found')
    }
  }
})

server.on('error', (err) => {
  console.error(err.code === 'EADDRINUSE' ? `Port ${port} is taken: set PORT to another one.` : err)
  process.exit(1)
})
server.listen(port, '127.0.0.1', () => console.log(`http://localhost:${port}/`))
setInterval(() => {
  for (const res of clients) res.write(': ping\n\n')
}, 30_000).unref()
