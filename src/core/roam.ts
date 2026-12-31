import settingState from '@/store/setting/state'
import listState from '@/store/list/state'
import playerState from '@/store/player/state'
import { getListMusics, getListMusicSync } from '@/utils/listManage'
import { overwriteListMusics } from '@/core/list'
import { playList, playListById, resetRandomNextMusicInfo } from '@/core/player/player'
import { isBlockedMusic, hasBlockRules } from '@/core/blockList'
import { getData, saveData } from '@/plugins/storage'
import { getRandom } from '@/utils/common'
import { toast } from '@/utils/tools'
import { LIST_IDS } from '@/config/constant'
import { state as userApiState } from '@/store/userApi'
import {
  initRoamScene,
  getActiveSceneIds,
  getSceneNames,
  buildSceneRoamPool,
  needsSceneNetwork,
  noteScenePlay,
  noteSceneSkip,
  flushSceneState,
  isOnlineNow,
  buildOfflinePool,
} from '@/core/roamScene'
import { MODE_OWN_RATIO } from '@/config/roamScene'

/**
 * 【v42】歌曲漫游：无歌单随机播放。
 *
 * 曲池三级来源（离线优先）：
 *   1. 用户歌单聚合（全部列表去重，可勾选"不参与漫游的歌单"）；
 *   2. 在线榜单兜底（曲池为空时拉热歌榜）；
 *   3. 本地 U 盘音乐兜底（全离线可用）。
 *
 * 播放走临时隐藏队列（专用列表 ID），用户歌单零改动。
 * 抽取为加权随机：歌手频次画像（我喜欢 + 本轮已播）+ 三档风格浓度。
 */

export const ROAM_LIST_ID = 'roam_queue'
const ROAM_RECENT_KEY = '@roam_recent_ids'
const ROAM_STATE_KEY = '@roam_state'
const RECENT_LIMIT = 200
const POOL_SIZE = 30

/**
 * 风格浓度 = 偏好歌曲占比。【v80】六档 full 100% ~ none 0%。
 * 【v112】表移到 config/roamScene 的 MODE_OWN_RATIO，场景模式的「自己的歌占比」共用同一张表。
 */

export interface RoamState {
  active: boolean
  /** 来源描述，如「来自 3 个歌单 · 共 520 首」/「热歌榜」/「本地音乐」 */
  sourceDesc: string
  poolSize: number
  /** 【v110】本轮实际生效的场景名（多个用 · 连接），空串 = 没走场景 */
  scene?: string
}

let state: RoamState = { active: false, sourceDesc: '', poolSize: 0 }
let recentIds: string[] = []
const singerSkipCounts = new Map<string, number>()
/** 本轮漫游中被降权的歌手 */
const roamExcludedSingers = new Set<string>()
const listeners = new Set<() => void>()
/** 【v81】进入漫游前的来路记录（原播放列表 + 当时正在播的歌），关闭漫游时切回 */
let prevPlay: { listId: string, musicId: string } | null = null

const notify = () => {
  for (const listener of listeners) listener()
}

export const subscribeRoam = (listener: () => void) => {
  listeners.add(listener)
  return () => { listeners.delete(listener) }
}

export const getRoamState = (): RoamState => state

/** 漫游队列列表名（播放页队列标题用） */
export const getRoamListName = () => global.i18n.t('roam_list_name')

/* ------------------------------------------------------------------ */
/* 【v112】场景口味打点                                                */
/* 只用播放器现成的 progress 事件结算，不加计时器：                     */
/*   - 播够 30s        → 该歌手 +1 play                                 */
/*   - 没播够就被换掉  → 该歌手 +1 skip                                 */
/* 同一批里同一首歌只结算一次（settledIds）。                           */
/* ------------------------------------------------------------------ */

const PLAY_ENOUGH_SECONDS = 30
let settledIds = new Set<string>()
let lastMusic: LX.Music.MusicInfo | null = null
let tasteBound = false

