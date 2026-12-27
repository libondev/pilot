export const PARSE_MARGIN_PX = 400

type RectBounds = Pick<DOMRect, 'top' | 'bottom' | 'left' | 'right'>

type ViewportBounds = {
  width: number
  height: number
}

/** Content this close to the viewport must settle to markdown before paint, or the raw fallback shows a layout shift. */
export const isNearViewport = (
  rect: RectBounds,
  viewport: ViewportBounds,
  margin = PARSE_MARGIN_PX,
): boolean =>
  rect.bottom >= -margin &&
  rect.top <= viewport.height + margin &&
  rect.right >= -margin &&
  rect.left <= viewport.width + margin
