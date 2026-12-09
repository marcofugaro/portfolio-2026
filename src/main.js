// Works open and close with an animated height; their videos load and play only while open and on screen.
const reduced = matchMedia('(prefers-reduced-motion: reduce)')
const EASE = 'cubic-bezier(.16, 1, .3, 1)'

const onScreen = new IntersectionObserver((entries) => {
  for (const { target, isIntersecting } of entries) {
    if (isIntersecting) target.play().catch(() => {})
    else target.pause()
  }
})

function setOpen(work, open, animate = !reduced.matches) {
  const body = work.querySelector('.work-body')
  // A closed work's body still has a layout height (content-visibility: hidden), so it starts from 0.
  const from = work.open ? body.getBoundingClientRect().height : 0
  work.anim?.cancel()
  body.style.overflow = ''
  work.classList.toggle('closing', !open)
  if (open) work.open = true
  if (!animate || !work.open) {
    work.open = open
    work.classList.remove('closing')
    return
  }
  const to = open ? body.getBoundingClientRect().height : 0
  body.style.overflow = 'clip'
  work.anim = body.animate({ height: [`${from}px`, `${to}px`] }, { duration: 650, easing: EASE })
  work.anim.onfinish = () => {
    body.style.overflow = ''
    if (!open) {
      work.open = false
      work.classList.remove('closing')
    }
  }
}

for (const work of document.querySelectorAll('details.work')) {
  work.querySelector('summary').addEventListener('click', (e) => {
    e.preventDefault()
    const open = !work.open || work.classList.contains('closing')
    setOpen(work, open)
    history.replaceState(null, '', open ? `#${work.id}` : location.pathname + location.search)
  })

  work.addEventListener('toggle', () => {
    for (const video of work.querySelectorAll('video')) {
      if (work.open) {
        if (video.dataset.poster) video.poster = video.dataset.poster
        video.removeAttribute('data-poster')
        if (reduced.matches) video.controls = true
        else onScreen.observe(video)
      } else {
        onScreen.unobserve(video)
        video.pause()
      }
    }
  })
}

// Opens the work the URL's hash points to, or the one holding that element.
function openFromHash() {
  let id = location.hash.slice(1)
  try {
    id = decodeURIComponent(id)
  } catch {}
  const target = document.getElementById(id)
  const work = target?.closest('details.work')
  if (work) {
    setOpen(work, true, false)
    target.scrollIntoView()
  }
}
openFromHash()
addEventListener('hashchange', openFromHash)
