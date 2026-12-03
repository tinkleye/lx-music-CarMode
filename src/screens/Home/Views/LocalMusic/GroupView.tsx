import { useMemo, useState } from 'react'
import { ScrollView, TouchableOpacity, View } from 'react-native'

// 【v33】本地音乐分组视图：专辑 / 歌手 / 文件夹 三种分组方式。
// 【v75】重构：点分组**进入专属列表**（只显示该分组的歌曲，带返回），
// 不再是原地展开——其他分组的行不再混在旁边。
// 配合 player 的分组队列（groupQueue），在本页点歌后播完自动接本组下一首。
// 【v75】分组规则增强：
// - 歌手名归一化：多歌手合唱（"A/B"、"A、B"、"A feat. B" 等）拆分，每个歌手名下都有该歌
// - 组内歌曲按名称排序（原来按扫描顺序，看起来乱）
// - 同名文件夹消歧：标签后附加父目录名
// - "未知歌手/未知专辑/根目录"排最后
// 【v37】横屏翻页模式（paged=true）：用 CarPagedList 左右翻页展示；竖屏纵向 ScrollView。
// 【v38】视觉统一：分组图标（专辑=album / 歌手=leaderboard / 文件夹=sd-card）+「N 首」数量，
// 歌曲行组内序号，正在播放的那首序号变播放三角 + 主题色高亮。
// 注意：createStyle 等工具函数必须显式导入（v31 崩溃教训）
import { Icon } from '@/components/common/Icon'
import Text from '@/components/common/Text'
import Badge from '@/components/common/Badge'
import { useI18n } from '@/lang'
import { useTheme } from '@/store/theme/hook'
import { usePlayerMusicInfo } from '@/store/player/hook'
import { createStyle } from '@/utils/tools'
import { scaleSizeH } from '@/utils/pixelRatio'
import { BorderWidths } from '@/theme'
import CarPagedList from '@/components/common/CarPagedList'
// 【v85】分组展开歌曲行对齐歌曲页（MusicList ListItem）：音质徽章 + 歌手 + 时长
import { getQualityBadge } from '@/core/music/localLibrary'

export type GroupBy = 'album' | 'singer' | 'folder'

// 【v38】分组图标映射（自带图标字体；无话筒/纯文件夹图标，用语义近似图标代替）
// 注意用字面量类型（Icon 组件的 name 是图标名字面量联合类型，string 会在 tsc 报错）
type GroupIconName = 'album' | 'leaderboard' | 'sd-card'
const GROUP_ICONS: Record<GroupBy, GroupIconName> = {
  album: 'album',
  singer: 'leaderboard',
  folder: 'sd-card',
}

export interface GroupEntry {
  info: LX.Music.MusicInfo
  index: number
}

interface GroupItem {
  id: string
  label: string
  entries: GroupEntry[]
  isUnknown: boolean
}

// 【v75】翻页模式统一行高（分组头与歌曲行同高，CarPagedList 按固定行高分页）
// 【v84】48 → scaleSizeH(54)：与歌单 MusicList（LIST_ITEM_HEIGHT 54）同档行高，
// 实车反馈专辑/歌手/文件夹排版比歌单密一档
const PAGE_ROW_HEIGHT = scaleSizeH(54)

// 翻页模式下的拍平行：返回行 / 分组头 / 歌曲行
type FlatRow =
  | { key: string, kind: 'back' | 'group', label: string, count: number, groupId: string }
  | { key: string, kind: 'song', name: string, singer: string, index: number, id: string, ordinal: number }

const UNKNOWN_PREFIX = '@__unknown__'

const getFilePath = (info: LX.Music.MusicInfo) => {
  return (info as LX.Music.MusicInfoLocal).meta?.filePath ?? ''
}

const dirNameOf = (path: string) => {
  const i = path.lastIndexOf('/')
  return i > 0 ? path.substring(0, i) : '/'
}

