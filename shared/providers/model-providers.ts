import type { ChatThinkingLevel } from '../chat/chat.js'
import type {
  ModelDefinition,
  ModelProvider,
  ModelProviderConfig,
  ProviderDraft,
  ProviderThinkingParams,
} from './model-provider-schema.js'
import { isChatThinkingLevel, modelThinkingLevels } from '../chat/chat.js'
import { AppError } from '../core/app-error.js'
import { isRecord } from '../core/guards.js'
import { isCredentialId } from '../credentials/credentials.js'
import { patchJsonFile, readJson, dataPath } from '../storage/json-file.js'
import {
  isModelProviderAuth,
  isModelProviderProtocol,
  thinkingParamLevelValues,
} from './model-provider-schema.js'

// Provider configuration is public: names, endpoints and model ids are meant to be edited, synced
// and shared. The key referenced by `credential` lives in secrets.json and never appears here.
const modelProvidersFileName = 'models.json'

export type ModelProvidersFile = {
  version: 1
  providers: Record<string, ModelProviderConfig>
}

export const modelProvidersFile = () => dataPath(modelProvidersFileName)

const isNonEmptyString = (value: unknown): value is string =>
  typeof value === 'string' && value.trim().length > 0

// Error params are strings, so an invalid value is reported as written rather than as [object Object]
const describe = (value: unknown) =>
  typeof value === 'string' ? value : (JSON.stringify(value) ?? 'unknown')

const parsePositiveInteger = (value: unknown, code: string) => {
  if (value === undefined) {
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

  // Legacy booleans become the levels they imply, so pre-scale configurations keep working; an
  // explicit `thinkingLevels` list wins when both are present.
  if (value.reasoning !== undefined && typeof value.reasoning !== 'boolean') {
    throw new AppError('models.model.reasoningInvalid')
  }

  if (value.maxEffort !== undefined && typeof value.maxEffort !== 'boolean') {
    throw new AppError('models.model.maxEffortInvalid')
  }

  const levels: ChatThinkingLevel[] = []

  if (Array.isArray(value.thinkingLevels)) {
    for (const entry of value.thinkingLevels) {
      if (!isChatThinkingLevel(entry) || entry === 'off') {
        throw new AppError('models.model.thinkingLevelsInvalid', { level: describe(entry) })
      }

      if (!levels.includes(entry)) {
        levels.push(entry)
      }
    }

    levels.sort((a, b) => modelThinkingLevels.indexOf(a) - modelThinkingLevels.indexOf(b))
  } else if (value.reasoning === true) {
    for (const level of modelThinkingLevels) {
      if (level !== 'max' || value.maxEffort === true) {
        levels.push(level)
      }
    }
  }

  return {
    id: value.id.trim(),
    ...(name ? { name } : {}),
    ...(contextWindow !== undefined ? { contextWindow } : {}),
    ...(maxTokens !== undefined ? { maxTokens } : {}),
    ...(levels.length > 0 ? { thinkingLevels: levels } : {}),
  }
}

const parseModels = (value: unknown): ModelDefinition[] => {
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

/** Levels map to JSON objects; anything else cannot be merged into a request body. */
const parseThinkingParams = (value: unknown): ProviderThinkingParams | undefined => {
  if (value === undefined) {
    return undefined
  }

  if (!isRecord(value)) {
    throw new AppError('models.provider.thinkingParamsInvalid')
  }

  const params: ProviderThinkingParams = {}

  for (const [level, entry] of Object.entries(value)) {
    if (!thinkingParamLevelValues.includes(level) || !isRecord(entry)) {
      throw new AppError('models.provider.thinkingParamsInvalid', { level })
    }

    if (Object.keys(entry).length > 0) {
      params[level as keyof ProviderThinkingParams] = entry
    }
  }

  return Object.keys(params).length > 0 ? params : undefined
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

  const protocol = value.protocol

  if (!isModelProviderProtocol(protocol)) {
    throw new AppError('models.provider.protocolUnknown', { protocol: describe(protocol) })
  }

  const auth = value.auth

  if (!isModelProviderAuth(auth)) {
    throw new AppError('models.provider.authUnknown', { auth: describe(auth) })
  }

  if (value.thinkingFormat !== undefined) {
    throw new AppError('models.provider.thinkingFormatRemoved', {
      thinkingFormat: describe(value.thinkingFormat),
    })
  }

  const thinkingParams = parseThinkingParams(value.thinkingParams)

  const candidate = value.credential
  let credential: string | undefined

  if (candidate !== undefined) {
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
    ...(thinkingParams ? { thinkingParams } : {}),
    ...(credential ? { credential } : {}),
  }
}

const parseModelProvidersFile = (value: unknown): ModelProvidersFile => {
  if (!isRecord(value)) {
    throw new AppError('models.file.notObject')
  }

  if (value.version !== 1) {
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
