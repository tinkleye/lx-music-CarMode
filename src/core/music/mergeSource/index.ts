import settingState from '@/store/setting/state'
import { state as userApiState } from '@/store/userApi'
import { updateSetting } from '@/core/common'
import { getListMusics } from '@/utils/listManage'
import { LIST_IDS } from '@/config/constant'
import { getOtherSource, getOnlineOtherSourceMusicUrl } from '../utils'
import { setMergeMap, getMergeMap, getMergeNeedsReprobe } from '@/utils/musicSdk/api-source'
import { ensureUserApiReady } from '@/core/userApi'
import BackgroundTimer from 'react-native-background-timer'

/**
 * 【v73 C4】合并优质源：对四平台（kw/kg/tx/wy）逐个探测各自定义源的
 * 取址速度与可用性，每个平台择最快成功者，生成「平台 → 源」合并映射。
 *
 * 【v75 改造】
 * - 探测范围从「主源 + 备用源」扩大到**所有已导入的自定义音源**（按需预加载脚本），
 *   没配备用源也能全量参与——之前只有 1 个候选导致"结果跟着主源走"
 * - 跨平台匹配搜索只做一遍（5 首测试歌 × 1 次），四个平台复用结果，探测更快
 * - 同平台内所有源**并发**探测，总耗时 ≈ 最慢一个源
 * - 平台无结果时返回明确原因（无匹配歌曲 / 全部源取址失败），不再静默跳过
 *
 * - 探测代次号：可取消（重新探测/还原/卸载组件时使旧探测失效）
 * - 探测期间正在播歌不受影响（runWithApi 同步上下文切换，不污染并行请求）
 * - 失效自动回落主源（api-source recordMergeResult，连续 5 次失败剔除映射）
 */

export const MERGE_PLATFORMS = ['kw', 'kg', 'tx', 'wy'] as const
const PROBE_API_TIMEOUT_MS = 8000
const TEST_SONG_COUNT = 5

export interface MergeProbeResult {
  map: Record<string, string>
  /** 平台 → 失败原因（已 i18n），仅无结果的平台有值 */
  detail: Record<string, string>
}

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

/**
 * 跨平台匹配只做一遍：对每首测试歌调一次 getOtherSource，
 * 把四个平台的候选汇总成「平台 → 候选歌」表，供全部平台复用。
 */
const collectPlatformCandidates = async(
  songs: LX.Music.MusicInfo[],
  onProgress: ProbeProgress,
  t: (key: any, data?: Record<string, any>) => string,
): Promise<Record<string, LX.Music.MusicInfoOnline>> => {
  const candidates: Record<string, LX.Music.MusicInfoOnline> = {}
  for (const song of songs) {
    if (Object.keys(candidates).length == MERGE_PLATFORMS.length) break
    onProgress?.(t('setting_basic_merge_source_matching', { name: song.name }))
    const others = await getOtherSource(song).catch(() => [])
    for (const m of others) {
      if (MERGE_PLATFORMS.includes(m.source as any) && !candidates[m.source]) candidates[m.source] = m
    }
  }
  return candidates
}

/**
 * 探测并生成合并映射。返回 null 表示被取消；
 * 某平台无结果时 detail 记录明确原因，不写入该平台映射（保持主源）。
 */
export const probeMergeSource = async(onProgress?: ProbeProgress): Promise<MergeProbeResult | null> => {
  const serial = ++probeSerial
  // 【修复】i18n.t 内部依赖 this（this.getMessage），不能脱钩调用，必须 bind
  const t = global.i18n.t.bind(global.i18n)
  // 【v75】探测范围 = 所有已导入的自定义音源（不再只看主源 + 备用源）
  const apiIds = [...new Set(userApiState.list.map(api => api.id))].filter(id => /^user_api/.test(id))

  if (!apiIds.length) throw new Error(t('setting_basic_merge_source_no_user_api'))

  // 未加载的源按需预加载脚本（已加载的直接通过），加载失败的源剔除出探测
  onProgress?.(t('setting_basic_merge_source_loading'))
  const readyFlags = await Promise.all(apiIds.map(id => ensureUserApiReady(id).catch(() => false)))
  const readyIds = apiIds.filter((_, i) => readyFlags[i])
  if (!readyIds.length) throw new Error(t('setting_basic_merge_source_no_user_api'))

  const songs = await getTestSongs()
  if (!songs.length) throw new Error(t('setting_basic_merge_source_no_songs'))

  const candidates = await collectPlatformCandidates(songs, onProgress!, t)

  const map: Record<string, string> = {}
  const detail: Record<string, string> = {}
  for (const source of MERGE_PLATFORMS) {
    if (serial != probeSerial) return null
    const candidate = candidates[source]
    // 测试歌里找不到该平台的歌：如实记录原因
    if (!candidate) {
      detail[source] = t('setting_basic_merge_source_no_match')
      continue
    }
    onProgress?.(t('setting_basic_merge_source_probing_platform', { platform: platformName(source) }))
    // 同平台内所有源并发探测，总耗时 ≈ 最慢一个源
    const scores = await Promise.all(readyIds.map(async(apiId) => {
      const start = Date.now()
      try {
        await withTimeout(getOnlineOtherSourceMusicUrl({
          musicInfos: [{ ...candidate }],
          onToggleSource: () => {},
          isRefresh: false,
          apiId,
        }), PROBE_API_TIMEOUT_MS)
        return { apiId, ms: Date.now() - start }
      } catch { return null }
    }))
    if (serial != probeSerial) return null
    const okScores = scores.filter((s): s is { apiId: string, ms: number } => s != null)
    if (okScores.length) {
      okScores.sort((a, b) => a.ms - b.ms)
      map[source] = okScores[0].apiId
    } else {
      detail[source] = t('setting_basic_merge_source_all_failed', { count: readyIds.length })
    }
  }
  if (serial != probeSerial) return null
  return { map, detail }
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
