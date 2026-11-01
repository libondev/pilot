import type { ModelProvider } from '../../shared/providers/model-provider-schema.js'
import { AppError } from '../../shared/core/app-error.js'
import { isRecord, messageOf } from '../../shared/core/guards.js'
import { redactSecrets } from '../../shared/core/redact.js'
import { credentialStore, withCredentialErrorAsync } from './credentials.js'

/** A test the user is waiting on does not wait forever. */
const probeTimeoutMs = 10_000

/**
 * Where the protocol lists its models, relative to the base URL the chat request is built from:
 * the OpenAI SDK appends `/chat/completions` to it, the Anthropic SDK `/v1/messages`, and Google's
 * base URL already carries its version segment.
 */
const modelsPath = (provider: ModelProvider) =>
  provider.protocol === 'anthropic-messages' ? '/v1/models' : '/models'

const authHeaders = (provider: ModelProvider, key: string | undefined): Record<string, string> => {
  if (!key) {
    return {}
  }

  switch (provider.protocol) {
    case 'anthropic-messages':
      return { 'x-api-key': key, 'anthropic-version': '2023-06-01' }
    case 'google-generative-ai':
      return { 'x-goog-api-key': key }
    default:
      return { authorization: `Bearer ${key}` }
  }
}

const asJson = (body: string): unknown => {
  try {
    return JSON.parse(body)
  } catch {
    return undefined
  }
}

/** The sentence a provider puts in a rejected response; a gateway in front of it may answer HTML. */
const detailOf = (body: string) => {
  const parsed = asJson(body)

  if (isRecord(parsed)) {
    const error = parsed.error

    if (isRecord(error) && typeof error.message === 'string') {
      return error.message
    }

    if (typeof error === 'string') {
      return error
    }

    for (const field of ['message', 'detail']) {
      if (typeof parsed[field] === 'string') {
        return parsed[field]
      }
    }
  }

  return body.trim()
}

const failureOf = async (response: Response) => {
  const body = await response.text().catch(() => '')
  const detail = redactSecrets(detailOf(body)).slice(0, 300)

  return detail || `${response.status} ${response.statusText}`.trim()
}

/**
 * Checks that the provider answers and accepts the saved key, by asking for its model list. It
 * deliberately sends no chat request: whether a given model works is the provider's own problem,
 * and a failed completion would be billed like a successful one.
 */
export const probeProvider = async (provider: ModelProvider): Promise<void> => {
  const { credentialId } = provider
  const key = credentialId
    ? await withCredentialErrorAsync(() => credentialStore.get(credentialId))
    : undefined

  if (provider.auth === 'api-key' && !key) {
    throw new AppError('models.provider.keyMissing')
  }

  const url = `${provider.baseUrl.replace(/\/+$/, '')}${modelsPath(provider)}`

  const response = await fetch(url, {
    headers: { accept: 'application/json', ...authHeaders(provider, key) },
    signal: AbortSignal.timeout(probeTimeoutMs),
  }).catch((cause: unknown) => {
    throw new AppError(
      cause instanceof Error && cause.name === 'TimeoutError'
        ? 'models.provider.testTimeout'
        : 'models.provider.testFailed',
      { message: redactSecrets(messageOf(cause)) },
    )
  })

  if (!response.ok) {
    throw new AppError('models.provider.testFailed', { message: await failureOf(response) })
  }

  // The list itself is not used; releasing the body closes the connection
  await response.body?.cancel()
}
