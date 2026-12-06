import settingState from '@/store/setting/state'
import playerState from '@/store/player/state'
import searchMusicState from '@/store/search/music/state'
import { search } from '@/core/search/music'
import { addTempPlayList } from '@/core/player/tempPlayList'
import { playNext, playPrev, play, pause, collectMusic, uncollectMusic } from '@/core/player/player'
import { getListMusicSync } from '@/utils/listManage'
import { startRoam } from '@/core/roam'
import { LIST_IDS, VOICE_PENDING_ENABLE_KEY } from '@/config/constant'
import { toast } from '@/utils/tools'
import { getData, removeData } from '@/plugins/storage'
import { updateSetting } from '@/core/common'
import { AppState } from 'react-native'
import { isVoiceLogReadable, setVoiceIntentService, onVoiceIntent, getVoiceDiag, ensureVoiceIntentReceiver, consumeVoiceIntents, setVoiceEnabledFlag, launchSelf } from '@/utils/nativeModules/utils'

/**
 * 【v72】星途语音搜歌：接收 VoiceIntentService 转发的语音识别结果，
 * 解析句式 → 复用搜索链路（主备源+源记忆）→ 匹配最合适一条播放。
 *
 * - 20055 整句为主（"播放周杰伦的晴天"）
 * - 20051 云端语义为辅（operation==PLAY 且 service 为音乐类才处理，
 *   其 data.result[0] 歌名/歌手仅作辅助匹配，不直接当搜索词）
 * - 1.5 秒内同句去重；导航/空调等无播放前缀的指令不碰
 * - 空查询（"放点音乐"）→ 歌曲漫游
 *
 * 【v73】语音控制增强（独立开关 common.voiceControlCar）：
 * - 播放控制：暂停/继续/下一首/上一首（不需要播放前缀，按开关分流）
 * - 裸"播放"续播修正：有暂停中的歌先续播，没有才漫游
 * - 换版本：语音会话记忆（结果列表+已播下标，10 分钟有效期），
 *   "播放另一个版本/换一版/换一首"在同列表内跳过已播挑下一条
 * - 多版本命中提示：同名版本 ≥2 时提示一次"可说：播放另一个版本"
 */

interface ParsedQuery {
  artist?: string
  song?: string
  /** 空字符串 = 空查询，触发漫游/续播 */
  query: string
}

type ControlAction = 'pause' | 'resume' | 'next' | 'prev' | 'alternative' | 'collect' | 'uncollect'

/** 云端推荐（20051 data.result[0]），5 秒内有效，用于辅助匹配 */
let lastCloudSong: { songName: string, singerName: string, ts: number } | null = null

let lastProcessed: { key: string, ts: number } | null = null
/**
 * 【v96】两层去重：
 * - 跨通道同源 1500ms：同一句话会分别从 20055（本地终帧）、20051（云端语义）、
 *   gkai、srtext 到达，文本可能带标点差异 → 归一化后只执行一次；
 * - 同通道重说 600ms：人的语速再快也不会有 600ms 内重复整句，这个窗口只拦
 *   "同一通道重复投递"，不会吞掉用户连说的两遍"下一首"。
 *
 * 【v98】同通道 300ms→600ms：20055 对同一句会发两个 ls=true 终帧（pgs 纠错
 * 重发，实测 13:12:33.781 与 33.933，间隔 152ms），300ms 是边缘值，放宽到
 * 600ms 后仍有 2 倍余量，且远低于人连说两遍的最短间隔。
 */
const DEDUPE_MS = 1500
const DEDUPE_SAME_CHANNEL_MS = 600
const CLOUD_TTL_MS = 5000

type VoiceSource = 'sr20055' | 'sr20051' | 'mvw' | 'gkai' | 'srtext'

/** 只认播放类前缀，导航/空调/电话等指令直接忽略 */
const PLAY_PREFIX_RE = /^(?:请|帮我|给我|我)?(?:想|要)?(?:播放|放一首|放首|放点|放个|放首歌|点一首|点首|点歌|点播|来一首|来首|来点|来首歌|随便放|我想听|我要听|我想|我要|听一下|听|放)/

/**
 * 【v109】泛词：句子剥掉前缀后只剩这些词，说明用户没指定具体内容
 * （"放点歌" "来点音乐" "随便放首歌"），走漫游而不是拿"歌"去搜索。
 * 实车日志里"放点歌"被搜成"歌"、连搜三次都在放同一首，就是这个原因。
 */
