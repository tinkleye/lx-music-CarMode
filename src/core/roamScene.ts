import settingState from '@/store/setting/state'
import listState from '@/store/list/state'
import playerState from '@/store/player/state'
import { getData, saveData } from '@/plugins/storage'
import { getRandom } from '@/utils/common'
import { httpGet } from '@/utils/request'
import { getListMusics, getListMusicSync } from '@/utils/listManage'
import { isBlockedMusic, hasBlockRules } from '@/core/blockList'
import { LOCAL_LIST_ID } from '@/core/music/localLibrary'
import { getDownloadTasks } from '@/core/downloadQueue'
import { toLocalMusicInfo } from '@/core/download'
import { LIST_IDS } from '@/config/constant'
import {
  ROAM_SCENES,
  SCENE_MAP,
  SCENE_PICK_LIMIT,
  isSceneId,
  matchSceneOffline,
  sceneTextOf,
  type RoamSceneDef,
  type RoamSceneId,
} from '@/config/roamScene'

/**
 * 【v110】漫游「场景」引擎。
 *
 * 目标：让漫游能给出「对味的新歌」，而不是永远在用户自己的歌单里打转。
 *
 * 三条数据线：
 *   1. 在线供池：kg 榜单（每榜 100 首，取第 10~60 名——前 10 名是听烂的热单）；
 *   2. 歌手扩展：把「你常听的歌手」的其他歌搜出来，占陌生歌的 3 成（后台预取，下一批生效）；
 *   3. 离线供池：已下载（转本地）+ U 盘曲库，按场景关键词/文字系统筛。
 *
 * 全部榜单、歌手扩展都落盘缓存 24h，「有缓存就立刻用，没有才等网络（最多 5s）」。
 * 语言约定：任何一步失败都不报错、不阻塞起播，最简单的一层兜底是「按现状漫游」。
 */

const SCENE_STATE_KEY = '@roam_scene_state'
const BOARD_CACHE_KEY = '@roam_board_cache'
const SINGER_CACHE_KEY = '@roam_singer_cache'

const BOARD_TTL = 24 * 60 * 60 * 1000
/** 过期缓存还能用 7 天（无网/刷新失败时先凑合用，比没有强） */
const BOARD_KEEP = 7 * 24 * 60 * 60 * 1000
const DETECT_TTL = 7 * 24 * 60 * 60 * 1000
const SINGER_TTL = 24 * 60 * 60 * 1000
/** 无缓存时等网络的上限：超过就判定离线，转本地池 */
const FETCH_TIMEOUT = 5000
/** 榜单取第 10~60 名 */
const BOARD_START = 10
const BOARD_END = 60
/** 每个歌手搜索取几首、每场景取几个歌手 */
const SINGER_SONGS = 6
const SINGER_PER_SCENE = 2
const POOL_SIZE = 30
/** 陌生歌里歌手扩展占的比例 */
const SINGER_SHARE = 0.3

interface SceneState {
  detected: RoamSceneId[]
  detectedAt: number
  /** 歌手 → 出现过的场景（拉榜时顺手记录，用作歌手扩展的候选来源） */
  singerScenes: Record<string, RoamSceneId[]>
}
interface CacheEntry { at: number, list: LX.Music.MusicInfo[] }

let sceneState: SceneState = { detected: [], detectedAt: 0, singerScenes: {} }
let boardCache: Record<string, CacheEntry> = {}
let singerCache: Record<string, CacheEntry> = {}
let inited = false
/** 正在拉取的榜单/歌手，避免同一批重复请求 */
const fetching = new Set<string>()

const withTimeout = <T>(promise: Promise<T>, ms: number): Promise<T> => {
  return new Promise<T>((resolve, reject) => {
    const timer = setTimeout(() => { reject(new Error('timeout')) }, ms)
    promise.then(result => {
      clearTimeout(timer)
      resolve(result)
    }).catch((err: Error) => {
      clearTimeout(timer)
      reject(err)
    })
  })
}

const shuffle = <T>(list: T[]): T[] => {
  const out = list.slice()
  for (let i = out.length - 1; i > 0; i--) {
    const j = getRandom(0, i)
    const tmp = out[i]
    out[i] = out[j]
    out[j] = tmp
  }
  return out
}

