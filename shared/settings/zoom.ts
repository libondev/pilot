// Zoom levels as whole percentages, shared by the settings schema and the page that renders them.
export const zoomPercents = [50, 75, 90, 100, 110, 125, 150, 175, 200] as const

export type ZoomPercent = (typeof zoomPercents)[number]

export const isZoomPercent = (value: unknown): value is ZoomPercent =>
  typeof value === 'number' && (zoomPercents as readonly number[]).includes(value)
