import * as z from 'zod'
import { messageOf } from '../../../shared/core/guards.js'
import {
  click,
  closeTab,
  evaluate,
  fill,
  goBack,
  goForward,
  navigate,
  newTab,
  openTabs,
  press,
  readConsole,
  readNetwork,
  scroll,
  screenshot,
  selectTab,
  showTab,
  snapshot,
  startConsole,
  startNetwork,
  stopConsole,
  stopNetwork,
  typeText,
  upload,
  waitFor,
  withStop,
} from '../browser/index.js'
import { defineTool, textResult } from './define.js'

// Electron's Chromium, with the user's own sign-ins. A `tab` belongs to this conversation
// and a `ref` to one snapshot: both are short-lived, because the page is the source of truth.

const webBrowserName = 'web_browser'

const browserActions = [
  'navigate',
  'snapshot',
  'click',
  'fill',
  'type',
  'press',
  'scroll',
  'screenshot',
  'wait_for',
  'upload',
  'console',
  'network',
  'back',
  'forward',
  'eval',
  'tabs',
  'show',
  'close',
] as const

const tabActions = ['list', 'new', 'select', 'close'] as const

const captureActions = ['start', 'read', 'stop'] as const

const textOf = (value: unknown) => JSON.stringify(value, null, 2)

const browserSchema = z.object({
  action: z
    .enum(browserActions)
    .describe(
      'navigate opens or reuses a tab; snapshot lists the controls; click, fill, type, press, scroll, upload and wait_for act on one tab; screenshot returns an image; tabs manages them; show reveals the window for the user.',
    ),
  url: z
    .string()
    .optional()
    .describe(
      'navigate: the page to open. "https://" is added when the value names no scheme; a file URL or an absolute local path opens that file.',
    ),
  tab: z
    .string()
    .optional()
    .describe(
      "The tab to act in: the id navigate or tabs returned. Defaults to this conversation's current tab. For tabs: the id to give a new tab, or the tab to select or close.",
    ),
  tabAction: z
    .enum(tabActions)
    .optional()
    .describe(
      'tabs: list the tabs of this conversation, open a new one, select one, or close one (default list).',
    ),
  captureAction: z
    .enum(captureActions)
    .optional()
    .describe(
      'console and network: start recording, read what was recorded, or stop recording (default read). Nothing is recorded before start.',
    ),
  since: z
    .number()
    .int()
    .nonnegative()
    .optional()
    .describe(
      'console and network: only entries with a higher sequence number, to read only what is new.',
    ),
  filter: z
    .string()
    .optional()
    .describe('console and network: only entries whose text, or whose URL, contain this.'),
  clear: z
    .boolean()
    .optional()
    .describe(
      'console and network: drop the entries that were read, so the next read starts empty.',
    ),
  errorsOnly: z.boolean().optional().describe('console: only errors and failed assertions.'),
  ref: z.string().optional().describe('The ref a snapshot gave an element, like "e12".'),
  value: z
    .string()
    .optional()
    .describe(
      'fill: the text to put in the field, or the option to pick in a select. type: the text to type.',
    ),
  key: z
    .string()
    .optional()
    .describe('press: a key or shortcut — "Enter", "Tab", "ArrowDown", "Control+A".'),
  text: z.string().optional().describe('wait_for: the text to wait for on the page.'),
  selector: z.string().optional().describe('wait_for: a CSS selector to wait for.'),
  path: z.string().optional().describe('upload: the file to attach, as a path in the workspace.'),
  code: z
    .string()
    .optional()
    .describe(
      'eval: JavaScript run in the page. Its value comes back as JSON, so it is a last resort.',
    ),
  fullText: z
    .boolean()
    .optional()
    .describe(
      'snapshot: include the page text too, for a page that is reading rather than controls.',
    ),
  fullPage: z
    .boolean()
    .optional()
    .describe('screenshot: capture the whole page, not just the visible viewport.'),
  limit: z
    .number()
    .int()
    .min(10)
    .max(600)
    .optional()
    .describe('snapshot: how many controls to list (default 200).'),
  deltaY: z
    .number()
    .optional()
    .describe('scroll: pixels to scroll down; a negative number scrolls up (default 700).'),
  to: z
    .enum(['top', 'bottom'])
    .optional()
    .describe('scroll: jump to the top or the bottom of the page instead of scrolling by pixels.'),
  state: z
    .enum(['attached', 'visible', 'hidden'])
    .optional()
    .describe(
      'wait_for: the state the selector has to reach (default attached, meaning it exists at all).',
    ),
  timeout: z
    .number()
    .min(1)
    .max(60)
    .optional()
    .describe('wait_for: seconds to wait before giving up (default 10).'),
  button: z.enum(['left', 'right']).optional().describe('click: which button (default left).'),
})