const GENERIC_QUERY_RE = /^(?:歌|歌曲|首歌|音乐|点歌|听歌|歌听听|歌儿|曲子|随便|一点|点|一首|几首|个|些)$/

/**
 * 【v109】「打开车载音乐」类指令：把本应用带到前台，不搜歌、不动播放。
 * 只认带明确应用名的说法，裸"打开音乐"不接（车机上更可能是别的音乐 App 或播放意图）。
 */
const SELF_LAUNCH_RE = /^(?:请|帮我|给我|麻烦)?(?:打开|启动|开启|进入|切到|切换到|回到|唤起|唤醒|叫出)(?:一下|下)?(?:车载音乐|车机音乐|车机版音乐|音乐车机版|lx音乐|lxmusic|车载音乐app|音乐app)$/

/** "的"后面跟这些词时视为泛化歌手指令："放点周杰伦的歌" → 搜歌手 */
const GENERIC_TAIL_WORDS = ['歌', '音乐', '歌曲', '一首歌']

/** 句尾语气词 */
const TAIL_WORDS_RE = /(?:吧|呗|啊|呀|哦|呢|哈|嘛|谢谢|辛苦了)+$/

/** 【v73】控制类指令（整句匹配，仅在语音控制开关开启时比对） */
const CONTROL_PATTERNS: Array<{ re: RegExp, action: ControlAction }> = [
  { re: /^(?:请|帮我|给我)?(?:暂停播放|暂停一下|暂停|停止播放|停止|别放了|停一下)$/, action: 'pause' },
  { re: /^(?:请|帮我|给我)?(?:继续播放|接着播放|接着放|恢复播放|继续)$/, action: 'resume' },
  { re: /^(?:请|帮我|给我)?(?:切到下一首|切下一首|换下一首|下一首|下一曲)$/, action: 'next' },
  { re: /^(?:请|帮我|给我)?(?:切回上一首|切到上一首|上一首|上一曲)$/, action: 'prev' },
  { re: /^(?:播放)?(?:另一个版本|换一个版本|换一版|换个版本)$/, action: 'alternative' },
  { re: /^(?:不对|不是这个|错了)?，?(?:换一首|换一个|再换一个)$/, action: 'alternative' },
  // 【v87】收藏/取消收藏：只操作当前播放歌曲，直接落「我的收藏」列表（不弹列表选择）
  // 前后缀都要放宽：「收藏这首歌」「收藏一下」「请帮我收藏」「我喜欢这首歌」都是常见说法
  {
    re: /^(?:请|帮我|给我|请帮我)*\s*(?:收藏|加入收藏|加到收藏|我喜欢|加入我喜欢)(?:这首|这歌|这首歌|这一首|当前这首|歌曲|一下)*$/,
    action: 'collect',
  },
  {
    re: /^(?:请|帮我|给我|请帮我)*\s*(?:取消收藏|移除收藏|取消喜欢|不喜欢了|不喜欢这首歌)(?:这首|这歌|这首歌|这一首|当前这首|歌曲|一下)*$/,
    action: 'uncollect',
  },
]

