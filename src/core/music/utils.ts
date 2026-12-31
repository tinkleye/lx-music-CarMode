import musicSdk, { findMusic } from '@/utils/musicSdk'
import {
  // getOtherSource as getOtherSourceFromStore,
  // saveOtherSource as saveOtherSourceFromStore,
  getUserApiFallbacks,
  getUserApiFallbacksSync,
  getMusicUrl as getStoreMusicUrl,
  getPlayerLyric as getStoreLyric,
} from '@/utils/data'
import { langS2T, toNewMusicInfo, toOldMusicInfo } from '@/utils'
import { assertApiSupport, toast } from '@/utils/tools'
import settingState from '@/store/setting/state'
import { state as userApiState } from '@/store/userApi'
import { requestMsg } from '@/utils/message'
import { ensureUserApiReady } from '@/core/userApi'
import BackgroundTimer from 'react-native-background-timer'
import { apis, getQualityList, runWithApi, recordMergeResult } from '@/utils/musicSdk/api-source'
import { promoteBackupToMain } from '@/core/apiSource'


/**
 * 【v114】音源取址策略（P0 修复）：
 *   - 单首歌取址总时限 16 秒（含重试与音质降级），到点立即报超时走失败流程；
 *   - 主源 init 失败不再挡住备用源；没导音源用独立错误码，播放器据此引导去设置；
 *   - 备用源救回播放且满足门槛（源级失败 / 连续 2 首主源失败）时，自动永久转正为主源；
 *   - 失败源 60 秒冷却、备用源失败负缓存（见 userApi.ts），避免每首歌重复等超时。
 */
export const URL_TOTAL_TIMEOUT = 16_000
/** 主源 + 跨平台换源阶段最多占用（留约 7 秒给备用源与音质降级） */
const MAIN_STAGE_BUDGET = 9_000
/** 主源初始化最久等多久（有备用源时，超时直接跳过主源） */
const MAIN_INIT_WAIT = 2_000
/** 单个备用源加载上限（原 15s） */
const BACKUP_INIT_MAX = 5_000
/** 失败源冷却时间 */
const SOURCE_COOLDOWN = 60_000
/** 主源连续失败几首（且被备用源救回）才永久切主源 */
const MAIN_FAIL_STREAK_TO_SWITCH = 2

export const ERR_NO_SOURCE = 'NO_API_SOURCE'
export const ERR_MAIN_INIT_FAILED = 'MAIN_INIT_FAILED'
export const ERR_URL_TIMEOUT = 'URL_TIMEOUT'

const createErr = (code: string, message: string) => Object.assign(new Error(message), { code })
export const createUrlTimeoutError = () => createErr(ERR_URL_TIMEOUT, global.i18n.t('player__get_url_timeout'))

/** 到 deadlineAt 还没结果就按超时失败（被放弃的底层请求继续在后台跑完，结果丢弃） */
export const withDeadline = <T>(promise: Promise<T>, deadlineAt: number): Promise<T> => {
  const ms = deadlineAt - Date.now()
  if (ms <= 0) return Promise.reject(createUrlTimeoutError())
  return new Promise<T>((resolve, reject) => {
    const timer = setTimeout(() => { reject(createUrlTimeoutError()) }, ms)
    promise.then(result => {
      clearTimeout(timer)
      resolve(result)
    }).catch((err: any) => {
      clearTimeout(timer)
      reject(err)
    })
  })
}

const raceBool = (promise: Promise<boolean> | undefined, ms: number): Promise<boolean> => {
  if (!promise || ms <= 0) return Promise.resolve(false)
  return new Promise<boolean>(resolve => {
    let settled = false
    const finish = (value: boolean) => {
      if (settled) return
      settled = true
      clearTimeout(timer)
      resolve(value)
    }
    const timer = setTimeout(() => { finish(false) }, ms)
    promise.then(v => { finish(!!v) }).catch(() => { finish(false) })
  })
}

// 【v114】主源失败计数与「源级失败」标记（供自动永久切主源判定）
let mainFailStreak = 0
let mainFailedSourceLevel = false
let mainCooldown = { apiId: '', at: 0 }
// 备用源失败冷却（同一失败源 60 秒内不再每首歌重等一遍）
const backupCoolingAt = new Map<string, number>()
const isBackupCooling = (apiId: string) => {
  const at = backupCoolingAt.get(apiId)
  return !!at && Date.now() - at < SOURCE_COOLDOWN
}
const markBackupCooling = (apiId: string) => {
  backupCoolingAt.set(apiId, Date.now())
}
const isSourceLevelError = (err: any): boolean => {
  const msg = String(err?.message ?? '')
  return msg == 'source init failed' || msg.startsWith('Api is not found')
}

