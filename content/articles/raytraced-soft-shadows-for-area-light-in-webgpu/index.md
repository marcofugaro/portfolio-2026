---
title: Raytraced soft shadows for Area Lights in WebGPU
date: 2026-12-14
cover: cover.webp
description: Soft shadows for area lights in three.js and WebGPU, with Monte Carlo rays traced through a layered shadow map, then denoised.
---

[three.js](https://threejs.org) has a `RectAreaLight`: a glowing rectangle, like a window or a softbox. It lights a scene beautifully, but it casts no shadows, so everything it lights seems to float. A big light should leave a big, soft shadow: sharp where an object touches the floor, fading as it rises away.

This is how I got that in realtime, on WebGPU. In short: shoot a few random rays at the light to estimate how much of it each point can see, trace them through a shadow map instead of the triangles, then clean up the noise. Move your mouse over the pictures: here it moves the light.

![A white bunny on a painted cloth backdrop, under a big soft light](hero.js "The finished shadow. It stays sharp where the bunny touches the floor.")

## Ask the floor what it sees

The whole idea fits in one question, asked for every dot you can see: **standing here and looking up, how much of the light is visible?** That fraction is the shadow factor, and it multiplies the light's contribution to the shading.

If the dot sees all of it, it is fully lit. If it sees none, it is in full shade. If the bunny covers a third of the light, the dot gets two thirds of the brightness. The soft edge of a shadow is just the strip of floor where the answer slides from 100% to 0%: the penumbra. Unlike PCSS, which guesses the penumbra's width from one blocker depth and blurs a hard shadow by that much, this estimates the visibility itself, so it stays sharp at contact and widens with distance without a tuned blur radius.

![A floor dot next to the bunny, and the view from that dot, where the bunny covers part of the light](visible.js "Point at the floor, tap it or use the slider. The small window shows the light as the dot sees it.")

## Testing with a few lines

A computer can't look up and judge "about a third". What it can do is draw a straight line, a **shadow ray**, from the dot to one spot on the light and ask: does anything get in the way? Do that for several spots and count how many lines get through. The share that gets through is your answer, and the more lines you draw, the closer it gets to the true one.

Testing every spot on the light is far too slow. And WebGPU still has no `rayQuery`, the shader call that hands a ray to the GPU's ray-tracing hardware, so every ray is traced by hand in the shader and only a few cheap ones fit in a frame: four per dot. Set the slider to 4 and watch the answer jump around. It is often badly wrong, but the estimator is unbiased: it is wrong in both directions, so the average of many tries converges to the truth, and the error shows up as noise.

![Lines from a floor dot to spots on the light, yellow when they get through and red when the bunny blocks them](rays.js "Yellow lines reach the light. Red ones stop at the bunny.")

It also matters where the four lines aim. "Anywhere" picks spots at random, and sometimes all four bunch up in one corner. "Spread out" is **stratified sampling**: it splits the light into patches and picks one spot in each, which has much lower variance. The real shadow goes one step further. The spots come from the **R2 low-discrepancy sequence**, and the whole sample set shifts along it every frame, so frames one after the other aim at deliberately different spots. Neighbouring dots get different offsets from a **blue-noise** texture, so the leftover error is fine grain that is easy to filter rather than blotches.

## Rays on a budget

There is a catch. The bunny is made of about 70,000 triangles, and four lines per dot, for every dot on the screen, sixty times a second, cannot each be checked against all of them. A BVH, as in the exact tests of the demo above, doesn't fit in a per-frame budget for casters that move, bend and animate. The trick is to render the casters once, from the light, into a **shadow map**, and trace every ray through that instead: a screen-space ray march in the light's view.

So before any line is tested, the computer renders the bunny from the middle of the light with a depth-only pass. Instead of colour, each pixel stores a **distance**: how far away the first thing is in that direction. Testing a line then means walking across the few pixels it passes over and asking, at each: is the line further from the light than what the photo saw there? If so, something is in the way. The line is first clipped to the casters' bounding box, so it only walks where something can be.

Here is that photo. A pixel remembers more than one number, and every one of them fixes something:

- **The first surface.** The distance to the nearest part of the bunny.
- **How thick it is.** A distance says where a surface starts, not where it ends. A line that clips the bunny from the side would slip through, so an extra pass renders the bunny's back faces and adds where each surface ends. Without it, every caster would be a sheet of fixed, guessed thickness.
- **The second layer.** One distance per pixel forgets everything behind the first surface: an ear hidden behind the head would cast no shadow from some spots. So a second depth layer, found by **depth peeling**, keeps the next surface too, in the spirit of the multilayer shadow maps of Xie and others.
- **Squares.** Even walking over pixels is slow, and most of a line's journey is through empty air. So a compute shader folds the layers into a **min/max depth pyramid**, like a Hi-Z buffer: each square of pixels, then each bigger square up to 64 pixels wide, keeps the nearest and the farthest distance inside it. The ray marches cell by cell through the pyramid, and if it passes in front of, or behind, everything in a square, one look skips the whole square. Only where it might hit does it descend to single pixels, and the result is an exact hit test, whatever the ray's length.

![The bunny as the light sees it, in distances, with a tab for each thing a pixel remembers](photo.js "Point at the picture. Each pixel is one distance. Try the squares.")

## Cleaning up the noise

Four lines per dot give a grainy shadow. The factor is computed at half the screen's width and height, then filtered in three steps: a temporal resolve, a bilateral blur, and an edge-aware upsample.

1. **Remember earlier frames.** The picture is redrawn many times a second, so each dot can average its new answer with the ones before, up to 16 of them: **temporal accumulation**, an exponential moving average. When the camera or the bunny moves, the dot **reprojects** itself with per-pixel motion vectors to find where that same bit of surface was a moment ago. It keeps that history only if the depth there matches (otherwise the surface was just uncovered, a disocclusion), and **clips** it to the range of this frame's neighbouring values, a variance clip in the manner of temporal anti-aliasing, so stale values can't linger.
2. **Borrow from neighbours.** Dots that are close together and on the same surface have nearly the same answer, so they are blended with a **bilateral blur**. Each neighbour is weighted by how far it lies from the centre's surface plane, so the blend stops at the edges of objects and the bunny's shade doesn't smear onto the floor behind it. Where history is short, the blur widens to make up for it, as in NVIDIA's REBLUR denoiser.

Sweep the divider over the shadow. Try each trick alone, look at just the shadow, then set the light moving.

![The bunny split down the middle: a grainy shadow on the left and a smooth one on the right](cleanup.js "Left, what you choose. Right, accumulate and denoise together.")

Remembering has a price. When the light moves, old answers are out of date, and keeping them would leave a trail behind the shadow, the ghosting familiar from temporal anti-aliasing. So the ray pass flags every dot whose rays cross the bounding box of something that moved, and the resolve forgets faster there: the faster it moves, the fewer frames it keeps, down to two or three, and those dots trace up to 16 lines instead of 4 to make up for it: **adaptive sampling**.

Working at half resolution is a quarter of the cost. The upsample into the lighting is a **joint bilateral upsampling**: each full-resolution pixel picks its low-resolution neighbours by how well their depth matches its own, so the shadow doesn't bleed across edges.

## Where it cheats

This is not an accurate solution. To run in real time it takes shortcuts: a handful of rays where a path tracer takes thousands, a shadow map in place of the triangles, and filtering to hide the noise. But it lands close enough to the real thing to be used.

Here it is against Blender's path tracer, Cycles, with the same scene as the picture at the top: the same bunny, backdrop, camera and light, with no bounced light and nothing moving. Only the soft wrap of light round the bunny, a styling touch, is left out of both. On average a pixel differs by about 1% of the range from black to white, and 94% of pixels are within 5%.

![The bunny rendered in real time on one side of a divider and by Blender Cycles on the other](compare.js "Real time on the left, Blender Cycles on the right. Move the divider across it.")

Where they part:

- The thin, dark line where the bunny touches the floor comes out too light, softened by the blur and the half-resolution upsample.
- The shaded side of the bunny and the far end of its shadow come out slightly too dark.
- It simplifies the light's visibility twice: the shadow map is rendered from the **middle** of the light, so what only the edge can see may be missed, more often the bigger the light. And it keeps only **how much** of the light is visible, not which part, so shiny reflections are dimmed evenly instead of cut to shape.

Each shadow also serves one light, and only the objects you mark with `castShadow`. It needs a perspective camera and a standard depth buffer.

## Use it

The effect is part of [three-advanced-techniques](https://three-advanced-techniques.com), my collection for three.js. The demos here run the same code, and you can read it [there](https://github.com/marcofugaro/three-advanced-techniques/tree/main/rendering/area-light#area-light).

The idea of walking lines through a layered shadow map comes from Xie, Tabellion and Pearce, [_Soft Shadows by Ray Tracing Multilayer Transparent Shadow Maps_](https://doi.org/10.2312/EGWR/EGSR07/265-276) (2007). Cleaning up a noisy picture across frames follows Schied and others, [_Spatiotemporal Variance-Guided Filtering_](https://research.nvidia.com/publication/2017-07_spatiotemporal-variance-guided-filtering-real-time-reconstruction-path-traced) (2017). The bunny is the Stanford Bunny, from the [Stanford 3D Scanning Repository](https://graphics.stanford.edu/data/3Dscanrep/).
