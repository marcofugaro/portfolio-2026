import { Marked } from 'marked'
import { highlight } from './highlight.js'
import { esc, slugify } from './util.js'

// Front matter: `key: value` lines, lists as `[a, b]` or `- item` lines; indented lines, or `>` and `|` blocks,
// continue the text above them.
export function parseFrontmatter(src) {
  src = src.replace(/^\uFEFF/, '')
  const m = /^---[ \t]*\r?\n(?:([\s\S]*?)\r?\n)?---[ \t]*(?:\r?\n|$)/.exec(src)
  if (!m) return { data: {}, body: src }
  const data = {}
  let key = null
  let text = false
  for (const line of (m[1] ?? '').split(/\r?\n/)) {
    if (!line.trim() || /^\s*#/.test(line)) continue
    const kv = /^([\w-]+):(.*)$/.exec(line)
    if (kv) {
      key = kv[1]
      text = /^[>|][+-]?$/.test(kv[2].trim())
      data[key] = text ? '' : scalar(kv[2])
      continue
    }
    if (!key) continue
    const item = !text && /^\s*-\s+(.*)$/.exec(line)
    if (item && (data[key] === '' || Array.isArray(data[key]))) (data[key] ||= []).push(scalar(item[1]))
    else if (/^\s/.test(line) && typeof data[key] === 'string') data[key] = `${data[key]} ${line.trim()}`.trim()
  }
  return { data, body: src.slice(m[0].length) }
}

const IMAGE = /\.(jpe?g|png|webp|avif|gif|svg)$/i
const ITEM =/\s*("(?:\\.|[^"\\])*"|'(?:''|[^'])*'|[^,]*)\s*(?:,|$)/g

function scalar(v) {
  v = v.trim()
  const q = /^(["'])(.*)\1$/.exec(v)
  if (q) {
    if (q[1] === "'") return q[2].replaceAll("''", "'")
    try {
      return JSON.parse(v)
    } catch {
      return q[2]
    }
  }
  if (/^(true|false)$/i.test(v)) return v.toLowerCase() === 'true'
  if (/^\[.*\]$/.test(v)) return [...v.slice(1, -1).matchAll(ITEM)].map((i) => scalar(i[1])).filter((s) => s !== '')
  return v
}

/**
 * Markdown to HTML. `resolve` maps a URL as written to its served URL; `media(url, alt, title, block, large)` renders an
 * image or video, `block` when it stands alone in its paragraph, `large` the image a click opens. With `collect`, standalone media in top-level
 * paragraphs go to that array instead of the output. `ids` holds the ids already taken on the page; heading ids are
 * added to it.
 */
export function renderMarkdown(src, { resolve = (u) => u, media, collect, ids = new Set() } = {}) {
  let top
  const marked = new Marked({
    gfm: true,
    renderer: {
      heading({ tokens, depth }) {
        const html = this.parser.parseInline(tokens)
        if (depth === 1 || depth > 4) return `<h${depth}>${html}</h${depth}>\n`
        const base = slugify(html.replace(/<[^>]+>/g, '')) || 'section'
        let id = base
        for (let n = 2; ids.has(id); n++) id = `${base}-${n}`
        ids.add(id)
        return `<h${depth} id="${id}">${html}<a class="anchor" href="#${id}" aria-label="Link to this section">#</a></h${depth}>\n`
      },
      code({ text, lang }) {
        const l = (lang || '').trim().split(/\s+/)[0].toLowerCase()
        return `<pre class="code"${l ? ` data-lang="${esc(l)}"` : ''}><code>${highlight(text, l)}</code></pre>\n`
      },
      // Raw HTML: its URLs resolve like Markdown ones, so it works wherever the entry is shown.
      html({ text }) {
        return text.replace(/(\s(?:src|href|poster)\s*=\s*)(["'])(.*?)\2/gi, (_, attr, q, url) => attr + q + resolve(url) + q)
      },
      link({ href, title, tokens }) {
        return `<a href="${esc(resolve(href))}"${title ? ` title="${esc(title)}"` : ''}>${this.parser.parseInline(tokens)}</a>`
      },
      image(token) {
        return embed(this.parser, token, false)
      },
      paragraph(token) {
        const items = token.tokens.filter((t) => t.type !== 'br' && !(t.type === 'text' && !t.raw.trim())).map(linked)
        if (items.length && items.every((t) => t.type === 'image')) {
          const figures = items.map((t) => embed(this.parser, t, true))
          if (collect && top.has(token)) {
            collect.push(...figures)
            return ''
          }
          return figures.join('\n') + '\n'
        }
        return `<p>${this.parser.parseInline(token.tokens)}</p>\n`
      },
    },
  })
  // An image linked to another, `[![Alt](x.jpg)](x.large.jpg)`, is a picture that opens the other
  const linked = (t) =>
    t.type === 'link' && t.tokens.length === 1 && t.tokens[0].type === 'image' && IMAGE.test(t.href) ? { ...t.tokens[0], large: t.href } : t
  // Alt text as plain text: `![A *bold* claim](x.jpg)` reads "A bold claim".
  const embed = (parser, { href, title, text, tokens, large }, block) =>
    media(resolve(href), tokens ? parser.parseInline(tokens, parser.textRenderer) : text, title, block, large && resolve(large))
  const tokens = marked.lexer(src)
  top = new Set(tokens)
  return marked.parser(tokens)
}

export const renderInline = (src) => new Marked({ gfm: true }).parseInline(src)
