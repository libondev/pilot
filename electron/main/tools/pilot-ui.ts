import * as z from 'zod'
import { callAgentUi } from '../ui-bridge.js'
import { defineTool } from './define.js'

/**
 * Reads and, on one page, drives Pilot's own window through the pxd agent bridge.
 *
 * Without it the model can only reason about the interface from its source, which tells it what a
 * control is supposed to do rather than what it shows right now — a disabled button, a value the
 * user just typed, a dialog left open. Only components the page declares to that bridge answer, so
 * this is Pilot's interface and not a page the conversation happens to be about.
 *
 * The gate that decides what a step may do lives in the renderer, next to the components: a step
 * only writes a value, and only while the settings page is open. See `src/ipc/agent-bridge.ts`.
 */

const stepSchema = z.object({
  ref: z.string().describe("The component's ref, or the name a person reads for it."),
  action: z.string().describe("One of the component's actions, like 'setValue'."),
  args: z.array(z.unknown()).optional().describe('The arguments that action takes.'),
})

const uiSchema = z.object({
  action: z
    .enum(['snapshot', 'query', 'act'])
    .describe('snapshot lists the components, query finds one, act changes a value.'),
  items: z
    .boolean()
    .optional()
    .describe('snapshot: pass false to leave out the choices of every component.'),
  text: z
    .string()
    .optional()
    .describe("query: part of a name, a row or a choice — 'theme' finds 'Theme'."),
  within: z.string().optional().describe('query: one component, by name, whose choices to read.'),
  kind: z.string().optional().describe("query: the kind, like 'select', 'checkbox' or 'tree'."),
  steps: z.array(stepSchema).optional().describe('act: the steps, run in order.'),
  timeout: z
    .number()
    .int()
    .positive()
    .optional()
    .describe('act: how many milliseconds the whole run may take (default: 30000).'),
})

const resultOf = (text: string) => ({ content: [{ type: 'text' as const, text }], details: {} })

/** Said again after a refusal, because the rule is easy to forget between two runs. */
const refusalNote = [
  'A step writes a value only while the settings page is open, and presses only buttons the page marked as safe.',
  'Every other action, and every control marked for confirmation, is refused by the app.',
  'Anything that only a person can finish — a file picker, a native dialog — is marked that way.',
].join(' ')

const refused = (data: unknown) =>
  typeof data === 'object' &&
  data !== null &&
  'ok' in data &&
  data.ok === false &&
  'error' in data &&
  typeof data.error === 'object' &&
  data.error !== null &&
  'message' in data.error &&
  typeof data.error.message === 'string' &&
  data.error.message.startsWith('Refused')

export const pilotUiName = 'pilot_ui'

export const pilotUiModule = defineTool({
  name: pilotUiName,
  label: 'Read and drive the interface',
  description: [
    "Read what Pilot's own window shows right now, and change a setting through its control: each component the page exposes, the name a person reads, its value and whether it is disabled.",
    'A snapshot lists them, up to a hundred, and ends with a `more` entry when there are more.',
    'Use query to find one by part of its name, by kind, or to read the choices inside a long list.',
    'act runs steps in order and reports what each changed; the first step that fails ends the run.',
    'A step writes a value (setValue) while the settings page is open, or presses a button (press) that the page marked as safe to press on its own.',
    'Every other button, and every control marked for confirmation — the file pickers among them — waits for a person.',
    "Only Pilot's own components answer — a page or app the conversation is about does not.",
  ].join(' '),
  group: 'app',
  // On demand: the interface is rarely the subject, and the bridge must be asked for by name
  schema: uiSchema,
  execute: async (params) => {
    let data: unknown

    try {
      data =
        params.action === 'act'
          ? await callAgentUi('act', { steps: params.steps ?? [], timeout: params.timeout })
          : params.action === 'query'
            ? await callAgentUi('query', {
                text: params.text,
                within: params.within,
                kind: params.kind,
              })
            : await callAgentUi('snapshot', { items: params.items })
    } catch (error) {
      // A closed window or a page that changed under the call is not an argument mistake, so it
      // comes back as an answer the model can read rather than as a thrown error
      return resultOf(error instanceof Error ? error.message : String(error))
    }

    if (Array.isArray(data) && data.length === 0) {
      return resultOf('No components are exposed on the current page. Open a page and ask again.')
    }

    const text = JSON.stringify(data, null, 2)

    return resultOf(refused(data) ? `${text}\n\n${refusalNote}` : text)
  },
})
