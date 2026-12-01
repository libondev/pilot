import type { ChatThinkingLevel } from '../chat/chat.js'
import type { ModelCostRates, ModelModalities } from './model-catalog.js'
import type {
  ModelDefinition,
  ModelProvider,
  ModelProviderConfig,
  ProviderDraft,
  ProviderHeaders,
  ProviderThinkingParams,
  ThinkingLevelAliases,
} from './model-provider-schema.js'
import { isChatThinkingLevel, modelThinkingLevels } from '../chat/chat.js'
import { AppError } from '../core/app-error.js'
import { describeValue, isRecord } from '../core/guards.js'
import { isCredentialId } from '../credentials/credentials.js'
import { patchJsonFile, readJson, dataPath } from '../storage/json-file.js'
import {
  isModelImageApi,
  isModelImageSize,
  isModelProviderAuth,
  isModelProviderProtocol,
  thinkingParamLevelValues,
} from './model-provider-schema.js'

// Provider configuration is public: names, endpoints and model ids are meant to be edited, synced
// and shared. The key referenced by `credentialId` lives in secrets.json and never appears here.
const modelProvidersFileName = 'providers.json'

export type ModelProvidersFile = {
  version: 1
  providers: Record<string, ModelProviderConfig>
}

export const modelProvidersFile = () => dataPath(modelProvidersFileName)

const isNonEmptyString = (value: unknown): value is string =>
  typeof value === 'string' && value.trim().length > 0

const parsePositiveInteger = (value: unknown, code: string) => {
  if (value === undefined) {
    return undefined
  }

  if (typeof value !== 'number' || !Number.isFinite(value) || value < 1) {
    throw new AppError(code)
  }

  return Math.floor(value)
}

/** Aliases are read after the level list, so an undeclared stop could never be reached. */
const parseThinkingLevelAliases = (
  value: unknown,
  levels: readonly ChatThinkingLevel[],
): ThinkingLevelAliases | undefined => {
  if (value === undefined) {
    return undefined
  }

  if (!isRecord(value)) {
    throw new AppError('models.model.thinkingLevelAliasesInvalid', { level: describeValue(value) })
  }

  const aliases: ThinkingLevelAliases = {}

  for (const [level, entry] of Object.entries(value)) {
    if (!isChatThinkingLevel(level) || !levels.includes(level) || !isRecord(entry)) {
      throw new AppError('models.model.thinkingLevelAliasesInvalid', { level })
    }

    const label = typeof entry.label === 'string' ? entry.label.trim() : ''
    const wire = typeof entry.wire === 'string' ? entry.wire.trim() : ''

    if (label || wire) {
      aliases[level] = { ...(label ? { label } : {}), ...(wire ? { wire } : {}) }
    }
  }

  return Object.keys(aliases).length > 0 ? aliases : undefined
}

/** A half-written modality pair would leave the runtime guessing, so both lists have to be there. */
const parseModalityList = (value: unknown, field: string): string[] => {
  if (!Array.isArray(value)) {
    throw new AppError('models.model.modalitiesInvalid', { field })
  }

  const list: string[] = []

  for (const entry of value) {
    if (typeof entry !== 'string' || !entry.trim()) {
      throw new AppError('models.model.modalitiesInvalid', { field })
    }

    const modality = entry.trim()

    if (!list.includes(modality)) {
      list.push(modality)
    }
  }

  if (list.length === 0) {
    throw new AppError('models.model.modalitiesInvalid', { field })
  }

  return list
}

