---
title: Baking indirect lighting in the browser
date: 2026-12-01
cover: cover.webp
description: How a lightmap can collect bounced light while you look at it, with no offline bake.
---

Placeholder article. It shows how each piece of Markdown looks, so you can replace the words and keep the shapes.

Indirect light is the light that reaches a surface after bouncing off another one. It is what makes a room feel _lit_ rather than _illuminated_, and it is usually **baked offline** in a path tracer.

## The idea

Instead of baking once, the lightmap keeps accumulating samples every frame:

1. Pick a few texels of the lightmap.
2. Shoot rays from each one into the scene.
3. Blend what they hit into the running average.

> A converged lightmap costs nothing to display, and a moving light only invalidates the texels it touches.

![Rays leaving a surface](rays.svg "Rays leaving the floor and gathering light from the room")

## The code

The accumulation is a running mean, in JavaScript first:

```js
// Blend a new sample into the running mean of a texel.
export function accumulate(mean, sample, count) {
  const weight = 1 / (count + 1)
  return mean.map((v, i) => v + (sample[i] - v) * weight)
}
```

And the same on the GPU, in WGSL:

```wgsl
@group(0) @binding(0) var<storage, read_write> lightmap: array<vec4f>;

@compute @workgroup_size(64)
fn main(@builtin(global_invocation_id) id: vec3u) {
  let texel = lightmap[id.x];
  let sample = trace(id.x); // one bounce
  lightmap[id.x] = vec4f(mix(texel.rgb, sample, 1.0 / (texel.a + 1.0)), texel.a + 1.0);
}
```

### Numbers

| Scene | Texels | Converged in |
| --- | --- | --- |
| Box | 256 × 256 | 0.8 s |
| Living room | 1024 × 1024 | 6 s |

Inline code like `lightmap.needsUpdate = true` sits in the text, and [links](https://threejs.org) look like this.

---

That's the gist. A longer write-up would go into denoising, the atlas layout and the light leaks.
