---
title: Compute Shader Simulations
description: Hair, particles and underwater softbodies, simulated with compute shaders.
date: 2026-08
tech: [Three.js, WebGPU]
cover: cover.webp
---

A collection of real-time simulations running on **compute shaders**, from hair and particles to softbodies and noodles. The GPU updates every strand, particle and body each frame.

The hair and particles attach to a skinned 3D model and react to the velocity and movement of its animations. The softbodies and noodles are built from particles and constraints, based on XPBD techniques.

![A walking figure covered in long fur that swings with its movement](fur.mp4 "Hair")
![Sparks, electric arcs and dust streaming off a moving figure](sparks.mp4 "Particles")
![A clownfish swimming through swaying anemones](reef.mp4 "Softbody Anemones")
![An octopus being dragged around the sea floor, then shown as the particles that simulate it](octopus-softbody.mp4 "Softbody Octopus")
![A tangle of noodles dropping onto a steel table and being pulled around](noodles.mp4 "Noodles")
