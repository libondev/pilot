import type { ProviderHeaders } from './model-provider-schema.js'

/** Custom headers win over the protocol's own, matched without case; the last spelling is sent. */
export const mergeProviderHeaders = <T extends Record<string, string | null>>(
  assembled: T,
  overrides: ProviderHeaders | Record<string, string | null> | undefined,
): T => {
  if (!overrides) {
    return assembled
  }

  const merged: Record<string, string | null> = { ...assembled }

  for (const [name, value] of Object.entries(overrides)) {
    const lower = name.toLowerCase()

    for (const existing of Object.keys(merged)) {
      if (existing.toLowerCase() === lower) {
        delete merged[existing]
      }
    }

    merged[name] = value
  }

  return merged as T
}
