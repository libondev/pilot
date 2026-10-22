const patterns: RegExp[] = [
  /\bsk-[A-Za-z0-9_-]{8,}/g,
  /\bBearer\s+[A-Za-z0-9._~+/=-]+/gi,
  /\b(?:api[_-]?key|x-api-key|authorization|access_token|refresh_token|key)\b\s*[:=]\s*['"]?[^'"\s,}&]+/gi,
  /\bAIza[0-9A-Za-z_-]{20,}/g,
]

/** Best-effort removal of credentials from provider errors before they reach logs or the UI. */
export const redactSecrets = (value: string) =>
  patterns.reduce(
    (text, pattern) =>
      text.replace(pattern, (match) => {
        const separator = match.search(/[:=]/)

        return separator === -1 ? '[redacted]' : `${match.slice(0, separator + 1)} [redacted]`
      }),
    value,
  )
