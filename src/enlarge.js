// Pictures in articles that link to a larger one: a click opens it over the page; another click, or Esc, closes it.
{
  const dialog = document.createElement('dialog')
  dialog.className = 'enlarged'
  dialog.innerHTML =
    '<div class="viewer-bar"><button type="button" aria-label="Close" autofocus><svg viewBox="0 0 20 20" aria-hidden="true"><path d="M5 5l10 10M15 5 5 15"/></svg></button></div>'
  dialog.addEventListener('click', () => dialog.close())
  document.body.append(dialog)

  for (const link of document.querySelectorAll('.enlarge')) {
    link.addEventListener('click', (event) => {
      if (event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return
      event.preventDefault()
      const small = link.querySelector('img')
      const large = new Image()
      large.alt = small.alt
      large.src = link.href
      large.style.setProperty('--ar', small.getAttribute('width') / small.getAttribute('height'))
      // The small one stands in until the large one loads
      large.style.backgroundImage = `url("${small.currentSrc}")`
      dialog.querySelector('img')?.remove()
      dialog.append(large)
      dialog.setAttribute('aria-label', small.alt)
      dialog.showModal()
    })
  }
}