const getOtherSourcePromises = new Map()
export const existTimeExp = /\[\d{1,2}:.*\d{1,4}\]/
const otherSourceCache = new Map<LX.Music.MusicInfo | LX.Download.ListItem, LX.Music.MusicInfoOnline[]>()

export const getOtherSource = async(musicInfo: LX.Music.MusicInfo | LX.Download.ListItem, isRefresh = false): Promise<LX.Music.MusicInfoOnline[]> => {
  // if (!isRefresh) {
  //   const cachedInfo = await getOtherSourceFromStore(musicInfo.id)
  //   if (cachedInfo.length) return cachedInfo
  // }
  if (otherSourceCache.has(musicInfo)) return otherSourceCache.get(musicInfo)!
  let key: string
  let searchMusicInfo: {
    name: string
    singer: string
    source: string
    albumName: string
    interval: string
  }
  if ('progress' in musicInfo) {
    key = `local_${musicInfo.id}`
    searchMusicInfo = {
      name: musicInfo.metadata.musicInfo.name,
      singer: musicInfo.metadata.musicInfo.singer,
      source: musicInfo.metadata.musicInfo.source,
      albumName: musicInfo.metadata.musicInfo.meta.albumName,
      interval: musicInfo.metadata.musicInfo.interval ?? '',
    }
  } else {
    key = `${musicInfo.source}_${musicInfo.id}`
    searchMusicInfo = {
      name: musicInfo.name,
      singer: musicInfo.singer,
      source: musicInfo.source,
      albumName: musicInfo.meta.albumName,
      interval: musicInfo.interval ?? '',
    }
  }
  if (getOtherSourcePromises.has(key)) return getOtherSourcePromises.get(key)

  const promise = new Promise<LX.Music.MusicInfoOnline[]>((resolve, reject) => {
    let timeout: null | number = BackgroundTimer.setTimeout(() => {
      timeout = null
      reject(new Error('find music timeout'))
    }, 12_000)
    findMusic(searchMusicInfo).then((otherSource) => {
      if (otherSourceCache.size > 10) otherSourceCache.clear()
      const source = otherSource.map(toNewMusicInfo) as LX.Music.MusicInfoOnline[]
      otherSourceCache.set(musicInfo, source)
      resolve(source)
    }).catch(reject).finally(() => {
      if (timeout) BackgroundTimer.clearTimeout(timeout)
    })
  }).then((otherSource) => {
    // if (otherSource.length) void saveOtherSourceFromStore(musicInfo.id, otherSource)
    return otherSource
  }).finally(() => {
    if (getOtherSourcePromises.has(key)) getOtherSourcePromises.delete(key)
  })
  getOtherSourcePromises.set(key, promise)
  return promise
}


export const buildLyricInfo = async(lyricInfo: MakeOptional<LX.Player.LyricInfo, 'rawlrcInfo'>): Promise<LX.Player.LyricInfo> => {
  if (!settingState.setting['player.isS2t']) {
    // @ts-expect-error
    if (lyricInfo.rawlrcInfo) return lyricInfo
    return { ...lyricInfo, rawlrcInfo: { ...lyricInfo } }
  }

  if (settingState.setting['player.isS2t']) {
    const tasks = [
      lyricInfo.lyric ? langS2T(lyricInfo.lyric) : Promise.resolve(''),
      lyricInfo.tlyric ? langS2T(lyricInfo.tlyric) : Promise.resolve(''),
      lyricInfo.rlyric ? langS2T(lyricInfo.rlyric) : Promise.resolve(''),
      lyricInfo.lxlyric ? langS2T(lyricInfo.lxlyric) : Promise.resolve(''),
    ]
    if (lyricInfo.rawlrcInfo) {
      tasks.push(lyricInfo.lyric ? langS2T(lyricInfo.lyric) : Promise.resolve(''))
      tasks.push(lyricInfo.tlyric ? langS2T(lyricInfo.tlyric) : Promise.resolve(''))
      tasks.push(lyricInfo.rlyric ? langS2T(lyricInfo.rlyric) : Promise.resolve(''))
      tasks.push(lyricInfo.lxlyric ? langS2T(lyricInfo.lxlyric) : Promise.resolve(''))
    }
    return Promise.all(tasks).then(([lyric, tlyric, rlyric, lxlyric, lyric_raw, tlyric_raw, rlyric_raw, lxlyric_raw]) => {
      const rawlrcInfo = lyric_raw ? {
        lyric: lyric_raw,
        tlyric: tlyric_raw,
        rlyric: rlyric_raw,
        lxlyric: lxlyric_raw,
      } : {
        lyric,
        tlyric,
        rlyric,
        lxlyric,
      }
      return {
        lyric,
        tlyric,
        rlyric,
        lxlyric,
        rawlrcInfo,
      }
    })
  }

  // @ts-expect-error
  return lyricInfo.rawlrcInfo ? lyricInfo : { ...lyricInfo, rawlrcInfo: { ...lyricInfo } }
}

