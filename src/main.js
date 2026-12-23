// Projects open one at a time in a full-screen viewer, each at its own URL: a cover opens its project in place, and a
// project's own page arrives with it open. Where view transitions run, the cover morphs between its tile and the viewer. Videos play only while their project is open and they're on screen.
const viewer = document.querySelector('.viewer')
const reduced = matchMedia('(prefers-reduced-motion: reduce)')

if (viewer) {
  const projects = [...viewer.querySelectorAll('.project')]
  const root = document.documentElement
  // The project shown, or being shown
  let current = null

  // A video loads and plays once half of it is on screen, and pauses once it's off: one peeking in loads nothing
  const onScreen = new IntersectionObserver(
    (entries) => {
      for (const { target, isIntersecting, intersectionRatio } of entries) {
        if (intersectionRatio >= 0.5) target.play().catch(() => {})
        else if (!isIntersecting) target.pause()
      }
    },
    { threshold: [0, 0.5] },
  )

  const loadPoster = (video) => {
    if (video.dataset.poster) video.poster = video.dataset.poster
    video.removeAttribute('data-poster')
  }
  // A poster has no lazy loading of its own: each loads as its video comes near the screen
  const near = new IntersectionObserver(
    (entries) => {
      for (const { target, isIntersecting } of entries) {
        if (!isIntersecting) continue
        near.unobserve(target)
        loadPoster(target)
      }
    },
    { rootMargin: '100% 0px', scrollMargin: '100% 0px' }, // the viewer scrolls, not the page
  )

  // Each project's text height, for where it sticks (see .project-text)
  const heights = new ResizeObserver((entries) => {
    for (const { target, borderBoxSize } of entries) target.style.setProperty('--h', `${borderBoxSize[0].blockSize}px`)
  })
  for (const text of viewer.querySelectorAll('.project-text')) heights.observe(text)

  const tileOf = (project) => document.querySelector(`.tile a[href="${project.dataset.url}"] img`)
  // The project at a path: /projects/x/, /projects/x or /projects/x/index.html
  const at = (path) => projects.find((p) => p.dataset.url === path.replace(/\/(index\.html)?$/, '') + '/')
  const coverOf = (project) => project.querySelector('.m:first-child > :is(img, video)')
  const visible = (el) => {
    if (!el) return false
    const r = el.getBoundingClientRect()
    return r.bottom > 0 && r.top < innerHeight
  }
  const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms))

  function show(project, prev) {
    if (prev) hide(prev)
    project.hidden = false
    viewer.setAttribute('aria-labelledby', `${project.id}-title`)
    const cover = coverOf(project)
    if (cover?.tagName === 'IMG') cover.loading = 'eager'
    for (const video of project.querySelectorAll('video')) {
      // The cover's poster loads now, for the morph; the others as they come near the screen
      if (video === cover) loadPoster(video)
      else if (video.dataset.poster) near.observe(video)
      if (reduced.matches) video.controls = true
      else onScreen.observe(video)
    }
    // On a project's page it arrives open, but not modal
    if (!viewer.matches(':modal')) {
      viewer.close()
      viewer.showModal()
    }
    viewer.scrollTop = 0
    document.title = project.dataset.title
  }

  function hide(project) {
    project.hidden = true
    for (const video of project.querySelectorAll('video')) {
      onScreen.unobserve(video)
      near.unobserve(video)
      video.pause()
    }
  }

  // A tile crops its cover to 4:3. While morphing, its image takes the picture's own shape, overflowing the frame,
  // which snapshots ignore: both ends then show the whole picture, and the image pair's clip-path crops it.
  // Returns that clip, in the image's own pixels.
  function uncrop(el) {
    const frame = el.closest('.tile-img')
    if (!frame) return 'inset(0px)'
    const f = frame.getBoundingClientRect()
    const ratio = el.naturalWidth / el.naturalHeight || f.width / f.height
    const w = Math.max(f.width, f.height * ratio)
    const h = w / ratio
    // Where the crop sits, from the project's crop (object-position, in percent)
    const [x, y] = getComputedStyle(el).objectPosition.split(' ').map((v) => (v.endsWith('%') ? parseFloat(v) / 100 : 0.5))
    // The hover zoom holds still
    el.style.scale = getComputedStyle(el).scale
    Object.assign(el.style, { width: `${w}px`, height: `${h}px`, maxWidth: 'none', margin: `${(f.height - h) * y}px 0 0 ${(f.width - w) * x}px` })
    const r = el.getBoundingClientRect()
    const k = r.width / w
    return `inset(${(f.top - r.top) / k}px ${(r.right - f.right) / k}px ${(r.bottom - f.bottom) / k}px ${(f.left - r.left) / k}px)`
  }

  // Clears what the latest transition set
  let tidy = () => {}

  // Runs update in a view transition, morphing `from` into what `to` returns once update has run.
  function transition(update, from, to) {
    if (!document.startViewTransition || reduced.matches) return update()
    // Starting a transition skips any still running, which finishes too late to tidy up
    tidy()
    let target
    root.classList.add('vt-viewer')
    if (from) {
      root.style.setProperty('--cover-crop-from', uncrop(from))
      from.style.viewTransitionName = 'cover'
    }
    const vt = document.startViewTransition(async () => {
      if (from) from.removeAttribute('style')
      update()
      target = from && to()
      if (target) {
        root.style.setProperty('--cover-crop-to', uncrop(target))
        target.style.viewTransitionName = 'cover'
        // The morph lands on the picture, not an empty box: a video's is its poster, the tile's own picture
        const picture = target.decode ? target : target.poster && Object.assign(new Image(), { src: target.poster })
        if (picture) await Promise.race([picture.decode().catch(() => {}), wait(300)])
      }
    })
    const done = (tidy = () => {
      root.classList.remove('vt-viewer')
      root.style.removeProperty('--cover-crop-from')
      root.style.removeProperty('--cover-crop-to')
      if (target) target.removeAttribute('style')
    })
    vt.finished.finally(() => tidy === done && done())
  }

  function open(project, animate = true) {
    if (project === current) return
    const prev = current
    current = project
    if (!animate) return show(project, prev)
    const tile = !prev && tileOf(project)
    transition(() => show(project, prev), visible(tile) && tile, () => coverOf(project))
  }

  function close(animate = true) {
    const project = current
    if (!project) return
    current = null
    const update = () => {
      hide(project)
      viewer.close()
      document.title = viewer.dataset.title
    }
    if (!animate) return update()
    const cover = coverOf(project)
    transition(update, visible(cover) && cover, () => {
      const tile = tileOf(project)
      tile?.scrollIntoView({ block: 'nearest' })
      return tile
    })
  }

  function step(by) {
    const next = projects[(projects.indexOf(current) + by + projects.length) % projects.length]
    history.replaceState(history.state, '', next.dataset.url)
    open(next)
  }

  // Opening from a tile adds a history entry, so Back closes the project; on a project's own page, closing goes to the
  // page behind it.
  function leave() {
    if (history.state?.project) return history.back()
    history.replaceState(null, '', viewer.dataset.base)
    close()
  }

  // The path names a project, and the hash an element inside it.
  function sync(animate = true) {
    const project = at(location.pathname)
    if (!project) return close(animate)
    open(project, animate)
    let id = location.hash.slice(1)
    try {
      id = decodeURIComponent(id)
    } catch {}
    const target = id && document.getElementById(id)
    if (target && project.contains(target) && !project.hidden) target.scrollIntoView()
  }

  for (const a of document.querySelectorAll('.tile a')) {
    a.addEventListener('click', (e) => {
      const project = at(a.pathname)
      if (!project || e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return
      e.preventDefault()
      history.pushState({ project: project.id }, '', project.dataset.url)
      open(project)
    })
  }

  viewer.addEventListener('click', (e) => {
    const button = e.target.closest('button')
    if (button?.dataset.step) step(Number(button.dataset.step))
    else if (button?.hasAttribute('data-close')) leave()
  })
  viewer.addEventListener('keydown', (e) => {
    if (projects.length < 2 || e.target.closest('video') || !['ArrowLeft', 'ArrowRight'].includes(e.key)) return
    step(e.key === 'ArrowLeft' ? -1 : 1)
  })
  viewer.addEventListener('cancel', (e) => {
    e.preventDefault()
    leave()
  })
  // Closed by the browser rather than by close(): tidy up and go to the page behind. Reopened as modal, it stays.
  viewer.addEventListener('close', () => {
    if (!current || viewer.open) return
    hide(current)
    current = null
    document.title = viewer.dataset.title
    if (at(location.pathname)) history.replaceState(null, '', viewer.dataset.base)
  })

  addEventListener('popstate', () => sync())
  addEventListener('hashchange', () => sync())
  sync(false)
}
