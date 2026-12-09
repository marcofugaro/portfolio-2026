// Projects open one at a time in a full-screen viewer, named by the URL's hash. Where view transitions run, the cover
// morphs between its tile and the viewer. Videos play only while their project is open and they're on screen.
const viewer = document.querySelector('.viewer')
const reduced = matchMedia('(prefers-reduced-motion: reduce)')

if (viewer) {
  const projects = [...viewer.querySelectorAll('.project')]
  const root = document.documentElement
  // The project shown, or being shown
  let current = null

  const onScreen = new IntersectionObserver((entries) => {
    for (const { target, isIntersecting } of entries) {
      if (isIntersecting) target.play().catch(() => {})
      else target.pause()
    }
  })

  const tileOf = (project) => document.querySelector(`.tile a[href="#${CSS.escape(project.id)}"] img`)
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
      if (video.dataset.poster) video.poster = video.dataset.poster
      video.removeAttribute('data-poster')
      if (reduced.matches) video.controls = true
      else onScreen.observe(video)
    }
    if (!viewer.open) viewer.showModal()
    viewer.scrollTop = 0
  }

  function hide(project) {
    project.hidden = true
    for (const video of project.querySelectorAll('video')) {
      onScreen.unobserve(video)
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
    // The hover zoom holds still
    el.style.scale = getComputedStyle(el).scale
    Object.assign(el.style, { width: `${w}px`, height: `${h}px`, maxWidth: 'none', margin: `${(f.height - h) / 2}px ${(f.width - w) / 2}px` })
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
        if (target.decode) await Promise.race([target.decode().catch(() => {}), wait(300)])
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
    }
    if (!animate) return update()
    const cover = coverOf(project)
    transition(update, visible(cover) && cover, () => {
      const tile = tileOf(project)
      // All of it, so its reveal has finished
      tile?.closest('.tile').scrollIntoView({ block: 'nearest' })
      return tile
    })
  }

  function step(by) {
    const next = projects[(projects.indexOf(current) + by + projects.length) % projects.length]
    history.replaceState(history.state, '', `#${next.id}`)
    open(next)
  }

  // Opening from a tile adds a history entry, so Back closes the project.
  function leave() {
    if (history.state?.project) return history.back()
    history.replaceState(null, '', location.pathname + location.search)
    close()
  }

  // The hash names a project, or an element inside one.
  function sync(animate = true) {
    let id = location.hash.slice(1)
    try {
      id = decodeURIComponent(id)
    } catch {}
    const target = id && document.getElementById(id)
    const project = target && viewer.contains(target) ? target.closest('.project') : null
    if (!project) return close(animate)
    open(project, animate)
    if (target !== project && !project.hidden) target.scrollIntoView()
  }

  for (const a of document.querySelectorAll('.tile a')) {
    a.addEventListener('click', (e) => {
      const project = projects.find((w) => `#${w.id}` === a.hash)
      if (!project || e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return
      e.preventDefault()
      history.pushState({ project: project.id }, '', a.hash)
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
  // Closed by the browser rather than by close(): tidy up and drop the hash.
  viewer.addEventListener('close', () => {
    if (!current) return
    hide(current)
    current = null
    if (location.hash) history.replaceState(null, '', location.pathname + location.search)
  })

  addEventListener('popstate', () => sync())
  addEventListener('hashchange', () => sync())
  sync(false)
}
