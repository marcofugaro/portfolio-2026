---
title: Global Illumination tests
description: Indoor lighting without a path tracer, so you can switch lamps on and off.
date: 2026-11
tech: [Three.js, WebGPU]
crop: 70%
---

The objective of these demos is to have pleasing indoor lighting that doesn't require precomputing the lighting information in a path-tracing renderer like Blender or Cinema4D.

I am using some **radiosity + denoising techniques** to accumulate the indirect lighting in a lightmap.
Similar to other **Global Illumination** techniques, this allows us to change the light (like turning on/off some lamps).

![The living room going from evening sun to dusk, then lit by its lamps while walking through the house](sunset.mp4)
![The sunlit living room, with the lightmap switched off and on](sofa.mp4)
![Colored light bouncing around a room with a sphere, a knot and a glowing ring](colored-room.mp4)
![Sunlight sweeping across a white room with a blue ball and an orange ring as the sun moves](sunlight.mp4)
