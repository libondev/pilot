/**
 * Dynamic facts travel in messages, never in the cached system prompt: the model answering can change
 * between turns, and a frozen prompt would keep naming the one the conversation started on.
 */
export const contextMessageOf = (
  now: Date,
  model: { name: string; id: string; provider: string },
) => {
  const date = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}-${String(now.getDate()).padStart(2, '0')}`
  const label = model.name === model.id ? model.name : `${model.name} (${model.id})`

  return [
    '<system-reminder>',
    `Date: ${date}.`,
    `The model answering this turn is ${label}, served by ${model.provider}. Say so when the user asks which model you are; no settings file has to be read for it.`,
    "The prompt's skills, instructions and tools are a snapshot from the start of this conversation. Treat the snapshot as current until the user refreshes it; a file changed since then may not be reflected.",
    '</system-reminder>',
  ].join('\n')
}