export const getCachedLyricInfo = async(musicInfo: LX.Music.MusicInfo): Promise<LX.Player.LyricInfo | null> => {
  let lrcInfo = await getStoreLyric(musicInfo)
  // lrcInfo = {}
  if (existTimeExp.test(lrcInfo.lyric) && lrcInfo.tlyric != null) {
    // if (musicInfo.lrc.startsWith('\ufeff[id:$00000000]')) {
    //   let str = musicInfo.lrc.replace('\ufeff[id:$00000000]\n', '')
    //   commit('setLrc', { musicInfo, lyric: str, tlyric: musicInfo.tlrc, lxlyric: musicInfo.tlrc })
    // } else if (musicInfo.lrc.startsWith('[id:$00000000]')) {
    //   let str = musicInfo.lrc.replace('[id:$00000000]\n', '')
    //   commit('setLrc', { musicInfo, lyric: str, tlyric: musicInfo.tlrc, lxlyric: musicInfo.tlrc })
    // }

    // if (lrcInfo.lxlyric == null) {
    //   switch (musicInfo.source) {
    //     case 'kg':
    //     case 'kw':
    //     case 'mg':
    //       break
    //     default:
    //       return lrcInfo
    //   }
    // } else
    if (lrcInfo.rlyric == null) {
      if (!['wy', 'kg'].includes(musicInfo.source)) return lrcInfo
    } else return lrcInfo
  }
  return null
}

/**
 * 【v114】本地/下载歌曲借用脚本取地址、歌词、封面时，主源没就绪也能落到备用源。
 * 返回 null 表示用主源；返回 apiId 表示用该备用源。
 */
const resolveLocalApiContext = async(): Promise<string | null> => {
  if (!userApiState.list.length) throw createErr(ERR_NO_SOURCE, global.i18n.t('user_api_no_source_tip'))
  if (await raceBool(global.lx.apiInitPromise?.[0], MAIN_INIT_WAIT)) return null

  let backups = getUserApiFallbacksSync().filter(id => !isBackupCooling(id))
  if (!backups.length) backups = (await getUserApiFallbacks().catch(() => [])).filter(id => !isBackupCooling(id))
  for (const apiId of backups) {
    const ready = await ensureUserApiReady(apiId, BACKUP_INIT_MAX).catch(() => false)
    if (ready) return apiId
    markBackupCooling(apiId)
  }
  throw createErr(ERR_MAIN_INIT_FAILED, global.i18n.t('user_api_main_init_failed_tip'))
}

/** 在「主源或第一个可用的备用源」上下文中执行一次同步取 api 对象的调用 */
const runWithLocalApis = async<T>(run: (localApi: any) => T): Promise<T> => {
  const apiId = await resolveLocalApiContext()
  const exec = () => run(apis('local'))
  return apiId ? runWithApi(apiId, exec) : exec()
}

export const getOnlineOtherSourceMusicUrlByLocal = async(musicInfo: LX.Music.MusicInfoLocal, isRefresh: boolean): Promise<{
  url: string
  quality: LX.Quality
  isFromCache: boolean
}> => {
  const quality = '128k'

  const cachedUrl = await getStoreMusicUrl(musicInfo, quality)
  if (cachedUrl && !isRefresh) return { url: cachedUrl, quality, isFromCache: true }

  let reqPromise
  try {
    reqPromise = await runWithLocalApis(localApi => localApi.getMusicUrl(toOldMusicInfo(musicInfo), null).promise)
  } catch (err: any) {
    reqPromise = Promise.reject(err)
  }

  return reqPromise.then(({ url }: { url: string }) => {
    return { url, quality, isFromCache: false }
  })
}

