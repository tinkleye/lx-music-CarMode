import settingState from '@/store/setting/state'
import { getRandom } from '@/utils/common'
import { toast } from '@/utils/tools'

/**
 * 【v42】打开歌单自动起播。
 *
 * 设置项 list.isAutoPlayOnOpen：off 不自动 / first 第一首（v93 起为新装默认）/ random 随机一首。
 * 【v93】取消「车机模式下 off 兜底成 random」：默认已是 first，兜底只会让用户
 * 主动选择的「关闭」失效，语义不一致；现在选 off 就是真的不自动播。
 * 同一歌单（key）在一次应用运行期内只自动起播一次，页面往返不重复触发。
 */

const playedKeys = new Set<string>()

export const autoPlayOnListOpen = (key: string, list: readonly LX.Music.MusicInfo[], play: (index: number) => void) => {
  const effective = settingState.setting['list.isAutoPlayOnOpen']
  if (effective == 'off') return
  if (!list?.length) return
  if (playedKeys.has(key)) return
  playedKeys.add(key)

  const index = effective == 'random' ? getRandom(0, list.length) : 0
  play(index)
  toast(global.i18n.t('auto_play_on_open_tip'))
}