type BrowserParams = z.infer<typeof browserSchema>

const needed = (value: string | undefined, message: string) => {
  if (value === undefined || value.trim() === '') {
    throw new Error(message)
  }

  return value
}

const run = async (
  params: BrowserParams,
  sessionId: string,
  resolvePath: (path: string) => string,
  signal?: AbortSignal,
) => {
  switch (params.action) {
    case 'navigate':
      return textOf(
        await navigate({
          sessionId,
          url: needed(params.url, 'navigate needs a URL.'),
          ...(params.tab ? { tab: params.tab } : {}),
          ...(signal ? { signal } : {}),
        }),
      )

    case 'snapshot': {
      const shot = await snapshot({
        sessionId,
        ...(params.tab ? { tab: params.tab } : {}),
        limit: params.limit ?? 200,
        fullText: params.fullText === true,
      })

      return shot.text
    }

    case 'click':
      return textOf(
        await click({
          sessionId,
          ...(params.tab ? { tab: params.tab } : {}),
          ref: needed(params.ref, 'click needs a ref from a snapshot, like "e12".'),
          button: params.button ?? 'left',
        }),
      )

    case 'fill':
      return textOf(
        await fill({
          sessionId,
          ...(params.tab ? { tab: params.tab } : {}),
          ref: needed(params.ref, 'fill needs a ref from a snapshot, like "e12".'),
          value: needed(params.value, 'fill needs the value to put in the field.'),
        }),
      )

    case 'type':
      return textOf(
        await typeText({
          sessionId,
          ...(params.tab ? { tab: params.tab } : {}),
          value: needed(params.value, 'type needs the text to type.'),
        }),
      )

    case 'press':
      return textOf(
        await press({
          sessionId,
          ...(params.tab ? { tab: params.tab } : {}),
          key: needed(params.key, 'press needs a key, like "Enter".'),
        }),
      )

    case 'scroll':
      return textOf(
        await scroll({
          sessionId,
          ...(params.tab ? { tab: params.tab } : {}),
          ...(params.to ? { to: params.to } : {}),
          deltaY: params.deltaY ?? 700,
          ...(params.ref ? { ref: params.ref } : {}),
        }),
      )

    case 'upload':
      return textOf(
        await upload({
          sessionId,
          ...(params.tab ? { tab: params.tab } : {}),
          ref: needed(params.ref, 'upload needs the ref of a file input.'),
          path: resolvePath(needed(params.path, 'upload needs the file to attach.')),
        }),
      )

    case 'wait_for':
      return textOf(
        await waitFor({
          sessionId,
          ...(params.tab ? { tab: params.tab } : {}),
          timeoutMs: (params.timeout ?? 10) * 1000,
          ...(params.text !== undefined ? { text: params.text } : {}),
          ...(params.url !== undefined ? { url: params.url } : {}),
          ...(params.selector !== undefined ? { selector: params.selector } : {}),
          ...(params.state ? { state: params.state } : {}),
          ...(signal ? { signal } : {}),
        }),
      )

    case 'console': {
      const capture = params.captureAction ?? 'read'
      const tab = params.tab

      if (capture === 'start') {
        return textOf(await startConsole({ sessionId, ...(tab ? { tab } : {}) }))
      }

      if (capture === 'stop') {
        return textOf(await stopConsole({ sessionId, ...(tab ? { tab } : {}) }))
      }

      return textOf(
        readConsole({
          sessionId,
          ...(tab ? { tab } : {}),
          ...(params.since !== undefined ? { since: params.since } : {}),
          ...(params.limit !== undefined ? { limit: params.limit } : {}),
          ...(params.filter !== undefined ? { filter: params.filter } : {}),
          ...(params.errorsOnly !== undefined ? { errorsOnly: params.errorsOnly } : {}),
          ...(params.clear !== undefined ? { clear: params.clear } : {}),
        }),
      )
    }

    case 'network': {
      const capture = params.captureAction ?? 'read'
      const tab = params.tab

      if (capture === 'start') {
        return textOf(await startNetwork({ sessionId, ...(tab ? { tab } : {}) }))
      }

      if (capture === 'stop') {
        return textOf(await stopNetwork({ sessionId, ...(tab ? { tab } : {}) }))
      }

      return textOf(
        readNetwork({
          sessionId,
          ...(tab ? { tab } : {}),
          ...(params.since !== undefined ? { since: params.since } : {}),
          ...(params.limit !== undefined ? { limit: params.limit } : {}),
          ...(params.filter !== undefined ? { filter: params.filter } : {}),
          ...(params.clear !== undefined ? { clear: params.clear } : {}),
        }),
      )
    }

    case 'back':
      return textOf(await goBack(sessionId, params.tab))

    case 'forward':
      return textOf(await goForward(sessionId, params.tab))

    case 'eval':
      return textOf(
        await evaluate({
          sessionId,
          ...(params.tab ? { tab: params.tab } : {}),
          code: needed(params.code, 'eval needs the code to run.'),
        }),
      )

    case 'tabs': {
      const tabAction = params.tabAction ?? 'list'

      if (tabAction === 'new') {
        return textOf(
          await newTab({
            sessionId,
            ...(params.tab ? { id: params.tab } : {}),
            ...(params.url ? { url: params.url } : {}),
          }),
        )
      }

      if (tabAction === 'select') {
        return textOf(
          selectTab(
            sessionId,
            needed(params.tab, 'tabs with tabAction "select" needs the tab id.'),
          ),
        )
      }

      if (tabAction === 'close') {
        return textOf(closeTab(sessionId, params.tab))
      }

      return textOf(openTabs(sessionId))
    }

    case 'show':
      return textOf({
        ...showTab(sessionId, params.tab),
        askTheUser:
          'The window is in front of the user now. Ask them with ask_user, and go on once they answer.',
      })

    case 'close':
      return textOf(closeTab(sessionId, params.tab))

    case 'screenshot':
      return null

    default:
      throw new Error(`Unknown action "${String(params.action)}".`)
  }
}

