import settingState from '@/store/setting/state'
import { state as userApiState } from '@/store/userApi'
import { updateSetting } from '@/core/common'
import { getListMusics } from '@/utils/listManage'
import { LIST_IDS } from '@/config/constant'
import { getOtherSource, getOnlineOtherSourceMusicUrl } from '../utils'
import { setMergeMap, getMergeMap, getMergeNeedsReprobe } from '@/utils/musicSdk/api-source'
import { getUserApiFallbacksSync } from '@/utils/data'
import BackgroundTimer from 'react-native-background-timer'

/**
 * 【v73 C4】合并优质源：对四平台（kw/kg/tx/wy）逐个探测主源与备用源的
 * 取址速度与可用性，每个平台择最快成功者，生成「平台 → 源」合并映射。
 *
 * - 探测用用户默认播放列表前 3 首在线歌做真实取址（各平台找同歌），最真实
 * - 探测代次号：可取消（重新探测/还原/卸载组件时使旧探测失效）
 * - 探测期间正在播歌不受影响（runWithApi 同步上下文切换，不污染并行请求）
 * - 失效自动回落主源（api-source recordMergeResult，连续 5 次失败剔除映射）
 */

export const MERGE_PLATFORMS = ['kw', 'kg', 'tx', 'wy'] as const
const PROBE_API_TIMEOUT_MS = 8000
const TEST_SONG_COUNT = 3

type ProbeProgress = (text: string) => void

let probeSerial = 0

export const cancelProbeMerge = () => {
  probeSerial++
}

const apiName = (apiId: string): string =>
  userApiState.list.find(api => api.id == apiId)?.name ?? apiId

const withTimeout = async<T>(promise: Promise<T>, timeoutMs: number): Promise<T> => {
  return new Promise<T>((resolve, reject) => {
    const timer = BackgroundTimer.setTimeout(() => {
      reject(new Error('probe timeout'))
    }, timeoutMs)
    promise.then(result => {
      BackgroundTimer.clearTimeout(timer)
      resolve(result)
    }).catch(err => {
      BackgroundTimer.clearTimeout(timer)
      reject(err)
    })
  })
}

const getTestSongs = async(): Promise<LX.Music.MusicInfo[]> => {
  const musics = await getListMusics(LIST_IDS.DEFAULT)
  return musics.filter(m => !('progress' in m) && ['kw', 'kg', 'tx', 'wy', 'mg'].includes((m as LX.Music.MusicInfoOnline).source)).slice(0, TEST_SONG_COUNT) as LX.Music.MusicInfo[]
}

/** 找某平台的测试歌：用测试歌的跨平台匹配结果 */
const findPlatformCandidate = async(songs: LX.Music.MusicInfo[], source: string): Promise<LX.Music.MusicInfoOnline | null> => {
  for (const song of songs) {
    const others = await getOtherSource(song).catch(() => [])
    const hit = others.find(m => m.source == source)
    if (hit) return hit
  }
  return null
}

/**
 * 探测并生成合并映射。返回 null 表示被取消；
 * 某平台所有源都失败时不写入该平台（保持主源）。
 */
export const probeMergeSource = async(onProgress?: ProbeProgress): Promise<Record<string, string> | null> => {
  const serial = ++probeSerial
  // 【修复】i18n.t 内部依赖 this（this.getMessage），不能脱钩调用，必须 bind
  const t = global.i18n.t.bind(global.i18n)
  const activeApi = settingState.setting['common.apiSource']
  const fallbacks = getUserApiFallbacksSync().filter(id => id != activeApi)
  // 【修复】合并映射只作用于自定义音源（apisMap 注册表），内置源 id 不参与探测，
  // 传内置 id 会因 apisMap 无此条目全部失败
  const apiIds = [activeApi, ...fallbacks].filter(id => /^user_api/.test(id))

  if (!apiIds.length) throw new Error(t('setting_basic_merge_source_no_user_api'))

  const songs = await getTestSongs()
  if (!songs.length) throw new Error(t('setting_basic_merge_source_no_songs'))

  const result: Record<string, string> = {}
  for (const source of MERGE_PLATFORMS) {
    if (serial != probeSerial) return null
    onProgress?.(t('setting_basic_merge_source_probing_platform', { platform: platformName(source) }))
    const candidate = await findPlatformCandidate(songs, source)
    if (!candidate) continue
    const scores: Array<{ apiId: string, ms: number }> = []
    for (const apiId of apiIds) {
      if (serial != probeSerial) return null
      onProgress?.(t('setting_basic_merge_source_probing_api', { platform: platformName(source), name: apiName(apiId) }))
      const start = Date.now()
      try {
        await withTimeout(getOnlineOtherSourceMusicUrl({
          musicInfos: [{ ...candidate }],
          onToggleSource: () => {},
          isRefresh: false,
          apiId,
        }), PROBE_API_TIMEOUT_MS)
        scores.push({ apiId, ms: Date.now() - start })
      } catch { /* 该源该平台不可用 */ }
    }
    if (serial != probeSerial) return null
    if (scores.length) {
      scores.sort((a, b) => a.ms - b.ms)
      result[source] = scores[0].apiId
    }
  }
  if (serial != probeSerial) return null
  return result
}

/** 应用合并结果：持久化映射并切 merged 模式 */
export const applyMergeResult = async(map: Record<string, string>) => {
  await setMergeMap(map)
  if (Object.keys(map).length) {
    updateSetting({ 'source.mergeMode': 'merged' })
  } else {
    updateSetting({ 'source.mergeMode': 'off' })
  }
}

/** 还原：清映射 + 回 off 模式 */
export const restoreMerge = async() => {
  cancelProbeMerge()
  await setMergeMap({})
  updateSetting({ 'source.mergeMode': 'off' })
}

export const getMergeStatus = (): { mode: string, map: Record<string, string>, needsReprobe: Record<string, boolean> } => ({
  mode: settingState.setting['source.mergeMode'],
  map: getMergeMap() as Record<string, string>,
  needsReprobe: getMergeNeedsReprobe() as Record<string, boolean>,
})

export const platformName = (source: string): string => {
  switch (source) {
    case 'kw': return global.i18n.t('merge_platform_kw')
    case 'kg': return global.i18n.t('merge_platform_kg')
    case 'tx': return global.i18n.t('merge_platform_tx')
    case 'wy': return global.i18n.t('merge_platform_wy')
    default: return source
  }
}
