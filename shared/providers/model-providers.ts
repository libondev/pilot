import type { ChatThinkingLevel } from '../chat/chat.js'
import type { ModelCostRates, ModelModalities } from './model-catalog.js'
import type {
  ModelDefinition,
  ModelProvider,
  ModelProviderConfig,
  ModelRole,
  ProviderDraft,
  ProviderHeaders,
  ThinkingLevelAliases,
} from './model-provider-schema.js'
import { isChatThinkingLevel, modelThinkingLevels } from '../chat/chat.js'
import { AppError } from '../core/app-error.js'
import { describeValue, isRecord, omitUndefined } from '../core/guards.js'
import { isCredentialId } from '../credentials/credentials.js'
import { dataPath, patchJsonFile, readJson } from '../storage/json-file.js'
import {
  isModelDecisionApi,
  isModelImageApi,
  isModelProviderAuth,
  isModelProviderProtocol,
  isModelRole,
  modelRoles,
  modelUsesContextWindow,
  modelUsesMaxTokens,
} from './model-provider-schema.js'

const modelProvidersFileName = 'providers.json'
export const modelProvidersFile = () => dataPath(modelProvidersFileName)

function fail(code: string, params?: Record<string, string | number>): never {
  throw new AppError(code, params)
}

const parseNonEmptyString = (value: unknown, code: string): string => {
  if (typeof value !== 'string' || !value.trim()) {
    fail(code)
  }

  return value.trim()
}

const parsePositiveInt = (value: unknown, code: string): number | undefined => {
  if (value === undefined) {
    return undefined
  }

  if (typeof value !== 'number' || !Number.isFinite(value) || value < 1) {
    fail(code)
  }

  return Math.floor(value)
}

const parseCostRate = (value: unknown): number => {
  if (value === undefined) {
    return 0
  }

  if (typeof value !== 'number' || !Number.isFinite(value) || value < 0) {
    fail('models.model.costInvalid')
  }

  return value
}

const parseCostRates = (value: unknown): ModelCostRates | undefined => {
  if (value === undefined) {
    return undefined
  }

  if (!isRecord(value)) {
    fail('models.model.costInvalid')
  }

  return {
    input: parseCostRate(value.input),
    output: parseCostRate(value.output),
    cacheRead: parseCostRate(value.cacheRead),
    cacheWrite: parseCostRate(value.cacheWrite),
  }
}

const parseModalityList = (value: unknown, field: string): string[] => {
  if (!Array.isArray(value)) {
    fail('models.model.modalitiesInvalid', { field })
  }

  const list: string[] = []

  for (const entry of value) {
    if (typeof entry !== 'string' || !entry.trim()) {
      fail('models.model.modalitiesInvalid', { field })
    }

    const modality = entry.trim()

    if (!list.includes(modality)) {
      list.push(modality)
    }
  }

  if (list.length === 0) {
    fail('models.model.modalitiesInvalid', { field })
  }

  return list
}

const parseModalities = (value: unknown): ModelModalities | undefined => {
  if (value === undefined) {
    return undefined
  }

  if (!isRecord(value)) {
    fail('models.model.modalitiesInvalid', { field: 'modalities' })
  }

  return {
    input: parseModalityList(value.input, 'input'),
    output: parseModalityList(value.output, 'output'),
  }
}

const parseThinkingLevelAliases = (
  value: unknown,
  levels: readonly ChatThinkingLevel[],
): ThinkingLevelAliases | undefined => {
  if (value === undefined) {
    return undefined
  }

  if (!isRecord(value)) {
    fail('models.model.thinkingLevelAliasesInvalid', { level: describeValue(value) })
  }

  const aliases: ThinkingLevelAliases = {}

  for (const [level, entry] of Object.entries(value as Record<string, unknown>)) {
    if (!isChatThinkingLevel(level) || !levels.includes(level) || !isRecord(entry)) {
      fail('models.model.thinkingLevelAliasesInvalid', { level })
    }

    const r = entry as Record<string, unknown>
    const label = typeof r.label === 'string' ? r.label.trim() : ''
    const wire = typeof r.wire === 'string' ? r.wire.trim() : ''

    if (label || wire) {
      aliases[level as ChatThinkingLevel] = omitUndefined({
        label: label || undefined,
        wire: wire || undefined,
      })
    }
  }

  return Object.keys(aliases).length > 0 ? aliases : undefined
}

