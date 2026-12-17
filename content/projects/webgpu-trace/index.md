---
title: webgpu-trace
description: A command line tool that shows where a WebGPU page spends its GPU time.
date: 2026-09
tech: [WebGPU, Node.js]
stack: reverse
link: https://marcofugaro.github.io/webgpu-trace/
repo: https://github.com/marcofugaro/webgpu-trace
---

A command line tool that tells you **where the GPU time of a WebGPU page goes**: every pass, what each effect costs when you switch it off, and the shaders themselves, with heatmaps and tables.

`npx webgpu-trace tree-demo.html` prints the report in the terminal and saves it as a page. It also comes as a skill, so a coding agent can run it and act on what it finds.

![The webgpu-trace website: its title in pixel letters over a drifting ASCII background, above the npx command](website.mp4)
![The report in the terminal, with a bar for each pass](terminal.webp)
![Picking the overdraw heatmap of a grassy hill with a tree, zooming in and blending it with the scene](heatmaps.mp4)
