// Shared by every article's demos: the site's colours, and the controls under a demo.

export const INK = '#21201f'
export const YELLOW = '#f2c744'
export const PAPER = '#ede4cb'
export const CORAL = '#ff7a59'

// Controls under the demo. Every change also redraws a paused demo.
export function panel(stage) {
  const root = document.createElement('div')
  root.className = 'demo-controls'
  stage.after(root)
  const redraw = () => stage.dispatchEvent(new Event('pointermove'))

  function slider(label, { min, max, step = 1, value, format = String }, onInput) {
    const wrap = document.createElement('label')
    const text = document.createElement('span')
    const input = document.createElement('input')
    const output = document.createElement('output')
    Object.assign(input, { type: 'range', min, max, step, value })
    text.textContent = label
    output.textContent = format(value)
    input.addEventListener('input', () => {
      output.textContent = format(+input.value)
      onInput(+input.value)
      redraw()
    })
    wrap.append(text, input, output)
    root.append(wrap)
    return {
      set(v) {
        input.value = v
        output.textContent = format(v)
      },
    }
  }

  function choice(label, options, value, onPick) {
    const group = document.createElement('div')
    group.className = 'demo-choice'
    group.setAttribute('role', 'group')
    group.setAttribute('aria-label', label)
    const text = document.createElement('span')
    text.textContent = label
    group.append(text)
    for (const [name, v] of options) {
      const button = document.createElement('button')
      button.type = 'button'
      button.textContent = name
      button.setAttribute('aria-pressed', v === value)
      button.addEventListener('click', () => {
        for (const b of group.querySelectorAll('button')) b.setAttribute('aria-pressed', b === button)
        onPick(v)
        redraw()
      })
      group.append(button)
    }
    root.append(group)
  }

  // `longest` holds texts to leave room for, so the controls stay put as the readout changes.
  function readout(longest = []) {
    const p = document.createElement('p')
    p.className = 'demo-readout'
    const [live, ...sizers] = ['', ...longest].map((html) => {
      const span = document.createElement('span')
      span.innerHTML = html
      return span
    })
    for (const sizer of sizers) sizer.className = 'demo-sizer'
    p.append(live, ...sizers)
    root.append(p)
    return (html) => {
      if (live.innerHTML !== html) live.innerHTML = html
    }
  }

  return { slider, choice, readout, redraw }
}

// Follows the pointer over an element: a mouse or pen by moving, a finger by dragging sideways or tapping, so an up or
// down swipe still scrolls the page. `onPoint` gets the place from 0 to 1 across and down, and the event.
export function follow(element, onPoint) {
  element.style.touchAction = 'pan-y'
  let touch = null
  const clamp = (v) => Math.min(1, Math.max(0, v))
  const point = (event) => {
    const rect = element.getBoundingClientRect()
    onPoint(clamp((event.clientX - rect.left) / rect.width), clamp((event.clientY - rect.top) / rect.height), event)
  }
  element.addEventListener('pointerdown', (event) => {
    if (event.pointerType === 'touch') touch = { x: event.clientX, y: event.clientY, far: false, dragging: false }
  })
  element.addEventListener('pointermove', (event) => {
    if (event.pointerType !== 'touch') return point(event)
    if (!touch) return
    const across = Math.abs(event.clientX - touch.x)
    const down = Math.abs(event.clientY - touch.y)
    touch.far ||= across > 6 || down > 6
    touch.dragging ||= across > 6 && across > down
    if (touch.dragging) point(event)
  })
  element.addEventListener('pointerup', (event) => {
    if (touch && !touch.far) point(event)
    touch = null
  })
  element.addEventListener('pointercancel', () => (touch = null))
}

// On a phone, tilting it left or right: `onTilt` gets 0 to 1, with 0.5 held level. Some browsers, iPhones' among them,
// ask for permission, which only a tap can request, so there a button shows until readings arrive.
export function tilt(stage, onTilt) {
  if (!matchMedia('(pointer: coarse)').matches || !window.DeviceOrientationEvent) return
  let button = null
  window.addEventListener('deviceorientation', (event) => {
    if (event.gamma === null) return
    button?.remove()
    // Which angle is left and right depends on how the screen is turned
    const turned = screen.orientation?.angle ?? 0
    const degrees = turned === 90 ? event.beta : turned === 270 ? -event.beta : event.gamma
    onTilt(Math.min(1, Math.max(0, 0.5 + degrees / 50)))
  })
  if (typeof DeviceOrientationEvent.requestPermission !== 'function') return
  button = document.createElement('button')
  button.type = 'button'
  button.className = 'demo-tilt'
  button.textContent = 'Tilt to move'
  button.addEventListener('click', async () => {
    await DeviceOrientationEvent.requestPermission().catch(() => 'denied')
    button.remove()
  })
  stage.append(button)
}