const baseNameOf = (path: string) => {
  const p = path.endsWith('/') && path.length > 1 ? path.slice(0, -1) : path
  const i = p.lastIndexOf('/')
  return i >= 0 ? p.substring(i + 1) : p
}

// 【v75】歌手名归一化：多歌手合唱拆分为独立歌手。
// 支持 "A/B"、"A、B"、"A;B"、"A&B"、"A,B" 及 "A feat. B" / "A ft. B" 等常见分隔写法。
const SINGER_SPLIT_RE = /\s*(?:\/|、|;|；|&|,|，|\bfeat\.\s*|\bft\.\s*)\s*/i
const splitSingers = (singer: string): string[] => {
  const parts = singer.split(SINGER_SPLIT_RE)
    .map(s => s.trim().replace(/\s+/g, ' '))
    .filter(s => s.length > 0)
  return [...new Set(parts)]
}

const songNameCompare = (a: GroupEntry, b: GroupEntry) => a.info.name.localeCompare(b.info.name)

export default ({ musics, groupBy, onPlaySongs, paged = false, numColumns = 1 }: {
  musics: LX.Music.MusicInfo[]
  groupBy: GroupBy
  onPlaySongs: (entries: GroupEntry[], startIndex: number) => void
  paged?: boolean
  numColumns?: number
}) => {
  const t = useI18n()
  const theme = useTheme()
  // 【v75】当前进入的专属分组（null = 分组列表页）
  const [activeGroupId, setActiveGroupId] = useState<string | null>(null)
  const playingInfo = usePlayerMusicInfo()
  const groupIcon = GROUP_ICONS[groupBy]

  const unknownAlbum = t('local_music_unknown_album')
  const unknownSinger = t('local_music_unknown_singer')

  const groups = useMemo<GroupItem[]>(() => {
    const map = new Map<string, GroupItem>()

    const push = (id: string, label: string, isUnknown: boolean, entry: GroupEntry) => {
      let group = map.get(id)
      if (!group) {
        group = { id, label, entries: [], isUnknown }
        map.set(id, group)
      }
      group.entries.push(entry)
    }

    musics.forEach((info, index) => {
      const entry = { info, index }
      if (groupBy == 'album') {
        const album = (info as LX.Music.MusicInfoLocal).meta?.albumName?.trim()
        if (album) push(album, album, false, entry)
        else push(UNKNOWN_PREFIX + 'album', unknownAlbum, true, entry)
      } else if (groupBy == 'singer') {
        // 【v75】多歌手合唱拆分：每个歌手名下都有这首合作曲
        const singers = splitSingers(info.singer ?? '')
        if (singers.length) {
          for (const s of singers) push(s, s, false, entry)
        } else {
          push(UNKNOWN_PREFIX + 'singer', unknownSinger, true, entry)
        }
      } else {
        const dir = dirNameOf(getFilePath(info) || info.id)
        if (dir == '/') {
          push(UNKNOWN_PREFIX + 'folder', '/', true, entry)
        } else {
          // id 用完整目录路径（同名文件夹各自成组），标签先取末级目录名，重复的在下方消歧
          push(dir, baseNameOf(dir), false, entry)
        }
      }
    })

    const list = [...map.values()]
    // 【v75】同名文件夹消歧：标签相同的组附加父目录名（"Music" → "U盘0/Music"）
    if (groupBy == 'folder') {
      const byLabel = new Map<string, GroupItem[]>()
      for (const g of list) {
        if (g.isUnknown) continue
        const arr = byLabel.get(g.label) ?? []
        arr.push(g)
        byLabel.set(g.label, arr)
      }
      for (const arr of byLabel.values()) {
        if (arr.length < 2) continue
        for (const g of arr) {
          const parent = baseNameOf(dirNameOf(g.id))
          if (parent) g.label = `${parent} / ${g.label}`
        }
      }
    }

    // 【v75】组内按歌曲名排序；分组按标签排序，未知组排最后
    for (const g of list) g.entries.sort(songNameCompare)
    list.sort((a, b) => {
      if (a.isUnknown != b.isUnknown) return a.isUnknown ? 1 : -1
      return a.label.localeCompare(b.label)
    })
    return list
  }, [musics, groupBy, unknownAlbum, unknownSinger])

  const activeGroup = activeGroupId ? groups.find(g => g.id == activeGroupId) ?? null : null

  // 【v37】翻页模式：把「返回行/分组头 + 歌曲行」拍平成等高行数组
  const flatRows = useMemo<FlatRow[]>(() => {
    if (!paged) return []
    const rows: FlatRow[] = []
    if (activeGroup) {
      rows.push({ key: 'back', kind: 'back', label: activeGroup.label, count: activeGroup.entries.length, groupId: activeGroup.id })
      let ordinal = 0
      for (const e of activeGroup.entries) {
        ordinal++
        rows.push({ key: `s_${e.info.id}`, kind: 'song', name: e.info.name, singer: e.info.singer, index: e.index, id: e.info.id, ordinal })
      }
    } else {
      for (const g of groups) {
        rows.push({ key: `g_${g.id}`, kind: 'group', label: g.label, count: g.entries.length, groupId: g.id })
      }
    }
    return rows
  }, [paged, groups, activeGroup])

  const songRow = (e: GroupEntry, ordinal: number) => {
    const isPlaying = playingInfo?.id == e.info.id
    // 【v85】音质徽章：本地歌按扩展名（歌曲页 MusicList ListItem 同款逻辑）
    const qualityBadge = e.info.source == 'local'
      ? getQualityBadge((e.info as LX.Music.MusicInfoLocal).meta?.ext ?? '')
      : null
    return (
      <TouchableOpacity
        key={e.info.id}
        style={paged ? { ...styles.pageRow, ...styles.pageSongRow } : styles.songRow}
        onPress={() => { onPlaySongs(activeGroup!.entries, ordinal - 1) }}
        activeOpacity={0.7}
      >
        {
          isPlaying
            ? <Icon name="play-outline" size={16} color={theme['c-primary']} />
            : <Text style={paged ? { ...styles.pageNum, color: theme['c-font-label'] } : { ...styles.songOrdinal, color: theme['c-font-label'] }}>{ordinal}</Text>
        }
        {
          paged
            ? (
                <>
                  {/* 【v86】对齐歌曲页 ListItem 结构：歌名在上，音质徽章+歌手小字在下一行。
                      v85 把二者排成并列的中间列（flex 1.2 / flex 1），信息离歌名远、像多一列 */}
                  <View style={styles.pageItemInfo}>
                    <Text numberOfLines={1} style={{ ...styles.pageSongName, color: isPlaying ? theme['c-primary'] : theme['c-font'] }}>{e.info.name}</Text>
                    <View style={styles.pageSub}>
                      {qualityBadge ? <Badge>{qualityBadge}</Badge> : null}
                      <Text numberOfLines={1} style={{ ...styles.pageSongSinger, color: theme['c-font-label'] }}>{e.info.singer}</Text>
                    </View>
                  </View>
                  <Text numberOfLines={1} style={{ ...styles.pageDuration, color: theme['c-font-label'] }}>{e.info.interval ?? ''}</Text>
                </>
              )
            : (
                <View style={styles.songInfo}>
                  <Text style={{ ...styles.songName, color: isPlaying ? theme['c-primary'] : theme['c-font'] }} numberOfLines={1}>{e.info.name}</Text>
                  <View style={styles.songSub}>
                    {qualityBadge ? <Badge>{qualityBadge}</Badge> : null}
                    <Text style={{ ...styles.songSinger, color: theme['c-font-label'] }} numberOfLines={1}>{e.info.singer}</Text>
                    <Text style={{ ...styles.songInterval, color: theme['c-font-label'] }}>{e.info.interval ?? ''}</Text>
                  </View>
                </View>
              )
        }
      </TouchableOpacity>
    )
  }

  // 【v75】翻页模式渲染（横屏）
  if (paged) {
    return (
      <CarPagedList
        data={flatRows}
        itemHeight={PAGE_ROW_HEIGHT}
        numColumns={numColumns}
        keyExtractor={row => row.key}
        emptyComponent={<Text style={{ ...styles.empty, color: theme['c-font-label'] }}>{t('local_music_empty')}</Text>}
        renderItem={row => {
          if (row.kind == 'back') {
            return (
              <TouchableOpacity
                style={styles.pageRow}
                onPress={() => { setActiveGroupId(null) }}
                activeOpacity={0.7}>
                <Icon name="chevron-left" size={16} color={theme['c-primary']} />
                <Text numberOfLines={1} style={{ ...styles.pageGroupName, color: theme['c-primary'] }}>{row.label}</Text>
                <Text style={{ ...styles.pageCount, color: theme['c-font-label'] }}>{`${row.count} ${t('local_music_unit_songs')}`}</Text>
              </TouchableOpacity>
            )
          }
          if (row.kind == 'group') {
            return (
              <TouchableOpacity
                style={styles.pageRow}
                onPress={() => { setActiveGroupId(row.groupId) }}
                activeOpacity={0.7}>
                <Icon name={groupIcon} size={16} color={theme['c-font-label']} />
                <Text numberOfLines={1} style={{ ...styles.pageGroupName, color: theme['c-font'] }}>{row.label}</Text>
                <Text style={{ ...styles.pageCount, color: theme['c-font-label'] }}>{`${row.count} ${t('local_music_unit_songs')}`}</Text>
              </TouchableOpacity>
            )
          }
          const song = row as Extract<FlatRow, { kind: 'song' }>
          return songRow(activeGroup!.entries[song.ordinal - 1], song.ordinal)
        }}
      />
    )
  }

  // 【v75】竖屏：分组列表页 或 专属列表页
  if (activeGroup) {
    return (
      <ScrollView style={styles.container} contentContainerStyle={styles.content}>
        <TouchableOpacity
          style={[styles.groupRow, { borderColor: theme['c-primary-light-100-alpha-200'] }]}
          onPress={() => { setActiveGroupId(null) }}
          activeOpacity={0.7}
        >
          <Icon name="chevron-left" size={16} color={theme['c-primary']} />
          <Text style={{ ...styles.groupName, color: theme['c-primary'] }} numberOfLines={1}>{activeGroup.label}</Text>
          <Text style={{ ...styles.groupCount, color: theme['c-font-label'] }}>{`${activeGroup.entries.length} ${t('local_music_unit_songs')}`}</Text>
        </TouchableOpacity>
        {activeGroup.entries.map((e, i) => songRow(e, i + 1))}
      </ScrollView>
    )
  }

  return (
    <ScrollView style={styles.container} contentContainerStyle={styles.content}>
      {
        groups.map(group => {
          return (
            <View key={group.id} style={{ ...styles.groupBlock, borderColor: theme['c-primary-light-100-alpha-200'] }}>
              <TouchableOpacity
                style={styles.groupRow}
                onPress={() => { setActiveGroupId(group.id) }}
                activeOpacity={0.7}
              >
                <Icon name={groupIcon} size={16} color={theme['c-font-label']} />
                <Text style={{ ...styles.groupName, color: theme['c-font'] }} numberOfLines={1}>{group.label}</Text>
                <Text style={{ ...styles.groupCount, color: theme['c-font-label'] }}>{`${group.entries.length} ${t('local_music_unit_songs')}`}</Text>
              </TouchableOpacity>
            </View>
          )
        })
      }
      {
        groups.length == 0
          ? <Text style={{ ...styles.empty, color: theme['c-font-label'] }}>{t('local_music_empty')}</Text>
          : null
      }
    </ScrollView>
  )
}

