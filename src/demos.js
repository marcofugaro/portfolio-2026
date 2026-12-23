// Demos in articles: each loads as it nears the screen, once the page's view transition has ended, and runs only while
// it's on it. With reduced motion it stands still, and redraws only while it's dragged or scrolled.
// A demo module's default export gets { canvas, stage } and returns, or resolves to, its hooks:
// resize(width, height, pixelRatio), and frame(time, delta) with the seconds it has run and since the last frame.
// `settle`, 1 by default, is how many frames a still picture takes to come out finished.
// It resolves only once every scene it draws is compiled with compileAsync, so no frame waits on a shader.
const reduced = matchMedia('(prefers-reduced-motion: reduce)').matches

// The view transition that reveals this page, if any. Demos wait for its end, so building them can't stall it. This
// script can run after the reveal, which document.activeViewTransition covers.
let reveal = null
addEventListener('pagereveal', (e) => (reveal = e.viewTransition), { once: true })

function demo(stage) {
  const canvas = document.createElement('canvas')
  const poster = stage.querySelector('img')
  let hooks = null
  let visible = false
  const playing = !reduced
  let raf = 0
  let left = 0 // frames to draw while paused
  let last = 0
  let time = 0
  let size = null

  canvas.setAttribute('role', 'img')
  if (stage.dataset.alt) canvas.setAttribute('aria-label', stage.dataset.alt)

  function fail(error) {
    console.error(error)
    hooks = null
    cancelAnimationFrame(raf)
    canvas.remove()
    const message = document.createElement('p')
    message.className = 'demo-error'
    message.textContent = `This demo couldn't start: ${error?.message ?? error}`
    stage.append(message)
  }

  // Time stands still while paused: frames drawn then get a delta of 0.
  function tick(now) {
    raf = 0
    if (!hooks || !visible) return
    const delta = playing && last ? Math.min((now - last) / 1000, 0.1) : 0
    last = playing ? now : 0
    time += delta
    try {
      hooks.frame?.(time, delta)
    } catch (error) {
      return fail(error)
    }
    if (poster) poster.hidden = true
    if (playing || --left > 0) raf = requestAnimationFrame(tick)
  }

  const draw = () => {
    left = hooks?.settle ?? 1
    if (!raf && hooks && visible) raf = requestAnimationFrame(tick)
  }

  function resize(rect = size) {
    size = rect
    if (!hooks || !size?.width || !size.height) return
    try {
      hooks.resize?.(size.width, size.height, Math.min(devicePixelRatio, 2))
    } catch (error) {
      return fail(error)
    }
    draw()
  }

  async function load() {
    stage.append(canvas)
    try {
      const { default: create } = await import(stage.dataset.demo)
      hooks = (await create({ canvas, stage })) ?? {}
    } catch (error) {
      return fail(error)
    }
    resize()
  }

  function show(on) {
    visible = on
    last = 0
    if (on) draw()
    else {
      cancelAnimationFrame(raf)
      raf = 0
    }
  }

  for (const type of ['pointerdown', 'pointermove', 'wheel', 'keydown']) {
    stage.addEventListener(type, () => playing || draw(), { passive: true })
  }

  return { load, show, resize }
}

async function start() {
  // A frame in, the page has been revealed
  await new Promise(requestAnimationFrame)
  await (reveal ?? document.activeViewTransition)?.finished
  const demos = new Map()
  // Loaded a screen ahead, so a demo is ready when it arrives
  const near = new IntersectionObserver(
    (entries) => {
      for (const { target, isIntersecting } of entries) {
        if (!isIntersecting) continue
        near.unobserve(target)
        demos.get(target).load()
      }
    },
    { rootMargin: '100% 0px' }
  )
  const onScreen = new IntersectionObserver((entries) => {
    for (const { target, isIntersecting } of entries) demos.get(target).show(isIntersecting)
  })
  const resized = new ResizeObserver((entries) => {
    for (const { target, contentRect } of entries) {
      demos.get(target).resize({ width: Math.round(contentRect.width), height: Math.round(contentRect.height) })
    }
  })
  for (const stage of document.querySelectorAll('[data-demo]')) {
    demos.set(stage, demo(stage))
    near.observe(stage)
    onScreen.observe(stage)
    resized.observe(stage)
  }
}

// A page prerendered on hover starts its demos only once it's shown.
if (document.prerendering) document.addEventListener('prerenderingchange', start, { once: true })
else start()
