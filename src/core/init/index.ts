import { initSetting, showPactModal } from '@/core/common'
import registerPlaybackService from '@/plugins/player/service'
import initTheme from './theme'
import initI18n from './i18n'
import initUserApi from './userApi'
import initPlayer from './player'
import dataInit from './dataInit'
import initSync from './sync'
import initCommonState from './common'
import { initDeeplink } from './deeplink'
import { setApiSource } from '@/core/apiSource'
import commonActions from '@/store/common/action'
import settingState from '@/store/setting/state'
import { checkUpdate } from '@/core/version'
import { bootLog } from '@/utils/bootLog'
import { applyFullscreenSetting } from '@/core/fullscreen'
import { checkUserApiUpdates } from '@/core/userApi'
import { initBlockRules } from '@/core/blockList'
import { initDownloadQueue } from '@/core/downloadQueue'
import { initRoam } from '@/core/roam'
import { initVoiceIntent } from '@/core/voiceIntent'
import initDurationGuard from '@/core/music/durationGuard'
import { initMergeMap } from '@/utils/musicSdk/api-source'
import { cheatTip, toast } from '@/utils/tools'

let isFirstPush = true
const handlePushedHomeScreen = async() => {
  await cheatTip()
  if (settingState.setting['common.isAgreePact']) {
    if (isFirstPush) {
      isFirstPush = false
      // 【v89】更新检查延后 5 秒：车机网络差，别让首屏等 4s×3 镜像；
      // 用户已经进主界面了再后台查，查到新版再弹窗。
      setTimeout(() => { void checkUpdate() }, 5000)
      void initDeeplink()
    }
  } else {
    if (isFirstPush) isFirstPush = false
    showPactModal()
  }
}

let isInited = false
export default async() => {
  if (isInited) return handlePushedHomeScreen
  bootLog('Initing...')
  commonActions.setFontSize(global.lx.fontSize)
  bootLog('Font size changed.')
  const setting = await initSetting()
  bootLog('Setting inited.')

  // 【改造】按「车机模式」应用全屏（原生默认全屏，车机模式关闭时这里把系统栏还原）
  applyFullscreenSetting()
  bootLog('Fullscreen applied.')
  // console.log(setting)

  await initTheme(setting)
  bootLog('Theme inited.')
  await initI18n(setting)
  bootLog('I18n inited.')

  await initUserApi(setting)
  bootLog('User Api inited.')

  // 【v73 C4】恢复合并优质源映射（持久化）
  await initMergeMap()
  bootLog('Merge map inited.')

  setApiSource(setting['common.apiSource'])
  bootLog('Api inited.')

  registerPlaybackService()
  bootLog('Playback Service Registered.')
  await initPlayer(setting)
  bootLog('Player inited.')
  await dataInit(setting)
  bootLog('Data inited.')
  await initCommonState(setting)
  bootLog('Common State inited.')

  // 【v42】屏蔽规则 / 下载队列（重启续排）/ 歌曲漫游状态
  await initBlockRules()
  await initDownloadQueue()
  await initRoam()
  // 【v72】星途语音搜歌：挂事件监听 + 开关开启时复检权限拉起服务
  initVoiceIntent()
  // 【v73】短音频拉黑：试听片段自动刷新换源
  initDurationGuard()
  bootLog('Block/Download/Roam/Voice/Guard inited.')

  void initSync(setting)
  bootLog('Sync inited.')

  // 【改造】启动后延迟检查自定义源更新（只处理记录过来源地址的源）
  if (setting['common.autoUpdateUserApi']) {
    setTimeout(() => {
      void checkUserApiUpdates().then(result => {
        if (result.updated) toast(global.i18n.t('user_api_check_update_success', { count: result.updated }))
      }).catch(err => {
        console.log(err)
      })
    }, 5000)
  }

  // syncSetting()

  isInited ||= true

  return handlePushedHomeScreen
}