const bindSceneTaste = () => {
  if (tasteBound) return
  tasteBound = true

  global.state_event.on('playProgressChanged', progress => {
    if (!state.active) return
    if (playerState.playInfo.playerListId != ROAM_LIST_ID) return
    const musicInfo = playerState.playMusicInfo.musicInfo
    if (!musicInfo || 'progress' in musicInfo) return
    if (settledIds.has(musicInfo.id)) return
    if (progress.nowPlayTime < PLAY_ENOUGH_SECONDS) return
    settledIds.add(musicInfo.id)
    noteScenePlay(musicInfo)
  })

  global.state_event.on('playMusicInfoChanged', () => {
    if (!state.active) {
      lastMusic = null
      return
    }
    const cur = playerState.playMusicInfo.musicInfo
    const curId = cur?.id ?? ''
    if (lastMusic && lastMusic.id != curId && !settledIds.has(lastMusic.id)) {
      settledIds.add(lastMusic.id)
      noteSceneSkip(lastMusic)
    }
    lastMusic = cur && !('progress' in cur) ? cur : null
  })
}

export const initRoam = async() => {
  bindSceneTaste()
  try {
    const savedRecent = await getData<string[]>(ROAM_RECENT_KEY)
    if (Array.isArray(savedRecent)) recentIds = savedRecent.slice(-RECENT_LIMIT)
    const savedState = await getData<RoamState>(ROAM_STATE_KEY)
    // 恢复漫游标记但不自动续播：队列内容在 @roam_state 里一并保存，用户手动点播放即可
    if (savedState?.active && savedState.sourceDesc) {
      state = { ...savedState }
      // 队列歌曲在退出 App 前保存在 TEMP 存储的 roam_queue 列表里（overwriteListMusics 会持久化）
    }
  } catch (err) {
    console.log('init roam failed:', err)
  }
  // 【v110】场景引擎：读缓存 + 本地关键词识别（0 请求）
  void initRoamScene()
  notify()
}

const pushRecent = (id: string) => {
  recentIds = recentIds.filter(x => x != id)
  recentIds.push(id)
  if (recentIds.length > RECENT_LIMIT) recentIds = recentIds.slice(-RECENT_LIMIT)
  void saveData(ROAM_RECENT_KEY, recentIds).catch(() => {})
}

/**
 * 构建曲池：聚合全部参与漫游的列表，去重 + 过滤屏蔽规则。
 */
const buildPool = async(): Promise<{ pool: LX.Music.MusicInfo[], listCount: number }> => {
  const excluded: string[] = settingState.setting['roam.excludedLists'] ?? []
  const listIds: string[] = []
  // 内置列表：默认 + 收藏（收藏权重体现在画像里，这里平等进池）
  listIds.push(LIST_IDS.DEFAULT, LIST_IDS.LOVE)
  for (const list of listState.userList) listIds.push(list.id)

  const seen = new Set<string>()
  const pool: LX.Music.MusicInfo[] = []
  let usedLists = 0
  for (const listId of listIds) {
    if (excluded.includes(listId)) continue
    const musics = getListMusicSync(listId).length ? getListMusicSync(listId) : await getListMusics(listId)
    if (!musics.length) continue
    usedLists++
    for (const m of musics) {
      if (seen.has(m.id)) continue
      seen.add(m.id)
      if (hasBlockRules() && isBlockedMusic(m)) continue
      pool.push(m)
    }
  }
  return { pool, listCount: usedLists }
}

/**
 * 歌手频次画像：「我喜欢」列表 + 本轮会话已播放记录。
 * 返回 歌手名 -> 出现次数（小写归一）。
 */
const buildSingerProfile = (): Map<string, number> => {
  const profile = new Map<string, number>()
  const bump = (singer: string) => {
    const key = (singer ?? '').trim().toLowerCase()
    if (!key) return
    profile.set(key, (profile.get(key) ?? 0) + 1)
  }
  for (const m of getListMusicSync(LIST_IDS.LOVE)) bump(m.singer)
  for (const p of playerState.playedList) {
    if ('progress' in p.musicInfo) continue
    bump(p.musicInfo.singer)
  }
  return profile
}

/**
 * 加权抽取：偏好占比按档位（conservative 80% / balanced 70% / explorative 50%）。
 */
