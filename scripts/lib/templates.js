import icons from './icons.js'
import { esc } from './util.js'

// Page URLs all end in a slash, so feeds, media and 404.html are never prerendered. Covers open in place, so they aren't.
const SPECULATION = JSON.stringify({
  prerender: [{ where: { and: [{ href_matches: ['/', '/*/'] }, { not: { selector_matches: '.tile a' } }] }, eagerness: 'moderate' }],
})

// Names shared by an article's card and its page, which morph into each other.
const vtName = (a, kind) => `${kind}-${String(a.slug).replace(/[^\w-]/g, '-')}`
const dims = (size) => (size ? ` width="${size.width}" height="${size.height}"` : '')
const year = (d) => String(d).slice(0, 4)
// A decorative symbol, hidden so link names don't end in "right arrow".
const glyph = (c) => `<span aria-hidden="true">${c}</span>`

// "1 December 2026", or "December 2026" and "2026" for dates without a day or a month.
export const longDate = (d) => {
  const [y, m, day] = String(d).split('-')
  const opts = { year: 'numeric', month: m && 'long', day: day && 'numeric', timeZone: 'UTC' }
  return new Date(Date.UTC(y, (m || 1) - 1, day || 1)).toLocaleDateString('en-GB', opts)
}

function socialLink(l) {
  const d = icons[l.icon]
  if (!d) return `<li><a href="${esc(l.href)}" rel="me" target="_blank">${esc(l.label)}</a></li>`
  return `<li><a class="icon" href="${esc(l.href)}" rel="me" target="_blank" aria-label="${esc(l.label)}"><svg viewBox="0 0 24 24" aria-hidden="true"><path d="${d}"/></svg></a></li>`
}

export const docTitle = (site, title) => (title ? `${title} — ${site.name}` : `${site.name} — ${site.role}`)

// The X account among the footer links, for share cards.
const xHandle = (site) => site.links.map((l) => l.href.match(/^https:\/\/(?:x|twitter)\.com\/(\w+)\/?$/)?.[1]).find(Boolean)
// JSON in a script element: "<" escaped so text can't end it.
const ld = (data) => `<script type="application/ld+json">${JSON.stringify({ '@context': 'https://schema.org', ...data }).replaceAll('<', '\\u003c')}</script>\n`

