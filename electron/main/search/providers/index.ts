import type { WebSearchProviderId } from '../../../../shared/tools/web-search.js'
import type { SearchAdapter } from '../types.js'
import { searchBaidu } from './baidu.js'
import { searchBocha } from './bocha.js'
import { searchDeepSeek } from './deepseek.js'
import { searchExa } from './exa.js'
import { searchVolcano } from './volcano.js'
import { searchZhipu } from './zhipu.js'

/** One adapter per provider; the ids are the same ones settings stores. */
export const searchAdapters: Record<WebSearchProviderId, SearchAdapter> = {
  exa: searchExa,
  deepseek: searchDeepSeek,
  zhipu: searchZhipu,
  volcano: searchVolcano,
  baidu: searchBaidu,
  bocha: searchBocha,
}
