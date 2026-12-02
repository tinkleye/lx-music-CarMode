import settingState from '@/store/setting/state'
import { state as userApiState } from '@/store/userApi'
import { updateSetting } from '@/core/common'
import { getListMusics } from '@/utils/listManage'
import { LIST_IDS } from '@/config/constant'
import musicSdk from '@/utils/musicSdk'
import { toNewMusicInfo } from '@/utils'
import { getOnlineOtherSourceMusicUrl } from '../utils'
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
 * 【v76 B】探测专用跨平台搜索：直接调各平台 musicSearch.search，不再吞错
 * （原 getOtherSource→findMusic→searchMusic 链路把"接口异常"吞成"没搜到"）。
 * 匹配分两层：
 * - 严格：歌名（过滤符号转小写后）相等 + 歌手互含
 * - 降级：歌名互含 + 歌手互含（不比时长）——仅用于探测各源取址速度，
 *   不进入真实播放链路（真实播放换源仍走 findMusic 严格匹配）
 * 区分两种失败：所有搜索请求都异常 → 接口问题；有正常响应但无候选 → 无匹配。
 */
const filterSongStr = (str: unknown): string =>
  typeof str == 'string'
    ? str.replace(/\s|'|\.|,|，|&|"|、|\(|\)|（|）|`|~|-|<|>|\||\/|\]|\[|!|！/g, '').toLowerCase()
    : ''

interface PlatformSearchState {
  candidate: LX.Music.MusicInfoOnline | null
  strict: boolean
  searched: number
  failed: number
}

const collectPlatformCandidates = async(
  songs: LX.Music.MusicInfo[],
  onProgress: ProbeProgress,
  t: (key: any, data?: Record<string, any>) => string,
): Promise<{ candidates: Record<string, LX.Music.MusicInfoOnline>, searchError: Record<string, boolean> }> => {
  const states: Record<string, PlatformSearchState> = {}
  for (const source of MERGE_PLATFORMS) {
    states[source] = { candidate: null, strict: false, searched: 0, failed: 0 }
  }

  for (const song of songs) {
    // 所有平台都拿到严格候选就提前结束
    if (MERGE_PLATFORMS.every(s => states[s].strict)) break
    onProgress?.(t('setting_basic_merge_source_matching', { name: song.name }))
    const fName = filterSongStr(song.name)
    const fSinger = filterSongStr((song as LX.Music.MusicInfoOnline).singer ?? '')

    await Promise.all(MERGE_PLATFORMS.map(async(source) => {
      const st = states[source]
      if (st.strict) return
      st.searched++
      let list: LX.Music.MusicInfoOnline[]
      try {
        const result = await musicSdk[source].musicSearch.search(`${song.name} ${song.singer ?? ''}`.trim(), 1, 25)
        list = result?.list ?? []
      } catch {
        st.failed++ // 搜索接口异常：计数，不吞成"没搜到"
        return
      }
      if (!list.length) return
      let loose: LX.Music.MusicInfoOnline | null = null
      for (const item of list) {
        const iName = filterSongStr(item.name)
        const iSinger = filterSongStr(item.singer)
        const nameEq = !!fName && iName == fName
        const nameInc = !!fName && !!iName && (fName.includes(iName) || iName.includes(fName))
        const singerInc = !fSinger || !iSinger || fSinger.includes(iSinger) || iSinger.includes(fSinger)
        if (nameEq && singerInc) { // 严格命中：歌名相等 + 歌手互含
          st.candidate = item
          st.strict = true
          return
        }
        if (nameInc && singerInc && !loose) loose = item // 降级候选（探测专用）
      }
      if (loose && !st.candidate) st.candidate = loose
    }))
  }

  const candidates: Record<string, LX.Music.MusicInfoOnline> = {}
  const searchError: Record<string, boolean> = {}
  for (const source of MERGE_PLATFORMS) {
    const st = states[source]
    if (st.candidate) {
      // 【v77 修复】搜索结果是旧结构（songmid/types/_types，无 meta），
      // 必须与真实换源链路（getOtherSource 的 map(toNewMusicInfo)）做同一转换，
      // 补齐 meta._qualitys，否则 getOnlineOtherSourceMusicUrl 预检直接 TypeError，
      // 被探测 try/catch 吞掉后表现为"源地址全部失败"
      candidates[source] = toNewMusicInfo(st.candidate) as LX.Music.MusicInfoOnline
    } else if (st.searched > 0 && st.failed == st.searched) {
      // 所有搜索请求都失败 → 该平台内置搜索接口异常（与用户音源无关）
      searchError[source] = true
    }
  }
  return { candidates, searchError }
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

  const { candidates, searchError } = await collectPlatformCandidates(songs, onProgress!, t)

  const map: Record<string, string> = {}
  const detail: Record<string, string> = {}
  for (const source of MERGE_PLATFORMS) {
    if (serial != probeSerial) return null
    const candidate = candidates[source]
    // 该平台拿不到候选：区分"搜索接口异常"与"真无匹配"
    if (!candidate) {
      detail[source] = searchError[source]
        ? t('setting_basic_merge_source_search_failed', { platform: platformName(source) })
        : t('setting_basic_merge_source_no_match')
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
