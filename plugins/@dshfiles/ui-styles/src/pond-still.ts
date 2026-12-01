import type { SceneSource } from '@dshfiles/plugin-ui/theme/definition'
import still from './vendor/koipond/look-natural.webp?inline'

// The upstream Natural still, entirely local. An SVG wrapper lets the normal backdrop draw and blur this image.
export const pondStill: SceneSource = {
  svg: `<svg xmlns="http://www.w3.org/2000/svg" width="640" height="640" viewBox="0 0 640 640"><rect width="640" height="640" fill="#174750"/><image width="640" height="640" href="${still}"/></svg>`,
  fullRange: true,
}
