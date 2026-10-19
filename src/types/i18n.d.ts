import type en from '../locales/en.json'

// Gives editors the message tree for autocomplete. `t()` still accepts arbitrary strings at
// runtime, so literal keys are validated by src/i18n/messages.test.ts as well.
type MessageSchema = typeof en

declare module 'vue-i18n' {
  export interface DefineLocaleMessage extends MessageSchema {}
}
