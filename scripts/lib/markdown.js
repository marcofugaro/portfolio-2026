import { Marked } from 'marked'
import { highlight } from './highlight.js'
import { esc, slugify } from './util.js'

// Front matter: `key: value` lines, lists as `[a, b]` or indented `- item` lines.
export function parseFrontmatter(src) {
  const m = /^---\r?\n([\s\S]*?)\r?\n---[ \t]*(?:\r?\n|$)/.exec(src)
  if (!m) return { data: {}, body: src }
  const data = {}
  let key = null
  for (const line of m[1].split(/\r?\n/)) {
    if (!line.trim() || /^\s*#/.test(line)) continue
    const item = /^\s+-\s+(.*)$/.exec(line)
    if (item && key) {
      if (!Array.isArray(data[key])) data[key] = []
      data[key].push(scalar(item[1]))
      continue
    }
    const kv = /^([\w-]+):\s*(.*)$/.exec(line)
    if (kv) {
      key = kv[1]
      data[key] = kv[2].trim() === '' ? [] : scalar(kv[2])
    }
  }
  return { data, body: src.slice(m[0].length) }
}

function scalar(v) {
  v = v.trim()
  if (/^(["']).*\1$/.test(v)) return v.slice(1, -1)
  if (v === 'true' || v === 'false') return v === 'true'
  if (/^\[.*\]$/.test(v)) return v.slice(1, -1).split(',').map(scalar).filter((s) => s !== '')
  return v
}

/**
 * Markdown to HTML. `resolve` maps a URL as written to its served URL; `media(url, alt, title, block)` renders an
 * image or video, `block` when it stands alone in its paragraph. With `collect`, those standalone media go to that
 * array instead of the output.
 */
export function renderMarkdown(src, { resolve = (u) => u, media, collect } = {}) {
  const ids = new Map()
  const marked = new Marked({
    gfm: true,
    renderer: {
      heading({ tokens, depth }) {
        const html = this.parser.parseInline(tokens)
        if (depth === 1 || depth > 4) return `<h${depth}>${html}</h${depth}>\n`
        let id = slugify(html.replace(/<[^>]+>/g, '')) || 'section'
        const n = ids.get(id) ?? 0
        ids.set(id, n + 1)
        if (n) id += `-${n + 1}`
        return `<h${depth} id="${id}">${html}<a class="anchor" href="#${id}" aria-label="Link to this section">#</a></h${depth}>\n`
      },
      code({ text, lang }) {
        const l = (lang || '').trim().split(/\s+/)[0].toLowerCase()
        return `<pre class="code"${l ? ` data-lang="${esc(l)}"` : ''}><code>${highlight(text, l)}</code></pre>\n`
      },
      link({ href, title, tokens }) {
        return `<a href="${esc(resolve(href))}"${title ? ` title="${esc(title)}"` : ''}>${this.parser.parseInline(tokens)}</a>`
      },
      image({ href, title, text }) {
        return media(resolve(href), text, title, false)
      },
      paragraph({ tokens }) {
        const items = tokens.filter((t) => t.type !== 'br' && !(t.type === 'text' && !t.raw.trim()))
        if (items.length && items.every((t) => t.type === 'image')) {
          const figures = items.map((t) => media(resolve(t.href), t.text, t.title, true))
          if (collect) {
            collect.push(...figures)
            return ''
          }
          return figures.join('\n') + '\n'
        }
        return `<p>${this.parser.parseInline(tokens)}</p>\n`
      },
    },
  })
  return marked.parse(src)
}

export const renderInline = (src) => new Marked({ gfm: true }).parseInline(src)
