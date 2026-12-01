import settingState from '@/store/setting/state'
import playerState from '@/store/player/state'
import searchMusicState from '@/store/search/music/state'
import { search } from '@/core/search/music'
import { addTempPlayList } from '@/core/player/tempPlayList'
import { playNext } from '@/core/player/player'
import { startRoam } from '@/core/roam'
import { LIST_IDS } from '@/config/constant'
import { toast } from '@/utils/tools'
import { isVoiceLogReadable, setVoiceIntentService, onVoiceIntent } from '@/utils/nativeModules/utils'

/**
 * 【v72】星途语音搜歌：接收 VoiceIntentService 转发的语音识别结果，
 * 解析句式 → 复用搜索链路（主备源+源记忆）→ 匹配最合适一条播放。
 *
 * - 20055 整句为主（"播放周杰伦的晴天"）
 * - 20051 云端语义为辅（operation==PLAY 且 service 为音乐类才处理，
 *   其 data.result[0] 歌名/歌手仅作辅助匹配，不直接当搜索词）
 * - 1.5 秒内同句去重；导航/空调等无播放前缀的指令不碰
 * - 空查询（"放点音乐"）→ 歌曲漫游
 */

interface ParsedQuery {
  artist?: string
  song?: string
  /** 空字符串 = 空查询，触发漫游 */
  query: string
}

/** 云端推荐（20051 data.result[0]），5 秒内有效，用于辅助匹配 */
let lastCloudSong: { songName: string, singerName: string, ts: number } | null = null

let lastProcessed: { key: string, ts: number } | null = null
const DEDUPE_MS = 1500
const CLOUD_TTL_MS = 5000

/** 只认播放类前缀，导航/空调/电话等指令直接忽略 */
const PLAY_PREFIX_RE = /^(?:请|帮我|给我|我)?(?:想|要)?(?:播放|放一首|放首|放点|放个|点一首|点首|点播|来一首|来首|来首歌|放首歌|我想听|我要听|我想|我要|听一下|听|放)/

/** "的"后面跟这些词时视为泛化歌手指令："放点周杰伦的歌" → 搜歌手 */
const GENERIC_TAIL_WORDS = ['歌', '音乐', '歌曲', '一首歌']

/** 句尾语气词 */
const TAIL_WORDS_RE = /(?:吧|呗|啊|呀|哦|呢|哈|嘛|谢谢|辛苦了)+$/

const parseSentence = (raw: string): ParsedQuery | null => {
  const sentence = raw.trim()
  if (!sentence) return null
  const match = sentence.match(PLAY_PREFIX_RE)
  if (!match) return null
  let rest = sentence.slice(match[0].length).trim().replace(TAIL_WORDS_RE, '').trim()
  if (!rest) return { query: '' }

  // 按"的"拆 歌手/歌名："播放周杰伦的晴天" → artist=周杰伦, song=晴天
  const idx = rest.indexOf('的')
  if (idx > 0 && idx < rest.length - 1) {
    const artist = rest.slice(0, idx).trim()
    const tail = rest.slice(idx + 1).trim()
    // 泛化："放点周杰伦的歌" → 搜歌手周杰伦
    if (GENERIC_TAIL_WORDS.includes(tail)) {
      return { query: artist }
    }
    if (artist && tail) return { artist, song: tail, query: tail }
  }
  // 无"的"：整串当搜索词（"播放周杰伦" / "播放稻香"）
  return { query: rest }
}

const norm = (str?: string) => (str ?? '').trim().toLowerCase().replace(/\s+/g, '')

/**
 * 从搜索结果挑最合适一条：云端推荐 > 歌名+歌手双命中 > 歌名 > 歌手 > 第一条
 */
