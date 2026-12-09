---
title: Indirect Lighting
date: 2026-11
tech: [Three.js, WebGPU]
link: https://example.com
repo: https://github.com/marcofugaro
---

The objective of these demos is to have pleasing indoor lighting that doesn't require precomputing the lighting information in a path-tracing renderer like Blender or Cinema4D.

I am using some **radiosity + denoising techniques** to accumulate the indirect lighting in a lightmap directly in the browser.
Similar to other **Global Illumination** techniques, this allows us to change the light (like turning on/off some lamps) directly in the browser.

![Sunlit living room with a sofa and a hanging lamp, lit by the lightmap](living-room.jpg "Scene from Serene Minimalist Living Room from BlendKit.com")