export function layout({ site, path, title, description, body, css, js, image, published, schema, type = 'website' }) {
  // The 404 page answers at any URL: it gets no canonical URL and stays out of search results.
  const url = path === '/404.html' ? null : site.url + path
  const current = (p) => (path === p ? ' aria-current="page"' : path.startsWith(p) ? ' aria-current="true"' : '')
  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<title>${esc(docTitle(site, title))}</title>
<meta name="description" content="${esc(description)}">
${url ? `<link rel="canonical" href="${esc(url)}">` : '<meta name="robots" content="noindex">'}
<meta name="theme-color" content="#21201f">
<meta property="og:type" content="${type}">
<meta property="og:site_name" content="${esc(site.name)}">
<meta property="og:title" content="${esc(title || site.name)}">
<meta property="og:description" content="${esc(description)}">
${url ? `<meta property="og:url" content="${esc(url)}">\n` : ''}${image ? `<meta property="og:image" content="${esc(site.url + image.src)}">\n${image.size ? `<meta property="og:image:width" content="${image.size.width}">\n<meta property="og:image:height" content="${image.size.height}">\n` : ''}<meta property="og:image:alt" content="${esc(image.alt ?? title ?? docTitle(site))}">\n<meta name="twitter:card" content="summary_large_image">\n` : ''}${xHandle(site) ? `<meta name="twitter:site" content="@${xHandle(site)}">\n<meta name="twitter:creator" content="@${xHandle(site)}">\n` : ''}${published ? `<meta property="article:published_time" content="${esc(published)}">\n` : ''}<meta name="author" content="${esc(site.name)}">\n${schema ? ld(schema) : ''}<link rel="icon" href="/favicon.svg" type="image/svg+xml">
<link rel="apple-touch-icon" href="/apple-touch-icon.png">
<link rel="alternate" type="application/rss+xml" title="${esc(site.name)}" href="/feed.xml">
<link rel="preload" href="/fonts/geist-mono-latin.woff2" as="font" type="font/woff2" crossorigin>
${type === 'article' ? '<link rel="preload" href="/fonts/geist-latin.woff2" as="font" type="font/woff2" crossorigin>\n' : ''}<style>${css}</style>
<script type="speculationrules">${SPECULATION}</script>
</head>
<body>
<a class="skip" href="#main">Skip to content</a>
<header class="site-header">
<a class="wordmark" href="/"${path === '/' ? ' aria-current="page"' : ''}>${esc(site.name)}</a>
<nav aria-label="Main"><a href="/projects/"${current('/projects/')}>Projects</a><a href="/articles/"${current('/articles/')}>Articles</a></nav>
</header>
<main id="main">
${body}
</main>
<footer class="site-footer">
<ul class="social">${site.links.map(socialLink).join('')}</ul>
<p class="colophon">© ${new Date().getFullYear()} ${esc(site.name)}</p>
</footer>
${js ? `<script type="module">${js}</script>\n` : ''}</body>
</html>
`
}

export function home({ site, introHtml, portrait, projects, articles }) {
  return `<section class="hero">
<h1 class="intro">${introHtml}</h1>
<figure class="portrait"><img src="${esc(portrait.src)}" alt="${esc(portrait.alt)}"${portrait.size ? ` width="${portrait.size.width}" height="${portrait.size.height}"` : ''} fetchpriority="high"></figure>
</section>
<section class="section" aria-labelledby="projects-title">
<div class="section-head"><h2 id="projects-title">Latest projects</h2><a class="more" href="/projects/">All projects ${glyph('→')}</a></div>
${tiles(projects, 3)}
${viewer({ site, projects, base: '/', baseTitle: docTitle(site) })}
</section>
<section class="section" aria-labelledby="articles-title">
<div class="section-head"><h2 id="articles-title">Articles</h2><a class="more" href="/articles/">All articles ${glyph('→')}</a></div>
${cards(articles)}
</section>`
}

// Projects show as covers; each opens its project in the viewer. Titles are headings one level below the one above.
const tiles = (projects, level, eager = 0) =>
  projects.length
    ? `<ul class="tiles">\n${projects.map((w, i) => tile(w, level, i < eager)).join('\n')}\n</ul>`
    : '<p class="empty">Coming soon.</p>'

const tile = (w, level, eager) =>
  `<li class="tile"><a href="${esc(w.url)}" aria-haspopup="dialog"><div class="tile-img"${w.crop ? ` style="--crop:${esc(w.crop)}"` : ''}><img src="${esc(w.cover.src)}" alt=""${dims(w.cover.size)}${eager ? '' : ' loading="lazy"'} decoding="async"></div><div class="tile-cap"><h${level} class="tile-title">${esc(w.title)}</h${level}>${w.description ? `<p class="tile-desc">${esc(w.description)}</p>` : ''}</div></a></li>`

const icon = (d) => `<svg viewBox="0 0 20 20" aria-hidden="true"><path d="${d}"/></svg>`

// One dialog holds every project on the page and shows one at a time; on a project's own page, that one is open. Closing
// it goes back to `base`, titled `baseTitle`.
function viewer({ site, projects, base, baseTitle, open }) {
  if (!projects.length) return ''
  const steps = projects.length > 1
    ? `<button type="button" data-step="-1" aria-label="Previous project">${icon('M12.5 4 6.5 10l6 6')}</button><button type="button" data-step="1" aria-label="Next project">${icon('M7.5 4l6 6-6 6')}</button>`
    : ''
  return `<dialog class="viewer" data-base="${esc(base)}" data-title="${esc(baseTitle)}"${open ? ' open' : ''}>
<div class="viewer-bar">${steps}<button type="button" data-close aria-label="Close" autofocus>${icon('M5 5l10 10M15 5 5 15')}</button></div>
${projects.map((w) => projectDetail(w, site, w.slug === open)).join('\n')}
</dialog>`
}

function projectDetail(w, site, open) {
  const tech = w.tech.join(', ')
  const links = [w.link && `<a href="${esc(w.link)}">Website ${glyph('↗')}</a>`, w.repo && `<a href="${esc(w.repo)}">Source ${glyph('↗')}</a>`].filter(Boolean)
  return `<article class="project" id="${esc(w.slug)}" aria-labelledby="${esc(w.slug)}-title" data-url="${esc(w.url)}" data-title="${esc(docTitle(site, w.title))}"${open ? '' : ' hidden'}>
<h2 class="project-title" id="${esc(w.slug)}-title">${esc(w.title)}</h2>
<div class="project-inner">
<div class="project-text prose">
${w.html}${tech ? `<p class="project-tech"><strong>Technologies</strong>: ${esc(tech)}</p>\n` : ''}${links.length ? `<p class="project-links">${links.join(' ')}</p>\n` : ''}</div>
${w.media.length ? `<div class="project-media${w.stack === 'reverse' ? ' reverse' : ''}">\n${w.media.join('\n')}\n</div>\n` : ''}</div>
</article>`
}

const cards = (articles) =>
  articles.length ? `<ul class="cards">\n${articles.map(card).join('\n')}\n</ul>` : '<p class="empty">Coming soon.</p>'

const card = (a) => {
  // Its own cover morphs into its page's: the frame (f-) crops the picture (c-)
  const name = (kind) => (a.cover.own ? ` style="view-transition-name:${vtName(a, kind)}"` : '')
  const img = a.cover
    ? `<div class="card-img"${name('f')}><img src="${esc(a.cover.src)}" alt=""${dims(a.cover.size)} loading="lazy" decoding="async"${name('c')}></div>`
    : ''
  return `<li class="card"><a href="${esc(a.url)}">${img}<time datetime="${a.date}">${a.date}</time><h3 class="card-title">${esc(a.title)}</h3>${a.description ? `<p class="card-desc">${esc(a.description)}</p>` : ''}</a></li>`
}

export function projectsPage({ site, projects, lede, open }) {
  return `<section class="page-head">
<h1>Projects</h1>
${lede ? `<p>${lede}</p>` : ''}
</section>
${tiles(projects, 2, 2)}
${viewer({ site, projects, base: '/projects/', baseTitle: docTitle(site, 'Projects'), open })}`
}

export function articlesPage({ articles, lede }) {
  const years = Map.groupBy(articles, (a) => year(a.date))
  return `<section class="page-head">
<h1>Articles</h1>
${lede ? `<p>${lede}</p>` : ''}
</section>
${
  articles.length
    ? [...years].map(([y, list]) => `<section class="year" aria-label="${y}">\n<h2>${y}</h2>\n${cards(list)}\n</section>`).join('\n')
    : '<p class="empty">Coming soon.</p>'
}`
}

export function articlePage({ a, newer, older }) {
  const link = (b, rel, label) =>
    b ? `<a rel="${rel}" href="${esc(b.url)}"><span>${label}</span>${esc(b.title)}</a>` : '<span></span>'
  return `<article class="article">
<header class="article-head">
<a class="back" href="/articles/">${glyph('←')} Articles</a>
<h1>${esc(a.title)}</h1>
<p class="article-meta"><time datetime="${a.date}">${longDate(a.date)}</time> · ${a.minutes} min read</p>
</header>
${a.cover?.own ? `<figure class="article-cover" style="view-transition-name:${vtName(a, 'f')}"><img src="${esc(a.cover.src)}" alt=""${dims(a.cover.size)} fetchpriority="high" style="view-transition-name:${vtName(a, 'c')}"></figure>\n` : ''}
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
