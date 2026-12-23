---
title: Indirect lighting with Precomputed Radiance Transfer in WebGPU
date: 2026-12-22
description: How a WebGPU shooter in three.js gets indirect light that follows moving lights, by baking how light travels between surfaces instead of the light itself, and a breakdown of the GPU frame.
cover: cover.webp
---

Sunlight comes through a ship's window, lands on an orange rug, and the whole room turns a little orange. That's **indirect light**, the light that reaches a surface after bouncing off another one. It's most of what makes an interior look real. Without it, a `DirectionalLight` lights only what it hits, and everything else stays black.

[Alien Breach](https://alien-breach.vercel.app/) is a first-person shooter built on [three.js](https://threejs.org) and WebGPU, set on a ship in orbit. Its indirect light follows moving lights in real time, because the game bakes how light travels between the surfaces, not the light itself. That's **precomputed radiance transfer**.

![Alien Breach's trailer, drifting in orbit, a walk through the ship's garden and lounge, then fights through its dark rooms up to the creature in the airlock](trailer.mp4 "Alien Breach's trailer, recorded in-game.")

## A lightmap freezes the bounce

The usual way to get indirect light into three.js is to bake it in Blender. Cycles traces every bounce and saves the result as a **lightmap**. Since r188, three's own `LightMapper` can do that too. For a still room that's hard to beat. But the lightmap stores an answer, the light arriving at each texel from one fixed set of lamps. Move the sun and the patch of light on the floor moves with it, but the bounce stays where it was baked.

The game needs the bounce of light that didn't exist at bake time, from the flashlight, tracer bolts, muzzle flashes and the creatures' glowing goo. So its bake stores something that doesn't depend on the lights at all. It stores how much of the light leaving each surface arrives at every other one. The walls don't move, so that never changes, and it can be computed ahead of time, once, for every light there will ever be.

## Bake the transfer, not the light

Double a light and its bounce doubles. Add a second light and its bounce adds to the first. Light transport is linear, so the whole path from "light landing on surfaces" to "indirect light everywhere" is one big matrix, and only its input changes from frame to frame. [Sloan, Kautz and Snyder](https://www.microsoft.com/en-us/research/publication/precomputed-radiance-transfer-real-time-rendering-dynamic-low-frequency-lighting-environments/) named the idea in 2002, for objects under distant light. The game uses the form that works for lights inside a room, **precomputed [radiosity](https://doi.org/10.1145/964965.808601)**, which [Enlighten](https://www.advances.realtimerendering.com/s2010/) brought to games.

### Fixed lamps, one layer per circuit

The ship has 266 fixed lamps, whose brightness and colour may change during the game. Each **circuit** of lamps is baked on its own, into its own lightmap layer, and the layers are added up at their current brightness and colour. A change costs one uniform write.

![The observation deck under a red alarm, split by a line. On the left the walls keep the cream bounce of the normal lamps, on the right they turn red](circuits.js)

### Moving lights, through form factors

A flashlight can be anywhere, so there's no layer to bake for it. The game bakes the matrix itself.

**The bake** needs only the geometry. It splits the surfaces into patches about 0.7 m across, which light bounces off, and traces 512 rays from each of the points that need indirect light. Each point keeps up to 32 **form factors**, which say how much of its view each patch, or [group of distant patches](https://graphics.stanford.edu/papers/rad/), takes up.

**At runtime**, a compute pass turns the moving lights into indirect light in three steps.

1. **Inject.** Each patch gets the direct light of the moving lights, with shadows marched through a baked distance field.
2. **Bounce.** The patches light each other once, tinted by their colour. This step is what carries the orange.
3. **Gather.** Each point sums its form factors times the patches' light, into a small texture that the materials read.

The cost is small and the same at any screen resolution, because every ray was already traced at bake time.

### Creatures and props, through ambient cubes

Creatures, loose props and the player's arms and rifle move, so they have no lightmap. They read their indirect light from **probes**, points in the air on a regular grid. Each probe is an **[ambient cube](https://www.advances.realtimerendering.com/s2006/Chapter7-Shading_in_Valve's_Source_Engine.pdf)**, six colours that say how much light a surface facing each way along the axes would receive.

**For the fixed lamps**, each face of a probe traces 192 rays into the room at bake time. The lightmap already holds every bounce, so the rays stop at the first surface they hit. Each lightmap layer gets its own six colours, so when a lamp changes, the probes change with it.

**For the moving lights**, a second grid of probes stores form factors instead. To the transfer, each face is just one more point on a wall, so the same gather step lights it, and the flashlight's bounce reaches the creatures too.

### Compared with dynamic indirect lighting solutions

three ships several ways to get indirect light without an offline bake. `LightProbeGrid`, voxel GI and the screen-space `SSGINode` update it while the game runs, and `RayTracedRadiosity` traces the bounces into a lightmap, which has to be solved again when a light changes. With all of them the room can change too.

That freedom has a cost. A dynamic solution has to find the bounce in a few milliseconds, so it makes do with few rays, coarse probes or large voxels. When you know in advance which states the lights can be in, you can have a better looking and faster solution. Each state is traced offline, with 4,096 rays per texel in the game, and at runtime the results are only added up. For a light you can't know in advance, like the flashlight, it's enough that the walls stay still, and the transfer does the rest.

The demo compares the transfer with two of three's dynamic solutions.

- **`LightProbeGrid`** is a grid of probes in the air. The probes store light, not transfer, so they're all refilled whenever a light moves, by tracing rays from every one of them.
- **Voxel GI**, three's `VXGINode`, copies the room into small voxels that hold the light they reflect. When a light moves the voxels are lit again, and every pixel traces cones through them on every frame, even when nothing moves.

![A spaceship's observation deck lit by sunlight through its window, split by a line between one of three's own ways and precomputed transfer](bounce.js)

When the light moves, the transfer is the fastest of the three to update and `LightProbeGrid` the slowest. The voxels then pay for the six cones a pixel traces on every frame, where the probes and the transfer are only read. The transfer is also more accurate, even for a moving light like the demo's sun. Against a path-traced reference, its average error is about half the voxels'. `LightProbeGrid` matches it on average, but its worst errors are larger. The price of the transfer is a bake, a download, and walls that stay still.

## Keeping the frame rate up

### Portal culling and a shadow-only layer

Frustum culling draws whole rooms behind bulkheads. The game culls with [**cells and portals**](https://doi.org/10.1145/199404.199422) on the floor plan, where rooms are rectangles and doorways are edges. Every frame a traversal starts in the eye's room and crosses doorways, narrowing an interval of bearings to each doorway's span.

- Rooms it never reaches are hidden, shadows included.
- A room it reaches through a doorway that's off-screen still casts shadows through it, so its static meshes go to a **shadow-only layer** that the shadow cameras render and the main camera skips.
- In a room in view, each static mesh is tested against the frustum and the doorway's wedge.

These are most of the game's own rooms, simplified for the web, under their baked light and the game's colour grade. You start in the archive, where the corridors through its two doorways cross. One leads past the den, the other to the pump room and the crew berths.

The picture is the same with the culling on or off, so beside it you can see the ship from above, with only what's drawn for that picture. three.js always skips what's outside the camera's view. Without the portal culling, though, it draws every room in that direction, right through the walls.

![Two views of the ship side by side. On the left, the camera looks out of the dark archive down a white corridor. On the right, the ship from above without its ceilings, where only the few rooms the camera sees are drawn and the rest are outlines](portals.js)

### Why there's no virtual geometry

**Virtual geometry**, as in [Nanite](https://www.advances.realtimerendering.com/s2021/Karis_Nanite_SIGGRAPH_Advances_2021_final.pdf), bakes a hierarchy of triangle clusters and picks each cluster's level of detail on the GPU every frame. With it, culling would become automatic. The GPU also skips every cluster that's off-screen or hidden behind another, with no rooms or doorways to describe.

But Chrome is still missing three features that would make it fast, or doesn't have them on every device yet. So for now the game draws plain three.js meshes.

- **Mesh shaders.** They cull and emit clusters of triangles right in the draw. WebGPU has no task or mesh shader stage, not even behind a flag. Without one, a compute pass writes the visible clusters to memory and an indirect draw reads them back, a round trip that mesh shaders keep on chip.
- **Multi-draw indirect.** One call would draw every visible object from a list the GPU wrote itself, taking most of the draw-call cost off JavaScript. Chrome only has a partial implementation behind the unsafe-WebGPU flag, and it doesn't really work yet. Today each indirect call is one draw.
- **64-bit atomics.** Nanite draws its smallest triangles in a compute shader, where each pixel keeps the nearest one with a single atomic minimum over depth and triangle ID packed together. That takes 64 bits, and WebGPU's standard atomics have 32. Chrome has shipped a 64-bit minimum and maximum as an optional feature, but not every GPU offers it. On Macs, that's only from the M2 chip on.

### Other techniques in use, briefly

- **Gated lighting.** three evaluates every light on every pixel, even where it adds nothing. The game wraps each one in a branch that skips it when it's off, out of range or outside its cone. The image stays the same, and with an earlier version of the lighting it about halved the scene pass in the Freight hold.
- **Shadows on demand.** Spot and flashlight shadow maps redraw only when a light moves to another fixture, a room part moves or a creature enters the beam. The three beams cache their static depth and redraw only the creatures on top of it.
- **Crowds.** The creatures are skinned in one compute kernel and drawn as one instanced mesh.
- **Ambient occlusion.** [XeGTAO](https://github.com/marcofugaro/three-advanced-techniques/tree/main/rendering/ambient-occlusion#ambient-occlusion) at half resolution, applied only to reflected surface light. A separate render target (MRT) holds that light's share of each pixel, with emission and fog left out.
- **Exposure.** Auto exposure meters a luminance histogram on the GPU, with no readback.
- **Pipeline pre-compilation.** A mesh drawn for the first time stalls the frame while its shaders compile. three keys pipelines on the material and the vertex layout, not on the vertices, so the game compiles about 960 three-vertex **proxy meshes** behind the title screen. When a room streams in, its pipelines already exist.
- **Streaming.** Rooms arrive as meshopt geometry and KTX2 textures, and their main-thread work is spread over frames within a 2.5 ms budget.

## Frame breakdown

This is one frame of a fight in the Reactor, recorded from the running game. The images below are the render targets the GPU wrote.

![The finished frame, with three glowing creatures on the Reactor's floor, a tracer leaving the rifle and sparks flying](frame-final.webp "The finished frame. Everything below went into it.")

### 1. Skinning and screens

A compute pass skins every creature into one vertex buffer. Ten tiny passes rebuild the mip chain of a monitor somewhere on the deck. No shadow map is redrawn, because they're cached and nothing in this frame asked for a new one.

### 2. The scene, once

One pass draws the scene and writes six targets at the same time, plus the depth buffer. It stops once to copy the depth buffer, so that light beams can fade out against the surfaces behind them, then draws the last few objects. There's no depth pre-pass and no deferred lighting. The materials read the lightmaps, the probes and the live lights as they draw.

[![Six render targets of one frame, the HDR colour, luminance, velocity, normals, depth and specular](frame-gbuffer.webp "**HDR colour**, the lit scene, before occlusion and reflections. **Luminance**, the brightness of the light each surface reflects, as one grey value, without its own glow. **Velocity**, how far each pixel moved since the last frame, sideways in red and vertically in green. The flat grey is sparks and other particles, which write no velocity on purpose. **Normals**, which way each surface faces. **Depth**, the distance from the camera, white up close. **Specular**, how strongly each surface mirrors the room. That's mostly the floor, so the rest is black.")](frame-gbuffer.large.webp)

### 3. Ambient occlusion

Three half-resolution passes downsample the depth, trace XeGTAO and denoise it. It will darken only the reflected light, the second target above, so the creatures' glow stays clean.

![White surfaces with soft dark creases on the creatures, the pillars and the core](frame-ao.webp "Ambient occlusion at 800×450, denoised.")

### 4. Reflections, haze and the composite

Three passes blur the colour into a small pyramid, and a fourth traces the floor's reflections at half resolution. Another marches the haze, and finds none in this corner of the room. Then one full-screen pass puts it all together.

![The Reactor, split by a line. Before the composite the floor is plain, and after it the lamps, the core and the sparks reflect in it](composite.js "The scene as drawn on the left, and after the composite on the right. The core, the lamps and the sparks now reflect in the floor, still noisy.")

### 5. Temporal upsampling as a denoiser

TAAU, a temporal upsampler, takes two passes. One gathers statistics of each pixel's neighbourhood, and the other blends the new frame into the history they allow. This recording has one pixel per CSS pixel, so here it only anti-aliases. On a denser screen the scene still renders at one sample per CSS pixel, and the same passes reconstruct up to 1.5× that resolution, 2.25 times the pixels.

Its history doubles as a denoiser. The reflections and the ray-marched light shafts (32 steps, at half resolution) are composited before it, so their noise is averaged over frames instead of paid for in samples.

![A close-up of the core's ring before and after. The stair-stepped edges turn smooth](frame-taau.webp "The core's ring at 2.5×, before and after TAAU.")

### 6. Bloom and lens flare

Of the frame's 42 passes, 16 are here, but they're small, from 854×480 down to a few pixels. Bloom takes 14. The anamorphic flare takes two. A compute pass squeezes each row of the highlights until it's 7 pixels wide and stretches it back into streaks, all in workgroup memory, so the steps in between never touch a texture. It also finds the lights bright enough for lens ghosts, and a render pass draws those as sprites.

![Bloom around the sparks, horizontal flare streaks, and a chain of lens ghosts](frame-glow.webp "Bloom, the flare's streaks and the lens ghosts, all brightened.")

### 7. Output

One last pass adds the bloom and the flare, applies the exposure, the AgX tone curve, the vignette and a little dither, and writes the finished frame to the canvas. A compute pass meters the brightness for the auto exposure.

## Play it

All of this runs in [Alien Breach](https://alien-breach.vercel.app/). It needs WebGPU, so use a recent Chrome.

## References

- Goral, Torrance, Greenberg and Battaile, [_Modeling the Interaction of Light Between Diffuse Surfaces_](https://doi.org/10.1145/964965.808601) (1984), radiosity and form factors.
- Hanrahan, Salzman and Aupperle, [_A Rapid Hierarchical Radiosity Algorithm_](https://graphics.stanford.edu/papers/rad/) (1991), form factors between groups of patches.
- Luebke and Georges, [_Portals and Mirrors_](https://doi.org/10.1145/199404.199422) (1995), culling through doorways at runtime.
- Sloan, Kautz and Snyder, [_Precomputed Radiance Transfer for Real-Time Rendering in Dynamic, Low-Frequency Lighting Environments_](https://www.microsoft.com/en-us/research/publication/precomputed-radiance-transfer-real-time-rendering-dynamic-low-frequency-lighting-environments/) (2002).
- Mitchell, McTaggart and Green, [_Shading in Valve's Source Engine_](https://www.advances.realtimerendering.com/s2006/Chapter7-Shading_in_Valve's_Source_Engine.pdf) (2006), the ambient cube.
- Martin and Einarsson, [_A Real-Time Radiosity Architecture for Video Games_](https://www.advances.realtimerendering.com/s2010/) (2010), Enlighten in Frostbite.
- Jimenez, Wu, Pesce and Jarabo, [_Practical Realtime Strategies for Accurate Indirect Occlusion_](https://research.activision.com/publications/archives/atvi-tr-16-01practical-realtime-strategies-for-accurate-indirect-occlusion) (2016), GTAO, the basis of XeGTAO.
- Karis, Stubbe and Wihlidal, [_A Deep Dive into Nanite Virtualized Geometry_](https://www.advances.realtimerendering.com/s2021/Karis_Nanite_SIGGRAPH_Advances_2021_final.pdf) (2021).
