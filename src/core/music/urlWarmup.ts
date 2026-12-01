import { getOtherSource, getOnlineOtherSourceMusicUrl, getPlayQuality } from './utils'
import { saveReserveUrl } from './urlReserve'
import settingState from '@/store/setting/state'

/**
 * 【v73 C2】后台预热：当前歌播放成功后，趁空闲把它在其他平台的候选地址
 * 预取一个存进备胎池（探活通过才入池）。播放中途主链报错时直接秒切。
 *
 * - 代次保护：全局代次号，切歌后旧任务发现自己代次过期立即放弃
 * - 同一时刻只允许一个在途预热任务（漫游快速切歌不堆积）
 * - 候选 URL 获取复用现有 getOnlineOtherSourceMusicUrl（音质表/缓存逻辑一致）
 */

let warmupSerial = 0
let inFlight = false

export const warmupReserveFor = async(musicInfo: LX.Music.MusicInfo | LX.Download.ListItem) => {
  const serial = ++warmupSerial
  if (inFlight) return
  // 本地/下载歌不需要预热（不在线取址）
  if ('progress' in musicInfo) return
  if (!['kw', 'kg', 'tx', 'wy', 'mg'].includes((musicInfo as LX.Music.MusicInfoOnline).source)) return
  const songId = musicInfo.id
  inFlight = true
  try {
    const otherSource = await getOtherSource(musicInfo)
    if (serial != warmupSerial) return
    for (const candidate of otherSource) {
      try {
        const quality = getPlayQuality(settingState.setting['player.playQuality'], candidate)
        if (!candidate.meta._qualitys[quality]) continue
        const result = await getOnlineOtherSourceMusicUrl({
          musicInfos: [{ ...candidate }],
          onToggleSource: () => {},
          isRefresh: false,
          apiId: null,
        })
        if (serial != warmupSerial) return
        // 备胎挂在「请求歌」名下（player 报错时按当前歌 id 取）
        const saved = await saveReserveUrl(songId, result.url)
        if (saved) return // 一个活胎就够
      } catch (err) {
        console.log('warmup candidate failed:', (err as Error).message)
        if (serial != warmupSerial) return
        continue
      }
    }
  } catch (err) {
    console.log('warmup failed:', (err as Error).message)
  } finally {
    if (serial == warmupSerial) inFlight = false
  }
}
