import { getMusicUrl } from '@/core/music'
import { getNextPlayMusicInfo, resetRandomNextMusicInfo } from '@/core/player/player'
import { setPreloadCache } from '@/core/player/preloadCache'
import { checkUrl } from '@/utils/request'
import playerState from '@/store/player/state'
import { isCached } from '@/plugins/player/utils'


/**
 * 【v75】起播即预取：切歌后 5 秒（避开开播取址/音频流最脆弱窗口）就预取下一首链接，
 * 不再等播到只剩 10 秒。三重保护：
 * 1. 代次保护——每次切歌 preloadGen++，旧定时器/旧任务作废，快速跳歌不堆积（单飞行）；
 * 2. 失败自动重试一次（10 秒后），仍失败才放弃，且不写空缓存；
 * 3. 原"剩 10 秒"兜底保留（info 为空时仍会触发）。
 */
const PRELOAD_DELAY_MS = 5000
const RETRY_DELAY_MS = 10000

const preloadMusicInfo = {
  isLoading: false,
  preProgress: 0,
  info: null as LX.Player.PlayMusicInfo | null,
}

let preloadGen = 0
let retried = false
let startTimer: ReturnType<typeof setTimeout> | null = null
let retryTimer: ReturnType<typeof setTimeout> | null = null

const clearTimers = () => {
  if (startTimer) {
    clearTimeout(startTimer)
    startTimer = null
  }
  if (retryTimer) {
    clearTimeout(retryTimer)
    retryTimer = null
  }
}

const resetPreloadInfo = () => {
  preloadGen++
  retried = false
  clearTimers()
  preloadMusicInfo.preProgress = 0
  preloadMusicInfo.info = null
  preloadMusicInfo.isLoading = false
}

const preloadNextMusicUrl = async() => {
  if (preloadMusicInfo.isLoading) return
  preloadMusicInfo.isLoading = true
  console.log('preload next music url')
  try {
    const info = await getNextPlayMusicInfo()
    if (info) {
      preloadMusicInfo.info = info
      let url = await getMusicUrl({ musicInfo: info.musicInfo }).catch(() => '')
      if (url) {
        console.log('preload url', url)
        const [cached, available] = await Promise.all([isCached(url), checkUrl(url).then(() => true).catch(() => false)])
        if (!cached && !available) {
          url = await getMusicUrl({ musicInfo: info.musicInfo, isRefresh: true }).catch(() => '')
          console.log('preload url refresh', url)
        }
      }
      // 【v75】预取失败：不写空缓存，10 秒后自动重试一次（代次不符则作废），仍失败才由"剩 10 秒"兜底接管
      if (!url) {
        preloadMusicInfo.info = null
        if (!retried) {
          retried = true
          const gen = preloadGen
          retryTimer = setTimeout(() => {
            retryTimer = null
            if (gen !== preloadGen) return
            void preloadNextMusicUrl()
          }, RETRY_DELAY_MS)
        }
        return
      }
      // 【v69】保存预取到的可用地址，切歌时 consumePreloadCache 直接复用跳过取址
      setPreloadCache(info, url)
    }
  } finally {
    preloadMusicInfo.isLoading = false
  }
}

const scheduleStartPreload = () => {
  clearTimers()
  const gen = preloadGen
  startTimer = setTimeout(() => {
    startTimer = null
    // 代次不符 = 中途又切歌了，本任务作废
    if (gen !== preloadGen) return
    if (!playerState.musicInfo.id) return
    void preloadNextMusicUrl()
  }, PRELOAD_DELAY_MS)
}

export default () => {
  const setProgress = (time: number) => {
    if (!playerState.musicInfo.id) return
    preloadMusicInfo.preProgress = time
  }

  const handleSetPlayInfo = () => {
    resetPreloadInfo()
    // 【v75】起播即预取：切歌 5 秒后开始预取下一首
    scheduleStartPreload()
  }

  const handleConfigUpdated: typeof global.state_event.configUpdated = (keys, settings) => {
    if (!keys.includes('player.togglePlayMethod')) return
    if (!preloadMusicInfo.info || preloadMusicInfo.info.isTempPlay) return
    resetRandomNextMusicInfo()
    preloadMusicInfo.info = null
    preloadMusicInfo.preProgress = playerState.progress.nowPlayTime
  }

  // 【v69】兜底保留：播到只剩 10 秒仍未预取到，现场补一次
  const handlePlayProgressChanged: typeof global.state_event.playProgressChanged = (progress) => {
    const duration = progress.maxPlayTime
    if (duration > 10 && duration - progress.nowPlayTime < 10 && !preloadMusicInfo.info) {
      void preloadNextMusicUrl()
    }
  }

  global.app_event.on('setProgress', setProgress)
  global.app_event.on('musicToggled', handleSetPlayInfo)
  global.state_event.on('configUpdated', handleConfigUpdated)
  global.state_event.on('playProgressChanged', handlePlayProgressChanged)
}