export const getOnlineOtherSourceLyricByLocal = async(musicInfo: LX.Music.MusicInfoLocal, isRefresh: boolean): Promise<{
  lyricInfo: LX.Music.LyricInfo
  isFromCache: boolean
}> => {
  const lyricInfo = await getCachedLyricInfo(musicInfo)
  if (lyricInfo && !isRefresh) return { lyricInfo, isFromCache: true }

  let reqPromise
  try {
    reqPromise = await runWithLocalApis(localApi => localApi.getLyric(toOldMusicInfo(musicInfo)).promise)
  } catch (err: any) {
    reqPromise = Promise.reject(err)
  }

  return reqPromise.then((lyricInfo: LX.Music.LyricInfo) => {
    return { lyricInfo, isFromCache: false }
  })
}

export const getOnlineOtherSourcePicByLocal = async(musicInfo: LX.Music.MusicInfoLocal): Promise<{
  url: string
}> => {
  let reqPromise
  try {
    reqPromise = await runWithLocalApis(localApi => localApi.getPic(toOldMusicInfo(musicInfo)).promise)
  } catch (err: any) {
    reqPromise = Promise.reject(err)
  }

  return reqPromise.then((url: string) => {
    return { url }
  })
}

export const TRY_QUALITYS_LIST = ['flac24bit', 'flac', '320k'] as const
type TryQualityType = typeof TRY_QUALITYS_LIST[number]
const ALL_QUALITYS: LX.Quality[] = ['flac24bit', 'flac', 'wav', 'ape', '320k', '192k', '128k']
export const getPlayQuality = (highQuality: LX.Quality, musicInfo: LX.Music.MusicInfoOnline): LX.Quality => {
  let type: LX.Quality = '128k'
  if (TRY_QUALITYS_LIST.includes(highQuality as TryQualityType)) {
    let list = global.lx.qualityList[musicInfo.source]

    let t = TRY_QUALITYS_LIST
      .slice(TRY_QUALITYS_LIST.indexOf(highQuality as TryQualityType))
      .find(q => musicInfo.meta._qualitys[q] && list?.includes(q))

    if (t) type = t
  }
  return type
}

/**
 * 【改造】备用源取址时用该源自己的音质表挑音质。
 * 备用源没有声明支持某个平台（理论上不存在）时，退化为歌曲本身可用的最高音质。
 */
const getPlayQualityWithApi = (apiId: string, highQuality: LX.Quality, musicInfo: LX.Music.MusicInfoOnline): LX.Quality => {
  const list = getQualityList(apiId)[musicInfo.source]
  const qualitys = musicInfo.meta._qualitys as Record<string, boolean>
  if (!list?.length) return ALL_QUALITYS.find(q => qualitys[q]) ?? '128k'
  let type: LX.Quality = '128k'
  if (TRY_QUALITYS_LIST.includes(highQuality as TryQualityType)) {
    const t = TRY_QUALITYS_LIST
      .slice(TRY_QUALITYS_LIST.indexOf(highQuality as TryQualityType))
      .find(q => qualitys[q] && list.includes(q))
    if (t) type = t
  }
  return type
}

/**
 * 发起一次取址请求。apiId 为空表示用当前主源；
 * 传了 apiId 时只在「同步获取 api 对象」的瞬间切换上下文，不会污染并行请求。
 */
const getMusicUrlRequest = (apiId: string | null, musicInfo: LX.Music.MusicInfoOnline, quality: LX.Quality) => {
  const run = () => musicSdk[musicInfo.source].getMusicUrl(toOldMusicInfo(musicInfo), quality).promise
  let req: Promise<{ url: string, type: LX.Quality }>
  try {
    req = apiId ? runWithApi(apiId, run) : run()
  } catch (err: any) {
    return Promise.reject(err)
  }
  // 【v73 C4】合并模式下记录各平台源成败：连续失败由 api-source 自动剔除映射回落主源
  if (!apiId && settingState.setting['source.mergeMode'] == 'merged') {
    req.then(() => recordMergeResult(musicInfo.source, true)).catch(() => recordMergeResult(musicInfo.source, false)).catch(() => {})
  }
  return req
}

