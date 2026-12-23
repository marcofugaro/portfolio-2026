// Videos in articles: each loads and plays, muted and looped, once half of it is on screen, and pauses once it's off.
// With reduced motion they wait for the reader, and show their controls.
{
  const videos = document.querySelectorAll('.prose video')
  if (matchMedia('(prefers-reduced-motion: reduce)').matches) {
    for (const video of videos) video.controls = true
  } else {
    const onScreen = new IntersectionObserver(
      (entries) => {
        for (const { target, isIntersecting, intersectionRatio } of entries) {
          if (intersectionRatio >= 0.5) target.play().catch(() => {})
          else if (!isIntersecting) target.pause()
        }
      },
      { threshold: [0, 0.5] },
    )
    for (const video of videos) onScreen.observe(video)
  }
}
