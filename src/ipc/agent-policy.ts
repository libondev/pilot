type StepPolicyInput = {
  action: string
  confirm?: string
  els?: (Element | undefined)[]
}

const writablePage = '#/settings'

const isRestricted = (element: Element | undefined) =>
  Boolean(element?.closest('[data-agent-hidden]') || element?.closest('[data-agent-secret]'))

export const stepIsAllowed = (step: StepPolicyInput, hash: string) => {
  if (step.confirm) {
    return false
  }

  if (step.action === 'press') {
    const button = step.els?.[1]

    return Boolean(button?.closest('[data-press-ok]')) && !button?.closest('[data-agent-hidden]')
  }

  if (step.action !== 'setValue') {
    return false
  }

  const element = step.els?.find(Boolean)

  if (isRestricted(element)) {
    return false
  }

  if (hash.startsWith(writablePage)) {
    return true
  }

  return Boolean(element?.closest('[data-press-ok]'))
}
