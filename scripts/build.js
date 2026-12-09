// Builds the site into dist/: `node scripts/build.js [--dev] [--drafts] [--quiet]`.
import { cpSync, existsSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { dirname, extname, join, relative } from 'node:path'
import { gzipSync } from 'node:zlib'
import { imageSize } from './lib/images.js'
import { parseFrontmatter, renderInline, renderMarkdown } from './lib/markdown.js'
import * as t from './lib/templates.js'
import { esc } from './lib/util.js'

const root = join(import.meta.dirname, '..')
const dist = join(root, 'dist')
const pub = join(root, 'public')
const args = new Set(process.argv.slice(2))
const dev = args.has('--dev')
const drafts = dev || args.has('--drafts')
const { default: site } = await import(`../site.config.js?${Date.now()}`)

const VIDEO = /\.(mp4|webm|mov)$/i
const POSTER_EXT = ['.jpg', '.jpeg', '.png', '.webp', '.avif']
const SKIP = /^(index\.md|\.DS_Store)$/

rmSync(dist, { recursive: true, force: true })
cpSync(pub, dist, { recursive: true, filter: (src) => !src.endsWith('.DS_Store') })

const css = minifyCss(readFileSync(join(root, 'src/styles.css'), 'utf8'))
const js = minifyJs(readFileSync(join(root, 'src/main.js'), 'utf8'))

// Content: one folder per entry, its index.md plus the files it uses, served next to its URL.
function load(kind) {
  const dir = join(root, 'content', kind)
  if (!existsSync(dir)) return []
  return readdirSync(dir, { withFileTypes: true })
    .filter((d) => d.isDirectory() && existsSync(join(dir, d.name, 'index.md')))
    .map((d) => {
      const folder = join(dir, d.name)
      const { data, body } = parseFrontmatter(readFileSync(join(folder, 'index.md'), 'utf8'))
      const entry = { ...data, slug: d.name, folder, url: `/${kind}/${d.name}/`, date: String(data.date ?? ''), body }
      if (!/^\d{4}(-\d{2}(-\d{2})?)?$/.test(entry.date)) fail(`${kind}/${d.name}: date must be YYYY, YYYY-MM or YYYY-MM-DD`)
      if (!entry.title) fail(`${kind}/${d.name}: missing title`)
      return entry
    })
    .filter((e) => drafts || !e.draft)
    .sort((a, b) => b.date.localeCompare(a.date) || a.slug.localeCompare(b.slug))
}

function copyAssets(entry) {
  const out = join(dist, entry.url)
  cpSync(entry.folder, out, { recursive: true, filter: (src) => src === entry.folder || !SKIP.test(src.split('/').pop()) })
}

// Served URL of a URL written in an entry: relative ones resolve against the entry's folder.
const resolver = (entry) => (url) => {
  if (/^([a-z][a-z\d+.-]*:|\/\/|#)/i.test(url)) return url
  const u = new URL(url, `https://x${entry.url}`)
  return u.pathname + u.search + u.hash
}

// File behind a served URL, for reading sizes.
function fileOf(url, entry) {
  if (!url.startsWith('/')) return null
  const path = decodeURI(url.split(/[?#]/)[0])
  return path.startsWith(entry.url) ? join(entry.folder, path.slice(entry.url.length)) : join(pub, path)
}

const dims = (size) => (size ? ` width="${size.width}" height="${size.height}"` : '')

// An image or a video; a video's poster is the image with its name next to it. In works, videos play when their
// work opens, so their posters wait for it too (data-poster).
function media(entry, { work = false } = {}) {
  let index = 0
  return (url, alt, title, block) => {
    const file = fileOf(url, entry)
    let tag
    if (VIDEO.test(url)) {
      const base = url.replace(/\.[^.]+$/, '')
      const ext = file && POSTER_EXT.find((e) => existsSync(file.replace(/\.[^.]+$/, e)))
      const poster = ext ? base + ext : null
      const size = poster ? imageSize(file.replace(/\.[^.]+$/, ext)) : null
      const type = { mp4: 'video/mp4', webm: 'video/webm', mov: 'video/quicktime' }[extname(url).slice(1).toLowerCase()]
      const posterAttr = poster ? (work ? ` data-poster="${esc(poster)}"` : ` poster="${esc(poster)}"`) : ''
      const play = work ? ' muted loop playsinline' : ' controls playsinline'
      tag = `<video${dims(size)}${play} preload="none"${posterAttr}${alt ? ` aria-label="${esc(alt)}"` : ''}><source src="${esc(url)}"${type ? ` type="${type}"` : ''}></video>`
    } else {
      tag = `<img src="${esc(url)}" alt="${esc(alt)}"${dims(file && imageSize(file))} loading="lazy" decoding="async">`
    }
    if (!block) return tag
    return `<figure class="m"${work ? ` style="--i:${index++}"` : ''}>${tag}${title ? `<figcaption>${esc(title)}</figcaption>` : ''}</figure>`
  }
}

const list = (v) => (Array.isArray(v) ? v : v ? String(v).split(',') : []).map((s) => String(s).trim()).filter(Boolean)

const works = load('works').map((w) => {
  const collected = []
  const html = renderMarkdown(w.body, { resolve: resolver(w), media: media(w, { work: true }), collect: collected })
  copyAssets(w)
  return { ...w, tech: list(w.tech), html, media: collected }
})

const articles = load('articles').map((a) => {
  const html = renderMarkdown(a.body, { resolve: resolver(a), media: media(a) })
  const words = a.body.replace(/```[\s\S]*?```/g, ' ').split(/\s+/).filter(Boolean).length
  copyAssets(a)
  return { ...a, html, minutes: Math.max(1, Math.round(words / 220)) }
})

// Pages
const ogImage = existsSync(join(pub, 'og.png')) ? '/og.png' : null
const pages = []
function page(path, opts) {
  const file = join(dist, path.endsWith('/') ? `${path}index.html` : path)
  const html = t.layout({ site, path: path === '/404.html' ? '/' : path, css, dev, ogImage, ...opts })
  mkdirSync(dirname(file), { recursive: true })
  writeFileSync(file, html)
  pages.push({ path, bytes: Buffer.byteLength(html), gzip: gzipSync(html).length })
}

const portraitFile = join(pub, site.portrait.src)
page('/', {
  description: site.description,
  js,
  body: t.home({
    site,
    introHtml: renderInline(site.intro),
    portrait: { ...site.portrait, size: imageSize(portraitFile) },
    works: works.slice(0, site.home.works),
    worksTotal: works.length,
    articles: articles.slice(0, site.home.articles),
    articlesTotal: articles.length,
  }),
})
page('/works/', { title: 'Works', description: `Selected works by ${site.name}.`, js, body: t.worksPage({ works, lede: site.worksLede }) })
page('/articles/', {
  title: 'Articles',
  description: `Articles by ${site.name}.`,
  body: t.articlesPage({ articles, lede: site.articlesLede }),
})
articles.forEach((a, i) => {
  page(a.url, {
    title: a.title,
    description: a.description || site.description,
    type: 'article',
    body: t.articlePage({ a, newer: articles[i - 1], older: articles[i + 1] }),
  })
})
page('/404.html', { title: 'Not found', description: site.description, body: t.notFoundPage() })

const published = articles.filter((a) => !a.draft)
writeFileSync(join(dist, 'feed.xml'), t.feed({ site, articles: published }))
writeFileSync(join(dist, 'sitemap.xml'), t.sitemap({ site, paths: ['/', '/works/', '/articles/', ...published.map((a) => a.url)] }))
writeFileSync(join(dist, 'robots.txt'), `User-agent: *\nAllow: /\nSitemap: ${site.url}/sitemap.xml\n`)

if (!args.has('--quiet')) {
  const kb = (n) => `${(n / 1024).toFixed(1)} KB`.padStart(9)
  console.log(`built ${works.length} works, ${articles.length} articles into ${relative(process.cwd(), dist) || '.'}/`)
  for (const p of pages) console.log(`${kb(p.bytes)} ${kb(p.gzip)} gz  ${p.path}`)
}

function fail(message) {
  console.error(`build: ${message}`)
  process.exit(1)
}

function minifyCss(s) {
  return s
    .replace(/\/\*[\s\S]*?\*\//g, '')
    .replace(/\s+/g, ' ')
    .replace(/\s*([{};,>])\s*/g, '$1')
    .replace(/:\s+/g, ':')
    .replace(/;}/g, '}')
    .trim()
}

function minifyJs(s) {
  return s
    .split('\n')
    .map((l) => l.trim())
    .filter((l) => l && !l.startsWith('//'))
    .join('\n')
}