const parseModel = (value: unknown): ModelDefinition => {
  if (!isRecord(value)) {
    fail('models.model.idRequired')
  }

  const r = value
  const id = parseNonEmptyString(r.id, 'models.model.idRequired')
  const name = typeof r.name === 'string' ? r.name.trim() : ''
  let roles: ModelRole[] = []

  if (r.roles !== undefined) {
    if (!Array.isArray(r.roles) || r.roles.length === 0) {
      fail('models.model.rolesInvalid', { role: describeValue(r.roles) })
    }

    for (const entry of r.roles) {
      if (!isModelRole(entry)) {
        fail('models.model.rolesInvalid', { role: describeValue(entry) })
      }

      if (!roles.includes(entry)) {
        roles.push(entry)
      }
    }

    roles = modelRoles.filter((role) => roles.includes(role))
  }

  // The default chat-only shape stays implicit; only extra roles need storing.
  const storedRoles = roles.some((role) => role !== 'chat') ? roles : undefined
  const roleView = { roles: storedRoles }
  const usesContextWindow = modelUsesContextWindow(roleView)
  const usesMaxTokens = modelUsesMaxTokens(roleView)

  const levels: ChatThinkingLevel[] = []

  if (Array.isArray(r.thinkingLevels)) {
    for (const entry of r.thinkingLevels) {
      if (!isChatThinkingLevel(entry)) {
        fail('models.model.thinkingLevelsInvalid', { level: describeValue(entry) })
      }

      if (!levels.includes(entry)) {
        levels.push(entry)
      }
    }

    levels.sort((a, b) => modelThinkingLevels.indexOf(a) - modelThinkingLevels.indexOf(b))
  }

  const declaredDefault =
    typeof r.defaultThinkingLevel === 'string' && isChatThinkingLevel(r.defaultThinkingLevel)
      ? r.defaultThinkingLevel
      : undefined

  return omitUndefined({
    id,
    name: name || undefined,
    roles: storedRoles,
    imageApi: isModelImageApi(r.imageApi) ? r.imageApi : undefined,
    decisionApi: isModelDecisionApi(r.decisionApi) ? r.decisionApi : undefined,
    contextWindow: usesContextWindow
      ? parsePositiveInt(r.contextWindow, 'models.model.contextWindowInvalid')
      : undefined,
    maxTokens: usesMaxTokens
      ? parsePositiveInt(r.maxTokens, 'models.model.maxTokensInvalid')
      : undefined,
    cost: parseCostRates(r.cost),
    thinkingLevels: levels.length > 0 ? levels : undefined,
    thinkingLevelAliases: parseThinkingLevelAliases(r.thinkingLevelAliases, levels),
    defaultThinkingLevel:
      declaredDefault && levels.includes(declaredDefault) ? declaredDefault : undefined,
    modalities: parseModalities(r.modalities),
  })
}

const parseModels = (value: unknown): ModelDefinition[] => {
  if (!Array.isArray(value)) {
    fail('models.list.notArray')
  }

  const models = value.map(parseModel)
  const ids = new Set<string>()

  for (const model of models) {
    if (ids.has(model.id)) {
      fail('models.model.idDuplicate', { id: model.id })
    }

    ids.add(model.id)
  }

  return models
}