/** 取前 n 个不重复歌手（同一批里一个歌手只出现一次，防「一个歌手连着 5 首」） */
const pickDistinct = (
  pool: LX.Music.MusicInfo[],
  count: number,
  usedIds: Set<string>,
  usedSingers: Set<string>,
) => {
  const out: LX.Music.MusicInfo[] = []
  const far = shuffle(pool)
  const add = (strictSinger: boolean) => {
    for (const m of far) {
      if (out.length >= count) return
      if (usedIds.has(m.id)) continue
      const key = (m.singer ?? '').trim().toLowerCase()
      if (strictSinger && key && usedSingers.has(key)) continue
      out.push(m)
      usedIds.add(m.id)
      if (key) usedSingers.add(key)
    }
  }
  add(true)
  // 歌手约束导致不够数时放宽（宁可有重复歌手，也不要队列变短）
  if (out.length < count) add(false)
  return out
}

/* ------------------------------------------------------------------ */
/* 持久化                                                              */
/* ------------------------------------------------------------------ */

export const initRoamScene = async() => {
  if (inited) return
  inited = true
  try {
    const [state, boards, singers] = await Promise.all([
      getData<SceneState>(SCENE_STATE_KEY).catch(() => null),
      getData<Record<string, CacheEntry>>(BOARD_CACHE_KEY).catch(() => null),
      getData<Record<string, CacheEntry>>(SINGER_CACHE_KEY).catch(() => null),
    ])
    if (state && Array.isArray(state.detected)) {
      sceneState = {
        detected: state.detected.filter(isSceneId).slice(0, 2),
        detectedAt: state.detectedAt ?? 0,
        singerScenes: state.singerScenes ?? {},
      }
    }
    if (boards) boardCache = boards
    if (singers) singerCache = singers
  } catch (err) {
    console.log('init roam scene failed:', err)
  }
  // 本地关键词识别是 0 请求的，进来就算一遍（歌单改名后不必等 7 天）
  void refreshDetection()
}

const saveSceneState = () => {
  void saveData(SCENE_STATE_KEY, sceneState).catch(() => {})
}

const setDetected = (ids: RoamSceneId[]) => {
  const same = ids.length == sceneState.detected.length && ids.every((id, i) => id == sceneState.detected[i])
  // 结果没变也要推进时间戳（否则 L2 每次启动都会重跑），但不必落盘
  sceneState = { ...sceneState, detected: ids, detectedAt: Date.now() }
  if (same) return
  saveSceneState()
  console.log('[roam] detected scenes:', ids.join(',') || '(none)')
}

/* ------------------------------------------------------------------ */
/* 场景识别                                                            */
/* ------------------------------------------------------------------ */

/**
 * L1：关键词直判，纯本地计算。
 * 权重：自建歌单名 3 > 我喜欢（歌名/专辑）1 > 最近播放 1——用户自己命名的
 * 「粤语经典」「古风」是最强证据。
 */
const detectByKeywords = (): RoamSceneId[] => {
  const scores = new Map<RoamSceneId, number>()
  const bump = (text: string, weight: number) => {
    if (!text) return
    const lower = text.toLowerCase()
    for (const def of ROAM_SCENES) {
      if (!def.keywords.length) continue
      if (def.keywords.some(word => lower.includes(word))) {
        scores.set(def.id, (scores.get(def.id) ?? 0) + weight)
      }
    }
  }
  for (const list of listState.userList) bump(list.name, 3)
  for (const m of getListMusicSync(LIST_IDS.LOVE)) bump(sceneTextOf(m), 1)
  for (const item of playerState.playedList) {
    if ('progress' in item.musicInfo) continue
    bump(sceneTextOf(item.musicInfo), 1)
  }
  return [...scores.entries()]
    .filter(([, score]) => score >= 3)
    .sort((a, b) => b[1] - a[1])
    .slice(0, 2)
    .map(([id]) => id)
}

const TOP_SINGERS = 30
const CROSS_BOARDS: Array<[string, RoamSceneId]> = [
  ['59896', 'dynamic'],
  ['33161', 'guofeng'],
  ['33165', 'nostalgia'],
]

/** 画像里的歌手（我喜欢 + 最近播放），按出现次数取前 N */
const topSingers = (limit = TOP_SINGERS) => {
  const map = new Map<string, { singer: string, count: number }>()
  const bump = (singer: string) => {
    const name = (singer ?? '').trim()
    if (!name) return
    const key = name.toLowerCase()
    const item = map.get(key)
    if (item) item.count++
    else map.set(key, { singer: name, count: 1 })
  }
  for (const m of getListMusicSync(LIST_IDS.LOVE)) bump(m.singer)
  for (const item of playerState.playedList) {
    if ('progress' in item.musicInfo) continue
    bump(item.musicInfo.singer)
  }
  return [...map.values()].sort((a, b) => b.count - a.count).slice(0, limit)
}

