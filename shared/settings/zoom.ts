// Interface zoom levels, as whole percentages, shared by the settings schema and the settings page
// that renders the choices, so the offered values cannot drift apart.
export const zoomPercents = [50, 75, 90, 100, 110, 125, 150, 175, 200] as const

export type ZoomPercent = (typeof zoomPercents)[number]

export const isZoomPercent = (value: unknown): value is ZoomPercent =>
  typeof value === 'number' && (zoomPercents as readonly number[]).includes(value)