/** USD per million tokens; a missing cache rate is zero, a negative one is rejected. */
const parseCostRates = (value: unknown): ModelCostRates | undefined => {
  if (value === undefined) {
    return undefined
  }

  if (!isRecord(value)) {
    throw new AppError('models.model.costInvalid')
  }

  const rateOf = (field: keyof ModelCostRates) => {
    const rate = value[field]

    if (rate === undefined) {
      return 0
    }

    if (typeof rate !== 'number' || !Number.isFinite(rate) || rate < 0) {
      throw new AppError('models.model.costInvalid')
    }

    return rate
  }

  const image = value.imageOutput

  // Absent keeps image output at the text rate; zero is a rate the user chose
  if (image !== undefined && (typeof image !== 'number' || !Number.isFinite(image) || image < 0)) {
    throw new AppError('models.model.costInvalid')
  }

  return {
    input: rateOf('input'),
    output: rateOf('output'),
    cacheRead: rateOf('cacheRead'),
    cacheWrite: rateOf('cacheWrite'),
    ...(image !== undefined ? { imageOutput: image } : {}),
  }
}

/** Stored as the catalog publishes it; the runtime projects the input list onto what a request carries. */
const parseModalities = (value: unknown): ModelModalities | undefined => {
  if (value === undefined) {
    return undefined
  }

  if (!isRecord(value)) {
    throw new AppError('models.model.modalitiesInvalid', { field: 'modalities' })
  }

  return {
    input: parseModalityList(value.input, 'input'),
    output: parseModalityList(value.output, 'output'),
  }
}

