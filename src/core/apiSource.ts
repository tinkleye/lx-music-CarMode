// import { setUserApi as setUserApiAction } from '@renderer/utils/ipc'
import musicSdk from '@/utils/musicSdk'
// import apiSourceInfo from '@renderer/utils/musicSdk/api-source-info'
import { updateSetting } from './common'
import settingState from '@/store/setting/state'
import { destroyUserApi, setUserApi } from './userApi'
import apiSourceInfo from '@/utils/musicSdk/api-source-info'
import { getUserApiFallbacksSync, setUserApiFallbacks } from '@/utils/data'
import { removeData, saveData } from '@/plugins/storage'

/** 【v114】自动切换主源的记录键（设置页据此显示「已自动切换，可切回」） */
export const AUTO_SWITCH_KEY = '@user_api_auto_switch'

export interface AutoSwitchRecord {
  from: string
  to: string
  at: number
}

/**
 * 【v114】把某个已成功救回播放的备用源「转正」为主源。
 *
 * 调用时机：备用源在当前源上下文中已经 loadScript 成功（ensureUserApiReady 刚通过），
 * 所以这里不重新加载脚本，只把它的上下文顶成主源（global.lx.apis/qualityList），
 * 再改设置、清备用列表、释放旧主源（不在备用列表里时）。
 * 手动切主源（setApiSource 且确实发生切换）时会清掉这条记录。
 */
export const promoteBackupToMain = (apiId: string) => {
  const prev = settingState.setting['common.apiSource']
  if (!apiId || apiId == prev || !/^user_api/.test(apiId)) return

  const loaded = global.lx.apisMap?.[apiId]
  if (loaded?.status) {
    global.lx.qualityList = loaded.qualityList
    global.lx.apis = loaded.apis
  }
  global.lx.apiInitPromise[0] = Promise.resolve(true)
  global.lx.apiInitPromise[1] = true

  // 主源不能出现在自己的备用列表里
  const fallbacks = getUserApiFallbacksSync()
  if (fallbacks.includes(apiId)) void setUserApiFallbacks(fallbacks.filter(id => id != apiId))

  updateSetting({ 'common.apiSource': apiId })

  // 旧主源如果不在备用列表里就释放它的脚本上下文（沿用 setApiSource 的规则）
  if (/^user_api/.test(prev) && !getUserApiFallbacksSync().includes(prev)) destroyUserApi(prev)

  const record: AutoSwitchRecord = { from: prev, to: apiId, at: Date.now() }
  void saveData(AUTO_SWITCH_KEY, record).catch(() => {})

  requestAnimationFrame(() => {
    global.state_event.apiSourceUpdated(apiId)
  })
}


export const setApiSource = (apiId: string) => {
  const prevApiId = settingState.setting['common.apiSource']
  // 【改造】主源不应该再出现在自己的备用列表里
  if (/^user_api/.test(apiId)) {
    const fallbacks = getUserApiFallbacksSync()
    if (fallbacks.includes(apiId)) void setUserApiFallbacks(fallbacks.filter(id => id != apiId))
  }
  if (global.lx.apiInitPromise[1]) {
    global.lx.apiInitPromise[0] = new Promise(resolve => {
      global.lx.apiInitPromise[1] = false
      global.lx.apiInitPromise[2] = (result: boolean) => {
        global.lx.apiInitPromise[1] = true
        resolve(result)
      }
    })
  }
  if (/^user_api/.test(apiId)) {
    // 旧主源如果既不是新的主源、也不在备用列表里，切走后释放它的脚本上下文
    if (/^user_api/.test(prevApiId) && prevApiId != apiId && !getUserApiFallbacksSync().includes(prevApiId)) {
      destroyUserApi(prevApiId)
    }
    setUserApi(apiId).catch(err => {
      if (!global.lx.apiInitPromise[1]) global.lx.apiInitPromise[2](false)
      console.log(err)
      let api = apiSourceInfo.find(api => !api.disabled)
      if (!api) return
      if (api.id != settingState.setting['common.apiSource']) setApiSource(api.id)
    })
  } else {
    // @ts-expect-error
    global.lx.qualityList = musicSdk.supportQuality[apiId] ?? {}
    // 【改造】只销毁切换前的那个自定义源，备用源需要保留
    if (/^user_api/.test(prevApiId)) destroyUserApi(prevApiId)
    if (!global.lx.apiInitPromise[1]) global.lx.apiInitPromise[2](true)
    // apiSource.value = apiId
    // void setUserApiAction(apiId)
  }

  if (apiId != settingState.setting['common.apiSource']) {
    updateSetting({ 'common.apiSource': apiId })
    // 【v114】用户手动切过主源，自动切换提示作废
    void removeData(AUTO_SWITCH_KEY).catch(() => {})
    requestAnimationFrame(() => {
      global.state_event.apiSourceUpdated(apiId)
    })
  }
}
