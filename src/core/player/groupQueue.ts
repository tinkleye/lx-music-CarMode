import playerState from '@/store/player/state'
import settingState from '@/store/setting/state'
import { getRandom } from '@/utils/common'

/**
 * 【v75】本地音乐分组播放队列：从歌手/专辑/文件夹的专属列表里点歌时，
 * 播放队列只包含该分组的歌曲，播完自动接本组下一首，不再串到其他歌手/专辑。
 *
 * - 内存态：App 重启即失效
 * - 切到其他列表播放时自动清空（player.playList / playListById 入口处）
 * - 下一首按当前播放模式计算：顺序循环 / 顺序到底 / 随机 / 单曲循环
 */

let groupSongs: LX.Music.MusicInfo[] = []
let ownerListId: string | null = null

export const setGroupQueue = (songs: LX.Music.MusicInfo[], listId: string | null) => {
  groupSongs = songs
  ownerListId = listId
}

export const clearGroupQueue = () => {
  groupSongs = []
  ownerListId = null
}

export const isGroupQueueActive = (): boolean => {
  return groupSongs.length > 0
}

/**
 * 计算分组队列的下一首（基于当前播放歌曲在队列中的位置与播放模式）。
 * 未激活返回 undefined（走原列表逻辑）；顺序模式播到队尾返回 null（停止）。
 */
export const getGroupQueueNextInfo = (): LX.Player.PlayMusicInfo | null | undefined => {
  if (!groupSongs.length) return undefined
  const currentId = playerState.playMusicInfo.musicInfo?.id
  let idx = groupSongs.findIndex(m => m.id == currentId)
  if (idx < 0) idx = 0
  const method = settingState.setting['player.togglePlayMethod']
  switch (method) {
    case 'listLoop':
      idx = idx == groupSongs.length - 1 ? 0 : idx + 1
      break
    case 'list':
      if (idx == groupSongs.length - 1) return null
      idx = idx + 1
      break
    case 'random': {
      if (groupSongs.length < 2) break
      let next = idx
      while (next == idx) next = getRandom(0, groupSongs.length)
      idx = next
      break
    }
    case 'singleLoop':
      break // 与原逻辑一致：下一首仍是本曲
    default:
      return null
  }
  return {
    musicInfo: groupSongs[idx],
    listId: ownerListId ?? playerState.playInfo.playerListId ?? '',
    isTempPlay: false,
  }
}
