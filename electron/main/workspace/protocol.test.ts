import { describe, expect, it } from 'vite-plus/test'
import { encodeFrame, FrameDecoder, maxFrameBytes, RemoteError } from './protocol.js'

describe('remote protocol framing', () => {
  it('round-trips a frame and splits arbitrary chunks', () => {
    const decoder = new FrameDecoder()
    const frames = [
      encodeFrame({ id: 1, ok: true, result: { text: 'hi' } }),
      encodeFrame({ event: 'proc.output', params: { data: 'x' } }),
    ]
    const merged = Buffer.concat(frames)
    const messages: unknown[] = []

    for (let index = 0; index < merged.length; index += 1) {
      messages.push(...decoder.push(merged.subarray(index, index + 1)))
    }

    expect(messages).toEqual([
      { id: 1, ok: true, result: { text: 'hi' } },
      { event: 'proc.output', params: { data: 'x' } },
    ])
  })

  it('reassembles a large frame split across many chunks and keeps later frames', () => {
    const decoder = new FrameDecoder()
    const large = encodeFrame({ data: 'x'.repeat(1024 * 1024) })
    const tail = encodeFrame({ id: 2, ok: true })
    const merged = Buffer.concat([large, tail])
    const messages: unknown[] = []

    for (let index = 0; index < merged.length; index += 64 * 1024) {
      messages.push(...decoder.push(merged.subarray(index, index + 64 * 1024)))
    }

    expect(messages).toEqual([{ data: 'x'.repeat(1024 * 1024) }, { id: 2, ok: true }])
  })

  it('writes the payload length as a big-endian uint32 header', () => {
    const frame = encodeFrame({ id: 7 })
    const payload = Buffer.from(JSON.stringify({ id: 7 }), 'utf8')

    expect(frame.readUInt32BE(0)).toBe(payload.length)
    expect(frame.subarray(4).toString('utf8')).toBe(payload.toString('utf8'))
  })

  it('rejects empty and oversized frame headers', () => {
    const zero = Buffer.alloc(4)
    const huge = Buffer.alloc(4)
    huge.writeUInt32BE(maxFrameBytes + 1, 0)

    expect(() => new FrameDecoder().push(zero)).toThrowError(RemoteError)
    expect(() => new FrameDecoder().push(huge)).toThrowError(RemoteError)
  })

  it('rejects a payload that is not JSON', () => {
    const decoder = new FrameDecoder()
    const payload = Buffer.from('not json', 'utf8')
    const header = Buffer.alloc(4)
    header.writeUInt32BE(payload.length, 0)

    expect(() => decoder.push(Buffer.concat([header, payload]))).toThrowError(RemoteError)
  })

  it('refuses to encode an oversized frame', () => {
    expect(() => encodeFrame({ data: 'x'.repeat(maxFrameBytes) })).toThrowError(RemoteError)
  })
})
