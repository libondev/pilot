import type {
  ModelDefinition,
  ModelProvider,
  ModelProviderConfig,
  ProviderDraft,
} from './model-provider-schema.js'
import { AppError } from './app-error.js'
import { isCredentialId } from './credentials.js'
import {
  defaultProviderAuth,
  defaultProviderProtocol,
  isModelProviderAuth,
  normalizeProviderProtocol,
} from './model-provider-schema.js'
import { patchJsonFile, readJson, settingsPath } from './settings-file.js'

export type {
  ModelDefinition,
  ModelProvider,
  ModelProviderAuth,
  ModelProviderConfig,
  ModelProviderProtocol,
  ModelProvidersState,
  ProviderDraft,
} from './model-provider-schema.js'
export {
  defaultProviderAuth,
  defaultProviderProtocol,
  isModelProviderAuth,
  isModelProviderProtocol,
  legacyProviderProtocols,
  normalizeProviderProtocol,
  providerAuthValues,
  providerProtocols,
} from './model-provider-schema.js'

// Provider configuration is public: names, endpoints and model ids are meant to be edited, synced
// and shared. The key referenced by `credential` lives in secrets.json and never appears here.
export const modelProvidersFileName = 'models.json'

export type ModelProvidersFile = {
  version: 1
  providers: Record<string, ModelProviderConfig>
}

export const modelProvidersFile = () => settingsPath(modelProvidersFileName)

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value)

const isNonEmptyString = (value: unknown): value is string =>
  typeof value === 'string' && value.trim().length > 0

const parsePositiveInteger = (value: unknown, code: string) => {
  if (value === undefined || value === null) {
    return undefined
  }

  if (typeof value !== 'number' || !Number.isFinite(value) || value < 1) {
    throw new AppError(code)
  }

  return Math.floor(value)
}

const parseModel = (value: unknown): ModelDefinition => {
  if (!isRecord(value) || !isNonEmptyString(value.id)) {
    throw new AppError('models.model.idRequired')
  }

  const name = typeof value.name === 'string' ? value.name.trim() : ''
  const contextWindow = parsePositiveInteger(
    value.contextWindow,
    'models.model.contextWindowInvalid',
  )
  const maxTokens = parsePositiveInteger(value.maxTokens, 'models.model.maxTokensInvalid')

  if (value.reasoning !== undefined && typeof value.reasoning !== 'boolean') {
    throw new AppError('models.model.reasoningInvalid')
  }

  return {
    id: value.id.trim(),
    ...(name ? { name } : {}),
    ...(contextWindow !== undefined ? { contextWindow } : {}),
    ...(maxTokens !== undefined ? { maxTokens } : {}),
    ...(value.reasoning !== undefined ? { reasoning: value.reasoning } : {}),
  }
}

const parseModels = (value: unknown): ModelDefinition[] => {
  if (value === undefined) {
    return []
  }

  if (!Array.isArray(value)) {
    throw new AppError('models.list.notArray')
  }

  const models = value.map(parseModel)
  const ids = new Set<string>()

  for (const model of models) {
    if (ids.has(model.id)) {
      throw new AppError('models.model.idDuplicate', { id: model.id })
    }

    ids.add(model.id)
  }

  return models
}

