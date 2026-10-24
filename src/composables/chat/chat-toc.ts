/** One entry of the conversation outline: a question the user asked, and where it sits in the list. */
export type ChatTocEntry = {
  /** The message id, which is also the `data-chat-toc` anchor the rendered row carries. */
  id: string
  /** The question's text, shown in the rail's tooltip. */
  label: string
  /** The entry's index in the full message list, so the spy can map rendered rows to sections. */
  index: number
}
