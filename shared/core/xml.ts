/** Escapes XML/HTML text content (`&`, `<`, `>`). */
export const escapeXmlText = (value: string): string =>
  value.replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;')

/** Escapes an XML/HTML attribute value; set `collapseNewlines` for single-line tags. */
export const escapeXmlAttr = (
  value: string,
  options?: { collapseNewlines?: boolean; apostrophe?: boolean },
): string => {
  const text = options?.collapseNewlines ? value.replace(/[\r\n]+/g, ' ') : value
  const escaped = escapeXmlText(text).replaceAll('"', '&quot;')

  return options?.apostrophe ? escaped.replaceAll("'", '&apos;') : escaped
}

/** Formats non-empty `[key, value]` pairs as XML attributes. */
export const formatXmlAttrs = (
  attrs: readonly [string, string | number | undefined][],
  options?: { collapseNewlines?: boolean; apostrophe?: boolean },
): string =>
  attrs
    .flatMap(([key, value]) =>
      value === undefined || value === ''
        ? []
        : [`${key}="${escapeXmlAttr(String(value), options)}"`],
    )
    .join(' ')
