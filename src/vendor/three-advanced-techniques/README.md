The ray-traced area light shadow, the faster area light and its wrap, from [three-advanced-techniques](https://github.com/marcofugaro/three-advanced-techniques),
copied from commit 5a1645b, with the same folder layout. Two changes for three r188: `FastRectAreaLight` calls the new
`computeMultiscattering()`, and `RectAreaLightShadow` drops the deprecated `setUpdateMatrix()`. The released 0.3.0 is
older than these; once a release has it, depend on the package and delete this folder.
