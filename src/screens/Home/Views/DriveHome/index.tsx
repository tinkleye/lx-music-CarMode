import { useRef, useState } from 'react'
import { TouchableOpacity, View, type LayoutChangeEvent } from 'react-native'
import PagerView, { type PagerViewOnPageSelectedEvent } from 'react-native-pager-view'
import { Icon } from '@/components/common/Icon'
import Text from '@/components/common/Text'
import type { DialogType } from '@/components/common/Dialog'
import { useTheme } from '@/store/theme/hook'
import { createStyle } from '@/utils/tools'
import { setNavActiveId } from '@/core/common'
import { startRoam } from '@/core/roam'
import { useI18n } from '@/lang'
import type { Message } from '@/lang'
import type { InitState as CommonState } from '@/store/common/state'
import RoamModeDialog from '@/screens/PlayDetail/components/RoamModeDialog'

// 【车机改造】驾驶首页：大卡片入口，防眩光、盲操作友好
// 【v35】卡片尺寸按 onLayout 实测的内容区宽高强制计算（不再依赖窗口尺寸——
// 横屏左侧有导航栏占位，按窗口宽算出的 3 列卡片会溢出变成 2×2）：
// 横屏 3列×2行 / 竖屏 2列×3行 正好铺满一屏不滚动；图标与文字随容器缩放。
// 超过一页（6 个）时用 PagerView 左右滑动翻页（参考歌单横向翻页逻辑），
// 并在底部显示分页指示点。
type CardItem = { id: CommonState['navActiveId'], icon: string, labelKey: keyof Message }

const CARDS: CardItem[] = [
  { id: 'nav_songlist', icon: 'album', labelKey: 'nav_songlist' },
  { id: 'nav_local', icon: 'sd-card', labelKey: 'nav_local' },
  { id: 'nav_love', icon: 'love', labelKey: 'nav_love' },
  { id: 'nav_top', icon: 'leaderboard', labelKey: 'nav_top' },
  { id: 'nav_search', icon: 'search-2', labelKey: 'nav_search' },
  { id: 'nav_roam', icon: 'list-random', labelKey: 'nav_roam' },
  // 【v43】驾驶舱不显示设置入口
]

const GAP = 12
const PAD = 16

const onPageSelected = (setPage: (n: number) => void) => (e: PagerViewOnPageSelectedEvent) => {
  setPage(e.nativeEvent.position)
}