/** 记录「歌手 → 场景」，供歌手扩展挑人用（只留最近 300 条） */
const rememberSingers = (def: RoamSceneDef, list: LX.Music.MusicInfo[]) => {
  const map = sceneState.singerScenes
  let changed = false
  for (const m of list) {
    const key = (m.singer ?? '').trim().toLowerCase()
    if (!key) continue
    const scenes = map[key] ?? []
    if (!scenes.includes(def.id)) {
      map[key] = scenes.concat(def.id).slice(-3)
      changed = true
    }
  }
  const keys = Object.keys(map)
  if (keys.length > 300) {
    for (const key of keys.slice(0, keys.length - 300)) delete map[key]
    changed = true
  }
  if (changed) saveSceneState()
}

/**
 * L2：榜单交叉。仅 L1 无命中时用：把画像前 30 歌手和几个风格榜的 100 首求交集，
 * 交集 ≥2 个歌手就判定命中。慢（要拉榜）但只在后台跑，起播不等它。
 */
const detectByBoards = async(): Promise<RoamSceneId[]> => {
  const singers = topSingers()
  if (singers.length < 5) return []
  const names = new Set(singers.map(item => item.singer.toLowerCase()))
  const hits: RoamSceneId[] = []
  for (const [boardId, sceneId] of CROSS_BOARDS) {
    try {
      const list = await getBoard(boardId, true, FETCH_TIMEOUT)
      if (!list || !list.length) continue
      const matched = new Set<string>()
      for (const m of list) {
        const key = (m.singer ?? '').trim().toLowerCase()
        if (key && names.has(key)) matched.add(key)
      }
      if (matched.size >= 2) hits.push(sceneId)
      if (hits.length >= 2) break
    } catch (err) {
      console.log('[roam] cross board failed:', boardId, err)
    }
  }
  return hits
}

const refreshDetection = async() => {
  const byKeyword = detectByKeywords()
  if (byKeyword.length) {
    setDetected(byKeyword)
    return
  }
  if (Date.now() - sceneState.detectedAt < DETECT_TTL) return
  try {
    const byBoard = await detectByBoards()
    setDetected(byBoard)
  } catch (err) {
    console.log('[roam] detection failed:', err)
  }
}

/**
 * 当前生效的场景：手动选的优先，没选就用自动识别结果。
 * 都为空 → 返回空数组，调用方走 v109 原路径（不掺陌生歌）。
 */
export const getActiveSceneIds = (): RoamSceneId[] => {
  const manual = settingState.setting['roam.scenes']
  const picked = Array.isArray(manual) ? manual.filter(isSceneId) : []
  if (picked.length) return picked.slice(0, SCENE_PICK_LIMIT)
  if (!settingState.setting['roam.autoScene']) return []
  return sceneState.detected.slice(0, 2)
}

/** 场景名（多个用 · 连接），给弹窗细条与徽章用 */
export const getSceneNames = (ids: RoamSceneId[]) => {
  return ids.map(id => global.i18n.t(SCENE_MAP[id].titleKey)).join(' · ')
}

/* ------------------------------------------------------------------ */
/* 在线供池                                                            */
/* ------------------------------------------------------------------ */

const fetchBoard = async(boardId: string): Promise<LX.Music.MusicInfo[]> => {
  const { getListDetailAll } = await import('@/core/leaderboard')
  return getListDetailAll(`kg__${boardId}`)
}

/**
 * 在线探测：走榜单接口本身（1 条数据，几百字节）。
 * 为什么必须探测：榜单缓存在本地，有缓存不代表有网。开热点断流后再点漫游，
 * 如果只看缓存就判定「在线」，队列里全是取不到地址的在线歌——车机上就是一直转圈。
 */
let lastProbe = { at: 0, online: true }
const PROBE_TTL = 60 * 1000

const probeOnline = (timeoutMs = 3000) => new Promise<boolean>(resolve => {
  if (Date.now() - lastProbe.at < PROBE_TTL) {
    resolve(lastProbe.online)
    return
  }
  try {
    httpGet('http://mobilecdnbj.kugou.com/api/v3/rank/song?version=9108&ranktype=1&plat=0&pagesize=1&area_code=1&page=1&rankid=59896&with_res_tag=0', { timeout: timeoutMs }, (err: Error | null) => {
      lastProbe = { at: Date.now(), online: !err }
      resolve(!err)
    })
  } catch (err) {
    lastProbe = { at: Date.now(), online: false }
    resolve(false)
  }
})