export const getOnlineOtherSourceMusicUrl = async({ musicInfos, quality, onToggleSource, isRefresh, retryedSource = [], apiId = null, deadlineAt }: {
  musicInfos: LX.Music.MusicInfoOnline[]
  quality?: LX.Quality
  onToggleSource: (musicInfo?: LX.Music.MusicInfoOnline) => void
  isRefresh: boolean
  retryedSource?: LX.OnlineSource[]
  apiId?: string | null
  deadlineAt?: number
}): Promise<{
  url: string
  musicInfo: LX.Music.MusicInfoOnline
  quality: LX.Quality
  isFromCache: boolean
}> => {
  if (!apiId && !await global.lx.apiInitPromise[0]) throw new Error('source init failed')

  let musicInfo: LX.Music.MusicInfoOnline | null = null
  let itemQuality: LX.Quality | null = null
  // eslint-disable-next-line no-cond-assign
  while (musicInfo = (musicInfos.shift()!)) {
    // 【v114】候选逐个取址也受总时限约束，不再一个个耗到底
    if (deadlineAt && Date.now() >= deadlineAt) throw createUrlTimeoutError()
    if (retryedSource.includes(musicInfo.source)) continue
    retryedSource.push(musicInfo.source)
    // 备用源按「支持全平台」处理，不因主源的音质表缺少该平台而跳过
    if (!apiId && !assertApiSupport(musicInfo.source)) continue
    itemQuality = quality ?? (apiId
      ? getPlayQualityWithApi(apiId, settingState.setting['player.playQuality'], musicInfo)
      : getPlayQuality(settingState.setting['player.playQuality'], musicInfo))
    if (!musicInfo.meta._qualitys[itemQuality]) continue

    console.log('try toggle to: ', musicInfo.source, musicInfo.name, musicInfo.singer, musicInfo.interval, apiId ?? 'main')
    onToggleSource(musicInfo)
    break
  }
  if (!musicInfo || !itemQuality) throw new Error(global.i18n.t('toggle_source_failed'))

  const cachedUrl = await getStoreMusicUrl(musicInfo, itemQuality)
  if (cachedUrl && !isRefresh) return { url: cachedUrl, musicInfo, quality: itemQuality, isFromCache: true }

  // retryedSource.includes(musicInfo.source)
  return getMusicUrlRequest(apiId, musicInfo, itemQuality).then(({ url, type }: { url: string, type: LX.Quality }) => {
    return { musicInfo, url, quality: type, isFromCache: false }
  }).catch((err: any) => {
    if (err.message == requestMsg.tooManyRequests) throw err
    console.log(err)
    return getOnlineOtherSourceMusicUrl({ musicInfos, quality, onToggleSource, isRefresh, retryedSource, apiId, deadlineAt })
  })
}

interface GetOnlineMusicUrlParams {
  musicInfo: LX.Music.MusicInfoOnline
  quality?: LX.Quality
  isRefresh: boolean
  allowToggleSource: boolean
  onToggleSource: (musicInfo?: LX.Music.MusicInfoOnline) => void
  deadlineAt?: number
}

/**
 * 在指定音源下取址（含跨平台换源）。apiId 为空表示当前主源。
 */
const getOnlineMusicUrlByApi = async(apiId: string | null, { musicInfo, quality, onToggleSource, isRefresh, allowToggleSource, deadlineAt }: GetOnlineMusicUrlParams): Promise<{
  url: string
  musicInfo: LX.Music.MusicInfoOnline
  quality: LX.Quality
  isFromCache: boolean
}> => {
  const targetQuality = quality ?? (apiId
    ? getPlayQualityWithApi(apiId, settingState.setting['player.playQuality'], musicInfo)
    : getPlayQuality(settingState.setting['player.playQuality'], musicInfo))

  return getMusicUrlRequest(apiId, musicInfo, targetQuality).then(({ url, type }: { url: string, type: LX.Quality }) => {
    return { musicInfo, url, quality: type, isFromCache: false }
  }).catch(async(err: any) => {
    console.log(err)
    if (!allowToggleSource || err.message == requestMsg.tooManyRequests) throw err
    if (deadlineAt && Date.now() >= deadlineAt) throw createUrlTimeoutError()
    onToggleSource()
    // eslint-disable-next-line @typescript-eslint/promise-function-async
    return getOtherSource(musicInfo).then(otherSource => {
      // console.log('find otherSource', otherSource.length)
      if (otherSource.length) {
        return getOnlineOtherSourceMusicUrl({
          musicInfos: [...otherSource],
          onToggleSource,
          quality,
          isRefresh,
          retryedSource: [musicInfo.source],
          apiId,
          deadlineAt,
        })
      }
      throw err
    })
  })
}

