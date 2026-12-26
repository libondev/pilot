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
import { z } from 'zod'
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
} from './model-provider-schema.js'

const modelProvidersFileName = 'providers.json'
export const modelProvidersFile = () => dataPath(modelProvidersFileName)

function fail(code: string, params?: Record<string, string | number>): never {
  throw new AppError(code, params)
}

const nonEmptyStringSchema = (code: string) =>
  z.unknown().transform((v) => {
    if (typeof v !== 'string' || !v.trim()) {
      fail(code)
    }

    return (v as string).trim()
  })

const positiveIntSchema = (code: string) =>
  z
    .unknown()
    .optional()
    .transform((v) => {
      if (v === undefined) {
        return undefined
      }

      if (typeof v !== 'number' || !Number.isFinite(v) || v < 1) {
        fail(code)
      }

      return Math.floor(v as number)
    })

const costRateSchema = z
  .unknown()
  .optional()
  .transform((v) => {
    if (v === undefined) {
      return 0
    }

    if (typeof v !== 'number' || !Number.isFinite(v) || v < 0) {
      fail('models.model.costInvalid')
    }

    return v as number
  })

const costRatesSchema: z.ZodType<ModelCostRates | undefined> = z
  .unknown()
  .optional()
  .transform((v) => {
    if (v === undefined) {
      return undefined
    }

    if (!isRecord(v)) {
      fail('models.model.costInvalid')
    }

    const r = v as Record<string, unknown>

    return {
      input: costRateSchema.parse(r.input),
      output: costRateSchema.parse(r.output),
      cacheRead: costRateSchema.parse(r.cacheRead),
      cacheWrite: costRateSchema.parse(r.cacheWrite),
    }
  })

const modalityListSchema = (field: string) =>
  z.unknown().transform((v): string[] => {
    if (!Array.isArray(v)) {
      fail('models.model.modalitiesInvalid', { field })
    }

    const list: string[] = []

    for (const entry of v as unknown[]) {
      if (typeof entry !== 'string' || !entry.trim()) {
        fail('models.model.modalitiesInvalid', { field })
      }

      const modality = (entry as string).trim()

      if (!list.includes(modality)) {
        list.push(modality)
      }
    }

    if (list.length === 0) {
      fail('models.model.modalitiesInvalid', { field })
    }

    return list
  })

const modalitiesSchema: z.ZodType<ModelModalities | undefined> = z
  .unknown()
  .optional()
  .transform((v) => {
    if (v === undefined) {
      return undefined
    }

    if (!isRecord(v)) {
      fail('models.model.modalitiesInvalid', { field: 'modalities' })
    }

    const r = v as Record<string, unknown>

    return {
      input: modalityListSchema('input').parse(r.input),
      output: modalityListSchema('output').parse(r.output),
    }
  })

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

const modelSchema: z.ZodType<ModelDefinition> = z.unknown().transform((v) => {
  if (!isRecord(v)) {
    fail('models.model.idRequired')
  }

  const r = v as Record<string, unknown>
  const id = nonEmptyStringSchema('models.model.idRequired').parse(r.id)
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
  const effectiveRoles = roles.length > 0 ? roles : (['chat'] as const)
  const usesContextWindow = effectiveRoles.some((role) => role === 'chat' || role === 'decision')
  const usesMaxTokens = effectiveRoles.includes('chat')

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
      ? positiveIntSchema('models.model.contextWindowInvalid').parse(r.contextWindow)
      : undefined,
    maxTokens: usesMaxTokens
      ? positiveIntSchema('models.model.maxTokensInvalid').parse(r.maxTokens)
      : undefined,
    cost: costRatesSchema.parse(r.cost),
    thinkingLevels: levels.length > 0 ? levels : undefined,
    thinkingLevelAliases: parseThinkingLevelAliases(r.thinkingLevelAliases, levels),
    defaultThinkingLevel:
      declaredDefault && levels.includes(declaredDefault) ? declaredDefault : undefined,
    modalities: modalitiesSchema.parse(r.modalities),
  })
})

const modelsSchema = z.unknown().transform((v): ModelDefinition[] => {
  if (!Array.isArray(v)) {
    fail('models.list.notArray')
  }

  const models = (v as unknown[]).map((entry) => modelSchema.parse(entry))
  const ids = new Set<string>()

  for (const model of models) {
    if (ids.has(model.id)) {
      fail('models.model.idDuplicate', { id: model.id })
    }

    ids.add(model.id)
  }

  return models
})

