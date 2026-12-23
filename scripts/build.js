// Builds the site into dist/: `node scripts/build.js [--dev] [--drafts] [--quiet]`.
import { createHash } from 'node:crypto'
import { cpSync, existsSync, mkdirSync, readdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs'
import { basename, dirname, extname, join, relative, sep } from 'node:path'
import { gzipSync } from 'node:zlib'
import { build as bundle } from 'esbuild'
import { imageSize } from './lib/images.js'
import { parseFrontmatter, renderInline, renderMarkdown } from './lib/markdown.js'
import * as t from './lib/templates.js'
import { esc } from './lib/util.js'

const root = join(import.meta.dirname, '..')
const dist = join(root, 'dist')
// Built aside and swapped in at the end, so a failed or concurrent build never leaves dist/ half-written.
const out = join(root, `dist.building-${process.pid}`)
const pub = join(root, 'public')
const args = new Set(process.argv.slice(2))
const dev = args.has('--dev')
const drafts = dev || args.has('--drafts')
const { default: site } = await import(`../site.config.js?${Date.now()}`)

const VIDEO = /\.(mp4|webm|mov)$/i
const DEMO = /\.js$/i
const POSTER_EXT = ['.jpg', '.jpeg', '.png', '.webp', '.avif']
const SKIP = /^(index\.md|\..*)$/
const problems = []

rmSync(out, { recursive: true, force: true })
cpSync(pub, out, { recursive: true, dereference: true, filter: (src) => !basename(src).startsWith('.') })

const css = minifyCss(readFileSync(join(root, 'src/styles.css'), 'utf8'))
const js = minifyJs(readFileSync(join(root, 'src/main.js'), 'utf8'))
const demoJs = minifyJs(readFileSync(join(root, 'src/demos.js'), 'utf8'))
const videoJs = minifyJs(readFileSync(join(root, 'src/videos.js'), 'utf8'))
const zoomCss = minifyCss(readFileSync(join(root, 'node_modules/photoswipe/dist/photoswipe.css'), 'utf8'))

// Content: one folder per entry, its index.md plus the files it uses, served next to its URL.
function load(kind) {
  const dir = join(root, 'content', kind)
  if (!existsSync(dir)) return []
  return readdirSync(dir, { withFileTypes: true })
    .filter((d) => d.isDirectory() && readdirSync(join(dir, d.name)).includes('index.md'))
    .map((d) => {
      const folder = join(dir, d.name)
      const { data, body } = parseFrontmatter(readFileSync(join(folder, 'index.md'), 'utf8'))
      const entry = { ...data, slug: d.name, folder, url: `/${kind}/${d.name}/`, date: String(data.date ?? ''), body }
      if (entry.draft && !drafts) return null
      const where = `content/${kind}/${d.name}`
      if (!/^[\w-]+$/.test(d.name)) fail(`${where}: name the folder with letters, digits, - and _ only`)
      if (!entry.title) fail(`${where}: missing title (front matter goes between --- lines at the top of index.md)`)
      const format = kind === 'articles' ? 'YYYY-MM-DD' : 'YYYY, YYYY-MM or YYYY-MM-DD'
      if (!validDate(entry.date, kind === 'articles')) fail(`${where}: date must be a real ${format}, not "${entry.date}"`)
      return entry
    })
    .filter(Boolean)
    .sort((a, b) => b.date.localeCompare(a.date) || a.slug.localeCompare(b.slug))
}

// Articles need the day, for their page and the feed; projects only sort by date.
function validDate(d, full) {
  const day = `${d}-01-01`.slice(0, 10)
  const t = new Date(`${day}T00:00:00Z`)
  return (full ? /^\d{4}-\d{2}-\d{2}$/ : /^\d{4}(-\d{2}){0,2}$/).test(d) && !isNaN(t) && t.toISOString().startsWith(day)
}

function copyAssets(entry) {
  cpSync(entry.folder, join(out, entry.url), { recursive: true, dereference: true, filter: (src) => src === entry.folder || !SKIP.test(basename(src)) })
}

// Served URL of a URL written in an entry: relative ones resolve against the entry's folder.
const resolver = (entry) => (url) => {
  if (/^([a-z][a-z\d+.-]*:|\/\/|#)/i.test(url)) return url
  const u = new URL(url, `https://x${entry.url}`)
  return u.pathname + u.search + u.hash
}

// File behind a served URL, for reading sizes: an entry's own, another entry's or a public one.
function fileOf(url) {
  if (!/^\/(?!\/)/.test(url)) return null
  let path
  try {
    path = decodeURIComponent(url.split(/[?#]/)[0])
  } catch {
    return null
  }
  const file = join(root, 'content', path)
  return existsSync(file) ? file : join(pub, path)
}

// A video's or a demo's poster: the image named like it, as the name is on disk. With '.narrow', a demo's on phones.
function posterOf(file, suffix = '') {
  const stem = basename(file).replace(/\.[^.]+$/, suffix)
  const names = existsSync(dirname(file)) ? readdirSync(dirname(file)) : []
  for (const ext of POSTER_EXT) {
    const name = names.find((n) => n.startsWith(stem) && n.slice(stem.length).toLowerCase() === ext)
    if (name) return name
  }
  return null
}

const dims = (size) => (size ? ` width="${size.width}" height="${size.height}"` : '')

// An image, a video or, in articles, a demo; a video's or a demo's poster is the image with its name next to it.
// A video's loads as it comes near the screen (data-poster), from src/main.js in projects and src/videos.js in articles.
// Images and posters are listed in `stills`, and demos' files in `demos`.
function media({ project = false, stills = [], demos = null } = {}) {
  let index = 0
  return (url, alt, title, block, large) => {
    const file = fileOf(url)
    const path = url.split(/[?#]/)[0]
    let tag, size
    if (DEMO.test(path)) {
      if (!demos || !block) {
        problems.push(`${url}: a demo goes on a line of its own, in an article`)
        return ''
      }
      if (file && existsSync(file)) {
        if (file.startsWith(join(root, 'content', 'articles') + sep)) demos.add(file)
        else problems.push(`${url}: a demo lives in an article's folder`)
      }
      const name = file && posterOf(file)
      const poster = name ? path.replace(/[^/]*$/, encodeURIComponent(name)) : null
      size = name ? imageSize(join(dirname(file), name)) : null
      if (poster) stills.push({ src: poster, size })
      let img = poster ? `<img src="${esc(poster)}" alt=""${dims(size)} loading="lazy" decoding="async">` : ''
      let style = size ? ` style="--ar:${+(size.width / size.height).toFixed(3)}"` : ''
      const narrow = poster && posterOf(file, '.narrow')
      if (narrow) {
        // A 608px screen is where a demo gets narrower than the 560px of the styles' --ar-narrow
        const { width, height } = imageSize(join(dirname(file), narrow))
        img = `<picture><source media="(max-width: 608px)" srcset="${esc(path.replace(/[^/]*$/, encodeURIComponent(narrow)))}">${img}</picture>`
        style = style.replace(/"$/, `;--ar-narrow:${+(width / height).toFixed(3)}"`)
      }
      return `<figure class="m demo"${style}><div class="demo-stage" data-demo="${esc(url)}"${alt ? ` data-alt="${esc(alt)}"` : ''}>${img}</div>${title ? `<figcaption>${renderInline(title)}</figcaption>` : ''}</figure>`
    }
    if (VIDEO.test(path)) {
      const name = file && posterOf(file)
      const poster = name ? path.replace(/[^/]*$/, encodeURIComponent(name)) : null
      size = name ? imageSize(join(dirname(file), name)) : null
      if (poster) stills.push({ src: poster, size })
      const type = { mp4: 'video/mp4', webm: 'video/webm', mov: 'video/quicktime' }[extname(path).slice(1).toLowerCase()]
      const posterAttr = poster ? ` data-poster="${esc(poster)}"` : ''
      tag = `<video${dims(size)} muted loop playsinline preload="none"${posterAttr}${alt ? ` aria-label="${esc(alt)}"` : ''}><source src="${esc(url)}"${type ? ` type="${type}"` : ''}></video>`
    } else {
      size = file && imageSize(file)
      stills.push({ src: url, size })
      tag = `<img src="${esc(url)}" alt="${esc(alt)}"${dims(size)} loading="lazy" decoding="async">`
      // In an article a click zooms it, or the larger one it links to
      const zoomed = large ?? url
      const full = block && !project && fileOf(zoomed) && imageSize(fileOf(zoomed))
      if (full) tag = `<a class="enlarge" href="${esc(zoomed)}" data-pswp-width="${full.width}" data-pswp-height="${full.height}">${tag}</a>`
    }
    if (!block) return tag
    const style = project ? ` style="--i:${index++}${size ? `;--ar:${+(size.width / size.height).toFixed(3)}` : ''}"` : ''
    return `<figure class="m"${style}>${tag}${title ? `<figcaption>${renderInline(title)}</figcaption>` : ''}</figure>`
  }
}

const list = (v) => (Array.isArray(v) ? v : v ? String(v).split(',') : []).map((s) => String(s).trim()).filter(Boolean)

const coverOf = (entry, stills) => {
  const src = entry.cover && resolver(entry)(entry.cover)
  return src ? { src, size: fileOf(src) && imageSize(fileOf(src)), own: true } : stills[0]
}

const demos = new Set()
const articles = load('articles').map((a) => {
  const stills = []
  const own = new Set()
  const html = renderMarkdown(a.body, { resolve: resolver(a), media: media({ stills, demos: own }), ids: new Set(['main']) })
  for (const file of own) demos.add(file)
  const words = a.body.replace(/^(`{3,}|~{3,})[^]*?^\1/gm, ' ').split(/\s+/).filter(Boolean).length
  copyAssets(a)
  // Its card shows its cover, or its first image; its page shows a cover named in the front matter.
  return { ...a, html, cover: coverOf(a, stills), minutes: Math.max(1, Math.round(words / 220)), demos: own.size > 0 }
})

// The TAAU of three-advanced-techniques 0.3.0 imports computeHaltonOffsets() from three, which r188 no longer exports.
// Delete this once a release does without it.
const haltonOffsets = {
  name: 'halton-offsets',
  setup({ onLoad }) {
    onLoad({ filter: /[\\/]tsl[\\/]utils[\\/]TAAUtils\.js$/ }, ({ path }) => ({
      contents: `${readFileSync(path, 'utf8')}
const halton = (i, base) => {
  let [fraction, sum] = [1, 0]
  for (; i > 0; i = Math.floor(i / base)) sum += (fraction /= base) * (i % base)
  return sum
}
export const computeHaltonOffsets = (length) => Array.from({ length }, (_, i) => [halton(i + 1, 2), halton(i + 1, 3)])`,
    }))
  },
}

// Each demo bundled over its source, with the parts of three.js it uses; demos share what they have in common as chunks.
if (demos.size) {
  try {
    await bundle({
      entryPoints: [...demos],
      outbase: join(root, 'content'),
      outdir: out,
      bundle: true,
      splitting: true,
      format: 'esm',
      minify: true,
      chunkNames: 'demos/[name]-[hash]',
      sourcemap: dev ? 'linked' : false,
      loader: { '.glsl': 'text', '.vert': 'text', '.frag': 'text', '.wgsl': 'text' },
      logLevel: 'silent',
      plugins: [haltonOffsets],
    })
  } catch (e) {
    for (const m of e.errors ?? [e]) {
      problems.push(`demo: ${m.location ? `${relative(root, m.location.file)}:${m.location.line}: ` : ''}${m.text ?? m.message}`)
    }
  }
}

// The script that zooms articles' pictures. Its URL changes with its content, so no page runs an older one from the
// browser's cache.
const zooms = (a) => a.html.includes('class="enlarge"')
let zoomJs
if (articles.some(zooms)) {
  await bundle({
    entryPoints: [join(root, 'src/enlarge.js')],
    outdir: out,
    bundle: true,
    splitting: true,
    format: 'esm',
    minify: true,
    chunkNames: 'enlarge/[name]-[hash]',
    logLevel: 'error',
  })
  const version = createHash('sha256').update(readFileSync(join(out, 'enlarge.js'))).digest('hex').slice(0, 8)
  zoomJs = `import('/enlarge.js?v=${version}')`
}

// Ids the templates use; all projects share a page, so their heading ids are kept apart too.
const loadedProjects = load('projects')
const projectIds = new Set(['main', 'projects-title', 'articles-title', ...loadedProjects.flatMap((w) => [w.slug, `${w.slug}-title`])])
const projects = loadedProjects.map((w) => {
  const collected = []
  const stills = []
  const html = renderMarkdown(w.body, { resolve: resolver(w), media: media({ project: true, stills }), collect: collected, ids: projectIds })
  copyAssets(w)
  // Its cover: the one named in the front matter, or its first image (or video poster).
  const cover = coverOf(w, stills)
  if (!cover) problems.push(`${w.url}: needs a cover: an image in its text, or cover: in its front matter`)
  return { ...w, tech: list(w.tech), html, media: collected, cover: cover ?? { src: '', size: null } }
})

for (const e of [...projects, ...articles]) {
  const stray = e.html.replace(/<pre[^]*?<\/pre>|<code>[^]*?<\/code>/g, '').match(/!\[[^\]\n]*\]\([^)\n]*\)?/)
  if (stray) problems.push(`${e.url}: "${stray[0]}" is not an image: wrap a file name with spaces in <…>, as in ![Alt](<my image.jpg>)`)
}

// Pages
const ogImage = existsSync(join(pub, 'og.png')) ? { src: '/og.png', size: imageSize(join(pub, 'og.png')), alt: t.docTitle(site) } : null
// A page's share image: an og.jpg or og.png in its folder, else its cover where share cards take the format, else the
// site's.
const shareImage = (entry) => {
  const name = ['og.jpg', 'og.png'].find((n) => existsSync(join(entry.folder, n)))
  if (name) return { src: entry.url + name, size: imageSize(join(entry.folder, name)) }
  return /\.(jpe?g|png)$/i.test(entry.cover?.src ?? '') ? entry.cover : ogImage
}
const author = { '@type': 'Person', name: site.name, url: `${site.url}/` }
const abs = (src) => src && site.url + src
const pages = []
function page(path, opts) {
  const file = join(out, path.endsWith('/') ? `${path}index.html` : path)
  const html = t.layout({ site, path, css, image: ogImage, ...opts })
  mkdirSync(dirname(file), { recursive: true })
  writeFileSync(file, html)
  pages.push({ path, html, bytes: Buffer.byteLength(html), gzip: gzipSync(html).length })
}

const portraitFile = join(pub, site.portrait.src)
page('/', {
  description: site.description,
  js,
  schema: { ...author, jobTitle: site.role, description: site.description, sameAs: site.links.map((l) => l.href) },
  body: t.home({
    site,
    introHtml: renderInline(site.intro),
    portrait: { ...site.portrait, size: imageSize(portraitFile) },
    projects: projects.slice(0, site.home.projects),
    articles: articles.slice(0, site.home.articles),
  }),
})
page('/projects/', { title: 'Projects', description: listDescription('Projects', site.projectsLede), js, body: t.projectsPage({ site, projects, lede: site.projectsLede }) })
for (const w of projects) {
  const description = w.description || excerpt(w.html) || site.description
  page(w.url, {
    title: w.title,
    description,
    image: shareImage(w),
    schema: { '@type': 'CreativeWork', name: w.title, description, url: site.url + w.url, dateCreated: w.date, author, image: abs(w.cover.src) || undefined },
    js,
    body: t.projectsPage({ site, projects, lede: site.projectsLede, open: w.slug }),
  })
}
page('/articles/', {
  title: 'Articles',
  description: listDescription('Articles', site.articlesLede),
  body: t.articlesPage({ articles, lede: site.articlesLede }),
})
articles.forEach((a, i) => {
  page(a.url, {
    title: a.title,
    description: a.description || site.description,
    css: zooms(a) ? zoomCss + css : css,
    type: 'article',
    image: shareImage(a),
    published: a.date,
    schema: {
      '@type': 'BlogPosting',
      headline: a.title,
      description: a.description || undefined,
      datePublished: a.date,
      url: site.url + a.url,
      mainEntityOfPage: site.url + a.url,
      image: abs(a.cover?.src) || undefined,
      author,
    },
    js: [a.demos && demoJs, a.html.includes('<video') && videoJs, zooms(a) && zoomJs].filter(Boolean).join('\n') || undefined,
    body: t.articlePage({ a, newer: articles[i - 1], older: articles[i + 1] }),
  })
})
page('/404.html', { title: 'Not found', description: site.description, body: t.notFoundPage() })

const published = articles.filter((a) => !a.draft)
writeFileSync(join(out, 'feed.xml'), t.feed({ site, articles: published }))
writeFileSync(join(out, 'sitemap.xml'), t.sitemap({ site, paths: ['/', '/projects/', ...projects.map((w) => w.url), '/articles/', ...published.map((a) => a.url)] }))
writeFileSync(join(out, 'robots.txt'), `User-agent: *\nAllow: /\nSitemap: ${site.url}/sitemap.xml\n`)

// Every local URL in the pages must be a file in dist/, with the case it has on disk: GitHub Pages is case-sensitive.
const files = new Set(readdirSync(out, { recursive: true }).map((f) => `/${f.split(sep).join('/')}`))
const broken = new Map()
for (const p of pages) {
  for (const [, url] of p.html.matchAll(/\s(?:href|src|srcset|poster|data-poster|data-demo)="(\/(?!\/)[^"?#]*)/g)) {
    let path
    try {
      path = decodeURIComponent(url.replace(/&(amp|#39);/g, (e) => (e === '&amp;' ? '&' : "'")))
    } catch {}
    if (!path || !(files.has(path) || files.has(path.replace(/\/?$/, '/index.html')))) {
      broken.set(url, [...(broken.get(url) ?? []), p.path])
    }
  }
}
for (const [url, on] of broken) problems.push(`broken link ${url} on ${on.join(', ')}`)

if (!args.has('--quiet')) {
  const kb = (n) => `${(n / 1024).toFixed(1)} KB`.padStart(9)
  console.log(`built ${projects.length} projects, ${articles.length} articles into ${relative(process.cwd(), dist) || '.'}/`)
  for (const p of pages) console.log(`${kb(p.bytes)} ${kb(p.gzip)} gz  ${p.path}`)
}

// Content mistakes: warnings while writing (--dev), a failed build otherwise.
for (const p of problems) console.error(`build: ${p}`)
if (problems.length && !dev) {
  rmSync(out, { recursive: true, force: true })
  process.exit(1)
}
rmSync(dist, { recursive: true, force: true })
renameSync(out, dist)

// "Projects by Marco Fugaro: experiments, …"
function listDescription(kind, lede) {
  return lede ? `${kind} by ${site.name}: ${lede[0].toLowerCase()}${lede.slice(1)}` : `${kind} by ${site.name}.`
}

// The start of the first paragraph, as plain text, for a page's description.
function excerpt(html) {
  const text = (html.match(/<p>([^]*?)<\/p>/)?.[1] ?? '').replace(/<[^>]+>/g, '').replace(/&#39;/g, "'").replace(/&quot;/g, '"').replace(/&amp;/g, '&').replace(/\s+/g, ' ').trim()
  return text.length > 160 ? `${text.slice(0, 157).replace(/\s+\S*$/, '')}…` : text
}

function fail(message) {
  console.error(`build: ${message}`)
  rmSync(out, { recursive: true, force: true })
  process.exit(1)
}

// Strings are kept as they are: content: ', ' keeps its space.
function minifyCss(s) {
  return s
    .replace(/\/\*[\s\S]*?\*\//g, '')
    .split(/("(?:\\.|[^"\\])*"|'(?:\\.|[^'\\])*')/)
    .map((part, i) =>
      i % 2 ? part : part.replace(/\s+/g, ' ').replace(/\s*([{};,>])\s*/g, '$1').replace(/:\s+/g, ':').replace(/;}/g, '}')
    )
    .join('')
    .trim()
}

function minifyJs(s) {
  return s
    .split('\n')
    .map((l) => l.trim())
    .filter((l) => l && !l.startsWith('//'))
    .join('\n')
}
