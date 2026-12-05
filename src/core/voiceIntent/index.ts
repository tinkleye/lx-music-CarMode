import settingState from '@/store/setting/state'
import playerState from '@/store/player/state'
import searchMusicState from '@/store/search/music/state'
import { search } from '@/core/search/music'
import { addTempPlayList } from '@/core/player/tempPlayList'
import { playNext, playPrev, play, pause, collectMusic, uncollectMusic } from '@/core/player/player'
import { getListMusicSync } from '@/utils/listManage'
import { startRoam } from '@/core/roam'
import { LIST_IDS } from '@/config/constant'
import { toast } from '@/utils/tools'
import { AppState } from 'react-native'
import { isVoiceLogReadable, setVoiceIntentService, onVoiceIntent, getVoiceDiag, ensureVoiceIntentReceiver } from '@/utils/nativeModules/utils'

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
const DEDUPE_MS = 1500
const CLOUD_TTL_MS = 5000

/** 只认播放类前缀，导航/空调/电话等指令直接忽略 */
const PLAY_PREFIX_RE = /^(?:请|帮我|给我|我)?(?:想|要)?(?:播放|放一首|放首|放点|放个|点一首|点首|点播|来一首|来首|来首歌|放首歌|我想听|我要听|我想|我要|听一下|听|放)/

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

/** 同句去重：1.5 秒内同一句只处理一次（20055/20051 都会带同一句文本） */
const tryConsume = (key: string): boolean => {
  const now = Date.now()
  if (lastProcessed && lastProcessed.key == key && now - lastProcessed.ts < DEDUPE_MS) return false
  lastProcessed = { key, ts: now }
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
  if (!tryConsume(word)) return
  executeControl(action)
}

const handleSr20055 = (sentence: string) => {
  // 【v73】控制类指令优先（不要求播放前缀），仅控制开关开启时比对
  if (settingState.setting['common.voiceControlCar']) {
    const action = parseControl(sentence)
    if (action) {
      if (!tryConsume(sentence)) return
      executeControl(action)
      return
    }
  }
  const parsed = parseSentence(sentence)
  if (!parsed) return
  if (!tryConsume(sentence)) return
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
    if (!tryConsume(text)) return
    executeControl(action)
    return
  }

  if (!serviceStr.startsWith('music')) return

  // 【v73】控制类 operation：仅在控制开关开启时执行
  const controlAction = operation == 'PLAY' ? null : OPERATION_CONTROL_MAP[String(operation).toUpperCase()]
  if (controlAction) {
    if (!settingState.setting['common.voiceControlCar']) return
    if (!tryConsume(text)) return
    executeControl(controlAction)
    return
  }
  if (operation != 'PLAY') return
  if (!settingState.setting['common.voiceSearchCar']) return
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
 * 【v95】语音看门狗（每 60 秒一次，仅在开关开启时动作）：
 * 1. 服务已被系统杀掉 → 静默拉起（权限还在才拉）；
 * 2. 服务在发广播但界面收不到（原生 forwards 明显多于本地 received）→
 *    接收器丢了，调原生重挂一次（5 分钟内最多一次，避免反复抖动）；
 * 3. 每 5 分钟复检一次 READ_LOGS，掉了就提示一次（不再全程静默）。
 *
 * 这三条对应"语音用一会儿就失效"的三个断点：服务死、接收者丢、权限被 ROM 回收。
 */
const tickWatchdog = async() => {
  if (!isVoiceEnabled()) return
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
      if (deltaForward > deltaReceived + 1 && Date.now() - lastRepairMs > 5 * 60 * 1000) {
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
  } catch {}
}

const startWatchdog = () => {
  if (watchdogTimer) return
  watchdogTimer = setInterval(() => { void tickWatchdog() }, 60 * 1000)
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
    if (params.type == 'sr20055') handleSr20055(params.text)
    else if (params.type == 'sr20051') handleSr20051(params.text, params.intent)
    // 【v84】免唤醒关键词命中（EMvwSessionLEFT keywword 行）
    else if (params.type == 'mvw') handleMvwKeyword(params.text)
    // 【v83】端到端测试指令回执：收到即证明"授权→监听→转发"全链路通
    else if (params.type == 'lxdiag') toast(global.i18n.t('voice_e2e_ok'))
  })

  // 【v79】服务自愈：回前台静默复检授权并幂等拉起服务（不打扰、不弹窗）
  AppState.addEventListener('change', state => {
    if (state != 'active') return
    if (!isVoiceEnabled()) return
    void isVoiceLogReadable().then(ok => {
      if (!ok) return
      setVoiceIntentService(true)?.catch(() => {
        toast(global.i18n.t('voice_service_start_failed'))
      })
    })
  })

  if (isVoiceEnabled()) {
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
