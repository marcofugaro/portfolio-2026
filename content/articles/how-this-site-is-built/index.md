---
title: How this site is built
date: 2026-11-12
cover: cover.webp
description: Markdown files, one small build script and no framework.
---

Placeholder article. This site is a folder of Markdown files turned into plain HTML by a script of about two hundred lines. Every page inlines its styles, so it shows up in a single request.

Writing a new article is one command:

```bash
npm run new -- article "My new article"
```

The page transitions are the browser's own, and the only JavaScript opens and closes the projects.
