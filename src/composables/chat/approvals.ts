import type { ChatApprovalDecision } from '../../../shared/chat/chat.js'
import { electronApi as api } from '../../ipc/electron-api.js'

/** Sends one approval answer; a transport failure goes to the caller's own reporter. */
export const sendApproval = async (
  requestId: string,
  decision: ChatApprovalDecision,
  remember: boolean,
  onError: (cause: unknown) => void,
): Promise<boolean> => {
  if (!api) {
    return false
  }

  try {
    await api.chat.answerApproval(requestId, decision, remember)
    return true
  } catch (cause) {
    onError(cause)
    return false
  }
}
