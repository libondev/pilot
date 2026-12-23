import type { ChatSession } from '../../shared/chat/chat.js'
import type { ModelProvider } from '../../shared/providers/model-provider-schema.js'
import type { FinishTurnResult } from './chat-finish.js'
import type { ReplyWriter } from './chat-reply.js'
import type { ChatRun } from './chat-runtime.js'
import type { Api, Model, Models } from '@earendil-works/pi-ai'
import { setTimeout as sleep } from 'node:timers/promises'
import {
  addSessionUsage,
  autoTitleChatSession,
  readChatSession,
  readSessionTitleAuto,
  saveReplyParts,
} from '../../shared/chat/chat-store.js'
import { settingsKeys } from '../../shared/settings/settings-keys.js'
import { emitMessages, emitState, messageRefOf, refreshSession } from './chat-broadcast.js'
import { findRuntime, isBusy, runtimeOf } from './chat-runtime.js'
import { suggestReplies } from './chat-suggestions.js'
import { isThinTitlePrompt, suggestChatTitle } from './chat-title.js'
import { logError } from './log.js'
import { currentSettings } from './settings-store.js'
import { configuredModelOf } from './subagent.js'

export const firstPromptOf = (session: ChatSession) =>
  session.messages.find((message) => message.role === 'user')?.content ?? ''

export const titleRequestOf = (
  providers: ModelProvider[],
  models: Models,
  model: Model<Api>,
  provider: ModelProvider,
  stored: unknown,
) => {
  const titleModel = configuredModelOf({ providers, models, fallback: model, stored })
  // Headers belong to the provider that actually answers, which may be the title model's own
  const titleProvider = providers.find((entry) => entry.id === titleModel.provider) ?? provider

  return { titleModel, titleProvider }
}

/**
 * The first prompt already named the chat locally; ask the model once for a better one. A rename or a
 * hook title clears `titleAuto`, so the write only lands while the title is still ours.
 */
export const maybeTitle = (
  session: ChatSession,
  providers: ModelProvider[],
  models: Models,
  model: Model<Api>,
  provider: ModelProvider,
  options: { delayMs?: number; reply?: string } = {},
) => {
  const prompt = firstPromptOf(session)
  const settings = currentSettings()

  if (
    !session.titleAuto ||
    (!prompt.trim() && !options.reply) ||
    findRuntime(session.id)?.title ||
    findRuntime(session.id)?.titleTried ||
    // The schema default is on; only an explicit off is stored
    settings[settingsKeys.tools.autoTitles] === false ||
    readSessionTitleAuto(session.id) !== true
  ) {
    return
  }

  const { titleModel, titleProvider } = titleRequestOf(
    providers,
    models,
    model,
    provider,
    settings[settingsKeys.tools.titleModel],
  )
  const controller = new AbortController()

  const runtime = runtimeOf(session.id)

  runtime.title = controller
  runtime.titleTried = true

  const delay = options.delayMs ?? 0

  void (async () => {
    if (delay > 0) {
      try {
        await sleep(delay, undefined, { signal: controller.signal })
      } catch {
        return
      }

      // A rename or an off switch during the delay leaves nothing to title
      if (
        controller.signal.aborted ||
        readSessionTitleAuto(session.id) !== true ||
        currentSettings()[settingsKeys.tools.autoTitles] === false
      ) {
        return
      }
    }

    return suggestChatTitle({
      prompt,
      ...(options.reply ? { reply: options.reply } : {}),
      models,
      model: titleModel,
      provider: titleProvider,
      signal: controller.signal,
    })
  })()
    .then((result) => {
      const current = findRuntime(session.id)

      if (current?.title === controller) {
        current.title = undefined
      }

      if (!result) {
        return
      }

      const { title, requests } = result

      for (const request of requests) {
        addSessionUsage(session.id, request)
      }

      if (controller.signal.aborted || !title) {
        if (requests.length) {
          refreshSession(session.id)
        }

        return
      }

      if (!autoTitleChatSession(session.id, title)) {
        if (requests.length) {
          refreshSession(session.id)
        }

        return
      }

      refreshSession(session.id)
    })
    .catch((error) => {
      logError('chat', 'failed to store the generated title', error)
    })
}

export type FollowUpInput = {
  session: ChatSession
  runId: string
  run: ChatRun
  reply: ReplyWriter
  providers: ModelProvider[]
  provider: ModelProvider
  runtime: { models: Models; model: Model<Api> } | undefined
  outcome: FinishTurnResult['outcome']
  error: string | undefined
  content: string
}

/** Title and follow-up chips are proposed after the reply is on screen, outside its budget. */
export const scheduleFollowUps = (input: FollowUpInput) => {
  const { session, providers, provider, runtime, outcome, error, content } = input

  if (outcome !== 'done' || error || !content || !runtime) {
    return
  }

  const settings = currentSettings()

  if (isThinTitlePrompt(firstPromptOf(session))) {
    maybeTitle(session, providers, runtime.models, runtime.model, provider, { reply: content })
  }

  if (settings[settingsKeys.tools.followUpSuggestions] !== true) {
    return
  }

  const answer = content
  const prompt =
    [...session.messages].reverse().find((message) => message.role === 'user')?.content ?? ''
  // Same rule as the sub-agent: a stored model wins while it resolves, else the conversation's
  const model = configuredModelOf({
    providers,
    models: runtime.models,
    fallback: runtime.model,
    stored: settings[settingsKeys.tools.suggestionModel],
  })
  const controller = new AbortController()
  const sessionRuntime = runtimeOf(session.id)

  sessionRuntime.suggestion?.abort()
  sessionRuntime.suggestion = controller

  void suggestReplies({
    prompt,
    answer,
    models: runtime.models,
    model,
    provider: providers.find((entry) => entry.id === model.provider) ?? provider,
    sessionId: session.id,
    signal: controller.signal,
  }).then(({ items, requests }) => {
    for (const request of requests) {
      addSessionUsage(session.id, request)
    }

    const current = findRuntime(session.id)

    if (current?.suggestion === controller) {
      current.suggestion = undefined
    }

    if (controller.signal.aborted || !items.length || isBusy(session.id)) {
      if (requests.length) {
        refreshSession(session.id)
      }

      return
    }

    const latestBefore = readChatSession(session.id)
    const currentReply = input.run.replyId
      ? latestBefore?.messages.find((message) => message.id === input.run.replyId)
      : undefined

    if (!latestBefore || !currentReply) {
      if (requests.length) {
        refreshSession(session.id)
      }

      return
    }

    const baseParts = (currentReply.parts ?? input.reply.parts()).filter(
      (part) => part.type !== 'suggestions',
    )

    try {
      saveReplyParts(input.runId, [...baseParts, { id: 'suggestions', type: 'suggestions', items }])
    } catch (writeError) {
      logError('chat', 'failed to store the suggested replies', writeError)

      if (requests.length) {
        refreshSession(session.id)
      }

      return
    }

    const latest = readChatSession(session.id)

    if (latest) {
      const reply = input.run.replyId
        ? latest.messages.find((message) => message.id === input.run.replyId)
        : undefined

      if (reply) {
        emitMessages(session.id, [{ op: 'replace', message: messageRefOf(reply) }])
      }

      emitState(latest)
    } else if (requests.length) {
      refreshSession(session.id)
    }
  })
}
