import type { ModelProviderTestFailure } from '../../shared/providers/model-provider-schema.js'
import { AppError } from '../../shared/core/app-error.js'
import { redactSecrets } from '../../shared/core/redact.js'
import { providerFailureOf } from '../../shared/providers/provider-failure.js'

/** The catalog sentence for each classified failure; a kind with none keeps the provider's own words. */
const failureCodes: Partial<Record<ModelProviderTestFailure, string>> = {
  auth: 'chat.failureAuth',
  quota: 'chat.failureQuota',
  rate: 'chat.failureRate',
  model: 'chat.failureModel',
  endpoint: 'chat.failureEndpoint',
  region: 'chat.failureRegion',
  provider: 'chat.failureProvider',
  network: 'chat.failureNetwork',
}

/**
 * A recognised failure becomes a line saying what to do about it; the provider's own sentence still
 * reaches the log through `detail`. An unrecognised one keeps the raw text, since guessing at a cause
 * is worse than passing on what the provider said.
 */
export const chatFailureOf = (detail: string | undefined, provider: string): string => {
  const text = redactSecrets(detail?.trim() || 'Unknown provider error')
  const kind = providerFailureOf(text)
  const code = kind ? failureCodes[kind] : undefined

  return code
    ? new AppError(code, { provider }, { detail: text }).message
    : new AppError('chat.runFailed', { message: text }, { detail: text }).message
}
