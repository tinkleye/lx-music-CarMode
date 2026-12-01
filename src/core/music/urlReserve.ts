import { probeAudioUrl } from './probeAudioUrl'

/**
 * 【v73 C1】URL 备胎池：按歌存探活通过的备用地址。
 * 播放报错时优先从这里取现成 URL 秒切（不再走完整取址链路）。
 *
 * - 写入方：C2 后台预热（当前歌其他源候选）、取址链路中途获得的可用候选
 * - 读取方：player setMusicUrl 错误分支（take 即消费，防止反复切同一个坏胎）
 * - 每首歌只留最新的一个备胎 URL（多源候选排队没有意义，报错场景要的是快）
 */

const MAX_POOL_SIZE = 12
const ENTRY_TTL_MS = 20 * 60 * 1000

const pool = new Map<string, { url: string, ts: number }>()

const prune = () => {
  const now = Date.now()
  for (const [key, entry] of pool) {
    if (now - entry.ts > ENTRY_TTL_MS) pool.delete(key)
  }
  // 超限时淘汰最旧的
  while (pool.size > MAX_POOL_SIZE) {
    let oldestKey = ''
    let oldestTs = Infinity
    for (const [key, entry] of pool) {
      if (entry.ts < oldestTs) {
        oldestTs = entry.ts
        oldestKey = key
      }
    }
    if (!oldestKey) break
    pool.delete(oldestKey)
  }
}

/** 探活通过才入池；同歌覆盖旧胎 */
export const saveReserveUrl = async(songId: string, url: string) => {
  if (!songId || !url) return false
  const alive = await probeAudioUrl(url)
  if (!alive) return false
  pool.set(songId, { url, ts: Date.now() })
  prune()
  return true
}

/** 取出并消费（不重复使用同一备胎） */
export const takeReserveUrl = (songId: string): string => {
  const entry = pool.get(songId)
  if (!entry) return ''
  pool.delete(songId)
  return entry.url
}

/** 歌曲切走/清理时移除 */
export const clearReserveUrl = (songId: string) => {
  pool.delete(songId)
}
