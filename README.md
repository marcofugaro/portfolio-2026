# marcofuga.ro

My portfolio: projects and articles written in Markdown, built into static HTML. Each page inlines its CSS and JS,
fonts are self-hosted, media loads lazily, and only pages with demos load three.js.

```sh
npm install                          # Node 22+
npm run dev                          # http://localhost:5179, rebuilds on change, shows drafts
npm run build                        # dist/, deployed to GitHub Pages
npm run new -- article "My title"    # or: project "My title"
npm run og                           # link-preview images for articles without one
```

## Content

Each entry is a folder in `content/projects/` or `content/articles/`: an `index.md` and the files it links by name.
A project also gets its own page at `/projects/<folder>/`.

| Front matter | Projects | Articles |
| --- | --- | --- |
| `title` | required | required |
| `date` | `2026` or `2026-11` | `2026-12-01` |
| `description` | under the title, and in link previews | in lists, link previews and the feed |
| `cover` | grid image, cropped to 4:3; defaults to the first image | card image, cropped to 3:2; defaults to the first image. Only a `cover` heads the page |
| `crop` | where the 4:3 crop sits: `70%`, `0% 100%` | |
| `stack: reverse` | each picture overlaps the one before it | |
| `tech` | `[Three.js, WebGPU]` | |
| `link`, `repo` | website and source links | |
| `draft: true` | `npm run dev` only | `npm run dev` only |

Media on a line of its own forms a project's media column, with the title as a label on the picture. In an article
it runs wider than the text.

```md
![Alt text](sofa.mp4 "Label")
```

- A video's poster is the image with the same name: `sofa.mp4` → `sofa.webp` (or `.jpg`, `.png`, `.avif`).
  Videos play muted and looped while on screen, without controls.
- Videos: H.264 `.mp4`, 1280 wide. Images: `.webp` or `.jpg`, 1600 wide.
- In an article, a click zooms an image, or the larger one it links to: `[![Alt text](sofa.webp)](sofa.large.webp)`.
- Link previews use `og.jpg` or `og.png` in the folder, else a `.jpg`/`.png` cover, else `public/og.png`, at
  1200 × 630. `npm run og -- <folder> --focus=30%` remakes one and moves the cover's crop.
- Name files with letters, digits, `-` and `_`; wrap names with spaces in `<…>`.

The build fails on a missing file or link (case-sensitive), a missing title or an invalid date; `npm run dev` shows
them as warnings.

`site.config.js` holds the name, intro, portrait and footer links (`icon`: `x`, `github` or `linkedin`).

## Demos

An article embeds a three.js demo like an image, with alt text for screen readers and the title as caption:

```md
![A box and a capsule lit by a circling sun](demo.js "Drag to look around.")
```

Its default export gets the canvas and returns the hooks the page calls:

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
    frame(time, delta) {
      renderer.render(scene, camera)
    },
  }
}
```

- It imports `three`, `three/webgpu`, `three/tsl`, `three/addons/…`, its own modules, and shaders as text (`.glsl`,
  `.vert`, `.frag`, `.wgsl`).
- Before returning, it compiles every scene it draws with `await renderer.compileAsync(scene, camera)`, so no frame
  stalls on a shader. A `WebGPURenderer` needs `await renderer.init()` first.
- With `WebGPURenderer`, it draws its scene through `upscaled()` from `src/articles/upscaled.js`: at a pixel ratio of 1,
  which TAAU upscales to a retina screen's full resolution. TAAU needs a few frames, so its hooks include
  `settle: SETTLE`.
- It loads its files with `new URL('model.glb', import.meta.url)`.
- Orbit controls need `enableZoom = false`, so the wheel scrolls the page.
- An image named like the demo (`demo.js` → `demo.webp`) shows until it starts and sets its shape; the default is 16:9.
  With a `demo.narrow.webp` too, that one does while the demo is narrower than 560 px.

A demo loads near the viewport once the page transition ends, draws only while on screen, and stands still with
reduced motion except while dragged.

## Deploy

Pushing to `main` deploys to GitHub Pages with `.github/workflows/deploy.yml`. Setup, once: verify `marcofuga.ro` in
your account's Settings → Pages, set the repo's Pages source to **GitHub Actions** and its custom domain to
`marcofuga.ro`, [point the DNS at GitHub Pages](https://docs.github.com/en/pages/configuring-a-custom-domain-for-your-github-pages-site/managing-a-custom-domain-for-your-github-pages-site),
then enforce HTTPS.