const saveBoard = (boardId: string, list: LX.Music.MusicInfo[]) => {
  boardCache[boardId] = { at: Date.now(), list: list.slice(0, BOARD_END) }
  void saveData(BOARD_CACHE_KEY, boardCache).catch(() => {})
}

/**
 * 取一个榜单。
 * @param allowFetch 是否允许联网（false 时只用缓存）
 * @param timeout 联网超时（0 = 一直等，后台预取用）
 * @returns null 表示「缓存和网络都没拿到」
 */
const getBoard = async(boardId: string, allowFetch = true, timeout = FETCH_TIMEOUT): Promise<LX.Music.MusicInfo[] | null> => {
  const cached = boardCache[boardId]
  const now = Date.now()
  if (cached && now - cached.at < BOARD_TTL) return cached.list
  if (!allowFetch) return cached && now - cached.at < BOARD_KEEP ? cached.list : null
  if (fetching.has(boardId)) return cached ? cached.list : null
  fetching.add(boardId)
  try {
    const list = await (timeout ? withTimeout(fetchBoard(boardId), timeout) : fetchBoard(boardId))
    if (!list.length) throw new Error('empty board')
    saveBoard(boardId, list)
    return list
  } catch (err) {
    // 过期缓存也救场（无网时总比没有强），但对外报告「没拿到新数据」
    if (cached && now - cached.at < BOARD_KEEP) {
      console.log('[roam] board stale fallback:', boardId, err)
      return cached.list
    }
    return null
  } finally {
    fetching.delete(boardId)
  }
}

/** 榜单窗口：第 10~60 名（前排是听烂的热单），并记住歌手归属 */
const boardWindow = (def: RoamSceneDef, list: LX.Music.MusicInfo[]) => {
  const window = list.slice(BOARD_START, BOARD_END).filter(m => !hasBlockRules() || !isBlockedMusic(m))
  rememberSingers(def, window.length ? window : list)
  return window
}

/**
 * 确保选中的场景有榜单数据。
 * 有未过期缓存 → 立刻返回（0 等待）；有缓存但过期 → 先用旧的、后台刷新；
 * 完全没缓存 → 联网等最多 FETCH_TIMEOUT，全部失败即判定离线。
 */
const ensureSceneBoards = async(defs: RoamSceneDef[]): Promise<{ boards: Map<string, LX.Music.MusicInfo[]>, online: boolean }> => {
  const boards = new Map<string, LX.Music.MusicInfo[]>()
  const missing: string[] = []
  const stale: string[] = []
  const now = Date.now()
  for (const def of defs) {
    for (const id of def.boards) {
      const cached = boardCache[id]
      if (cached && now - cached.at < BOARD_TTL) boards.set(id, cached.list)
      else if (cached && now - cached.at < BOARD_KEEP) {
        boards.set(id, cached.list)
        stale.push(id)
      } else missing.push(id)
    }
  }
  // 过期的后台刷新，不阻塞
  for (const id of stale) void getBoard(id, true, 0).catch(() => {})
  if (!missing.length) {
    // 全走缓存：必须探测一次，否则离线时会把在线歌塞进队列
    return { boards, online: await probeOnline() }
  }

  const results = await Promise.all(missing.map(id => getBoard(id, true, FETCH_TIMEOUT).catch(() => null)))
  let ok = false
  results.forEach((list, i) => {
    if (list) {
      boards.set(missing[i], list)
      ok = true
    }
  })
  // 一个都没拉到 → 离线；只拉到一部分就按在线处理（缺的榜少给几首）
  return { boards, online: ok }
}

/* ------------------------------------------------------------------ */
/* 歌手扩展                                                            */
/* ------------------------------------------------------------------ */

const singerKeyOf = (singer: string) => (singer ?? '').trim().toLowerCase()

/** 该场景的候选歌手：优先「在这个榜里出现过的」，没有就退化成画像 Top3 */
const sceneSingers = (def: RoamSceneDef, limit = SINGER_PER_SCENE) => {
  const profile = topSingers()
  const ranked: string[] = []
  for (const item of profile) {
    const scenes = sceneState.singerScenes[item.singer.toLowerCase()]
    if (scenes && scenes.includes(def.id)) ranked.push(item.singer)
  }
  if (ranked.length) return ranked.slice(0, limit)
  return profile.slice(0, limit).map(item => item.singer)
}