const pickBest = (
  list: LX.Music.MusicInfoOnline[],
  artist?: string,
  song?: string,
): LX.Music.MusicInfoOnline | null => {
  if (!list.length) return null
  const cloud = lastCloudSong && (Date.now() - lastCloudSong.ts < CLOUD_TTL_MS) ? lastCloudSong : null
  if (cloud) {
    const cSong = norm(cloud.songName)
    const cSinger = norm(cloud.singerName)
    if (cSong) {
      const hit = list.find(m => norm(m.name) == cSong && (!cSinger || norm(m.singer).includes(cSinger)))
        ?? list.find(m => norm(m.name).includes(cSong))
      if (hit) return hit
    }
  }
  if (artist && song) {
    const fArtist = norm(artist)
    const fSong = norm(song)
    const hit = list.find(m => norm(m.name).includes(fSong) && norm(m.singer).includes(fArtist))
    if (hit) return hit
  }
  if (song) {
    const fSong = norm(song)
    const hit = list.find(m => norm(m.name).includes(fSong))
    if (hit) return hit
  }
  if (artist) {
    const fArtist = norm(artist)
    const hit = list.find(m => norm(m.singer).includes(fArtist))
    if (hit) return hit
  }
  return list[0]
}

/** 搜索源：跟搜索页当前源一致（'all' 聚合太重，语音场景退回 kw） */
const getSearchSource = (): Parameters<typeof search>[2] => {
  const source = searchMusicState.source
  if (source != 'all' && searchMusicState.listInfos[source]) return source
  return 'kw'
}

const searchAndPlay = async(parsed: ParsedQuery) => {
  const t = global.i18n.t
  try {
    const list = await search(parsed.query, 1, getSearchSource())
    const picked = pickBest(list, parsed.artist, parsed.song)
    if (!picked) {
      toast(t('voice_search_no_result'))
      return
    }
    const isPlaying = !!playerState.playMusicInfo.musicInfo
    addTempPlayList([{ listId: LIST_IDS.PLAY_LATER, musicInfo: picked, isTop: true }])
    if (isPlaying) void playNext()
    toast(t('voice_playing', { name: picked.name, singer: picked.singer }))
  } catch (err) {
    console.log('voice search failed:', err)
    toast(t('voice_search_failed'))
  } finally {
    lastCloudSong = null
  }
}

/** 同句去重：1.5 秒内同一句只处理一次（20055/20051 都会带同一句文本） */
const tryConsume = (key: string): boolean => {
  const now = Date.now()
  if (lastProcessed && lastProcessed.key == key && now - lastProcessed.ts < DEDUPE_MS) return false
  lastProcessed = { key, ts: now }
  return true
}

const handleSr20055 = (sentence: string) => {
  const parsed = parseSentence(sentence)
  if (!parsed) return
  if (!tryConsume(sentence)) return
  if (!parsed.query) {
    // 空查询："放点音乐" → 歌曲漫游
    void startRoam()
    return
  }
  void searchAndPlay(parsed)
}

const handleSr20051 = (text: string, intentJson?: string) => {
  let intent: any = null
  try {
    intent = intentJson ? JSON.parse(intentJson) : null
  } catch {
    return
  }
  // 语义过滤：只要音乐播放意图
  const operation = intent?.operation ?? intent?.demand_semantic?.operation
  const service = intent?.service ?? intent?.category ?? ''
  if (operation != 'PLAY' || !String(service).startsWith('music')) return
  if (!tryConsume(text)) return

  // 20051 与 20055 语义槽位兜底：intent.text 即用户原话
  const parsed = parseSentence(text)
  if (!parsed) return

  // 云端推荐歌曲（辅助匹配）：只在有具体查询时用
  const result = intent?.data?.result
  if (parsed.query && Array.isArray(result) && result.length) {
    const top = result[0]
    if (top?.songName) {
      lastCloudSong = {
        songName: String(top.songName),
        singerName: String(top.singerName ?? ''),
        ts: Date.now(),
      }
    }
  }

  if (!parsed.query) {
    void startRoam()
    return
  }
  void searchAndPlay(parsed)
}

let inited = false

/**
 * 应用启动时挂事件监听（订阅一次，运行时按开关状态过滤）；
 * 开关已开时复检权限：通过则拉起服务，失败则提示重新授权。
 */
export const initVoiceIntent = () => {
  if (inited) return
  inited = true
  onVoiceIntent(params => {
    if (!settingState.setting['common.voiceSearchCar']) return
    if (params.type == 'sr20055') handleSr20055(params.text)
    else if (params.type == 'sr20051') handleSr20051(params.text, params.intent)
  })

  if (settingState.setting['common.voiceSearchCar']) {
    void isVoiceLogReadable().then(ok => {
      if (!ok) {
        toast(global.i18n.t('voice_need_grant'))
        return
      }
      setVoiceIntentService(true)
    })
  }
}
