/**
 * 【v69】预取地址缓存：preloadNextMusic 预取到可用地址后写入，
 * player 切歌时读取复用，避免再次走完整取址链路（主源 + 备用源逐个超时）。
 *
 * 独立成模块是为了避免 preloadNextMusic ↔ player 的循环依赖：
 * preloadNextMusic 依赖 player 的 getNextPlayMusicInfo，不能再让 player 反向依赖它。
 */

let cachedInfo: LX.Player.PlayMusicInfo | null = null
let cachedUrl = ''

/** 预取成功 / 重置时写入（info=null 表示清空） */
export const setPreloadCache = (info: LX.Player.PlayMusicInfo | null, url: string) => {
  cachedInfo = info
  cachedUrl = url
}

/**
 * 切歌时消费：同一首歌（id 匹配）返回预取地址并清空，否则返回空串。
 * 匹配失败（手动切歌 / 随机跳歌）不消费，保留给后续可能的同曲复用。
 * 下载中的歌曲（ListItem 无 id）不参与预取复用。
 */
export const consumePreloadCache = (musicInfo: LX.Music.MusicInfo | LX.Download.ListItem): string => {
  const preloaded = cachedInfo?.musicInfo
  if (!preloaded || !cachedUrl) return ''
  if ('progress' in musicInfo || 'progress' in preloaded) return ''
  if (preloaded.id != musicInfo.id) return ''
  const url = cachedUrl
  cachedUrl = ''
  return url
}