export default () => {
  const theme = useTheme()
  const t = useI18n()
  const [page, setPage] = useState(0)
  const [size, setSize] = useState({ w: 0, h: 0 })
  const roamDialogRef = useRef<DialogType>(null)

  const handleLayout = (e: LayoutChangeEvent) => {
    const { width, height } = e.nativeEvent.layout
    setSize(prev => (prev.w == Math.round(width) && prev.h == Math.round(height) ? prev : { w: Math.round(width), h: Math.round(height) }))
  }

  const isLandscape = size.w > size.h
  const columns = isLandscape ? 3 : 2
  const rows = isLandscape ? 2 : 3
  const pageSize = columns * rows

  const pages: CardItem[][] = []
  for (let i = 0; i < CARDS.length; i += pageSize) pages.push(CARDS.slice(i, i + pageSize))

  // 【v84】卡片宽度改 flex:1 均分——宽度不再依赖显式像素计算，实测宽度偏差
  // （实车照片：网格比容器宽 26~32px，左缘藏进导航栏底下）从结构上不可能再发生。
  // estCardW 只用于图标/字号推导：横屏车机上 min(estCardW, cardH) 恒为高度方向，
  // 结果与旧公式一致；竖屏下取宽度估算值，观感不变。
  const estCardW = Math.floor((size.w - PAD * 2 - GAP * (columns - 1)) / columns)
  const cardH = Math.floor((size.h - PAD * 2 - GAP * (rows - 1)) / rows) - 4
  const iconSize = Math.floor(Math.min(estCardW, cardH) * 0.32)
  const fontSize = Math.max(14, Math.min(22, Math.round(Math.min(estCardW, cardH) * 0.13)))

  // 【v41】显式分行渲染：不再依赖 flexWrap 折行（wrap 在低密度屏上会因
  // 取整误差把最后一张卡挤到下一行），每行固定 columns 张，物理上不可能换行错乱
  // 【v42】歌曲漫游：点击卡片 = 开始漫游 / 换一批；长按 = 模式选择与结束漫游
  const isRoamCard = (id: string) => id == 'nav_roam'

  const handleRoamPress = () => {
    void startRoam()
  }

  const renderGrid = (cards: CardItem[]) => {
    const gridRows: CardItem[][] = []
    for (let i = 0; i < cards.length; i += columns) gridRows.push(cards.slice(i, i + columns))
    return (
      <View style={styles.grid}>
        {
          gridRows.map((rowCards, rowIndex) => (
            <View key={rowIndex} style={styles.gridRow}>
              {
                rowCards.map(card => (
                  <TouchableOpacity
                    key={card.id}
                    style={{
                      ...styles.card,
                      height: cardH,
                      backgroundColor: theme['c-primary-background-active'],
                    }}
                    onPress={() => {
                      if (isRoamCard(card.id)) handleRoamPress()
                      else setNavActiveId(card.id)
                    }}
                    onLongPress={isRoamCard(card.id) ? () => { roamDialogRef.current?.setVisible(true) } : undefined}
                    activeOpacity={0.7}
                  >
                    <Icon name={card.icon} size={iconSize} color={theme['c-primary']} />
                    <Text style={{ ...styles.label, fontSize, color: theme['c-font'] }}>{global.i18n.t(card.labelKey)}</Text>
                  </TouchableOpacity>
                ))
              }
            </View>
          ))
        }
      </View>
    )
  }

  const renderBody = () => {
    if (size.w <= 0 || size.h <= 0 || estCardW <= 0 || cardH <= 0) return null
    if (pages.length <= 1) return renderGrid(pages[0])
    return (
      <>
        <PagerView style={styles.pager} initialPage={0} onPageSelected={onPageSelected(setPage)}>
          {pages.map((cards, i) => (
            <View key={i} style={styles.page}>
              {renderGrid(cards)}
            </View>
          ))}
        </PagerView>
        <View style={styles.dots}>
          {pages.map((_, i) => (
            <View
              key={i}
              style={{
                ...styles.dot,
                backgroundColor: i == page ? theme['c-primary'] : theme['c-300'],
              }} />
          ))}
        </View>
      </>
    )
  }

  return (
    <View style={styles.container} onLayout={handleLayout}>
      {renderBody()}
      {/* 【v42】歌曲漫游：长按卡片弹出模式选择；【v80】弹窗抽共用组件（六档两排三列） */}
      <RoamModeDialog ref={roamDialogRef} />
    </View>
  )
}

const styles = createStyle({
  container: {
    flex: 1,
    // 【v36】单页网格垂直居中：卡片计算余量上下均分，不再全部堆在底部
    justifyContent: 'center',
  },
  pager: {
    flex: 1,
  },
  page: {
    flex: 1,
    justifyContent: 'center',
  },
  grid: {
    flexDirection: 'column',
    alignItems: 'center',
    justifyContent: 'center',
    paddingHorizontal: PAD,
    gap: GAP,
  },
  gridRow: {
    // 【v84】显式 100% 宽：flex:1 卡片行需要确定宽度才能均分（grid 的
    // alignItems:center 会让行宽塌缩成内容宽）
    width: '100%',
    flexDirection: 'row',
    justifyContent: 'center',
    alignItems: 'center',
    gap: GAP,
  },
  card: {
    // 【v84】flex:1 均分宽度（v41 的 -2px 取整兜底随显式宽度一起退役）
    flex: 1,
    borderRadius: 14,
    justifyContent: 'center',
    alignItems: 'center',
    gap: 10,
  },
  label: {
    fontWeight: '600',
  },
  dots: {
    flexDirection: 'row',
    justifyContent: 'center',
    gap: 8,
    paddingBottom: 12,
  },
  dot: {
    width: 8,
    height: 8,
    borderRadius: 4,
  },
})