const searchSinger = async(singer: string): Promise<LX.Music.MusicInfo[]> => {
  const musicSdk = (await import('@/utils/musicSdk')).default
  const result = await musicSdk.kg.musicSearch.search(singer, 1, 30)
  const key = singerKeyOf(singer)
  const out: LX.Music.MusicInfo[] = []
  for (const m of result.list ?? []) {
    const mKey = singerKeyOf(m.singer)
    // 歌手名互含才要（防同名歌手和别人的翻唱）
    if (!mKey || !(mKey.includes(key) || key.includes(mKey))) continue
    if (hasBlockRules() && isBlockedMusic(m)) continue
    out.push(m)
    if (out.length >= SINGER_SONGS) break
  }
  return out
}

/** 后台预取某场景的歌手扩展（占陌生歌 3 成）。失败就当没有，不影响流程。 */
const prefetchSingerExtension = async(def: RoamSceneDef) => {
  const cached = singerCache[def.id]
  if (cached && Date.now() - cached.at < SINGER_TTL) return
  if (fetching.has(`singer:${def.id}`)) return
  fetching.add(`singer:${def.id}`)
  try {
    const singers = sceneSingers(def)
    if (!singers.length) return
    const lists = await Promise.all(singers.map(s => searchSinger(s).catch(() => [])))
    const list = lists.flat()
    if (!list.length) return
    singerCache[def.id] = { at: Date.now(), list }
    void saveData(SINGER_CACHE_KEY, singerCache).catch(() => {})
  } catch (err) {
    console.log('[roam] singer extension failed:', def.id, err)
  } finally {
    fetching.delete(`singer:${def.id}`)
  }
}

const getSingerExtension = (def: RoamSceneDef) => {
  const cached = singerCache[def.id]
  if (!cached) return []
  if (Date.now() - cached.at > SINGER_TTL * 3) return []
  return cached.list
}

/* ------------------------------------------------------------------ */
/* 离线供池                                                            */
/* ------------------------------------------------------------------ */

/**
 * 离线可播池 = 已下载（转本地）+ U 盘曲库。
 * SAF 的 content:// 路径本地播放验证过不通过（v68 结论），必须排除。
 */
export const buildOfflinePool = async(): Promise<LX.Music.MusicInfo[]> => {
  const pool: LX.Music.MusicInfo[] = []
  const seen = new Set<string>()
  for (const task of getDownloadTasks()) {
    if (task.status != 'done' || !task.filePath) continue
    const local = toLocalMusicInfo(task.musicInfo, task.filePath)
    if (!local || seen.has(local.id)) continue
    seen.add(local.id)
    pool.push(local)
  }
  try {
    const localList = await getListMusics(LOCAL_LIST_ID)
    for (const m of localList) {
      if (seen.has(m.id)) continue
      seen.add(m.id)
      pool.push(m)
    }
  } catch (err) {
    console.log('[roam] local list failed:', err)
  }
  return pool.filter(m => !hasBlockRules() || !isBlockedMusic(m))
}

/** 离线时按场景筛：命中关键词/文字系统的优先，一首都没命中就整池兜底 */
export const filterOfflineByScenes = (pool: LX.Music.MusicInfo[], ids: RoamSceneId[]) => {
  const defs = ids.map(id => SCENE_MAP[id]).filter(Boolean)
  const hits = pool.filter(m => defs.some(def => matchSceneOffline(def, m)))
  return hits
}

/* ------------------------------------------------------------------ */
/* 混编                                                                */
/* ------------------------------------------------------------------ */

export interface ScenePoolResult {
  pool: LX.Music.MusicInfo[]
  sourceDesc: string
  /** 是否走了离线（本地/已下载）路线 */
  offline: boolean
  /** 场景没凑够陌生歌（缓存还没热），调用方可以提示用户「本批先放你的歌」 */
  notReady: boolean
}

/**
 * 组场景队列：陌生歌按各场景 freshRatio 配额，其中 3 成来自歌手扩展；
 * 剩余配额给自己的歌单。返回 null 表示「场景一条都没拿到」，调用方回落 v109 路径。
 */