/**
 * 获取在线音乐URL。
 *
 * 【改造】主源（含跨平台换源）全部失败后，按用户设置的顺序依次尝试备用源，
 * 对同一首歌再取一次地址。
 * 【v114】16 秒总时限 + 失败源 60 秒冷却 + 备用源救回后自动永久转正主源
 * （门槛：主源源级失败，或连续 2 首主源失败都被备用源救回）。原先「3 分钟记忆最近成功备源」
 * 的滑窗逻辑已删除——转正后下一首直接走新主源。
 */
export const handleGetOnlineMusicUrl = async(params: GetOnlineMusicUrlParams): Promise<{
  url: string
  musicInfo: LX.Music.MusicInfoOnline
  quality: LX.Quality
  isFromCache: boolean
}> => {
  // 【v114】没导过任何自定义源：直接给「去设置导入」的明确错误，不再兜圈报「换源失败」
  if (!userApiState.list.length) throw createErr(ERR_NO_SOURCE, global.i18n.t('user_api_no_source_tip'))

  const deadlineAt = params.deadlineAt ?? Date.now() + URL_TOTAL_TIMEOUT
  const remain = () => deadlineAt - Date.now()
  const activeApi = settingState.setting['common.apiSource']
  let lastError: any

  const syncBackups = getUserApiFallbacksSync().filter(id => id != activeApi)
  const mainCooling = mainCooldown.apiId == activeApi && Date.now() - mainCooldown.at < SOURCE_COOLDOWN

  // 主源是否可用：初始化未完成/失败都算未就绪；冷却中且有备用源时直接跳过主源
  let mainReady = false
  let mainAttempted = false
  let mainSkippedByCooldown = false
  if (mainCooling && syncBackups.length) {
    mainReady = false
    mainSkippedByCooldown = true
  } else {
    const initWait = syncBackups.length ? Math.min(remain(), MAIN_INIT_WAIT) : Math.min(remain(), MAIN_STAGE_BUDGET)
    mainReady = await raceBool(global.lx.apiInitPromise?.[0], initWait)
  }

  if (mainReady) {
    mainAttempted = true
    try {
      // 【v114】主源阶段（主源 + 跨平台换源）整体预算 9 秒；超时/失败后继续走备用源
      const result = await withDeadline(
        getOnlineMusicUrlByApi(null, { ...params, deadlineAt }),
        Math.min(deadlineAt, Date.now() + MAIN_STAGE_BUDGET),
      )
      mainFailStreak = 0
      mainFailedSourceLevel = false
      mainCooldown = { apiId: '', at: 0 }
      return result
    } catch (err: any) {
      // 服务器限流时不折腾备用源，交给上层稍后重试
      if (err?.message == requestMsg.tooManyRequests) throw err
      lastError = err
      mainFailStreak++
      if (isSourceLevelError(err)) {
        mainFailedSourceLevel = true
        mainCooldown = { apiId: activeApi, at: Date.now() }
      }
    }
  } else {
    // 主源未就绪（init 失败/超时）或冷却中：跳过主源那一跳，直接进备用源
    mainFailStreak++
    mainFailedSourceLevel = true
    // 冷却跳过时不续期，保证 60 秒后主源会被重新尝试
    if (!mainSkippedByCooldown) mainCooldown = { apiId: activeApi, at: Date.now() }
  }

  let backups = syncBackups
  // 缓存还没加载（极少见）时补读一次，避免备用源静默失效
  if (!backups.length) backups = (await getUserApiFallbacks().catch(() => [])).filter(id => id != activeApi)

  for (const apiId of backups) {
    if (remain() <= 0) {
      if (!lastError) lastError = createUrlTimeoutError()
      break
    }
    if (isBackupCooling(apiId)) continue
    // 平台预过滤：该备用源的音质表已加载且没有这首歌的平台 → 跳过（不算该源失败，不冷却）
    const qualityList = global.lx.apisMap?.[apiId]?.qualityList
    if (qualityList && !qualityList[params.musicInfo.source]) continue
    const initBudget = Math.min(BACKUP_INIT_MAX, Math.max(1000, remain() - 1500))
    const ready = await ensureUserApiReady(apiId, initBudget).catch(() => false)
    if (!ready) {
      markBackupCooling(apiId)
      continue
    }
    const name = userApiState.list.find(api => api.id == apiId)?.name
    toast(global.i18n.t('user_api_backup_trying', { name: name ?? '' }))
    try {
      // 备用源只重试「同一首歌」，不再重复跨平台搜索：
      // 跨平台搜索是内置接口，与脚本无关，主源那轮已经搜过了
      const result = await withDeadline(
        getOnlineMusicUrlByApi(apiId, { ...params, allowToggleSource: false, deadlineAt }),
        deadlineAt,
      )
      // 【v114】备用源救回播放：满足门槛就把主源正式切成它（永久生效，不再每首重试坏主源）
      if (mainFailedSourceLevel || mainFailStreak >= MAIN_FAIL_STREAK_TO_SWITCH) {
        promoteBackupToMain(apiId)
        toast(global.i18n.t('user_api_auto_switched_main', { name: name ?? '' }))
        mainFailStreak = 0
        mainFailedSourceLevel = false
        mainCooldown = { apiId: '', at: 0 }
      }
      return result
    } catch (err: any) {
      if (err?.message == requestMsg.tooManyRequests) throw err
      markBackupCooling(apiId)
      lastError = err
    }
  }

  if (!mainAttempted || mainFailedSourceLevel) {
    // 主源不可用（未就绪 / 缺平台实现）且没有备用源救回：给明确文案，播放器据此引导去设置
    throw createErr(ERR_MAIN_INIT_FAILED, global.i18n.t('user_api_main_init_failed_tip'))
  }
  throw lastError ?? createUrlTimeoutError()
}


