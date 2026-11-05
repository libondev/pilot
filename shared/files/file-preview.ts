/** A file as the preview panel needs it: the head of its text, never the whole of a huge one. */
export type FilePreview = {
  path: string
  name: string
  /** Empty when the file is binary. */
  text: string
  size: number
  /** True when only the first bytes are in `text`. */
  truncated: boolean
  binary: boolean
}

/** Why a file cannot be shown; the panel says which instead of printing an OS message. */
export type FilePreviewFailure = 'missing' | 'directory' | 'unreadable'

export type FilePreviewResult =
  | { ok: true; preview: FilePreview }
  | { ok: false; reason: FilePreviewFailure }
