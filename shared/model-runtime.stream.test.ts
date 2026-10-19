import type { ModelProvider } from './model-provider-schema.js'
import type { AddressInfo } from 'node:net'
import { createServer } from 'node:http'
import { afterEach, describe, expect, it } from 'vite-plus/test'
import { createModelRuntime } from './model-runtime.js'

let server: ReturnType<typeof createServer> | undefined

afterEach(() => {
  server?.close()
  server = undefined
})

describe('model runtime streaming', () => {
  it('streams through an OpenAI-compatible endpoint', async () => {
    let authorized = false

    server = createServer((request, response) => {
      if (request.url !== '/v1/chat/completions' || request.method !== 'POST') {
        response.writeHead(404)
        response.end()
        return
      }

      authorized = request.headers.authorization === 'Bearer sk-test-key'

      request.on('data', () => {})
      request.on('end', () => {
        response.writeHead(200, {
          'content-type': 'text/event-stream',
          'cache-control': 'no-cache',
          connection: 'keep-alive',
        })

        const chunk = (delta: unknown, finish: string | null = null) =>
          `data: ${JSON.stringify({
            id: 'chatcmpl-test',
            object: 'chat.completion.chunk',
            created: 1,
            model: 'mock-model',
            choices: [{ index: 0, delta, finish_reason: finish }],
          })}\n\n`

        response.write(chunk({ role: 'assistant', content: 'Hello' }))
        response.write(chunk({ content: ' world' }))
        response.write(chunk({}, 'stop'))
        response.write('data: [DONE]\n\n')
        response.end()
      })
    })

    await new Promise<void>((resolve) => server?.listen(0, '127.0.0.1', resolve))
    const port = (server.address() as AddressInfo).port

    const provider: ModelProvider = {
      id: 'mock',
      name: 'Mock',
      baseUrl: `http://127.0.0.1:${port}/v1`,
      protocol: 'openai-completions',
      auth: 'api-key',
      credential: 'mock',
      models: [{ id: 'mock-model', name: 'Mock model', contextWindow: 8192, maxTokens: 1024 }],
    }

    const models = createModelRuntime([provider], () => 'sk-test-key')
    const model = models.getModel('mock', 'mock-model')

    expect(model).toBeTruthy()

    const stream = models.streamSimple(model!, {
      systemPrompt: 'You are a test.',
      messages: [{ role: 'user', content: 'Hi', timestamp: Date.now() }],
    })

    let text = ''
    let stopReason = ''

    for await (const event of stream) {
      if (event.type === 'text_delta') {
        text += event.delta
      } else if (event.type === 'done') {
        stopReason = event.message.stopReason
      } else if (event.type === 'error') {
        stopReason = event.error.stopReason
      }
    }

    expect(authorized).toBe(true)
    expect(text).toBe('Hello world')
    expect(stopReason).toBe('stop')
  }, 15_000)
})