/** RFC 9110 token: the only header names a fetch implementation takes without quoting. */
const headerNamePattern = /^[!#$%&'*+\-.^_`|~0-9A-Za-z]+$/

export const parseProviderHeaders = (value: unknown): ProviderHeaders | undefined => {
  if (value === undefined) {
    return undefined
  }

  if (!isRecord(value)) {
    fail('models.provider.headersInvalid')
  }

  const headers: ProviderHeaders = {}

  for (const [name, entry] of Object.entries(value)) {
    const key = name.trim()

    if (!key) {
      fail('models.provider.headersInvalid')
    }

    if (!headerNamePattern.test(key)) {
      fail('models.provider.headerNameInvalid', { name: key })
    }

    if (typeof entry !== 'string') {
      fail('models.provider.headerValueInvalid', { name: key })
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

const parseWebsite = (value: unknown): string | undefined => {
  if (value === undefined || value === null) {
    return undefined
  }

  if (typeof value !== 'string') {
    fail('models.provider.websiteInvalid', { url: describeValue(value) })
  }

  const text = value.trim()

  if (!text) {
    return undefined
  }

  const candidate = text.includes('://') ? text : `https://${text}`

  try {
    const url = new URL(candidate)

    if (url.protocol === 'http:' || url.protocol === 'https:') {
      return candidate
    }
  } catch {
    // Falls through to the same coded failure as a wrong scheme.
  }

  fail('models.provider.websiteInvalid', { url: text })
}

export const parseEndpoint = (value: Record<string, unknown>) => {
  const baseUrl = parseNonEmptyString(value.baseUrl, 'models.provider.baseUrlRequired')

  if (!/^https?:\/\//i.test(baseUrl)) {
    fail('models.provider.baseUrlScheme', { url: baseUrl })
  }

  if (!isModelProviderProtocol(value.protocol)) {
    fail('models.provider.protocolUnknown', { protocol: describeValue(value.protocol) })
  }

  if (!isModelProviderAuth(value.auth)) {
    throw new AppError('models.provider.authUnknown', { auth: describeValue(value.auth) })
  }

  return { baseUrl, protocol: value.protocol, auth: value.auth }
}

const parseProvider = (value: unknown): ModelProviderConfig => {
  if (!isRecord(value)) {
    fail('models.provider.notObject')
  }

  const r = value
  const name = parseNonEmptyString(r.name, 'models.provider.nameRequired')
  const { baseUrl, protocol, auth } = parseEndpoint(r)

  if (r.imageApi !== undefined && !isModelImageApi(r.imageApi)) {
    fail('models.provider.imageApiUnknown', { api: describeValue(r.imageApi) })
  }

  if (r.decisionApi !== undefined && !isModelDecisionApi(r.decisionApi)) {
    fail('models.provider.decisionApiUnknown', { api: describeValue(r.decisionApi) })
  }

  if (r.disabled !== undefined && typeof r.disabled !== 'boolean') {
    fail('models.provider.disabledInvalid')
  }

  if (r.credentialId !== undefined && !isCredentialId(r.credentialId)) {
    fail('models.provider.credentialInvalid')
  }

  return omitUndefined({
    name,
    baseUrl,
    protocol,
    auth,
    models: parseModels(r.models),
    imageApi: r.imageApi as ModelProviderConfig['imageApi'],
    decisionApi: r.decisionApi as ModelProviderConfig['decisionApi'],
    headers: parseProviderHeaders(r.headers),
    website: parseWebsite(r.website),
    credentialId: r.credentialId as string | undefined,
    disabled: r.disabled === true ? true : undefined,
  })
}

const parseProvidersFile = (value: unknown) => {
  if (!isRecord(value)) {
    fail('models.file.notObject')
  }

  if (value.version !== 1) {
    fail('models.file.unsupportedVersion')
  }

  if (!isRecord(value.providers)) {
    fail('models.file.providersMissing')
  }

  const providers: Record<string, ModelProviderConfig> = {}

  for (const [id, config] of Object.entries(value.providers)) {
    if (!isCredentialId(id)) {
      fail('models.file.providerIdInvalid', { id: String(id) })
    }

    providers[id] = parseProvider(config)
  }

  return { version: 1 as const, providers }
}

export const parseProviderDraft = (value: unknown): ProviderDraft => {
  if (!isRecord(value)) {
    fail('models.draft.notObject')
  }

  const config = parseProvider(value)
  let id: string | undefined

  if (value.id !== undefined && value.id !== null && value.id !== '') {
    if (!isCredentialId(value.id)) {
      fail('models.draft.idInvalid')
    }

    id = value.id as string
  }

  const apiKey = typeof value.apiKey === 'string' ? value.apiKey.trim() : ''
  const removeApiKey = value.removeApiKey === true

  if (apiKey && removeApiKey) {
    fail('models.draft.keyConflict')
  }

  if (config.auth === 'none' && apiKey) {
    fail('models.draft.keyForbidden')
  }

  const { credentialId: _ignored, ...draftConfig } = config

  return omitUndefined({
    id,
    ...draftConfig,
    apiKey: apiKey || undefined,
    removeApiKey: removeApiKey || undefined,
  })
}

export const readModelProviders = (): ModelProvider[] => {
  const value = readJson<unknown>(modelProvidersFile())

  if (value === undefined) {
    return []
  }

  return Object.entries(parseProvidersFile(value).providers).map(([id, config]) => ({
    id,
    ...config,
  }))
}

export const saveModelProvider = (provider: ModelProvider) => {
  const { id, ...config } = provider

  patchJsonFile(modelProvidersFile(), [
    [['version'], 1],
    [['providers', id], config],
  ])
}

export const setModelProviderDisabled = (provider: ModelProvider, disabled: boolean) => {
  const { disabled: _stored, ...rest } = provider

  saveModelProvider(disabled ? { ...rest, disabled: true } : rest)
}

export const deleteModelProvider = (id: string) => {
  patchJsonFile(modelProvidersFile(), [[['providers', id], undefined]])
}

const slugify = (name: string) =>
  name
    .normalize('NFKD')
    .toLowerCase()
    .replace(/[^a-z0-9._-]+/g, '-')
    .replace(/^[._-]+|[._-]+$/g, '')
    .slice(0, 48)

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