const parseSentence = (raw: string): ParsedQuery | null => {
  const sentence = raw.trim()
  if (!sentence) return null
  const match = sentence.match(PLAY_PREFIX_RE)
  if (!match) return null
  let rest = sentence.slice(match[0].length).trim().replace(TAIL_WORDS_RE, '').trim()
  if (!rest) return { query: '' }
  // 【v109】泛词（"放点歌" / "来点音乐"）等价于空查询 → 漫游/续播
  if (GENERIC_QUERY_RE.test(rest)) return { query: '' }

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

/** 【v73】控制类指令解析（整句匹配） */
const parseControl = (raw: string): ControlAction | null => {
  const sentence = raw.trim().replace(TAIL_WORDS_RE, '').trim()
  if (!sentence) return null
  for (const { re, action } of CONTROL_PATTERNS) {
    if (re.test(sentence)) return action
  }
  return null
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

/** 【v73】语音会话：上次搜索的结果列表与已播下标，用于"换一个版本" */
interface VoiceSession {
  list: LX.Music.MusicInfoOnline[]
  playedIdx: number[]
  artist?: string
  song?: string
  ts: number
}
const SESSION_TTL_MS = 10 * 60 * 1000
let voiceSession: VoiceSession | null = null
/** 多版本提示：每次 App 运行提示一次 */
let versionHintShown = false

const playPicked = (musicInfo: LX.Music.MusicInfoOnline) => {
  addTempPlayList([{ listId: LIST_IDS.PLAY_LATER, musicInfo, isTop: true }])
  if (playerState.playMusicInfo.musicInfo) void playNext()
  toast(global.i18n.t('voice_playing', { name: musicInfo.name, singer: musicInfo.singer }))
}

/** 【v73】换版本：在会话列表内跳过已播条目，按原优先级挑下一条 */
const playAlternative = () => {
  // 【修复】i18n.t 内部依赖 this，脱钩调用会抛 TypeError，必须 bind
  const t = global.i18n.t.bind(global.i18n)
  const session = voiceSession && (Date.now() - voiceSession.ts < SESSION_TTL_MS) ? voiceSession : null
  if (!session || !session.list.length) {
    toast(t('voice_no_more_versions'))
    return
  }
  const remaining = session.list
    .map((musicInfo, idx) => ({ musicInfo, idx }))
    .filter(item => !session.playedIdx.includes(item.idx))
  if (!remaining.length) {
    toast(t('voice_no_more_versions'))
    return
  }
  const picked = pickBest(remaining.map(item => item.musicInfo), session.artist, session.song)
  if (!picked) {
    toast(t('voice_no_more_versions'))
    return
  }
  const pickedIdx = remaining.find(item => item.musicInfo.id == picked.id)!.idx
  session.playedIdx.push(pickedIdx)
  session.ts = Date.now()
  playPicked(picked)
}

const searchAndPlay = async(parsed: ParsedQuery) => {
  const t = global.i18n.t.bind(global.i18n)
  try {
    const list = await search(parsed.query, 1, getSearchSource())
    const picked = pickBest(list, parsed.artist, parsed.song)
    if (!picked) {
      toast(t('voice_search_no_result'))
      return
    }
    voiceSession = {
      list,
      playedIdx: [list.findIndex(m => m.id == picked.id)],
      artist: parsed.artist,
      song: parsed.song,
      ts: Date.now(),
    }
    playPicked(picked)
    // 【v73】同名多版本时提示一次换版本能力
    if (!versionHintShown) {
      const sameNameCount = list.filter(m => norm(m.name) == norm(picked.name)).length
      if (sameNameCount >= 2) {
        versionHintShown = true
        setTimeout(() => {
          toast(t('voice_version_hint'))
        }, 2600)
      }
    }
  } catch (err) {
    console.log('voice search failed:', err)
    toast(t('voice_search_failed'))
  } finally {
    lastCloudSong = null
  }
}

/** 空查询（裸"播放"/"放点音乐"）：有暂停中的歌先续播，否则漫游 */
const handleEmptyQuery = () => {
  if (playerState.playMusicInfo.musicInfo && !playerState.isPlay) {
    play()
    return
  }
  void startRoam()
}

/** 【v87】当前播放歌曲的「去包装」musicInfo：在线播放时是 {progress, metadata} 包装，
 *  直接取 .id 拿不到，必须走 metadata（先例 core/music/qualityFallback.ts） */
const currentMusicInfo = () => {
  const m = playerState.playMusicInfo.musicInfo
  if (!m) return null
  return 'progress' in m ? m.metadata.musicInfo : m
}

/** 【v73】执行控制动作（调用前确保对应开关开启且去重已通过） */
const executeControl = (action: ControlAction) => {
  switch (action) {
    case 'pause':
      if (playerState.isPlay) void pause()
      break
    case 'resume':
      if (playerState.playMusicInfo.musicInfo && !playerState.isPlay) play()
      break
    case 'next':
      void playNext()
      break
    case 'prev':
      void playPrev()
      break
    case 'alternative':
      playAlternative()
      break
    // 【v87】收藏：直接调 collectMusic()——它内部就是 addListMusics(LIST_IDS.LOVE)，零弹窗。
    // 判重必须在调用前做：collectMusic 内部是 void addListMusics（异步事件派发），
    // 调用后再读 getListMusicSync 读不到刚加的这首。
    case 'collect': {
      const target = currentMusicInfo()
      if (!target) {
        toast(global.i18n.t('voice_no_playing'))
        break
      }
      if (getListMusicSync(LIST_IDS.LOVE).some(item => item.id == target.id)) {
        toast(global.i18n.t('voice_collect_dup'))
        break
      }
      collectMusic()
      toast(global.i18n.t('voice_collect_ok'))
      break
    }
    case 'uncollect': {
      const target = currentMusicInfo()
      if (!target) {
        toast(global.i18n.t('voice_no_playing'))
        break
      }
      if (!getListMusicSync(LIST_IDS.LOVE).some(item => item.id == target.id)) {
        toast(global.i18n.t('voice_not_collected'))
        break
      }
      uncollectMusic()
      toast(global.i18n.t('voice_uncollect_ok'))
      break
    }
  }
}

/**
 * 【v96】文本归一化：去空白/标点/句尾语气词，只留汉字字母数字。
 * 用于跨通道同源判定——20055 与 20051 的同一句话常带标点差异，
 * 不归一化就会因 key 不同而去重失效（同一句执行两次）。
 */
const normalizeVoiceText = (text: string) => text
  .replace(/[\s，。、？！,.\?!"'“”‘’：:；;（）()《》\[\]…—\-~·]/g, '')
  .replace(TAIL_WORDS_RE, '')
  .toLowerCase()

const lastBySource: Partial<Record<VoiceSource, { key: string, ts: number }>> = {}

/**
 * 【v96】两层去重，见上方常量注释。
 * @param source 该文本来自哪条通道（同通道窗口比跨通道窗口短得多）
 */
const tryConsume = (text: string, source: VoiceSource = 'sr20055'): boolean => {
  const key = normalizeVoiceText(text)
  if (!key) return false
  const now = Date.now()
  // 第一层：跨通道同源 —— 1500ms 内同一句话只执行一次
  if (lastProcessed && lastProcessed.key === key && now - lastProcessed.ts < DEDUPE_MS) return false
  // 第二层：同通道重复投递 —— 300ms，不拦用户连说的两遍
  const prev = lastBySource[source]
  if (prev && prev.key === key && now - prev.ts < DEDUPE_SAME_CHANNEL_MS) return false
  lastProcessed = { key, ts: now }
  lastBySource[source] = { key, ts: now }
  return true
}

/**
 * 【v84】免唤醒控制：车机语音引擎的关键词命中行（EMvwSessionLEFT tag 的
 * "keywword: <词>"，唤醒词表与免唤醒词表共用此输出，车机助手同款监听）。
 * 白名单精确整词匹配——说"播放周杰伦的七里香"时输出的是整句而非关键词，
 * 不会被误判。仅在语音控制开关开启时执行。
 * "播放"只在有暂停中的歌时续播，不兜底漫游（免唤醒场景防误触发）。
 */
const MVW_ACTION_MAP: Record<string, ControlAction> = {
  暂停: 'pause',
  下一首: 'next',
  下一曲: 'next',
  下一个: 'next',
  上一首: 'prev',
  上一曲: 'prev',
  上一个: 'prev',
  // 【v87】免唤醒收藏（车机侧词表若已配置这些词才生效；没配置时需先唤醒说整句）
  收藏: 'collect',
  收藏歌曲: 'collect',
  收藏这首歌: 'collect',
  取消收藏: 'uncollect',
}

const handleMvwKeyword = (word: string) => {
  if (!settingState.setting['common.voiceControlCar']) return
  let action: ControlAction | null = MVW_ACTION_MAP[word] ?? null
  if (word == '播放') {
    action = playerState.playMusicInfo.musicInfo && !playerState.isPlay ? 'resume' : null
  }
  if (!action) return
  // 与 20055/20051 同 key（车机输出的关键词即用户原话），三通道防抖合并
  if (!tryConsume(word, 'mvw')) return
  executeControl(action)
}

/** 【v96】GKAI 通道采集计数与最近原文：只观察不执行（setAsr 可能是逐字帧） */
const gkaiRecent: string[] = []
let gkaiCount = 0
let srtextCount = 0
/** 【v98】srtext 因"结构化通道已经处理过这句"而让位丢弃的次数（只用于诊断） */
let srtextYieldCount = 0

/**
 * 【v98】结构化通道（20055/20051）最近一次真正派发的时间。
 * `srResult = 原话` 这条纯文本兜底的定位是「结构化全挂时的备胎」，不是第二条
 * 主链路。它和 20055/20051 是同一句话的不同副本，但**文本可能不一致**
 * （"播放周杰伦的青花瓷" vs "播放周杰伦青花瓷"），光靠 tryConsume 的文本 key
 * 拦不住——那种情况下会连搜两次、连播两首。
 * 所以给它一道"让位闸"：结构化通道 2.5 秒内有过命中，就只计数不执行。
 */
let lastStructuredMs = 0
const SR_TEXT_YIELD_MS = 2500

/** 供诊断卡读取：GKAI / srtext 两条兜底通道到底有没有信号 */
export const getChannelStats = () => ({
  gkai: gkaiCount,
  srtext: srtextCount,
  srtextYield: srtextYieldCount,
  gkaiRecent: gkaiRecent.slice(-3),
})

/**
 * 【v96】GKAI 只采集不执行。
 * 记录仪实证这条通道在瑶光上存在，但 setAsr 可能是逐字帧——直接执行会让
 * 一句话触发多次搜索。v96 先把原文摆到诊断卡上，看清是不是整句再决定落地。
 */
const handleGkai = (text: string) => {
  gkaiCount++
  const item = text.length > 80 ? `${text.slice(0, 80)}…` : text
  gkaiRecent.push(item)
  if (gkaiRecent.length > 10) gkaiRecent.shift()
}

/**
 * 【v96】srResult 纯文本兜底（车机助手实证：匹配人类可读整行比解 JSON 抗 ROM 改动）。
 *
 * 【v98】v97 之前这条通道其实一条都没读到——原生 logcat 的 tag 白名单里只有
 * `SrSolution:V`，而真实 tag 是 `SrSolutiontucao11`（精确匹配不放行）。补上白名单
 * 后它会真正工作，所以必须加两层让位，避免它抢了主链路的活：
 *
 * 1. 2.5 秒内结构化通道有过命中 → 这句已经被处理过，只计数不执行；
 * 2. 结构化通道"活着"（最近 60 秒有输出）时，srtext 只接控制类指令，不接搜索。
 *    因为 srResult 只有原话，没有 20051 的云端推荐（lastCloudSong），抢跑会降低
 *    选歌质量；而控制类（下一首/暂停）无参数，谁先执行都一样，且有文本去重兜底。
 * 3. 结构化通道 60 秒内一条都不出（ROM 改了 JSON 格式）→ srtext 全接管，这才是
 *    它存在的意义。
 */
const STRUCTURED_ALIVE_MS = 60000
const handleSrText = (text: string) => {
  const sentence = text.trim()
  if (!sentence) return
  srtextCount++
  const sinceStructured = Date.now() - lastStructuredMs
  if (sinceStructured < SR_TEXT_YIELD_MS) {
    srtextYieldCount++
    return
  }
  const structuredAlive = sinceStructured < STRUCTURED_ALIVE_MS
  if (settingState.setting['common.voiceControlCar']) {
    const action = parseControl(sentence)
    if (action) {
      if (!tryConsume(sentence, 'srtext')) return
      executeControl(action)
      return
    }
  }
  if (structuredAlive) return
  if (!settingState.setting['common.voiceSearchCar']) return
  const parsed = parseSentence(sentence)
  if (!parsed) return
  if (!tryConsume(sentence, 'srtext')) return
  if (!parsed.query) {
    handleEmptyQuery()
    return
  }
  void searchAndPlay(parsed)
}

const handleSr20055 = (sentence: string) => {
  // 【v73】控制类指令优先（不要求播放前缀），仅控制开关开启时比对
  if (settingState.setting['common.voiceControlCar']) {
    const action = parseControl(sentence)
    if (action) {
      if (!tryConsume(sentence, 'sr20055')) return
      executeControl(action)
      return
    }
  }
  const parsed = parseSentence(sentence)
  if (!parsed) return
  if (!tryConsume(sentence, 'sr20055')) return
  if (!parsed.query) {
    // 空查询："播放"(续播)/"放点音乐"(漫游)
    handleEmptyQuery()
    return
  }
  if (!settingState.setting['common.voiceSearchCar']) return
  void searchAndPlay(parsed)
}

/** 【v73】20051 语义 operation → 控制动作映射（识别不到的仍丢弃） */
const OPERATION_CONTROL_MAP: Record<string, ControlAction> = {
  PAUSE: 'pause',
  RESUME: 'resume',
  NEXT: 'next',
  PREV: 'prev',
}

const handleSr20051 = (text: string, intentJson?: string) => {
  let intent: any = null
  try {
    intent = intentJson ? JSON.parse(intentJson) : null
  } catch {
    return
  }
  const operation = intent?.operation ?? intent?.demand_semantic?.operation
  const service = intent?.service ?? intent?.category ?? ''
  const serviceStr = String(service)

  // 【v84】cmdControl：云端控制指令（"下一首/上一首/暂停/播放"）。
  // 旧逻辑 service.startsWith('music') 把这一类整包丢弃——实车日志铁证：
  // 26 条控制指令里 10 条 20055 没出终帧，即约 40% 的控制"没反应"的根因。
  // 槽位结构（实车日志核对）：POS_RANK → semantic.slots.posRank.direct（++/--）；
  // INSTRUCTION → semantic.slots.insType（PAUSE/PLAY）。
  if (serviceStr == 'cmdControl') {
    if (!settingState.setting['common.voiceControlCar']) return
    const slots = intent?.semantic?.slots ?? {}
    let action: ControlAction | null = null
    if (operation == 'POS_RANK') {
      const direct = String(slots?.posRank?.direct ?? '')
      if (direct == '++') action = 'next'
      else if (direct == '--') action = 'prev'
    } else if (operation == 'INSTRUCTION') {
      const insType = String(slots?.insType ?? '').toUpperCase()
      if (insType == 'PAUSE') action = 'pause'
      else if (insType == 'PLAY') action = 'resume'
    }
    if (!action) return
    // text 为 normal_text（用户原话），与 20055 同句同 key，防抖天然合并
    if (!tryConsume(text, 'sr20051')) return
    executeControl(action)
    return
  }

  if (!serviceStr.startsWith('music')) return

  // 【v73】控制类 operation：仅在控制开关开启时执行
  const controlAction = operation == 'PLAY' ? null : OPERATION_CONTROL_MAP[String(operation).toUpperCase()]
  if (controlAction) {
    if (!settingState.setting['common.voiceControlCar']) return
    if (!tryConsume(text, 'sr20051')) return
    executeControl(controlAction)
    return
  }
  if (operation != 'PLAY') return
  if (!settingState.setting['common.voiceSearchCar']) return
  if (!tryConsume(text, 'sr20051')) return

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
    handleEmptyQuery()
    return
  }
  void searchAndPlay(parsed)
}

let inited = false

/** 【v95】界面侧接收统计：与原生 forwards 对比，判断"服务在发、界面收不到" */
let receivedCount = 0
let lastReceivedMs = 0
let lastRepairMs = 0
let permWarned = false
let watchdogTimer: ReturnType<typeof setInterval> | null = null
let watchdogTicks = 0
/** 首次读数对齐基准：只在"之后新增的转发"与"之后新增的接收"之间比较增量 */
let forwardBaseline = -1
let receiveBaseline = 0

export const getVoiceReceiveStats = () => ({
  received: receivedCount,
  lastReceivedAgo: lastReceivedMs ? Date.now() - lastReceivedMs : -1,
})

/** 【v96】队列补发游标：只记录"已处理到哪一条"。进程被杀时原生队列本身也没了，所以不必落盘 */
let lastSeq = 0
let lastDrainMs = 0

/** 【v96】统一投递入口：广播与队列补发共用，避免两条路径的处理逻辑漂移 */
const dispatchIntent = (type: string, text: string, intent?: string) => {
  // 【v98】结构化通道只要到货就算"活着"（哪怕这句被去重拦掉），
  // srtext 的让位闸用它判断"要不要让路"
  if (type == 'sr20055' || type == 'sr20051') lastStructuredMs = Date.now()
  // 【v109】「打开车载音乐」：三类真语音文本都认（mvw 是控件 dump，不参与）
  if (
    (type == 'sr20055' || type == 'sr20051' || type == 'srtext') &&
    SELF_LAUNCH_RE.test(normalizeVoiceText(text))
  ) {
    if (!tryConsume(text, type as VoiceSource)) return
    void launchSelf().catch(() => {})
    return
  }
  switch (type) {
    case 'sr20055': handleSr20055(text); break
    case 'sr20051': handleSr20051(text, intent); break
    case 'mvw': handleMvwKeyword(text); break
    // GKAI 只采集不执行，见 handleGkai
    case 'gkai': handleGkai(text); break
    case 'srtext': handleSrText(text); break
    case 'lxdiag': toast(global.i18n.t('voice_e2e_ok')); break
    case 'lxqueue': toast(global.i18n.t('voice_rt_queue_ok')); break
  }
}

/**
 * 【v96】拉一次原生队列补发：服务先于 RN 起来（开机自启）或接收器短暂失效时，
 * 广播没人收，靠这里把 seq > lastSeq 的指令补回来。3 秒内最多拉一次。
 *
 * 【v98】两处收紧：
 * - 补发只补"刚漏掉的"：条目自带 ts，超过 20 秒的一律只推进游标不派发。
 *   开机自启时服务先起、RN 约 5~10 秒挂载，20 秒覆盖得住；而一分钟前说的
 *   "下一首"再执行一定是错的（也正是 v97 双切的另一半来源）。
 * - 广播路径现在会带回 seq（见 UtilsModule），lastSeq 因此能正常推进，
 *   不会再每次都把整段历史重放一遍。
 */
const REPLAY_FRESH_MS = 20000
const drainVoiceQueue = async() => {
  if (Date.now() - lastDrainMs < 3000) return
  lastDrainMs = Date.now()
  try {
    const dump = await consumeVoiceIntents(lastSeq)
    // SEQ 归零 = 进程重启过，本地游标失效，重置后只补 120s 内未过期的
    if (dump.seq < lastSeq) lastSeq = 0
    const now = Date.now()
    for (const e of dump.events) {
      if (e.seq <= lastSeq) continue
      lastSeq = e.seq
      // 过期条目只推进游标，不执行
      if (e.ts > 0 && now - e.ts > REPLAY_FRESH_MS) continue
      dispatchIntent(e.type, e.text, e.intent)
    }
    if (dump.seq > lastSeq) lastSeq = dump.seq
  } catch {}
}

const isVoiceEnabled = () =>
  settingState.setting['common.voiceSearchCar'] || settingState.setting['common.voiceControlCar']

/** 【v95】供「语音诊断」面板手动重启服务：先停再起，等价于用户手动关开开关 */
export const restartVoiceService = async(): Promise<boolean> => {
  try {
    await setVoiceIntentService(false)
    await new Promise(resolve => setTimeout(resolve, 300))
    await setVoiceIntentService(true)
    return true
  } catch {
    return false
  }
}

/**
 * 【v96】语音看门狗（每 30 秒一次）：
 * 1. 开关状态同步到原生标记（开机自启据此决定是否拉起服务）；
 * 2. 服务已被系统杀掉 → 静默拉起（权限还在才拉）；
 * 3. 服务在发广播但界面收不到 → 重挂接收器（冷却 60s，v95 是 5 分钟，太慢）；
 * 4. 每 5 个 tick（约 2.5 分钟）复检 READ_LOGS，掉了提示一次；
 * 5. 顺带拉一次队列，补发广播漏掉的指令。
 *
 * 注意：这是**前台兜底**——RN 的 JS timer 在后台会被系统冻结/节流，
 * 后台的可靠性靠原生心跳与停滞重建，不靠这里。
 */
const tickWatchdog = async() => {
  if (!isVoiceEnabled()) {
    setVoiceEnabledFlag(false)?.catch(() => {})
    // 用户关了语音就别再让服务常驻（30s 内对齐，比等下次冷启才干净要好）
    try {
      const d = await getVoiceDiag()
      if (d.running) await setVoiceIntentService(false)
    } catch {}
    return
  }
  setVoiceEnabledFlag(true)?.catch(() => {})
  watchdogTicks++
  try {
    const diag = await getVoiceDiag()
    if (!diag.running) {
      const ok = await isVoiceLogReadable()
      if (!ok) return
      await setVoiceIntentService(true)
      return
    }
    if (forwardBaseline < 0) {
      // 首次读数只对齐基准：app 启动前已转发过的条数不应算作"界面漏收"
      forwardBaseline = diag.forwards
      receiveBaseline = receivedCount
    } else {
      const deltaForward = diag.forwards - forwardBaseline
      const deltaReceived = receivedCount - receiveBaseline
      if (deltaForward > deltaReceived + 1 && Date.now() - lastRepairMs > 60 * 1000) {
        lastRepairMs = Date.now()
        const ok = await ensureVoiceIntentReceiver()
        forwardBaseline = diag.forwards
        receiveBaseline = receivedCount
        console.log('voice receiver repaired:', ok, 'deltaForward:', deltaForward, 'deltaReceived:', deltaReceived)
      }
    }
    if (watchdogTicks % 5 == 0 && !permWarned) {
      const ok = await isVoiceLogReadable()
      if (!ok) {
        permWarned = true
        toast(global.i18n.t('voice_need_grant'))
      }
    }
    void drainVoiceQueue()
  } catch {}
}

const startWatchdog = () => {
  if (watchdogTimer) return
  watchdogTimer = setInterval(() => { void tickWatchdog() }, 30 * 1000)
}

/**
 * 应用启动时挂事件监听（订阅一次，运行时按开关状态过滤）；
 * 开关任一开启时复检权限：通过则拉起服务，失败则提示重新授权。
 *
 * 【v79】服务自愈：app 回前台时若开关仍开启，静默复检授权并幂等拉起服务
 * （原生 startReader 自带线程存活检查，重复拉起无害）——修复"服务被系统
 * 杀死后无人复活"的缺口，不打扰、不弹窗。
 *
 * 【v95】再加 60 秒看门狗（前台运行期间持续生效）+ 接收器重挂 + 授权复检。
 */
export const initVoiceIntent = () => {
  if (inited) return
  inited = true
  onVoiceIntent(params => {
    receivedCount++
    lastReceivedMs = Date.now()
    // 【v98】广播与补发共用同一个游标，靠原生 seq 双向去重：
    // - 补发先执行过（seq <= lastSeq）→ 后到的广播副本直接丢弃；
    // - 广播先到 → 推进游标，随后返回的补发结果被 e.seq <= lastSeq 跳过。
    // v97 在这里只做了"推进"没做"丢弃"，且原生广播压根没带 seq（UtilsModule 漏传），
    // 于是游标永远不往前走，watchdog 每 30 秒重放一次历史指令 = 一次语音切两首。
    const seq = typeof params.seq === 'number' ? params.seq : 0
    if (seq > 0) {
      if (seq <= lastSeq) return
      lastSeq = seq
    }
    dispatchIntent(params.type, params.text, params.intent)
  })

  // 【v96】启动即补发一次：开机自启时服务可能已经在广播无人接收的情况下攒了几条
  void drainVoiceQueue()

  // 【v79】服务自愈：回前台静默复检授权并幂等拉起服务（不打扰、不弹窗）
  AppState.addEventListener('change', state => {
    if (state != 'active') return
    if (!isVoiceEnabled()) return
    // 【v96】回前台优先补发队列（此时接收器可能刚恢复）
    void drainVoiceQueue()
    void isVoiceLogReadable().then(ok => {
      if (!ok) return
      setVoiceIntentService(true)?.catch(() => {
        toast(global.i18n.t('voice_service_start_failed'))
      })
    })
  })

  // 【v99】授权弹窗点「重启应用」前会写入待开启的开关名：
  // 此时进程已重建、权限已生效，这里补上用户当时的意图，省掉"重启后再勾一次"。
  void (async () => {
    try {
      const pending = await getData<string>(VOICE_PENDING_ENABLE_KEY)
      if (!pending) return
      const ok = await isVoiceLogReadable()
      if (!ok) return
      await removeData(VOICE_PENDING_ENABLE_KEY)
      updateSetting({ [pending]: true } as any)
      setVoiceEnabledFlag(true)?.catch(() => {})
      setVoiceIntentService(true)?.catch(() => {})
      toast(global.i18n.t('voice_auth_done'))
    } catch {}
  })()

  if (isVoiceEnabled()) {
    // 【v96】启动即对齐原生标记，保证开机自启的判断不会因为上次异常退出而漏写
    setVoiceEnabledFlag(true)?.catch(() => {})
    void isVoiceLogReadable().then(ok => {
      if (!ok) {
        toast(global.i18n.t('voice_need_grant'))
        return
      }
      setVoiceIntentService(true)?.catch(() => {
        toast(global.i18n.t('voice_service_start_failed'))
      })
    })
  }

  startWatchdog()
}