export const getOnlineOtherSourcePicUrl = async({ musicInfos, onToggleSource, isRefresh, retryedSource = [] }: {
  musicInfos: LX.Music.MusicInfoOnline[]
  onToggleSource: (musicInfo?: LX.Music.MusicInfoOnline) => void
  isRefresh: boolean
  retryedSource?: LX.OnlineSource[]
}): Promise<{
  url: string
  musicInfo: LX.Music.MusicInfoOnline
  isFromCache: boolean
}> => {
  let musicInfo: LX.Music.MusicInfoOnline | null = null
  // eslint-disable-next-line no-cond-assign
  while (musicInfo = (musicInfos.shift()!)) {
    if (retryedSource.includes(musicInfo.source)) continue
    retryedSource.push(musicInfo.source)
    // if (!assertApiSupport(musicInfo.source)) continue
    console.log('try toggle to: ', musicInfo.source, musicInfo.name, musicInfo.singer, musicInfo.interval)
    onToggleSource(musicInfo)
    break
  }
  if (!musicInfo) throw new Error(global.i18n.t('toggle_source_failed'))

  if (musicInfo.meta.picUrl && !isRefresh) return { musicInfo, url: musicInfo.meta.picUrl, isFromCache: true }

  let reqPromise
  try {
    reqPromise = musicSdk[musicInfo.source].getPic(toOldMusicInfo(musicInfo))
  } catch (err: any) {
    reqPromise = Promise.reject(err)
  }
  // retryedSource.includes(musicInfo.source)
  return reqPromise.then((url: string) => {
    return { musicInfo, url, isFromCache: false }
    // eslint-disable-next-line @typescript-eslint/promise-function-async
  }).catch((err: any) => {
    console.log(err)
    return getOnlineOtherSourcePicUrl({ musicInfos, onToggleSource, isRefresh, retryedSource })
  })
}

/**
 * 获取在线歌曲封面
 */
export const handleGetOnlinePicUrl = async({ musicInfo, isRefresh, onToggleSource, allowToggleSource }: {
  musicInfo: LX.Music.MusicInfoOnline
  onToggleSource: (musicInfo?: LX.Music.MusicInfoOnline) => void
  isRefresh: boolean
  allowToggleSource: boolean
}): Promise<{
  url: string
  musicInfo: LX.Music.MusicInfoOnline
  isFromCache: boolean
}> => {
  // console.log(musicInfo.source)
  let reqPromise
  try {
    reqPromise = musicSdk[musicInfo.source].getPic(toOldMusicInfo(musicInfo))
  } catch (err) {
    reqPromise = Promise.reject(err)
  }
  return reqPromise.then((url: string) => {
    return { musicInfo, url, isFromCache: false }
  }).catch(async(err: any) => {
    console.log(err)
    if (!allowToggleSource) throw err
    onToggleSource()
    // eslint-disable-next-line @typescript-eslint/promise-function-async
    return getOtherSource(musicInfo).then(otherSource => {
      // console.log('find otherSource', otherSource.length)
      if (otherSource.length) {
        return getOnlineOtherSourcePicUrl({
          musicInfos: [...otherSource],
          onToggleSource,
          isRefresh,
          retryedSource: [musicInfo.source],
        })
      }
      throw err
    })
  })
}


