const utf8Strict = new TextDecoder('utf-8', { fatal: true })

/** Byte window inspected during `read` to detect binary or non-UTF-8 files without buffering huge files. */
export const encodingProbeBytes = 64 * 1024

export type InspectedBytes =
  | { kind: 'utf8' }
  | { kind: 'binary'; nulOffset: number }
  | { kind: 'non-utf8'; label: string }

export const hasUtf8Bom = (buffer: Uint8Array) =>
  buffer.length >= 3 && buffer[0] === 0xef && buffer[1] === 0xbb && buffer[2] === 0xbf

/**
 * Classifies `buffer` as UTF-8 text, a known non-UTF-8 encoding, or binary (contains NUL).
 * UTF-16/UTF-32 BOMs are checked before NUL bytes so wide encodings are named accurately.
 * With `truncated = true`, drops any incomplete trailing UTF-8 sequence at the sample boundary.
 */
export const inspectTextBytes = (buffer: Uint8Array, truncated = false): InspectedBytes => {
  if (buffer.length >= 2) {
    if (buffer[0] === 0xff && buffer[1] === 0xfe) {
      if (buffer.length >= 4 && buffer[2] === 0x00 && buffer[3] === 0x00) {
        return { kind: 'non-utf8', label: 'UTF-32LE' }
      }

      return { kind: 'non-utf8', label: 'UTF-16LE' }
    }

    if (buffer[0] === 0xfe && buffer[1] === 0xff) {
      return { kind: 'non-utf8', label: 'UTF-16BE' }
    }

    if (
      buffer.length >= 4 &&
      buffer[0] === 0x00 &&
      buffer[1] === 0x00 &&
      buffer[2] === 0xfe &&
      buffer[3] === 0xff
    ) {
      return { kind: 'non-utf8', label: 'UTF-32BE' }
    }
  }

  const nulOffset = buffer.indexOf(0)

  if (nulOffset !== -1) {
    return { kind: 'binary', nulOffset }
  }

  let sample = buffer

  if (truncated && buffer.length > 0) {
    // At most 3 trailing continuation bytes can belong to an unfinished UTF-8 character.
    let end = buffer.length
    let continuation = 0

    while (end > 0 && continuation < 3 && (buffer[end - 1] & 0xc0) === 0x80) {
      end -= 1
      continuation += 1
    }

    if (end > 0 && (buffer[end - 1] & 0x80) !== 0) {
      const lead = buffer[end - 1]
      let expected = 1

      if (lead >= 0xf0) {
        expected = 4
      } else if (lead >= 0xe0) {
        expected = 3
      } else if (lead >= 0xc0) {
        expected = 2
      }

      if (continuation + 1 < expected) {
        sample = buffer.subarray(0, end - 1)
      }
    }
  }

  try {
    utf8Strict.decode(sample)

    return { kind: 'utf8' }
  } catch {
    return { kind: 'non-utf8', label: 'non-UTF-8 (for example GBK/GB18030 or Latin-1)' }
  }
}

/** Collects up to `encodingProbeBytes` from a stream so `read` inspects bytes without reopening the file. */
export class ByteSample {
  private readonly chunks: Uint8Array[] = []
  private collected = 0
  private truncated = false

  push(chunk: Uint8Array) {
    if (this.truncated || chunk.byteLength === 0) {
      return
    }

    const remaining = encodingProbeBytes - this.collected

    if (chunk.byteLength > remaining) {
      this.chunks.push(chunk.subarray(0, remaining))
      this.collected += remaining
      this.truncated = true

      return
    }

    this.chunks.push(chunk)
    this.collected += chunk.byteLength
  }

  inspect(): InspectedBytes | null {
    if (this.collected === 0) {
      return null
    }

    const buffer =
      this.chunks.length === 1 ? this.chunks[0] : Buffer.concat(this.chunks, this.collected)

    return inspectTextBytes(buffer, this.truncated)
  }
}

/** Counts CRLF vs standalone LF line breaks; CRLF wins when it is at least half of all breaks. */
export const dominantLineEnding = (text: string): '\r\n' | '\n' => {
  let crlf = 0
  let lf = 0

  for (let i = 0; i < text.length; i += 1) {
    if (text.charCodeAt(i) !== 10) {
      continue
    }

    if (i > 0 && text.charCodeAt(i - 1) === 13) {
      crlf += 1
    } else {
      lf += 1
    }
  }

  return crlf > 0 && crlf >= lf ? '\r\n' : '\n'
}

/**
 * Preserves an existing UTF-8 file's BOM and dominant line endings when `write` overwrites it.
 * Clearing a file to empty string does not inject a stray BOM; binary and non-UTF-8 files are
 * returned unchanged.
 */
export const preserveExistingFormat = (
  existing: Buffer,
  content: string,
  inspected: InspectedBytes = inspectTextBytes(existing),
): string => {
  if (!content || inspected.kind !== 'utf8') {
    return content
  }

  const bom = hasUtf8Bom(existing) && !content.startsWith('\ufeff') ? '\ufeff' : ''
  const ending = dominantLineEnding(existing.toString('utf-8'))
  const body = ending === '\r\n' ? content.replace(/\r?\n/g, '\r\n') : content

  return bom + body
}
