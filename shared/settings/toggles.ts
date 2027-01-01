import { isRecord } from '../core/guards.js'

/** A toggles map stores only switched-off entries: an absent key means enabled. */
export const toggledOff = (toggles: unknown, id: string) =>
  isRecord(toggles) && toggles[id] === false
