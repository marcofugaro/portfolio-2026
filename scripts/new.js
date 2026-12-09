// Starts an entry: `npm run new -- article "Title"` or `npm run new -- project "Title"`.
import { existsSync, mkdirSync, writeFileSync } from 'node:fs'
import { join, relative } from 'node:path'
import { slugify } from './lib/util.js'

const [kind, ...words] = process.argv.slice(2)
const title = words.join(' ').trim()
if (!['article', 'project'].includes(kind) || !title) {
  console.error('usage: npm run new -- article "Title"\n       npm run new -- project "Title"')
  process.exit(1)
}

const slug = slugify(title)
if (!slug) {
  console.error('The title needs a letter or a digit to name its folder.')
  process.exit(1)
}
const dir = join(import.meta.dirname, '..', 'content', `${kind}s`, slug)
const file = join(dir, 'index.md')
if (existsSync(file)) {
  console.error(`${relative(process.cwd(), file)} already exists`)
  process.exit(1)
}

// Local date, as YYYY-MM-DD; projects show only the year, so they get YYYY-MM.
const date = new Date().toLocaleDateString('sv').slice(0, kind === 'project' ? 7 : 10)
// The front matter parser strips the outer quotes and keeps the rest as written.
const quoted = title.includes('"') && !title.includes("'") ? `'${title}'` : `"${title}"`
const body =
  kind === 'article'
    ? `---
title: ${quoted}
date: ${date}
description: One sentence for the lists and link previews.
# cover: cover.jpg
draft: true
---

Write here. Put images next to this file and link them by name: ![What it shows](picture.jpg "Optional caption").
`
    : `---
title: ${quoted}
date: ${date}
tech: [Three.js, WebGPU]
link: https://example.com
repo: https://github.com/marcofugaro/example
draft: true
---

What it is and how it works, in a paragraph or three.

![What it shows](clip.mp4 "Optional caption, like a credit")
`

mkdirSync(dir, { recursive: true })
writeFileSync(file, body)
console.log(`created ${relative(process.cwd(), file)} (a draft: shown by npm run dev, left out of builds until you remove draft)`)
