import apiSourceInfo from './api-source-info'
import { getData, saveData } from '@/plugins/storage'

// import temp_api_kw from './kw/api-temp'
// import test_api_kg from './kg/api-test'
// import test_api_kw from './kw/api-test'
// import test_api_tx from './tx/api-test'
// import test_api_wy from './wy/api-test'
// import test_api_mg from './mg/api-test'

// import direct_api_kg from './kg/api-direct'
// import direct_api_kw from './kw/api-direct'
// import direct_api_tx from './tx/api-direct'
// import direct_api_wy from './wy/api-direct'
// import direct_api_mg from './mg/api-direct'

import settingState from '@/store/setting/state'


const apiList = {
  // temp_api_kw,
  // // test_api_bd: require('./bd/api-test'),
  // test_api_kg,
  // test_api_kw,
  // test_api_tx,
  // test_api_wy,
  // test_api_mg,
  // direct_api_kg,
  // direct_api_kw,
  // direct_api_tx,
  // direct_api_wy,
  // direct_api_mg,
  // test_api_tx: require('./tx/api-test'),
  // test_api_wy: require('./wy/api-test'),
  // test_api_xm: require('./xm/api-test'),
}
const supportQuality = {}

for (const api of apiSourceInfo) {
  supportQuality[api.id] = api.supportQualitys
  // for (const source of Object.keys(api.supportQualitys)) {
  //   const path = `./${source}/api-${api.id}`
  //   console.log(path)
  //   apiList[`${api.id}_api_${source}`] = path
  // }
}

const getAPI = source => apiList[`${settingState.setting['common.apiSource']}_api_${source}`]

/**
 * 【改造】当前正在被「强制指定」的自定义源 id。
 *
 * 备用源重试时需要让 apis() 返回备用源的实现，但又不能改动用户勾选的主源，
 * 所以用一个临时的覆盖值：只在调用 getMusicUrl 的瞬间生效（apis() 是同步求值的），
 * 拿到 api 对象后即可还原，不会影响其它并行的请求。
 */
let apiOverrideId = null

// 同步地在指定源的上下文中执行回调
export const runWithApi = (apiId, fn) => {
  const prev = apiOverrideId
  apiOverrideId = apiId || null
  try {
    return fn()
  } finally {
    apiOverrideId = prev
  }
}

const getApiId = () => apiOverrideId ?? settingState.setting['common.apiSource']

/**
 * 【v73 C4】合并优质源：平台 → 自定义源 id 映射（探测择优后生成）。
 * mergeMode=merged 时 apis() 对映射到的平台改用对应源的实现。
 * 优先级：apiOverrideId（备用源强制指定）> 合并映射 > 主源。
 * 连续 5 次取链失败自动剔除该平台映射（回落主源）并标记待重测。
 */
const MERGE_STORAGE_KEY = 'source_merge_state_v1'
const MERGE_FAIL_LIMIT = 5

let mergeMap = {}
let mergeFailCounts = {}
let mergeNeedsReprobe = {}

const persistMergeState = () => {
  void saveData(MERGE_STORAGE_KEY, {
    mergeMap,
    failCounts: mergeFailCounts,
    needsReprobe: mergeNeedsReprobe,
    ts: Date.now(),
  })
}

export const initMergeMap = async() => {
  const saved = await getData(MERGE_STORAGE_KEY).catch(() => null)
  if (saved && saved.mergeMap) {
    mergeMap = saved.mergeMap
    mergeFailCounts = saved.failCounts ?? {}
    mergeNeedsReprobe = saved.needsReprobe ?? {}
  }
}

export const getMergeMap = () => ({ ...mergeMap })

export const getMergeNeedsReprobe = () => ({ ...mergeNeedsReprobe })

export const setMergeMap = async(map) => {
  mergeMap = map ?? {}
  mergeFailCounts = {}
  mergeNeedsReprobe = {}
  persistMergeState()
}

export const recordMergeResult = (source, ok) => {
  if (!mergeMap[source]) return
  if (ok) {
    mergeFailCounts[source] = 0
  } else {
    mergeFailCounts[source] = (mergeFailCounts[source] ?? 0) + 1
    if (mergeFailCounts[source] >= MERGE_FAIL_LIMIT) {
      delete mergeMap[source]
      mergeNeedsReprobe[source] = true
      mergeFailCounts[source] = 0
    }
  }
  persistMergeState()
}

/**
 * 获取指定源的音质表。apiId 为空时返回当前主源的音质表。
 */
export const getQualityList = apiId => {
  if (!apiId) return global.lx.qualityList
  return global.lx.apisMap?.[apiId]?.qualityList ?? {}
}

const apis = source => {
  // 强制指定（备用源重试）优先于一切
  if (apiOverrideId) {
    const target = global.lx.apisMap?.[apiOverrideId]
    const api = target?.apis?.[source]
    if (api) return api
    throw new Error(`Api is not found: ${apiOverrideId}`)
  }
  // 【v73 C4】合并优质源：mergeMode=merged 且该平台有映射时改用映射源
  if (settingState.setting['source.mergeMode'] == 'merged') {
    const targetId = mergeMap[source]
    if (targetId) {
      const api = global.lx.apisMap?.[targetId]?.apis?.[source]
      if (api) return api
    }
  }
  // 主源（自定义源 or 内置）
  const apiId = settingState.setting['common.apiSource']
  if (/^user_api/.test(apiId)) {
    const target = global.lx.apisMap?.[apiId]
    const api = target?.apis?.[source] ??
      // 兼容：主源初始化时仍会写一份到 global.lx.apis
      (apiId == settingState.setting['common.apiSource'] ? global.lx.apis[source] : null)
    if (api) return api
    throw new Error(`Api is not found: ${apiId}`)
  }
  const api = getAPI(source)
  if (api) return api
  throw new Error('Api is not found')
}

export { apis, supportQuality }