const parseProvider = (value: unknown): ModelProviderConfig => {
  if (!isRecord(value)) {
    throw new AppError('models.provider.notObject')
  }

  if (!isNonEmptyString(value.name)) {
    throw new AppError('models.provider.nameRequired')
  }

  if (!isNonEmptyString(value.baseUrl)) {
    throw new AppError('models.provider.baseUrlRequired')
  }

  const baseUrl = value.baseUrl.trim()

  if (!/^https?:\/\//i.test(baseUrl)) {
    throw new AppError('models.provider.baseUrlScheme', { url: baseUrl })
  }

  const protocol = normalizeProviderProtocol(
    value.protocol === undefined ? defaultProviderProtocol : value.protocol,
  )

  if (!protocol) {
    throw new AppError('models.provider.protocolUnknown', {
      protocol:
        typeof value.protocol === 'string'
          ? value.protocol
          : (JSON.stringify(value.protocol) ?? 'unknown'),
    })
  }

  const auth = value.auth === undefined ? defaultProviderAuth : value.auth

  if (!isModelProviderAuth(auth)) {
    throw new AppError('models.provider.authUnknown', {
      auth: typeof auth === 'string' ? auth : (JSON.stringify(auth) ?? 'unknown'),
    })
  }

  const candidate = value.credential
  let credential: string | undefined

  if (typeof candidate === 'string' && candidate.length > 0) {
    if (!isCredentialId(candidate)) {
      throw new AppError('models.provider.credentialInvalid')
    }

    credential = candidate
  }

  return {
    name: value.name.trim(),
    baseUrl,
    protocol,
    auth,
    models: parseModels(value.models),
    ...(credential ? { credential } : {}),
  }
}

export const parseModelProvidersFile = (value: unknown): ModelProvidersFile => {
  if (!isRecord(value)) {
    throw new AppError('models.file.notObject')
  }

  if (value.version !== undefined && value.version !== 1) {
    throw new AppError('models.file.unsupportedVersion')
  }

  if (!isRecord(value.providers)) {
    throw new AppError('models.file.providersMissing')
  }

  const providers: Record<string, ModelProviderConfig> = {}

  for (const [id, config] of Object.entries(value.providers)) {
    if (!isCredentialId(id)) {
      throw new AppError('models.file.providerIdInvalid', { id: String(id) })
    }

    providers[id] = parseProvider(config)
  }

  return { version: 1, providers }
}

export const readModelProviders = (): ModelProvider[] => {
  const value = readJson<unknown>(modelProvidersFile())

  if (value === undefined) {
    return []
  }

  return Object.entries(parseModelProvidersFile(value).providers).map(([id, config]) => ({
    id,
    ...config,
  }))
}

export const saveModelProvider = (provider: ModelProvider) => {
  const { id, ...config } = provider

  // Patch the provider instead of rewriting the file: another provider, or a comment the user added
  // by hand, must survive an edit made in the app.
  patchJsonFile(modelProvidersFile(), [
    [['version'], 1],
    [['providers', id], config],
  ])
}

export const deleteModelProvider = (id: string) => {
  patchJsonFile(modelProvidersFile(), [[['providers', id], undefined]])
}

export const parseProviderDraft = (value: unknown): ProviderDraft => {
  if (!isRecord(value)) {
    throw new AppError('models.draft.notObject')
  }

  const config = parseProvider(value)

  if (config.models.length === 0) {
    throw new AppError('models.draft.modelsRequired')
  }

  let id: string | undefined

  if (value.id !== undefined && value.id !== null && value.id !== '') {
    if (!isCredentialId(value.id)) {
      throw new AppError('models.draft.idInvalid')
    }

    id = value.id
  }

  const apiKey = typeof value.apiKey === 'string' ? value.apiKey.trim() : ''
  const removeApiKey = value.removeApiKey === true

  if (apiKey && removeApiKey) {
    throw new AppError('models.draft.keyConflict')
  }

  if (config.auth === 'none' && apiKey) {
    throw new AppError('models.draft.keyForbidden')
  }

  return {
    ...(id ? { id } : {}),
    ...config,
    ...(apiKey ? { apiKey } : {}),
    ...(removeApiKey ? { removeApiKey: true } : {}),
  }
}

const slugify = (name: string) =>
  name
    .normalize('NFKD')
    .toLowerCase()
    .replace(/[^a-z0-9._-]+/g, '-')
    .replace(/^[._-]+|[._-]+$/g, '')
    .slice(0, 48)

/** Stable, human-readable id derived from the name; later renames keep the id so references survive. */
export const createProviderId = (name: string, existing: Iterable<string>) => {
  const base = slugify(name) || 'provider'
  const taken = new Set(existing)

  if (!taken.has(base)) {
    return base
  }

  for (let index = 2; ; index += 1) {
    const candidate = `${base}-${index}`

    if (!taken.has(candidate)) {
      return candidate
    }
  }
}