const pickFromPool = (pool: LX.Music.MusicInfo[], count: number): LX.Music.MusicInfo[] => {
  const mode: LX.AppSetting['roam.mode'] = settingState.setting['roam.mode'] ?? 'balanced'
  const ratio = MODE_OWN_RATIO[mode] ?? 0.7
  const profile = buildSingerProfile()

  // 偏好子集：画像歌手（排除本轮降权歌手）+ 我收藏的歌
  const loveIds = new Set(getListMusicSync(LIST_IDS.LOVE).map(m => m.id))
  const isPreferred = (m: LX.Music.MusicInfo) => {
    if (loveIds.has(m.id)) return true
    const key = (m.singer ?? '').trim().toLowerCase()
    return !!key && profile.has(key) && !roamExcludedSingers.has(key)
  }

  const candidates = pool.filter(m => {
    const key = (m.singer ?? '').trim().toLowerCase()
    return !key || !roamExcludedSingers.has(key)
  })
  if (!candidates.length) return []

  const recentSet = new Set(recentIds)
  const fresh = candidates.filter(m => !recentSet.has(m.id))
  const pickFrom = fresh.length >= count ? fresh : candidates

  const result: LX.Music.MusicInfo[] = []
  const used = new Set<string>()
  let preferredPicked = 0
  for (let i = 0; i < count && used.size < pickFrom.length; i++) {
    // 【v80】端点修正：ratio>=1 恒抽偏好（原式第二首起 1<1 恒假退化为随机）；
    // ratio<=0 恒全随机（原式第一首 result.length==0 会误抽一首偏好）
    const wantPreferred = ratio >= 1
      ? true
      : ratio > 0 && (result.length == 0 || (preferredPicked / result.length) < ratio)
    const subset = wantPreferred ? pickFrom.filter(m => isPreferred(m) && !used.has(m.id)) : []
    const fallback = pickFrom.filter(m => !used.has(m.id))
    const source = subset.length ? subset : fallback
    if (!source.length) break
    const pick = source[getRandom(0, source.length)]
    used.add(pick.id)
    if (isPreferred(pick)) preferredPicked++
    result.push(pick)
  }
  return result
}

/**
 * 开始漫游 / 换一批。
 */
export const startRoam = async() => {
  const { pool: ownPool, listCount } = await buildPool()
  let pool = ownPool
  let sourceDesc = global.i18n.t('roam_source_playlists', { count: listCount, total: pool.length })
  let picked: LX.Music.MusicInfo[] = []
  let sceneName = ''

  // 【v114】没导音源时在线歌一律播不了：按「离线」处理，只用本地/已下载；
  // 离线时也不拉榜单，绝不把在线歌选进队列（否则每首都得等一次取址失败）
  const noSource = !userApiState.list.length
  const online = !noSource && await isOnlineNow()
  const sceneIds = getActiveSceneIds()

  /**
   * 【v110】场景分支：选了场景（或自动识别出场景）就由场景引擎组队，
   * 陌生歌 + 自己的歌按配额混合，六档模式本批不参与。
   * 没场景 / 场景一条都没拿到 → 完全走原来的路径（零回归）。
   * 离线时场景引擎内部会走它自己的离线分支（按场景筛本地/已下载曲池）。
   */
  const tryScene = async() => {
    if (!sceneIds.length) return
    // 首次没有榜单缓存时要等一次网络（最多 5s），先给个提示，别让用户以为点了没反应
    if (needsSceneNetwork(sceneIds)) toast(global.i18n.t('roam_scene_loading'))
    try {
      const sceneResult = await buildSceneRoamPool(sceneIds, ownPool, {
        recentIds,
        singers: roamExcludedSingers,
      })
      if (sceneResult && sceneResult.pool.length) {
        picked = sceneResult.pool
        sourceDesc = sceneResult.sourceDesc
        sceneName = getSceneNames(sceneIds)
        if (sceneResult.offline) toast(global.i18n.t('roam_scene_offline_tip'))
        else if (sceneResult.notReady) toast(global.i18n.t('roam_scene_preparing', { name: sceneName }))
      }
    } catch (err) {
      console.log('roam scene pool failed:', err)
    }
  }

  if (online) {
    await tryScene()
    if (!picked.length) {
      if (pool.length < 10) {
        // 在线榜单兜底
        try {
          const boardPool = await fetchBoardPool()
          if (boardPool.length > pool.length) {
            pool = boardPool
            sourceDesc = global.i18n.t('roam_source_board')
          }
        } catch (err) {
          console.log('roam board fallback failed:', err)
        }
      }
      if (!pool.length) {
        toast(global.i18n.t('roam_pool_empty'))
        return
      }
      picked = pickFromPool(pool, Math.min(POOL_SIZE, pool.length))
    }
  } else {
    // 离线 / 没导音源：不走场景在线分支、不拉榜单
    // 离线且没导源以外的情况，场景引擎的离线分支仍可用来按场景筛本地曲池
    if (!noSource) await tryScene()
    if (!picked.length) {
      const offlinePool = await buildOfflinePool()
      if (!offlinePool.length) {
        toast(global.i18n.t(noSource ? 'user_api_no_source_tip' : 'roam_offline_no_local'))
        return
      }
      pool = offlinePool
      sourceDesc = global.i18n.t('roam_source_local')
      picked = pickFromPool(pool, Math.min(POOL_SIZE, pool.length))
    }
  }

  if (!picked.length) {
    toast(global.i18n.t('roam_pool_empty'))
    return
  }

  // 【v81】记录来路：进入漫游前的播放列表 + 正在播的歌（关闭漫游时切回）。
  // 已在漫游中（换批次重开）不覆盖记录
  const curListId = playerState.playInfo.playerListId
  const curMusicInfo = playerState.playMusicInfo.musicInfo
  if (curListId && curListId != ROAM_LIST_ID && curMusicInfo && !('progress' in curMusicInfo)) {
    prevPlay = { listId: curListId, musicId: curMusicInfo.id }
  }

  await overwriteListMusics(ROAM_LIST_ID, picked)
  // 新一批：口味打点重新计数（同一首歌跨批可以再记一次）
  settledIds = new Set()
  lastMusic = null
  state = {
    active: true,
    sourceDesc,
    poolSize: sceneName ? picked.length : pool.length,
    scene: sceneName,
  }
  void saveData(ROAM_STATE_KEY, state).catch(() => {})

  // 随机起播
  resetRandomNextMusicInfo()
  const startIndex = getRandom(0, picked.length)
  await playList(ROAM_LIST_ID, startIndex)
  pushRecent(picked[startIndex].id)
  toast(global.i18n.t('roam_started', { count: picked.length }))
  notify()
}