export const buildSceneRoamPool = async(
  ids: RoamSceneId[],
  ownPool: LX.Music.MusicInfo[],
  exclude?: { recentIds?: string[], singers?: Set<string> },
): Promise<ScenePoolResult | null> => {
  const defs = ids.map(id => SCENE_MAP[id]).filter(Boolean)
  if (!defs.length) return null
  const sceneNames = getSceneNames(defs.map(def => def.id))

  const { boards, online } = await ensureSceneBoards(defs)
  // 最近听过的直接排除（漫游的记录和「不想听」降权的歌手都算）
  const usedIds = new Set<string>(exclude?.recentIds ?? [])
  const usedSingers = new Set<string>(exclude?.singers ?? [])

  if (!online) {
    const localPool = await buildOfflinePool()
    if (!localPool.length) return null
    const recentSet = new Set(exclude?.recentIds ?? [])
    const usable = localPool.filter(m => !recentSet.has(m.id))
    const base = usable.length >= 10 ? usable : localPool
    const hits = filterOfflineByScenes(base, defs.map(def => def.id))
    const pool = hits.length >= 10 ? hits : base
    return {
      pool: shuffle(pool).slice(0, POOL_SIZE),
      sourceDesc: `${sceneNames} · ${global.i18n.t('roam_source_local')}`,
      offline: true,
      notReady: false,
    }
  }

  const own = shuffle(ownPool)
  const result: LX.Music.MusicInfo[] = []

  let freshQuota = 0
  for (const def of defs) freshQuota += POOL_SIZE * def.freshRatio / defs.length
  freshQuota = Math.round(freshQuota)

  for (const def of defs) {
    const quota = Math.round(POOL_SIZE * def.freshRatio / defs.length)
    if (quota <= 0) continue
    const boardList = def.boards.reduce<LX.Music.MusicInfo[]>((all, id) => {
      const list = boards.get(id)
      return list ? all.concat(boardWindow(def, list)) : all
    }, [])
    const singerList = getSingerExtension(def)
    const singerTarget = Math.min(Math.round(quota * SINGER_SHARE), singerList.length)
    const singerPicked = pickDistinct(singerList, singerTarget, usedIds, usedSingers)
    result.push(...singerPicked)
    // 歌手扩展不够（或压根没缓存）时用榜单补齐该场景的剩余配额
    result.push(...pickDistinct(boardList, quota - singerPicked.length, usedIds, usedSingers))
    // 后台预取下一批要用的歌手歌单（不阻塞本批）
    void prefetchSingerExtension(def)
  }

  // 陌生歌不足（首次没缓存 / 榜单拉空）→ 用歌手扩展或其他场景榜单补齐
  const freshGot = result.length
  if (result.length < freshQuota) {
    const rest = defs.reduce<LX.Music.MusicInfo[]>((all, def) => {
      const boardList = def.boards.reduce<LX.Music.MusicInfo[]>((acc, id) => {
        const list = boards.get(id)
        return list ? acc.concat(boardWindow(def, list)) : acc
      }, [])
      return all.concat(getSingerExtension(def), boardList)
    }, [])
    result.push(...pickDistinct(rest, freshQuota - result.length, usedIds, usedSingers))
  }

  const ownQuota = Math.max(0, POOL_SIZE - result.length)
  result.push(...pickDistinct(own, ownQuota, usedIds, usedSingers))

  if (!result.length) return null
  return {
    pool: shuffle(result),
    sourceDesc: global.i18n.t('roam_source_scene', { name: sceneNames }),
    offline: false,
    notReady: freshGot == 0,
  }
}

/** 选中场景的榜单是不是一条缓存都没有（有缓存 = 起播不用等网络） */
export const needsSceneNetwork = (ids: RoamSceneId[]) => {
  const defs = ids.map(id => SCENE_MAP[id]).filter(Boolean)
  if (!defs.length) return false
  const now = Date.now()
  return defs.every(def => def.boards.every(id => {
    const cached = boardCache[id]
    return !cached || now - cached.at >= BOARD_KEEP
  }))
}

/** 提前把选中场景的榜单拉进缓存（打开漫游弹窗时调，用户点确定就不用等） */
export const warmSceneCache = async(ids: RoamSceneId[]) => {
  const defs = ids.map(id => SCENE_MAP[id]).filter(Boolean)
  if (!defs.length) return
  for (const def of defs) {
    for (const id of def.boards) {
      const cached = boardCache[id]
      if (cached && Date.now() - cached.at < BOARD_TTL) continue
      try {
        await getBoard(id, true, 10000)
      } catch (err) {
        console.log('[roam] warm board failed:', id, err)
      }
    }
  }
}