export const getOnlineOtherSourceLyricInfo = async({ musicInfos, onToggleSource, isRefresh, retryedSource = [] }: {
  musicInfos: LX.Music.MusicInfoOnline[]
  onToggleSource: (musicInfo?: LX.Music.MusicInfoOnline) => void
  isRefresh: boolean
  retryedSource?: LX.OnlineSource[]
}): Promise<{
  lyricInfo: LX.Music.LyricInfo | LX.Player.LyricInfo
  musicInfo: LX.Music.MusicInfoOnline
  isFromCache: boolean
}> => {
  let musicInfo: LX.Music.MusicInfoOnline | null = null
  // eslint-disable-next-line no-cond-assign
  while (musicInfo = (musicInfos.shift()!)) {
    if (retryedSource.includes(musicInfo.source)) continue
    retryedSource.push(musicInfo.source)
    // if (!assertApiSupport(musicInfo.source)) continue
    console.log('try toggle to: ', musicInfo.source, musicInfo.name, musicInfo.singer, musicInfo.interval)
    onToggleSource(musicInfo)
    break
  }
  if (!musicInfo) throw new Error(global.i18n.t('toggle_source_failed'))

  if (!isRefresh) {
    const lyricInfo = await getCachedLyricInfo(musicInfo)
    if (lyricInfo) return { musicInfo, lyricInfo, isFromCache: true }
  }

  let reqPromise
  try {
    // TODO: remove any type
    reqPromise = (musicSdk[musicInfo.source].getLyric(toOldMusicInfo(musicInfo))).promise
  } catch (err: any) {
    reqPromise = Promise.reject(err)
  }
  // retryedSource.includes(musicInfo.source)
  return reqPromise.then(async(lyricInfo: LX.Music.LyricInfo) => {
    return existTimeExp.test(lyricInfo.lyric) ? {
      lyricInfo,
      musicInfo,
      isFromCache: false,
    } : Promise.reject(new Error('failed'))
    // eslint-disable-next-line @typescript-eslint/promise-function-async
  }).catch((err: any) => {
    console.log(err)
    return getOnlineOtherSourceLyricInfo({ musicInfos, onToggleSource, isRefresh, retryedSource })
  })
}

/**
 * 获取在线歌词信息
 */
export const handleGetOnlineLyricInfo = async({ musicInfo, onToggleSource, isRefresh, allowToggleSource }: {
  musicInfo: LX.Music.MusicInfoOnline
  onToggleSource: (musicInfo?: LX.Music.MusicInfoOnline) => void
  isRefresh: boolean
  allowToggleSource: boolean
}): Promise<{
  musicInfo: LX.Music.MusicInfoOnline
  lyricInfo: LX.Music.LyricInfo | LX.Player.LyricInfo
  isFromCache: boolean
}> => {
  // console.log(musicInfo.source)
  let reqPromise
  try {
    // TODO: remove any type
    reqPromise = (musicSdk[musicInfo.source].getLyric(toOldMusicInfo(musicInfo))).promise
  } catch (err) {
    reqPromise = Promise.reject(err)
  }
  return reqPromise.then(async(lyricInfo: LX.Music.LyricInfo) => {
    return existTimeExp.test(lyricInfo.lyric) ? {
      musicInfo,
      lyricInfo,
      isFromCache: false,
    } : Promise.reject(new Error('failed'))
  }).catch(async(err: any) => {
    console.log(err)
    if (!allowToggleSource) throw err

    onToggleSource()
    // eslint-disable-next-line @typescript-eslint/promise-function-async
    return getOtherSource(musicInfo).then(otherSource => {
      // console.log('find otherSource', otherSource.length)
      if (otherSource.length) {
        return getOnlineOtherSourceLyricInfo({
          musicInfos: [...otherSource],
          onToggleSource,
          isRefresh,
          retryedSource: [musicInfo.source],
        })
      }
      throw err
    })
  })
}
