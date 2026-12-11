/** A file as the preview panel needs it: text head, an authorized PDF stream, or an opaque binary. */
export type FilePreview = {
  path: string
  name: string
  /** Empty when the file is not text. */
  text: string
  size: number
  /** True when only the first bytes are in `text`. */
  truncated: boolean
  binary: boolean
  /** Authorized custom-protocol URL when the file is a PDF the embedded viewer can stream. */
  pdfUrl?: string
}

/** Why a file cannot be shown; the panel says which instead of printing an OS message. */
type FilePreviewFailure = 'missing' | 'directory' | 'unreadable'

export type FilePreviewResult =
  | { ok: true; preview: FilePreview }
  | { ok: false; reason: FilePreviewFailure }