/** 换一批：重建队列并随机换歌（保持漫游态） */
export const nextRoamBatch = async() => {
  if (!state.active) return startRoam()
  return startRoam()
}

/** 不想听：跳歌并做负反馈（同歌手累计 3 次本轮降权） */
export const dislikeRoamCurrent = async() => {
  const musicInfo = playerState.playMusicInfo.musicInfo
  if (musicInfo && !('progress' in musicInfo)) {
    pushRecent(musicInfo.id)
    const key = (musicInfo.singer ?? '').trim().toLowerCase()
    if (key) {
      const count = (singerSkipCounts.get(key) ?? 0) + 1
      singerSkipCounts.set(key, count)
      if (count >= 3) {
        roamExcludedSingers.add(key)
        toast(global.i18n.t('roam_singer_muted', { singer: musicInfo.singer }))
      }
    }
  }
}

/**
 * 【v81】关闭漫游（A 方案）：清空漫游隐藏队列 + 切回进入漫游前的原列表。
 * - 有来路记录 → 恢复到当时正在播的那首歌重新起播（歌被删则播列表第一首；
 *   原列表也空则只清队列，当前歌播完自动停）；
 * - 无来路记录（App 重启后残留漫游态再关闭）→ 只清队列，当前歌播完自动停。
 * 不做进度续播。
 */
export const endRoam = async() => {
  // 结束漫游：把口味打点的节流窗口立即落盘
  flushSceneState()
  state = { active: false, sourceDesc: '', poolSize: 0, scene: '' }
  singerSkipCounts.clear()
  roamExcludedSingers.clear()
  await saveData(ROAM_STATE_KEY, state).catch(() => {})

  // 清空漫游隐藏队列
  await overwriteListMusics(ROAM_LIST_ID, []).catch(() => {})

  // 切回原列表
  const saved = prevPlay
  prevPlay = null
  if (saved) {
    const stillThere = getListMusicSync(saved.listId).some(m => m.id == saved.musicId)
    if (stillThere) {
      await playListById(saved.listId, saved.musicId)
    } else {
      const list = getListMusicSync(saved.listId)
      if (list.length) {
        await playList(saved.listId, 0)
      }
      // 列表也空了：不切列表，当前歌播完队列已空自动停
    }
  }
  notify()
}

/** 在线榜单兜底曲池（复用排行榜 core，取默认源的第一个榜单全量） */
const fetchBoardPool = async(): Promise<LX.Music.MusicInfo[]> => {
  const { getBoardsList, getListDetailAll } = await import('@/core/leaderboard')
  const boards = await getBoardsList('kw')
  const first = boards[0]
  if (!first) return []
  const list = await getListDetailAll(first.id)
  return list.filter(m => !isBlockedMusic(m))
}

/** 播放列表页显示用：当前是否漫游队列 */
export const isRoamList = (listId: string | null) => listId == ROAM_LIST_ID
