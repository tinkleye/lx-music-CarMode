import type { Message } from '@/lang'

/**
 * 【v110】漫游场景表。
 *
 * 每个场景 = 一组 kg 榜单（在线供池）+ 一组离线关键词（无网时从本地/已下载里筛）。
 *
 * 榜单是逐个实测抽查过的（2026-12-06，kg api/v3/rank/song 每榜 100 首）：
 * - 实测可用：内地 31308、香港 31313、台湾 54848、粤语金曲 33165、古风 33161、
 *   摇滚 59896、DJ热歌 24971、欧美 31310、欧美金曲 33166、日语 31312、韩语 31311、古典 59899、儿歌 65234
 * - 实测不可用，一律不接：爵士 59897、纯音乐 59900、说唱 44412、民谣 51341、
 *   R&B 59895、ACG 33162、80后/90后/00后 49225/49223/49224（放的都是当红新歌）、
 *   伤感 51340、TOP500 8888、飙升 6666、快手热歌 52767（全是网络歌手）
 *
 * 榜单质量决定体验，宁可少接也不能推垃圾歌。
 */
export type RoamSceneId =
  | 'popular'
  | 'nostalgia'
  | 'guofeng'
  | 'dynamic'
  | 'western'
  | 'japan_kr'
  | 'calm'
  | 'kids'

export interface RoamSceneDef {
  id: RoamSceneId
  titleKey: keyof Message
  descKey: keyof Message
  /** kg 榜单 id（拼成 kg__{id}），多个榜单均分该场景的陌生歌配额 */
  boards: string[]
  /**
   * 该场景的"自己的歌"是否不限方向。
   * 只有「热门」是这样：热门指当下热度，不限定语种/曲风，用户自己的歌都能算对味。
   * 其余场景一律按关键词/文字系统筛自己的歌，筛不到就用榜单补。
   */
  ownAny?: boolean
  /** 离线关键词：歌名/歌手/专辑名命中任一项即算本场景 */
  keywords: string[]
  /** 部分场景无法靠关键词判断，只能看文字系统 */
  script?: 'latin' | 'kana_hangul'
}

export const ROAM_SCENES: RoamSceneDef[] = [
  {
    id: 'popular',
    titleKey: 'roam_scene_popular_title',
    descKey: 'roam_scene_popular_desc',
    boards: ['31308', '31313', '54848'],
    keywords: [],
    ownAny: true,
  },
  {
    id: 'nostalgia',
    titleKey: 'roam_scene_nostalgia_title',
    descKey: 'roam_scene_nostalgia_desc',
    boards: ['33165'],
    keywords: ['粤语', '粵語', '经典', '經典', '金曲', '怀旧', '懷舊', '老歌', '国语', '國語', '年代', '港台'],
  },
  {
    id: 'guofeng',
    titleKey: 'roam_scene_guofeng_title',
    descKey: 'roam_scene_guofeng_desc',
    boards: ['33161'],
    keywords: ['古风', '古風', '国风', '國風', '戏腔', '戲腔', '江湖', '侠', '俠', '长安', '長安', '琵琶', '古筝', '古箏', '仙', '琉璃', '红颜', '紅顏'],
  },
  {
    id: 'dynamic',
    titleKey: 'roam_scene_dynamic_title',
    descKey: 'roam_scene_dynamic_desc',
    boards: ['59896', '24971'],
    keywords: ['摇滚', '搖滾', '电音', '電音', 'dj', 'remix', '舞曲', '嗨', '混音', '串烧', '串燒', '摇', '搖'],
  },
  {
    id: 'western',
    titleKey: 'roam_scene_western_title',
    descKey: 'roam_scene_western_desc',
    boards: ['31310', '33166'],
    keywords: [],
    script: 'latin',
  },
  {
    id: 'japan_kr',
    titleKey: 'roam_scene_japan_kr_title',
    descKey: 'roam_scene_japan_kr_desc',
    boards: ['31312', '31311'],
    keywords: ['日语', '日語', '韩语', '韓語', '日文', '韩文', '韓文'],
    script: 'kana_hangul',
  },
  {
    id: 'calm',
    titleKey: 'roam_scene_calm_title',
    descKey: 'roam_scene_calm_desc',
    boards: ['59899'],
    keywords: ['古典', '钢琴', '鋼琴', '纯音乐', '純音樂', '器乐', '器樂', '交响', '交響', '轻音乐', '輕音樂', '提琴', '小提琴', '大提琴'],
  },
  {
    id: 'kids',
    titleKey: 'roam_scene_kids_title',
    descKey: 'roam_scene_kids_desc',
    boards: ['65234'],
    keywords: ['儿歌', '兒歌', '童谣', '童謠', '儿童', '兒童', '宝宝', '寶寶', '亲子', '親子', '童话', '童話', '幼儿园', '幼兒園'],
  },
]

export const SCENE_MAP: Record<string, RoamSceneDef> = ROAM_SCENES.reduce((map, def) => {
  map[def.id] = def
  return map
}, {} as Record<string, RoamSceneDef>)

export const isSceneId = (id: string): id is RoamSceneId => !!SCENE_MAP[id]

/** 场景最多选几个：全选等于没选，会把所有池混成一锅 */
export const SCENE_PICK_LIMIT = 3

const KANA_RE = /[\u3040-\u30ff]/
const HANGUL_RE = /[\uac00-\ud7af\u1100-\u11ff]/
// 允许拉丁字母、常见重音字母、数字与符号
const LATIN_ONLY_RE = /^[\x20-\x7E\u00A0-\u024F\u1E00-\u1EFF]*$/

/** 取歌曲的「可判定文本」：歌名 + 歌手 + 专辑，统一小写 */
export const sceneTextOf = (musicInfo: LX.Music.MusicInfo) => {
  const albumName = 'albumName' in musicInfo.meta ? musicInfo.meta.albumName ?? '' : ''
  return `${musicInfo.name ?? ''} ${musicInfo.singer ?? ''} ${albumName}`.trim().toLowerCase()
}

/** 离线判定：这首本地歌是否属于某场景（关键词或文字系统） */
export const matchSceneOffline = (def: RoamSceneDef, musicInfo: LX.Music.MusicInfo) => {
  if (def.script === 'latin') {
    const name = (musicInfo.name ?? '').trim()
    if (!name || !LATIN_ONLY_RE.test(name) || !/[a-zA-Z]/.test(name)) return false
    // 歌名是纯英文但歌手是中文的翻唱，也接受（用户本地就这一版）
    return true
  }
  if (def.script === 'kana_hangul') {
    const text = sceneTextOf(musicInfo)
    return KANA_RE.test(text) || HANGUL_RE.test(text)
  }
  if (!def.keywords.length) return false
  const text = sceneTextOf(musicInfo)
  return def.keywords.some(word => text.includes(word))
}

/**
 * 【v112】六档浓度 = "你自己的歌占多少"。
 *
 * v110 套用了一个硬编码的 30%——那是另起一套浓度，跟用户选的档位无关。
 * 现在统一：场景只管方向（欧美/古风…），浓度只管自己歌与陌生歌的比例。
 * 场景模式下自己的歌也要按场景筛（见 core/roamScene.ts 的 filterOwnByScenes），
 * 所以"欧美 + 均衡"= 先挑你自己的英文歌，不够再用欧美榜补。
 */
export const MODE_OWN_RATIO: Record<'full' | 'conservative' | 'balanced' | 'explorative' | 'radical' | 'none', number> = {
  full: 1,
  conservative: 0.8,
  balanced: 0.7,
  explorative: 0.5,
  radical: 0.2,
  none: 0,
}