export const browserModule = defineTool({
  name: webBrowserName,
  label: 'Use the built-in browser',
  description: [
    'Drive the browser built into Pilot: the Chromium windows the app already contains, with the pages a person signs into inside this app.',
    'navigate opens a page and returns the tab id; snapshot lists what can be clicked or filled with a ref per control, and click, fill, type, press, scroll, upload, wait_for, back and forward act on that tab.',
    'Pass `tab` to keep working in one of several tabs; action "tabs" lists this conversation\'s tabs, opens a new one, selects one or closes one. A page that opens a window gets a window of its own.',
    'A conversation keeps at most four open tabs, and the fifth closes the one used longest ago.',
    'Take a snapshot before acting and again after anything changes the page: a ref belongs to the page as it was, and a navigation discards it.',
    'A file input is filled with action "upload" and a workspace path — never with a click, which would open the system dialog.',
    'action "console" and action "network" record what the page logs or what it requests: nothing is recorded until start, and read returns only what arrived since the sequence number you pass.',
    "screenshot returns an image of what the page shows now — the viewport, the whole page with fullPage, or one element when you pass a ref; it works in the background without calling show first. show puts the page in Pilot's side panel where the user can watch and take over.",
    'Use it for a site that needs a real browser — behind a login, or a form that only works with JavaScript. To read a page without acting on it, prefer web_fetch.',
    'When only a person can continue — a sign-in, a 2FA code, a captcha, a payment confirmation — call show, ask the user in your message, and go on once they say it is done. Never try to solve a captcha yourself.',
  ].join(' '),
  group: 'web',
  schema: browserSchema,
  guideline:
    'The built-in browser numbers the controls a snapshot lists, and a ref is only good until the page changes: snapshot again before the next action. A tab belongs to this conversation.',
  execute: async (params, host, options) => {
    const sessionId = host.sessionId ?? 'local'
    const signal = options.signal
    const resolvePath = (path: string) => host.resolvePath(path).path

    try {
      if (params.action === 'screenshot') {
        const shot = await withStop(
          screenshot({
            sessionId,
            ...(params.tab ? { tab: params.tab } : {}),
            ...(params.ref ? { ref: params.ref } : {}),
            ...(params.fullPage ? { fullPage: true } : {}),
          }),
          signal,
        )

        let regionNote = ''

        if (shot.region === 'element') {
          regionNote = ` ref ${shot.element}`
        } else if (shot.region === 'page') {
          regionNote = ' (whole page)'
        }

        return {
          content: [
            { type: 'image' as const, data: shot.data, mimeType: 'image/png' },
            {
              type: 'text' as const,
              text: `Screenshot of tab ${shot.tab}${regionNote}: ${shot.url}${shot.title ? ` (${shot.title})` : ''}.${shot.truncatedHeight ? ` The page is ${shot.truncatedHeight}px tall; only the first part was captured.` : ''}`,
            },
          ],
          details: {},
        }
      }

      const text = await withStop(run(params, sessionId, resolvePath, signal), signal)

      return textResult(text ?? '')
    } catch (error) {
      // Stopping the run is not a page that refused: it ends the call as an error, not as an answer
      if (signal?.aborted) {
        throw error
      }

      // Everything else — a page that refused, a ref that went stale, a tab that was closed — is an
      // answer the model can act on, not a crash of the run
      return textResult(messageOf(error))
    }
  },
})
