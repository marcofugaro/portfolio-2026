// Starts an entry: `npm run new -- article "Title"` or `npm run new -- work "Title"`.
import { existsSync, mkdirSync, writeFileSync } from 'node:fs'
import { join, relative } from 'node:path'
import { slugify } from './lib/util.js'

const [kind, ...words] = process.argv.slice(2)
const title = words.join(' ').trim()
if (!['article', 'work'].includes(kind) || !title) {
  console.error('usage: npm run new -- article "Title"\n       npm run new -- work "Title"')
  process.exit(1)
}

const dir = join(import.meta.dirname, '..', 'content', `${kind}s`, slugify(title))
if (existsSync(dir)) {
  console.error(`${relative(process.cwd(), dir)} already exists`)
  process.exit(1)
}

const date = new Date().toISOString().slice(0, 10)
const quoted = JSON.stringify(title)
const body =
  kind === 'article'
    ? `---
title: ${quoted}
date: ${date}
description: One sentence for the lists and link previews.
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
writeFileSync(join(dir, 'index.md'), body)
console.log(`created ${relative(process.cwd(), join(dir, 'index.md'))} (a draft: shown by npm run dev, left out of builds until you remove draft)`)
