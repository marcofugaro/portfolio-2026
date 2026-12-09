import { esc } from './util.js'

const RELOAD = `<script>new EventSource('/__reload').onmessage=()=>location.reload()</script>`
// Page URLs all end in a slash, so feeds, media and 404.html are never prerendered.
const SPECULATION = JSON.stringify({ prerender: [{ where: { href_matches: ['/', '/*/'] }, eagerness: 'moderate' }] })

const pad = (n) => String(n).padStart(2, '0')
const vtName = (a) => `a-${String(a.slug).replace(/[^\w-]/g, '-')}`
const year = (d) => String(d).slice(0, 4)
// A decorative symbol, hidden so link names don't end in "right arrow".
const glyph = (c) => `<span aria-hidden="true">${c}</span>`

// "1 December 2026", or "December 2026" and "2026" for dates without a day or a month.
export const longDate = (d) => {
  const [y, m, day] = String(d).split('-')
  const opts = { year: 'numeric', month: m && 'long', day: day && 'numeric', timeZone: 'UTC' }
  return new Date(Date.UTC(y, (m || 1) - 1, day || 1)).toLocaleDateString('en-GB', opts)
}

export function layout({ site, path, title, description, body, css, js, dev, ogImage, type = 'website' }) {
  // The 404 page answers at any URL: it gets no canonical URL and stays out of search results.
  const url = path === '/404.html' ? null : site.url + path
  const current = (p) => (path === p ? ' aria-current="page"' : path.startsWith(p) ? ' aria-current="true"' : '')
  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<title>${esc(title ? `${title} — ${site.name}` : `${site.name} — ${site.role}`)}</title>
<meta name="description" content="${esc(description)}">
${url ? `<link rel="canonical" href="${esc(url)}">` : '<meta name="robots" content="noindex">'}
<meta name="theme-color" content="#f2c744">
<meta property="og:type" content="${type}">
<meta property="og:site_name" content="${esc(site.name)}">
<meta property="og:title" content="${esc(title || site.name)}">
<meta property="og:description" content="${esc(description)}">
${url ? `<meta property="og:url" content="${esc(url)}">\n` : ''}${ogImage ? `<meta property="og:image" content="${esc(site.url + ogImage)}">\n<meta name="twitter:card" content="summary_large_image">\n` : ''}<link rel="icon" href="/favicon.svg" type="image/svg+xml">
<link rel="apple-touch-icon" href="/apple-touch-icon.png">
<link rel="alternate" type="application/rss+xml" title="${esc(site.name)}" href="/feed.xml">
<link rel="preload" href="/fonts/geist-mono-latin.woff2" as="font" type="font/woff2" crossorigin>
<style>${css}</style>
<script type="speculationrules">${SPECULATION}</script>
</head>
<body>
<a class="skip" href="#main">Skip to content</a>
<header class="site-header">
<a class="wordmark" href="/"${path === '/' ? ' aria-current="page"' : ''}>${esc(site.name)}</a>
<nav aria-label="Main"><a href="/works/"${current('/works/')}>Works</a><a href="/articles/"${current('/articles/')}>Articles</a></nav>
</header>
<main id="main">
${body}
</main>
<footer class="site-footer">
<p class="say-hi">Say hi <a href="mailto:${esc(site.email)}">${esc(site.email)}</a></p>
<ul class="social">${site.links.map((l) => `<li><a href="${esc(l.href)}">${esc(l.label)}</a></li>`).join('')}</ul>
<p class="colophon">© ${new Date().getFullYear()} ${esc(site.name)}</p>
</footer>
${js ? `<script type="module">${js}</script>\n` : ''}${dev ? RELOAD + '\n' : ''}</body>
</html>
`
}

// Words wrapped in spans for the staggered entrance; tags are left as they are. Without links in it, the heading is
// named by its plain text and the spans are hidden, so screen readers read one sentence rather than word by word.
function intro(html) {
  let i = 0
  const words = html
    .split(/(<[^>]+>)/)
    .map((part) => (part.startsWith('<') ? part : part.replace(/\S+/g, (w) => `<span class="w" style="--i:${i++}">${w}</span>`)))
    .join('')
  if (/<a\b/i.test(html)) return `<h1 class="intro">${words}</h1>`
  const text = html.replace(/<[^>]+>/g, '').replace(/\s+/g, ' ').trim().replaceAll('"', '&quot;')
  return `<h1 class="intro" aria-label="${text}"><span aria-hidden="true">${words}</span></h1>`
}

export function home({ site, introHtml, portrait, works, worksTotal, articles, articlesTotal }) {
  return `<section class="hero">
${intro(introHtml)}
<figure class="portrait"><img src="${esc(portrait.src)}" alt="${esc(portrait.alt)}"${portrait.size ? ` width="${portrait.size.width}" height="${portrait.size.height}"` : ''} fetchpriority="high"></figure>
</section>
<section class="section" aria-labelledby="works-title">
<div class="section-head reveal"><h2 id="works-title">Latest works</h2><a class="more" href="/works/">All works <span class="count">${pad(worksTotal)}</span> ${glyph('→')}</a></div>
${worksList(works, 3)}
</section>
<section class="section" aria-labelledby="articles-title">
<div class="section-head reveal"><h2 id="articles-title">Articles</h2><a class="more" href="/articles/">All articles <span class="count">${pad(articlesTotal)}</span> ${glyph('→')}</a></div>
${articlesList(articles)}
</section>`
}

// Work titles are headings one level below the heading above the list.
const worksList = (works, level) =>
  works.length
    ? `<div class="works">\n${works.map((w, i) => workItem(w, i, level)).join('\n')}\n</div>`
    : '<p class="empty">Coming soon.</p>'

function workItem(w, i, level) {
  const tech = w.tech.join(', ')
  const links = [w.link && `<a href="${esc(w.link)}">Live demo ${glyph('↗')}</a>`, w.repo && `<a href="${esc(w.repo)}">Source ${glyph('↗')}</a>`].filter(Boolean)
  return `<details class="work" id="${esc(w.slug)}">
<summary class="reveal"><span class="work-n" aria-hidden="true">${pad(i + 1)}.</span><h${level} class="work-title">${esc(w.title)}</h${level}><span class="work-meta">${tech ? `<span>${esc(tech)}</span>` : ''}<span>${year(w.date)}</span></span><span class="work-icon" aria-hidden="true"></span></summary>
<div class="work-body"><div class="work-inner">
<div class="work-text prose">
${w.html}${tech ? `<p class="work-tech"><strong>Technologies</strong>: ${esc(tech)}</p>\n` : ''}${links.length ? `<p class="work-links">${links.join(' ')}</p>\n` : ''}</div>
${w.media.length ? `<div class="work-media">\n${w.media.join('\n')}\n</div>\n` : ''}</div></div>
</details>`
}

const articlesList = (articles) =>
  articles.length ? `<ul class="articles">\n${articles.map(articleRow).join('\n')}\n</ul>` : '<p class="empty">Coming soon.</p>'

const articleRow = (a) =>
  `<li class="article-row reveal"><a href="${esc(a.url)}"><time datetime="${a.date}">${a.date}</time><span class="article-title" style="view-transition-name:${vtName(a)}">${esc(a.title)}</span>${a.description ? `<span class="article-desc">${esc(a.description)}</span>` : ''}<span class="arrow" aria-hidden="true">→</span></a></li>`

export function worksPage({ works, lede }) {
  return `<section class="page-head">
<h1>Works <span class="count">${pad(works.length)}</span></h1>
${lede ? `<p>${lede}</p>` : ''}
</section>
${worksList(works, 2)}`
}

export function articlesPage({ articles, lede }) {
  const years = Map.groupBy(articles, (a) => year(a.date))
  return `<section class="page-head">
<h1>Articles <span class="count">${pad(articles.length)}</span></h1>
${lede ? `<p>${lede}</p>` : ''}
</section>
${
  articles.length
    ? [...years].map(([y, list]) => `<section class="year" aria-label="${y}">\n<h2 class="reveal">${y}</h2>\n${articlesList(list)}\n</section>`).join('\n')
    : '<p class="empty">Coming soon.</p>'
}`
}

export function articlePage({ a, newer, older }) {
  const link = (b, rel, label) =>
    b ? `<a rel="${rel}" href="${esc(b.url)}"><span>${label}</span>${esc(b.title)}</a>` : '<span></span>'
  return `<article class="article">
<header class="article-head">
<a class="back" href="/articles/">${glyph('←')} Articles</a>
<h1 style="view-transition-name:${vtName(a)}">${esc(a.title)}</h1>
<p class="article-meta"><time datetime="${a.date}">${longDate(a.date)}</time> · ${a.minutes} min read</p>
</header>
<div class="prose">
${a.html}</div>
</article>
${older || newer ? `<nav class="article-nav" aria-label="More articles">${link(older, 'prev', `${glyph('←')} Older`)}${link(newer, 'next', `Newer ${glyph('→')}`)}</nav>` : ''}`
}

export const notFoundPage = () => `<section class="page-head">
<h1>404</h1>
<p>Nothing lives here. <a href="/">Back home ${glyph('→')}</a></p>
</section>`

export function feed({ site, articles }) {
  // Feed readers show the article away from its page: absolute URLs, and no heading anchors.
  const abs = (html, url) =>
    html
      .replace(/<a class="anchor"[^>]*>#<\/a>/g, '')
      .replace(/(href|src|poster)="\/(?!\/)/g, `$1="${site.url}/`)
      .replace(/href="#/g, `href="${site.url}${url}#`)
  const items = articles
    .map(
      (a) => `<item>
<title>${esc(a.title)}</title>
<link>${site.url}${a.url}</link>
<guid>${site.url}${a.url}</guid>
<pubDate>${new Date(`${a.date}T00:00:00Z`).toUTCString()}</pubDate>
${a.description ? `<description>${esc(a.description)}</description>\n` : ''}<content:encoded><![CDATA[${abs(a.html, a.url).replaceAll(']]>', ']]]]><![CDATA[>')}]]></content:encoded>
</item>`
    )
    .join('\n')
  return `<?xml version="1.0" encoding="utf-8"?>
<rss version="2.0" xmlns:content="http://purl.org/rss/1.0/modules/content/" xmlns:atom="http://www.w3.org/2005/Atom">
<channel>
<title>${esc(site.name)}</title>
<link>${site.url}/</link>
<description>${esc(site.description)}</description>
<language>en</language>
<atom:link href="${site.url}/feed.xml" rel="self" type="application/rss+xml"/>
${items}
</channel>
</rss>
`
}

export const sitemap = ({ site, paths }) => `<?xml version="1.0" encoding="utf-8"?>
<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">
${paths.map((p) => `<url><loc>${site.url}${p}</loc></url>`).join('\n')}
</urlset>
`