const styles = createStyle({
  container: {
    flex: 1,
  },
  content: {
    paddingTop: 4,
    paddingBottom: 10,
  },
  groupBlock: {
    borderBottomWidth: BorderWidths.normal,
  },
  groupRow: {
    flexDirection: 'row',
    alignItems: 'center',
    paddingLeft: 15,
    paddingRight: 15,
    paddingTop: 14,
    paddingBottom: 14,
    gap: 10,
  },
  groupName: {
    fontSize: 15,
    fontWeight: '600',
    flex: 1,
  },
  groupCount: {
    fontSize: 12,
  },
  songRow: {
    flexDirection: 'row',
    alignItems: 'center',
    paddingLeft: 36,
    paddingRight: 15,
    // 【v84】9 → 12：与歌单行距观感一致
    paddingTop: 12,
    paddingBottom: 12,
    gap: 10,
  },
  // 【v38】歌曲行序号（与播放三角占同宽，切换时行内容不跳动）
  // 【v84】16/11 → 38/14：与歌单序号列同宽同字号
  songOrdinal: {
    width: 38,
    textAlign: 'center',
    fontSize: 14,
  },
  songInfo: {
    flex: 1,
  },
  songName: {
    // 【v84】13 → 15：歌单歌名同字号（Text 默认）
    fontSize: 15,
  },
  songSinger: {
    // 【v84】11 → 12：歌单歌手同字号
    fontSize: 12,
    flexShrink: 1,
  },
  // 【v85】竖屏歌曲行副行：音质徽章 + 歌手 + 行尾时长（歌曲页同款结构）
  songSub: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 4,
    marginTop: 2,
  },
  songInterval: {
    marginLeft: 'auto',
    fontSize: 12,
  },
  empty: {
    textAlign: 'center',
    paddingTop: 40,
    fontSize: 13,
  },
  // 【v37】翻页模式的等高行（行高 PAGE_ROW_HEIGHT，由 CarPagedList 的格子撑满）
  // 【v84】paddingHorizontal 12 → 15：与歌单行内边距一致
  pageRow: {
    flex: 1,
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
    paddingHorizontal: 15,
  },
  pageSongRow: {
    paddingLeft: 15,
  },
  pageGroupName: {
    // 【v84】14 → 15
    fontSize: 15,
    fontWeight: '600',
    flex: 1,
  },
  pageSongName: {
    // 【v84】13 → 15：歌单歌名同字号
    // 【v86】去掉 flex：改由 pageItemInfo 竖排承载（歌名一行、小字一行）
    fontSize: 15,
  },
  // 【v86】横屏歌曲行信息列：歌名 + 小字行竖排（对齐歌曲页 ListItem.itemInfo）
  pageItemInfo: {
    flexGrow: 1,
    flexShrink: 1,
  },
  pageSongSinger: {
    // 【v84】11 → 12：歌单歌手同字号
    // 【v86】与徽章同行，收缩截断即可
    fontSize: 12,
    flexShrink: 1,
  },
  // 【v86】横屏歌曲行小字行：音质徽章 + 歌手（竖排在歌名下方，不再是独立列）
  pageSub: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 4,
    marginTop: 2,
  },
  // 【v86】横屏歌曲行时长（行尾，右对齐；约 5 字符宽防抖动）
  pageDuration: {
    marginLeft: 8,
    fontSize: 12,
    minWidth: 46,
    textAlign: 'right',
  },
  pageCount: {
    fontSize: 12,
  },
  // 【v38】翻页模式歌曲行序号（与播放三角占同宽）
  // 【v84】16/11 → 38/14：与歌单序号列同宽同字号
  pageNum: {
    width: 38,
    textAlign: 'center',
    fontSize: 14,
  },
})
