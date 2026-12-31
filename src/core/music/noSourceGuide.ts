import { confirmDialog } from '@/utils/tools'
import commonState from '@/store/common/state'

/** 【v114】「没有音源」引导弹窗节流：60 秒内最多弹一次，避免连播失败每 5 秒弹一次 */
const GUIDE_THROTTLE = 60_000
let lastGuideAt = 0

/**
 * 没有可用的自定义源时，提示并引导用户去「设置 → 基础设置 → 音源」导入。
 * 导航相关模块在点击后再动态引入，避免 player 与导航之间的静态循环依赖。
 */
export const guideToImportSource = (message: string) => {
  const now = Date.now()
  if (now - lastGuideAt < GUIDE_THROTTLE) return
  lastGuideAt = now

  void confirmDialog({
    message,
    confirmButtonText: global.i18n.t('user_api_no_source_go_settings'),
    cancelButtonText: global.i18n.t('dialog_cancel'),
  }).then(async(ok) => {
    if (!ok) return
    global.lx.settingActiveId = 'basic'
    const { setNavActiveId } = await import('@/core/common')
    const { pop } = await import('@/navigation/utils')
    setNavActiveId('nav_setting')
    const playDetailId = commonState.componentIds.playDetail
    if (playDetailId) void pop(playDetailId)
  }).catch(() => {})
}
