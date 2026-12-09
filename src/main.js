// Works open one at a time in a full-screen viewer, named by the URL's hash. Where view transitions run, the cover
// morphs between its tile and the viewer. Videos play only while their work is open and they're on screen.
const viewer = document.querySelector('.viewer')
const reduced = matchMedia('(prefers-reduced-motion: reduce)')

if (viewer) {
  const works = [...viewer.querySelectorAll('.work')]
  const root = document.documentElement
  // The work shown, or being shown
  let current = null

  const onScreen = new IntersectionObserver((entries) => {
    for (const { target, isIntersecting } of entries) {
      if (isIntersecting) target.play().catch(() => {})
      else target.pause()
    }
  })

  const tileOf = (work) => document.querySelector(`.tile a[href="#${CSS.escape(work.id)}"] img`)
  const coverOf = (work) => work.querySelector('.m:first-child > :is(img, video)')
  const visible = (el) => {
    if (!el) return false
    const r = el.getBoundingClientRect()
    return r.bottom > 0 && r.top < innerHeight
  }
  const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms))

  function show(work, prev) {
    if (prev) hide(prev)
    work.hidden = false
    viewer.setAttribute('aria-labelledby', `${work.id}-title`)
    const cover = coverOf(work)
    if (cover?.tagName === 'IMG') cover.loading = 'eager'
    for (const video of work.querySelectorAll('video')) {
      if (video.dataset.poster) video.poster = video.dataset.poster
      video.removeAttribute('data-poster')
      if (reduced.matches) video.controls = true
      else onScreen.observe(video)
    }
    if (!viewer.open) viewer.showModal()
    viewer.scrollTop = 0
  }

  function hide(work) {
    work.hidden = true
    for (const video of work.querySelectorAll('video')) {
      onScreen.unobserve(video)
      video.pause()
    }
  }

  // Runs update in a view transition, morphing `from` into what `to` returns once update has run.
  function transition(update, from, to) {
    if (!document.startViewTransition || reduced.matches) return update()
    let target
    root.classList.add('vt-viewer')
    if (from) from.style.viewTransitionName = 'cover'
    const vt = document.startViewTransition(async () => {
      if (from) from.style.viewTransitionName = ''
      update()
      target = from && to()
      if (target) {
        target.style.viewTransitionName = 'cover'
        if (target.decode) await Promise.race([target.decode().catch(() => {}), wait(300)])
      }
    })
    vt.finished.finally(() => {
      root.classList.remove('vt-viewer')
      if (target) target.style.viewTransitionName = ''
    })
  }

  function open(work, animate = true) {
    if (work === current) return
    const prev = current
    current = work
    if (!animate) return show(work, prev)
    const tile = !prev && tileOf(work)
    transition(() => show(work, prev), visible(tile) && tile, () => coverOf(work))
  }

  function close(animate = true) {
    const work = current
    if (!work) return
    current = null
    const update = () => {
      hide(work)
      viewer.close()
    }
    if (!animate) return update()
    const cover = coverOf(work)
    transition(update, visible(cover) && cover, () => {
      const tile = tileOf(work)
      tile?.scrollIntoView({ block: 'nearest' })
      return tile
    })
  }

  function step(by) {
    const next = works[(works.indexOf(current) + by + works.length) % works.length]
    history.replaceState(history.state, '', `#${next.id}`)
    open(next)
  }

  // Opening from a tile adds a history entry, so Back closes the work.
  function leave() {
    if (history.state?.work) return history.back()
    history.replaceState(null, '', location.pathname + location.search)
    close()
  }

  // The hash names a work, or an element inside one.
  function sync(animate = true) {
    let id = location.hash.slice(1)
    try {
      id = decodeURIComponent(id)
    } catch {}
    const target = id && document.getElementById(id)
    const work = target && viewer.contains(target) ? target.closest('.work') : null
    if (!work) return close(animate)
    open(work, animate)
    if (target !== work && !work.hidden) target.scrollIntoView()
  }

  for (const a of document.querySelectorAll('.tile a')) {
    a.addEventListener('click', (e) => {
      const work = works.find((w) => `#${w.id}` === a.hash)
      if (!work || e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return
      e.preventDefault()
      history.pushState({ work: work.id }, '', a.hash)
      open(work)
    })
  }

  viewer.addEventListener('click', (e) => {
    const button = e.target.closest('button')
    if (button?.dataset.step) step(Number(button.dataset.step))
    else if (button?.hasAttribute('data-close')) leave()
  })
  viewer.addEventListener('keydown', (e) => {
    if (works.length < 2 || e.target.closest('video') || !['ArrowLeft', 'ArrowRight'].includes(e.key)) return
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
