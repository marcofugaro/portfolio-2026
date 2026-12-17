# marcofuga.ro

A small, fast portfolio: an intro, a grid of projects that open full screen, and articles written in Markdown. A build script turns
`content/` into plain HTML in `dist/`. The dependencies are [marked](https://marked.js.org), at build time,
[serve](https://github.com/vercel/serve), for `npm run dev`, and [three.js](https://threejs.org) with
[esbuild](https://esbuild.github.io), for the demos in articles; pages ship none, except a page's own demos.

```sh
npm install     # Node 22 or newer
npm run dev     # http://localhost:5179: rebuilds on every change (refresh to see it), shows drafts; errors in the terminal
npm run build   # dist/, what GitHub Pages serves
npm run new -- article "My article title"   # content/articles/my-article-title/index.md, a draft
npm run new -- project "My project title"
```

## Content

Each project and article is a folder with an `index.md` and the files it uses, linked by name.

```
content/
  projects/indirect-lighting/index.md, living-room.jpg
  articles/my-article/index.md, cover.webp
```

Front matter:

| Field | Projects | Articles |
| --- | --- | --- |
| `title` | ✓ | ✓ |
| `date` | `2026` or `2026-11`, newest first | `2026-12-01`, newest first |
| `description` | under the title in the grid, and for link previews | for lists, link previews and the feed |
| `cover` | the grid's image; the first image by default | the card's image, and the wide image atop the page |
| `crop` | where the grid's 4:3 crop of the cover sits: `70%` moves it right, `0% 100%` to the bottom left | |
| `stack: reverse` | in the media column, each picture overlaps the one before it instead of the one after | |
| `tech` | `[Three.js, WebGPU]`, shown as Technologies | |
| `link`, `repo` | website and source links | |
| `draft: true` | shown by `npm run dev` only | same |

A project shows in the grid as its cover, cropped to 4:3, and has its own page at `/projects/<folder>/`: a cover opens
its project in place and the address changes to it. Opened, its images and videos on lines of their own become the
media column, a collage that zigzags down it, and their title becomes a label on the picture; the rest is the
description:

```md
![Alt text](clip.mp4 "Living room")
```

A video's poster is the image with the same name next to it (`clip.mp4` → `clip.jpg`, `.png`, `.webp` or `.avif`),
which also gives the video its size. Project videos play muted and looped while their project is open and on screen;
article videos get controls. Prefer `.mp4` (H.264) at 1280 wide, and images at 1600 wide, as `.jpg` or `.webp`.

An article's card shows its `cover` cropped to 3:2, or its first image when it has none; only a `cover` also heads
its page. Images on lines of their own run wider than the text.

Link previews (X, LinkedIn, Slack, …) show an `og.jpg` or `og.png` in the page's folder, else its cover when it is a
`.jpg` or `.png`, else `public/og.png`; make them 1200 × 630. `npm run og` makes an article's `og.jpg` from its title
and cover, for the articles without one; `npm run og -- <folder>` makes one again, and `--focus=30%` moves the crop
of the cover across it. Every page also gets its canonical URL, a sitemap entry and structured data.

### Demos

An article can run three.js demos. A demo is a `.js` file in the article's folder, on a line of its own like an image;
the alt text describes it to screen readers and the title is its caption:

```md
![A box and a capsule lit by a circling sun](demo.js "Drag to look around.")
```

It imports `three`, `three/webgpu`, `three/tsl` and `three/addons/…` as usual, plus its own modules and shaders
(`.glsl`, `.vert`, `.frag` and `.wgsl` import as text). Its default export gets the canvas and returns the hooks the
page calls:

```js
import * as THREE from 'three'

export default async function ({ canvas }) {
  const renderer = new THREE.WebGLRenderer({ canvas, antialias: true })
  const scene = new THREE.Scene()
  const camera = new THREE.PerspectiveCamera(40, 1, 0.1, 100)
  // …
  await renderer.compileAsync(scene, camera)
  return {
    resize(width, height, pixelRatio) {
      renderer.setPixelRatio(pixelRatio)
      renderer.setSize(width, height, false)
      camera.aspect = width / height
      camera.updateProjectionMatrix()
    },
    // Seconds it has run, and since the last frame
    frame(time, delta) {
      renderer.render(scene, camera)
    },
  }
}
```

Before it returns, it compiles every scene it draws, and anything it renders while loading, with
`await renderer.compileAsync(scene, camera)` (with the render target they draw to set), so no frame stalls on a
shader; a `WebGPURenderer` also needs `await renderer.init()` first. Load the files it uses with
`new URL('model.glb', import.meta.url)` from the demo file itself. A demo loads as it comes within a screen of view,
once the view transition that opened the page has ended, and draws only while it's on screen. With reduced motion it stands still, redrawing only while it's dragged, so orbit
controls keep working. Turn off orbit controls' zoom (`enableZoom = false`), or the
wheel zooms instead of scrolling the page. An image named like the demo (`demo.js` → `demo.jpg`, `.png`, `.webp` or
`.avif`) shows until it starts, in feed readers, and sets its shape; without one it's 16:9.

`npm run build` fails on a link or media file that doesn't exist (names are case-sensitive on GitHub Pages), on a
missing title or an invalid date; `npm run dev` shows the same problems as warnings. Name folders with letters,
digits, `-` and `_`, and wrap file names with spaces in `<…>`: `![Alt](<my clip.mp4>)`.

`site.config.js` holds the name, the intro sentence, the portrait and the links in the footer. A link with an
`icon` (`x`, `github` or `linkedin`, from `scripts/lib/icons.js`) shows as that icon, otherwise as its label. Replace
`public/images/portrait.svg` with a photo and point `portrait.src` at it: any photo works, it is shown in yellow and
black.

## How it stays fast

- Each page inlines its CSS and script (a few KB gzipped together), so it renders in one request.
- Two font files, self-hosted and preloaded where they're used: Geist Mono (Latin, all weights, 23 KB) everywhere, and
  Geist (29 KB) for the text of articles, on their pages only.
- Covers load lazily; the rest of a project's media loads only when the project opens.
- Each demo is bundled with only the parts of three.js it uses, minified (about 135 KB gzipped for a lit scene with
  orbit controls); demos share what they have in common. Only pages with demos have the script that loads them.
- Links prerender on hover in Chromium browsers (speculation rules), except covers, which open in place, and pages cross-fade with the browser's own view
  transitions: a project's cover morphs into its viewer, an article's cover and title from the card into the page.

## Deploy

Pushing to `main` builds and deploys with GitHub Actions (`.github/workflows/deploy.yml`). Once, on GitHub:

1. Verify `marcofuga.ro` under your account's Settings → Pages (a DNS `TXT` record), so no one else can claim it.
2. In the repo, Settings → Pages → Build and deployment → Source: **GitHub Actions**.
3. Same page, Custom domain: `marcofuga.ro`. This setting is what counts: deploys from Actions ignore `CNAME` files.
4. At the DNS provider, for `marcofuga.ro`: `A` records to `185.199.108.153`, `185.199.109.153`,
   `185.199.110.153`, `185.199.111.153` (and `AAAA` to `2606:50c0:8000::153` … `2606:50c0:8003::153`), plus a `CNAME`
   for `www` to `marcofugaro.github.io`, which GitHub redirects to `marcofuga.ro`.
5. **Enforce HTTPS** once the certificate is ready, up to a day later.
