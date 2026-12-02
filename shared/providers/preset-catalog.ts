/** The catalog provider a preset's limits and price lookup prefers. */
export const presetCatalogProviders: Readonly<Record<string, string>> = {
  anthropic: 'anthropic',
  deepseek: 'deepseek',
  google: 'google',
  mimo: 'xiaomi-token-plan-cn',
  openai: 'openai',
  opencode: 'opencode',
  'opencode-go': 'opencode-go',
  openrouter: 'openrouter',
}
