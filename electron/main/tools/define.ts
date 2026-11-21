import type { ToolGroup, ToolMode } from '../../../shared/tools/tool-catalog.js'
import type { ToolHost, ToolModule } from './types.js'
import type { AgentToolResult } from '@earendil-works/pi-agent-core'
import type { Tool } from '@earendil-works/pi-ai'
import * as z from 'zod'

/**
 * The one place zod and pi meet. A tool declares a zod schema and an `execute` that receives the
 * parsed value; this file turns that into the tool object pi wants:
 *
 * - `parameters` must be JSON Schema, because pi serialises it straight into the provider request.
 *   `z.toJSONSchema` produces it, and pi's own argument validator accepts that output (draft
 *   2020-12, `minItems` and friends enforced).
 * - pi types `parameters` as its `TSchema`, so the conversion is cast once here instead of in every
 *   tool. Naming the parameter type through `Tool` keeps this file free of a TypeBox import.
 * - pi is not the one validating our calls: our run loop executes whatever the model sent, so the
 *   parse below is what turns "the model sent garbage" into a readable error result.
 * - the run's abort signal reaches the tool, so a request that waits on the network stops when the
 *   user stops the reply.
 */

type ToolParameters = Tool['parameters']

/** Converting is not free and a schema never changes, so each one is converted once. */
const parametersCache = new WeakMap<z.ZodType, ToolParameters>()

const parametersOf = (schema: z.ZodType): ToolParameters => {
  const cached = parametersCache.get(schema)

  if (cached) {
    return cached
  }

  // `input`, not the default `output`: these parameters describe what the model sends, so a field
  // with a default stays optional instead of being listed as required. Input mode omits
  // `additionalProperties: false`; a tool that wants it declares `z.strictObject`.
  const converted = z.toJSONSchema(schema, { io: 'input' }) as Record<string, unknown>

  // Providers disagree about $schema, and it carries nothing a tool call needs
  delete converted.$schema
  parametersCache.set(schema, converted as ToolParameters)

  return converted as ToolParameters
}

const invalidArguments = (name: string, error: z.ZodError) =>
  new Error(
    `Invalid arguments for tool "${name}": ${error.issues
      .map((issue) => `${issue.path.join('.') || 'arguments'}: ${issue.message}`)
      .join('; ')}`,
  )

type ToolDefinition<TSchema extends z.ZodType> = {
  name: string
  label: string
  /** Model-facing summary of what the tool does and when to use it. */
  description: string
  group: ToolGroup
  schema: TSchema
  guideline?: string
  /** Absent keeps the on-demand default; see `ToolModule.defaultMode`. */
  defaultMode?: ToolMode
  locked?: boolean
  /** Loaded alongside this tool; see `ToolModule`. */
  loadsWith?: readonly string[]
  /** Receives the arguments already parsed against `schema`. */
  execute: (
    params: z.infer<TSchema>,
    host: ToolHost,
    options: { signal?: AbortSignal; toolCallId: string },
  ) => Promise<AgentToolResult<unknown>>
}

export const defineTool = <TSchema extends z.ZodType>(
  definition: ToolDefinition<TSchema>,
): ToolModule => ({
  name: definition.name,
  group: definition.group,
  defaultMode: definition.defaultMode,
  locked: definition.locked,
  loadsWith: definition.loadsWith,
  guideline: definition.guideline,
  create: (host) => ({
    name: definition.name,
    label: definition.label,
    description: definition.description,
    parameters: parametersOf(definition.schema),
    execute: async (toolCallId, params, signal) => {
      const parsed = definition.schema.safeParse(params)

      if (!parsed.success) {
        throw invalidArguments(definition.name, parsed.error)
      }

      return definition.execute(parsed.data, host, { signal, toolCallId })
    },
  }),
})
