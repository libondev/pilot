import type { WebSearchProviderId } from '../../../../shared/tools/web-search.js'
import type { SearchAdapter } from '../types.js'
import { searchBaidu } from './baidu.js'
import { searchBocha } from './bocha.js'
import { searchDeepSeek } from './deepseek.js'
import { searchExa } from './exa.js'
import { searchVolcano } from './volcano.js'
import { searchZhipu } from './zhipu.js'

/** The provider's own query cap; the cache keys on the truncated text, which is what is sent. */
export const searchQueryLimits: Record<WebSearchProviderId, number> = {
  exa: 200,
  deepseek: 128,
  zhipu: 70,
  volcano: 100,
  baidu: 200,
  bocha: 200,
}

/** One adapter per provider; the ids are the same ones settings stores. */
export const searchAdapters: Record<WebSearchProviderId, SearchAdapter> = {
  exa: searchExa,
  deepseek: searchDeepSeek,
  zhipu: searchZhipu,
  volcano: searchVolcano,
  baidu: searchBaidu,
  bocha: searchBocha,
}
