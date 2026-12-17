// Makes an article's link-preview card, og.jpg in its folder: its title on yellow beside its cover, 1200 × 630.
//
//   npm run og                          // the articles without one yet
//   npm run og -- <folder> [<folder>…]  // these articles again
//   npm run og -- --all                 // every article again
//   npm run og -- <folder> --focus=30%  // where the crop of the cover sits across it, 50% by default
import { existsSync, readdirSync, readFileSync } from 'node:fs'
import { extname, join, relative } from 'node:path'
import puppeteer from 'puppeteer'
import site from '../site.config.js'
import { parseFrontmatter } from './lib/markdown.js'
import { esc } from './lib/util.js'

const root = join(import.meta.dirname, '..')
const dir = join(root, 'content', 'articles')
const args = process.argv.slice(2)
const all = args.includes('--all')
const focus = args.find((a) => a.startsWith('--focus='))?.slice('--focus='.length) ?? '50%'
const named = args.filter((a) => !a.startsWith('--'))

const TYPES = { '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.png': 'image/png', '.webp': 'image/webp', '.avif': 'image/avif' }
const dataUrl = (file, type) => `data:${type};base64,${readFileSync(file).toString('base64')}`
const css = readFileSync(join(root, 'src', 'styles.css'), 'utf8')
const color = (name) => css.match(new RegExp(`--${name}:\\s*([^;]+);`))[1].trim()
const font = dataUrl(join(root, 'public', 'fonts', 'geist-mono-latin.woff2'), 'font/woff2')

// Its cover: the one in the front matter, or its first image.
function coverOf(folder, data, body) {
  const first = [...body.matchAll(/!\[[^\]]*\]\(<?([^)>\s]+)/g)].map((m) => m[1]).find((src) => TYPES[extname(src).toLowerCase()])
  const src = data.cover || first
  if (!src || /^([a-z]+:|\/)/i.test(src)) return null
  const file = join(folder, decodeURIComponent(src))
  return existsSync(file) && TYPES[extname(file).toLowerCase()] ? file : null
}

const articles = readdirSync(dir, { withFileTypes: true })
  .filter((d) => d.isDirectory() && existsSync(join(dir, d.name, 'index.md')))
  .map((d) => {
    const folder = join(dir, d.name)
    const { data, body } = parseFrontmatter(readFileSync(join(folder, 'index.md'), 'utf8'))
    return { name: d.name, folder, title: data.title, cover: coverOf(folder, data, body), out: join(folder, 'og.jpg') }
  })

for (const name of named) {
  if (!articles.some((a) => a.name === name)) {
    console.error(`No article in content/articles/${name}`)
    process.exit(1)
  }
}
const chosen = articles.filter((a) =>
  named.length ? named.includes(a.name) : all || !['og.jpg', 'og.png'].some((n) => existsSync(join(a.folder, n))),
)
if (!chosen.length) {
  console.log('Every article has a card. Name one, or use --all, to make it again.')
  process.exit(0)
}

// A static page, so the GPU stays free for others
const browser = await puppeteer.launch({ headless: 'shell', args: ['--disable-gpu'] })
try {
  const page = await browser.newPage()
  await page.setViewport({ width: 1200, height: 630 })
  for (const a of chosen) {
    if (!a.title || !a.cover) {
      console.log(`${a.name}: skipped, it needs ${a.title ? 'a cover image in its folder' : 'a title'}`)
      process.exitCode = 1
      continue
    }
    await page.setContent(card(a), { waitUntil: 'load' })
    await page.evaluate(() => document.fonts.ready)
    // A long title gets smaller until it fits
    await page.evaluate(() => {
      const text = document.querySelector('.text')
      const title = document.querySelector('h1')
      for (let size = 52; size > 30 && text.scrollHeight > text.clientHeight; size -= 2) title.style.fontSize = `${size - 2}px`
    })
    await page.screenshot({ path: a.out, type: 'jpeg', quality: 88 })
    console.log(`${relative(root, a.out)}: “${a.title}”`)
  }
} finally {
  await browser.close()
}

function card(a) {
  const cover = dataUrl(a.cover, TYPES[extname(a.cover).toLowerCase()])
  return `<!doctype html><meta charset="utf-8"><style>
@font-face { font-family: 'Geist Mono'; src: url(${font}) format('woff2'); font-weight: 100 900; }
* { box-sizing: border-box; margin: 0; }
body { width: 1200px; height: 630px; display: grid; grid-template-columns: 1fr 1fr; background: ${color('yellow')}; color: ${color('ink')}; font-family: 'Geist Mono'; -webkit-font-smoothing: antialiased; }
.text { display: flex; flex-direction: column; justify-content: space-between; gap: 32px; height: 630px; padding: 64px 56px 64px 72px; overflow: hidden; }
.name { font-size: 26px; font-weight: 700; }
h1 { font-size: 52px; font-weight: 700; line-height: 1.12; letter-spacing: -.03em; text-wrap: balance; }
.url { font-size: 26px; }
img { display: block; width: 600px; height: 630px; object-fit: cover; object-position: ${focus} 50%; }
</style><div class="text"><p class="name">${esc(site.name)}</p><h1>${esc(a.title)}</h1><p class="url">${esc(new URL(site.url).host)}</p></div><img src="${cover}" alt="">`
}