/** Lower-cased and deduped, so the adapter compares one spelling. An empty list is the same as absent. */
const parseImageSizes = (value: unknown): string[] | undefined => {
  if (value === undefined) {
    return undefined
  }

  if (!Array.isArray(value)) {
    throw new AppError('models.model.imageSizesInvalid')
  }

  const sizes = value.map((entry) => {
    const size = typeof entry === 'string' ? entry.trim().toLowerCase() : ''

    if (!isModelImageSize(size)) {
      throw new AppError('models.model.imageSizesInvalid')
    }

    return size
  })

  return sizes.length > 0 ? [...new Set(sizes)] : undefined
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

  // Legacy booleans become the levels they imply; an explicit `thinkingLevels` list wins.
  if (value.reasoning !== undefined && typeof value.reasoning !== 'boolean') {
    throw new AppError('models.model.reasoningInvalid')
  }

  if (value.maxEffort !== undefined && typeof value.maxEffort !== 'boolean') {
    throw new AppError('models.model.maxEffortInvalid')
  }

  const levels: ChatThinkingLevel[] = []

  if (Array.isArray(value.thinkingLevels)) {
    for (const entry of value.thinkingLevels) {
      // `off` is a stop of its own: a list that carries it says the endpoint accepts being
      // switched off, which is what puts that stop in the chat's effort slider
      if (!isChatThinkingLevel(entry)) {
        throw new AppError('models.model.thinkingLevelsInvalid', { level: describeValue(entry) })
      }

      if (!levels.includes(entry)) {
        levels.push(entry)
      }
    }

    levels.sort((a, b) => modelThinkingLevels.indexOf(a) - modelThinkingLevels.indexOf(b))
  } else if (value.reasoning === true) {
    // The legacy boolean says "can think" without saying it can be switched off, and predates the
    // tiers either side of the middle of the scale
    for (const level of modelThinkingLevels) {
      if (level !== 'off' && level !== 'minimal' && (level !== 'max' || value.maxEffort === true)) {
        levels.push(level)
      }
    }
  }

  const thinkingLevelAliases = parseThinkingLevelAliases(value.thinkingLevelAliases, levels)
  const cost = parseCostRates(value.cost)
  const modalities = parseModalities(value.modalities)
  const imageSizes = parseImageSizes(value.imageSizes)

  return {
    id: value.id.trim(),
    ...(name ? { name } : {}),
    ...(value.type === 'image' ? { type: 'image' as const } : {}),
    ...(isModelImageApi(value.imageApi) ? { imageApi: value.imageApi } : {}),
    ...(imageSizes ? { imageSizes } : {}),
    ...(contextWindow !== undefined ? { contextWindow } : {}),
    ...(maxTokens !== undefined ? { maxTokens } : {}),
    ...(cost ? { cost } : {}),
    ...(levels.length > 0 ? { thinkingLevels: levels } : {}),
    ...(thinkingLevelAliases ? { thinkingLevelAliases } : {}),
    ...(modalities ? { modalities } : {}),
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

/** RFC 9110 token: the only header names a fetch implementation takes without quoting. */
const headerNamePattern = /^[!#$%&'*+\-.^_`|~0-9A-Za-z]+$/

/** Names have no case, so a second spelling replaces the first; the last one wins. */
const parseProviderHeaders = (value: unknown): ProviderHeaders | undefined => {
  if (value === undefined) {
    return undefined
  }

  if (!isRecord(value)) {
    throw new AppError('models.provider.headersInvalid')
  }

  const headers: ProviderHeaders = {}

  for (const [name, entry] of Object.entries(value)) {
    const key = name.trim()

    if (!key) {
      throw new AppError('models.provider.headersInvalid')
    }

    if (!headerNamePattern.test(key)) {
      throw new AppError('models.provider.headerNameInvalid', { name: key })
    }

    if (typeof entry !== 'string') {
      throw new AppError('models.provider.headerValueInvalid', { name: key })
    }

    for (const existing of Object.keys(headers)) {
      if (existing.toLowerCase() === key.toLowerCase()) {
        delete headers[existing]
      }
    }

    headers[key] = entry.trim()
  }

  return Object.keys(headers).length > 0 ? headers : undefined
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
    throw new AppError('models.provider.protocolUnknown', { protocol: describeValue(protocol) })
  }

  const auth = value.auth

  if (!isModelProviderAuth(auth)) {
    throw new AppError('models.provider.authUnknown', { auth: describeValue(auth) })
  }

  if (value.thinkingFormat !== undefined) {
    throw new AppError('models.provider.thinkingFormatRemoved', undefined, {
      detail: `thinkingFormat: ${describeValue(value.thinkingFormat)}`,
    })
  }

  const thinkingParams = parseThinkingParams(value.thinkingParams)
  const headers = parseProviderHeaders(value.headers)
  const imageApi = value.imageApi

  if (imageApi !== undefined && !isModelImageApi(imageApi)) {
    throw new AppError('models.provider.imageApiUnknown', { api: describeValue(imageApi) })
  }

  if (value.disabled !== undefined && typeof value.disabled !== 'boolean') {
    throw new AppError('models.provider.disabledInvalid')
  }

  const candidate = value.credentialId
  let credentialId: string | undefined

  if (candidate !== undefined) {
    if (!isCredentialId(candidate)) {
      throw new AppError('models.provider.credentialInvalid')
    }

    credentialId = candidate
  }

  return {
    name: value.name.trim(),
    baseUrl,
    protocol,
    auth,
    models: parseModels(value.models),
    ...(thinkingParams ? { thinkingParams } : {}),
    ...(imageApi ? { imageApi } : {}),
    ...(headers ? { headers } : {}),
    ...(credentialId ? { credentialId } : {}),
    // Only `true` is stored: enabling a provider removes the field instead of writing `false`
    ...(value.disabled === true ? { disabled: true } : {}),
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

  // Patch rather than rewrite: another provider, or a comment the user added, must survive an edit.
  patchJsonFile(modelProvidersFile(), [
    [['version'], 1],
    [['providers', id], config],
  ])
}

/** Flips one provider without touching the rest, so a switch cannot fail on an untouched field. */
export const setModelProviderDisabled = (provider: ModelProvider, disabled: boolean) => {
  const { disabled: _stored, ...rest } = provider

  saveModelProvider(disabled ? { ...rest, disabled: true } : rest)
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

  // A draft never carries the entry a key lives under, so a form cannot move a stored key
  const { credentialId: _ignored, ...draftConfig } = config

  return {
    ...(id ? { id } : {}),
    ...draftConfig,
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
