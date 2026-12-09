# marcofuga.ro

A small, fast portfolio: an intro, works that open in place, and articles written in Markdown. A build script turns
`content/` into plain HTML in `dist/`; the only dependency is [marked](https://marked.js.org), at build time.

```sh
npm install
npm run dev     # http://localhost:5179, rebuilds and reloads on every change
npm run build   # dist/, what GitHub Pages serves
npm run new -- article "My article title"
npm run new -- work "My work title"
```

## Content

Each work and article is a folder with an `index.md` and the files it uses, linked by name.

```
content/
  works/indirect-lighting/index.md, living-room.jpg
  articles/hello-world/index.md
```

Front matter:

| Field | Works | Articles |
| --- | --- | --- |
| `title` | ✓ | ✓ |
| `date` | `2026` or `2026-11`, newest first | `2026-12-01`, newest first |
| `description` | | for lists, link previews and the feed |
| `tech` | `[Three.js, WebGPU]`, shown as Technologies | |
| `link`, `repo` | live demo and source links | |
| `draft: true` | shown by `npm run dev` only | same |

In a work, images and videos on lines of their own become the media column, overlapping like a collage, and their
title becomes the caption; the rest is the description:

```md
![Alt text](clip.mp4 "Scene from Serene Minimalist Living Room from BlendKit.com")
```

A video's poster is the image with the same name next to it (`clip.mp4` → `clip.jpg`, `.png`, `.webp` or `.avif`),
which also gives the video its size. Work videos play muted and looped while their work is open and on screen;
article videos get controls. Prefer `.mp4` (H.264) at 1280 wide, and images at 1600 wide, as `.jpg` or `.webp`.

`site.config.js` holds the name, the intro sentence, the portrait, the email and the links. Replace
`public/images/portrait.svg` with a photo and point `portrait.src` at it: any photo works, it is shown in yellow and
black.

## How it stays fast

- Each page inlines its CSS and script (about 3 KB gzipped together), so it renders in one request.
- One font file, Geist Mono (Latin, all weights, 23 KB), preloaded and self-hosted.
- Work media loads only when the work opens; images and article videos load lazily.
- Links prerender on hover in Chromium browsers (speculation rules), and pages cross-fade with the browser's own view
  transitions; the title of an article morphs from the list into the page.

## Deploy

Pushing to `main` builds and deploys with GitHub Actions (`.github/workflows/deploy.yml`). Once, on GitHub:

1. Settings → Pages → Build and deployment → Source: **GitHub Actions**.
2. Settings → Pages → Custom domain: `marcofuga.ro`, then **Enforce HTTPS** once the certificate is ready.
3. At the DNS provider, for `marcofuga.ro`: `A` records to `185.199.108.153`, `185.199.109.153`,
   `185.199.110.153`, `185.199.111.153` (and `AAAA` to `2606:50c0:8000::153` … `2606:50c0:8003::153`), plus a `CNAME`
   for `www` to `marcofugaro.github.io`.
4. Verify the domain under your GitHub account's Settings → Pages, so no one else can claim it.