/** RFC 9110 token: the only header names a fetch implementation takes without quoting. */
const headerNamePattern = /^[!#$%&'*+\-.^_`|~0-9A-Za-z]+$/

const headersSchema: z.ZodType<ProviderHeaders | undefined> = z
  .unknown()
  .optional()
  .transform((v) => {
    if (v === undefined) {
      return undefined
    }

    if (!isRecord(v)) {
      fail('models.provider.headersInvalid')
    }

    const headers: ProviderHeaders = {}

    for (const [name, entry] of Object.entries(v as Record<string, unknown>)) {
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

      headers[key] = (entry as string).trim()
    }

    return Object.keys(headers).length > 0 ? headers : undefined
  })

export const parseProviderHeaders = (value: unknown): ProviderHeaders | undefined =>
  headersSchema.parse(value)

const websiteSchema = z.unknown().transform((v) => {
  if (v === undefined || v === null) {
    return undefined
  }

  if (typeof v !== 'string') {
    fail('models.provider.websiteInvalid', { url: describeValue(v) })
  }

  const text = v.trim()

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
})

const endpointSchema = z.unknown().transform((v) => {
  const r = v as Record<string, unknown>
  const baseUrl = nonEmptyStringSchema('models.provider.baseUrlRequired').parse(r.baseUrl)

  if (!/^https?:\/\//i.test(baseUrl)) {
    fail('models.provider.baseUrlScheme', { url: baseUrl })
  }

  if (!isModelProviderProtocol(r.protocol)) {
    throw new AppError('models.provider.protocolUnknown', { protocol: describeValue(r.protocol) })
  }

  if (!isModelProviderAuth(r.auth)) {
    throw new AppError('models.provider.authUnknown', { auth: describeValue(r.auth) })
  }

  return { baseUrl, protocol: r.protocol, auth: r.auth }
})

export const parseEndpoint = (value: Record<string, unknown>) => endpointSchema.parse(value)

const providerSchema: z.ZodType<ModelProviderConfig> = z.unknown().transform((v) => {
  if (!isRecord(v)) {
    fail('models.provider.notObject')
  }

  const r = v as Record<string, unknown>
  const name = nonEmptyStringSchema('models.provider.nameRequired').parse(r.name)
  const { baseUrl, protocol, auth } = endpointSchema.parse(r)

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
    models: modelsSchema.parse(r.models),
    imageApi: r.imageApi as ModelProviderConfig['imageApi'],
    decisionApi: r.decisionApi as ModelProviderConfig['decisionApi'],
    headers: headersSchema.parse(r.headers),
    website: websiteSchema.parse(r.website),
    credentialId: r.credentialId as string | undefined,
    disabled: r.disabled === true ? true : undefined,
  })
})

const providersFileSchema = z.unknown().transform((v) => {
  if (!isRecord(v)) {
    fail('models.file.notObject')
  }

  const r = v as Record<string, unknown>

  if (r.version !== 1) {
    fail('models.file.unsupportedVersion')
  }

  if (!isRecord(r.providers)) {
    fail('models.file.providersMissing')
  }

  const providers: Record<string, ModelProviderConfig> = {}

  for (const [id, config] of Object.entries(r.providers as Record<string, unknown>)) {
    if (!isCredentialId(id)) {
      fail('models.file.providerIdInvalid', { id: String(id) })
    }

    providers[id] = providerSchema.parse(config)
  }

  return { version: 1 as const, providers }
})

const draftSchema: z.ZodType<ProviderDraft> = z.unknown().transform((v) => {
  if (!isRecord(v)) {
    fail('models.draft.notObject')
  }

  const r = v as Record<string, unknown>
  const config = providerSchema.parse(r)
  let id: string | undefined

  if (r.id !== undefined && r.id !== null && r.id !== '') {
    if (!isCredentialId(r.id)) {
      fail('models.draft.idInvalid')
    }

    id = r.id as string
  }

  const apiKey = typeof r.apiKey === 'string' ? r.apiKey.trim() : ''
  const removeApiKey = r.removeApiKey === true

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
})

export const readModelProviders = (): ModelProvider[] => {
  const value = readJson<unknown>(modelProvidersFile())

  if (value === undefined) {
    return []
  }

  return Object.entries(providersFileSchema.parse(value).providers).map(([id, config]) => ({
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

export const parseProviderDraft = (value: unknown): ProviderDraft => draftSchema.parse(value)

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
