// An article's pictures zoom in PhotoSwipe, as one gallery. Its viewer loads on the first click.
import PhotoSwipeLightbox from 'photoswipe/lightbox'

// The zoom at which a picture fits the window, a small one enlarged
const fit = ({ panAreaSize, elementSize }) => Math.min(panAreaSize.x / elementSize.x, panAreaSize.y / elementSize.y)

new PhotoSwipeLightbox({
  gallery: '.prose',
  children: '.enlarge',
  pswpModule: () => import('photoswipe'),
  bgOpacity: 1,
  initialZoomLevel: fit,
  // A click or a double tap: to the picture's own size, but 2 to 3 times closer
  secondaryZoomLevel: (zoom) => fit(zoom) * Math.min(3, Math.max(2, 1 / fit(zoom))),
}).init()
