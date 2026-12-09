// Dev server: rebuilds on every change and reloads open pages. `PORT=5179 node scripts/dev.js`
import { spawnSync } from 'node:child_process'
import { createReadStream, statSync, watch } from 'node:fs'
import { createServer } from 'node:http'
import { extname, join, sep } from 'node:path'
import { esc } from './lib/util.js'

const root = join(import.meta.dirname, '..')
const dist = join(root, 'dist')
const port = Number(process.env.PORT) || 5179

const TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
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
  '.wasm': 'application/wasm',
  '.pdf': 'application/pdf',
}

const RELOAD = `<script>new EventSource('/__reload').onmessage=()=>location.reload()</script>`
const clients = new Set()
let error = null

// After a failed build, which may leave dist/ half-written, pages show its error until the next good one.
function build() {
  const start = performance.now()
  const { status, stderr } = spawnSync(process.execPath, [join(root, 'scripts/build.js'), '--dev', '--quiet'], {
    stdio: ['ignore', 'inherit', 'pipe'],
    encoding: 'utf8',
  })
  process.stderr.write(stderr)
  error = status === 0 ? null : stderr.trim() || 'Build failed'
  if (!error) console.log(`rebuilt in ${Math.round(performance.now() - start)} ms`)
  for (const res of clients) res.write('data: reload\n\n')
}

build()

let timer
const schedule = () => {
  clearTimeout(timer)
  timer = setTimeout(build, 50)
}
for (const dir of ['content', 'src', 'public', 'scripts']) watch(join(root, dir), { recursive: true }, schedule)
// The folder rather than the file: a save that renames a new file into place would end a watch on the file.
watch(root, (_, name) => name === 'site.config.js' && schedule())

function send(req, res, file, status = 200) {
  const { size } = statSync(file)
  const headers = { 'content-type': TYPES[extname(file).toLowerCase()] ?? 'application/octet-stream', 'cache-control': 'no-store', 'accept-ranges': 'bytes' }
  let start = 0
  let end = size - 1
  const [, first, last] = (status === 200 && /^bytes=(\d*)-(\d*)$/.exec(req.headers.range ?? '')) || []
  if (first || last) {
    // `bytes=-n` is the last n bytes.
    if (first) [start, end] = [Number(first), last ? Math.min(Number(last), end) : end]
    else start = Math.max(0, size - Number(last))
    if (start > end) {
      res.writeHead(416, { 'content-range': `bytes */${size}` }).end()
      return
    }
    status = 206
    headers['content-range'] = `bytes ${start}-${end}/${size}`
  }
  res.writeHead(status, { ...headers, 'content-length': end - start + 1 })
  if (req.method === 'HEAD' || !size) res.end()
  else createReadStream(file, { start, end }).on('error', () => res.destroy()).pipe(res)
}

const server = createServer((req, res) => {
  let url, path
  try {
    url = new URL(req.url, 'http://localhost')
    path = decodeURIComponent(url.pathname)
  } catch {
    res.writeHead(400).end()
    return
  }
  if (path === '/__reload') {
    res.writeHead(200, { 'content-type': 'text/event-stream', 'cache-control': 'no-store' })
    res.write(': connected\n\n')
    clients.add(res)
    req.on('close', () => clients.delete(res))
    return
  }
  if (error && req.headers.accept?.includes('text/html')) {
    res.writeHead(500, { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store' })
    res.end(
      `<!doctype html><meta charset="utf-8"><meta name="viewport" content="width=device-width"><title>Build failed</title><pre style="white-space:pre-wrap">${esc(error)}</pre>${RELOAD}`
    )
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
