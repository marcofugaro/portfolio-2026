# marcofuga.ro

A small, fast portfolio: an intro, a grid of projects that open full screen, and articles written in Markdown. A build script turns
`content/` into plain HTML in `dist/`. The dependencies are [marked](https://marked.js.org), at build time, and
[serve](https://github.com/vercel/serve), for `npm run dev`; pages ship none.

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
  articles/hello-world/index.md, cover.webp
```

Front matter:

| Field | Projects | Articles |
| --- | --- | --- |
| `title` | ✓ | ✓ |
| `date` | `2026` or `2026-11`, newest first | `2026-12-01`, newest first |
| `description` | for link previews; the start of its text by default | for lists, link previews and the feed |
| `cover` | the grid's image; the first image by default | the card's image, and the wide image atop the page |
| `tech` | `[Three.js, WebGPU]`, shown as Technologies | |
| `link`, `repo` | live demo and source links | |
| `draft: true` | shown by `npm run dev` only | same |

A project shows in the grid as its cover, cropped to 4:3, and has its own page at `/projects/<folder>/`: a cover opens
its project in place and the address changes to it. Opened, its images and videos on lines of their own become the
media column, overlapping like a collage, and their title becomes the caption; the rest is the description:

```md
![Alt text](clip.mp4 "Scene from Serene Minimalist Living Room from BlendKit.com")
```

A video's poster is the image with the same name next to it (`clip.mp4` → `clip.jpg`, `.png`, `.webp` or `.avif`),
which also gives the video its size. Project videos play muted and looped while their project is open and on screen;
article videos get controls. Prefer `.mp4` (H.264) at 1280 wide, and images at 1600 wide, as `.jpg` or `.webp`.

An article's card shows its `cover` cropped to 3:2, or its first image when it has none; only a `cover` also heads
its page. Images on lines of their own run wider than the text.

Link previews (X, LinkedIn, Slack, …) show a page's cover when it is a `.jpg` or `.png`, ideally 1200 × 630 or larger,
and `public/og.png` otherwise. Every page also gets its canonical URL, a sitemap entry and structured data.

`npm run build` fails on a link or media file that doesn't exist (names are case-sensitive on GitHub Pages), on a
missing title or an invalid date; `npm run dev` shows the same problems as warnings. Name folders with letters,
digits, `-` and `_`, and wrap file names with spaces in `<…>`: `![Alt](<my clip.mp4>)`.

`site.config.js` holds the name, the intro sentence, the portrait and the links in the footer. A link with an
`icon` (`x`, `github` or `linkedin`, from `scripts/lib/icons.js`) shows as that icon, otherwise as its label. Replace
`public/images/portrait.svg` with a photo and point `portrait.src` at it: any photo works, it is shown in yellow and
black.

## How it stays fast

- Each page inlines its CSS and script (a few KB gzipped together), so it renders in one request.
- One font file, Geist Mono (Latin, all weights, 23 KB), preloaded and self-hosted.
- Covers load lazily; the rest of a project's media loads only when the project opens.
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
