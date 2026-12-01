import playerState from '@/store/player/state'
import { setMusicUrl } from '@/core/player/player'

/**
 * 【v73 C1】短音频拉黑：在线歌起播后时长 < 30s 视为试听片段/坏链
 * （阈值固定 30s，不暴露设置项；配置常量便于调整）。
 * 自动以 isRefresh 重新取址走一遍换源链；同一首歌只自动刷新一次，防止循环。
 */

const SHORT_DURATION_S = 30
const ONLINE_SOURCES = ['kw', 'kg', 'tx', 'wy', 'mg']

/** 在线歌判断：排除本地歌曲（source=local，v68）与下载列表项 */
const isOnlineSong = (musicInfo: any): boolean =>
  !('progress' in musicInfo) && ONLINE_SOURCES.includes(musicInfo.source)

const guardState = {
  musicId: '',
  refreshed: false,
}

export default () => {
  const handlePlayProgressChanged: typeof global.state_event.playProgressChanged = (progress) => {
    const musicInfo = playerState.playMusicInfo.musicInfo
    if (!musicInfo) return
    const duration = progress.maxPlayTime
    if (!duration) return
    // 换歌时重置守卫
    if (guardState.musicId != musicInfo.id) {
      guardState.musicId = musicInfo.id
      guardState.refreshed = false
      return
    }
    if (guardState.refreshed) return
    if (duration >= SHORT_DURATION_S) return
    // 本地/下载歌曲不拉黑（本来就是完整的短音频）
    if (!isOnlineSong(musicInfo)) return
    guardState.refreshed = true
    // 刷新取址：走完整换源链（主源 refresh → 备源 → 跨平台），换掉试听片段
    setMusicUrl(musicInfo, true)
  }

  global.state_event.on('playProgressChanged', handlePlayProgressChanged)
}
