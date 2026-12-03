import { memo, useEffect, useRef, useState } from 'react'
import { Animated, Easing, TouchableOpacity, View } from 'react-native'

import { Icon } from '@/components/common/Icon'
import Text from '@/components/common/Text'
import Image from '@/components/common/Image'
import CarProgress from './CarProgress'
import { useProgress, usePlayerMusicInfo, useIsPlay } from '@/store/player/hook'
import { useTheme } from '@/store/theme/hook'
import { pop } from '@/navigation'
import commonState from '@/store/common/state'
import { NAV_SHEAR_NATIVE_IDS } from '@/config/constant'
import { createStyle } from '@/utils/tools'
import { scaleSizeW, scaleSizeH } from '@/utils/pixelRatio'
import { playPrev, playNext, togglePlay } from '@/core/player/player'
import { getPlayBarCoverRect } from '@/utils/coverTransition'

import Btn from './components/Btn'
import CommentBtn from './components/CommentBtn'
import DesktopLyricBtn from './components/DesktopLyricBtn'
import SettingPopup, { type SettingPopupType } from '../components/SettingPopup'
import TimeoutExitBtn from './MoreBtn/TimeoutExitBtn'
import MusicAddBtn from './MoreBtn/MusicAddBtn'
import PlayModeBtn from './MoreBtn/PlayModeBtn'
import BlockSingerBtn from '@/screens/PlayDetail/components/BlockSingerBtn'
import RoamBadge from '@/screens/PlayDetail/components/RoamBadge'

// 【改造】车机模式播放页左栏：参考车机 App 截图重排
// 顶部：返回 + 封面（黑胶唱片从封面右侧露出一截）+ 歌名/歌手
// 中部：进度条 + 两端时间
// 底部：播放模式 / 上一首 / 大圆形播放键 / 下一首 / 当前播放列表，以及一行小功能按钮

// 【v86】底部区块尺寸一律用「已换算成 dp 的常量 + 内联样式」，
// 因为 createStyle 会把数值再按 scaleSizeW/H 放大一次（坑：dp 常量写进 createStyle 会双倍缩放），
// 这样 index.tsx 的封面预算才能和真实渲染高度严格对上。
// 功能行按钮容器：原来沿用 Header 的 BTN_WIDTH（scaleSizeW(42)，约 60dp），图标才 20dp，
// 白占高度；收紧到约 44dp（仍满足触控），省下的给封面
export const SUB_ROW_H = scaleSizeW(30)
// 封面区 ↔ 底部区块间距（原设计值 10）
export const BODY_GAP = scaleSizeW(8)
// 底部区块内部两处间距（原设计值 10）
export const BOTTOM_GAP = scaleSizeW(6)
// 底部留白（原设计值 12）
export const BOTTOM_PAD = scaleSizeH(8)
// 进度条两端时间列宽（防进度变化时进度条左右跳动）
export const TIME_COL_W = scaleSizeW(28)

export default memo(({ coverSize, onShowPlayList }: { coverSize: number, onShowPlayList: () => void }) => {
  const theme = useTheme()
  const musicInfo = usePlayerMusicInfo()
  const { maxPlayTimeStr, nowPlayTimeStr } = useProgress()
  const isPlay = useIsPlay()
  const popupRef = useRef<SettingPopupType>(null)
  // 【v53】封面阴影延迟到进入动画完成后再加，避免阴影提前出现
  const [coverElevation, setCoverElevation] = useState(false)
  useEffect(() => {
    const t = setTimeout(() => { setCoverElevation(true) }, 320)
    return () => { clearTimeout(t) }
  }, [])

  // 【v54】横屏车机封面「斜线放大」：从底部播放条封面位置/尺寸，同时 translate+scale
  // 斜线过渡到最终位置/尺寸（RNN shared element 在此布局下 X 算不准，改自己实现）
  const coverRef = useRef<View>(null)
  const coverAnim = useRef({
    tx: new Animated.Value(0),
    ty: new Animated.Value(0),
    scale: new Animated.Value(1),
    opacity: new Animated.Value(0),
  }).current
  useEffect(() => {
    const startRect = getPlayBarCoverRect()
    if (!startRect) {
      coverAnim.opacity.setValue(1)
      return
    }
    coverRef.current?.measureInWindow((fx, fy, fw, fh) => {
      if (fw <= 0 || fh <= 0) {
        coverAnim.opacity.setValue(1)
        return
      }
      const dx = (startRect.x + startRect.width / 2) - (fx + fw / 2)
      const dy = (startRect.y + startRect.height / 2) - (fy + fh / 2)
      const s = startRect.width / fw
      coverAnim.tx.setValue(dx)
      coverAnim.ty.setValue(dy)
      coverAnim.scale.setValue(s)
      coverAnim.opacity.setValue(1)
      Animated.parallel([
        Animated.timing(coverAnim.tx, { toValue: 0, duration: 280, easing: Easing.inOut(Easing.cubic), useNativeDriver: true }),
        Animated.timing(coverAnim.ty, { toValue: 0, duration: 280, easing: Easing.inOut(Easing.cubic), useNativeDriver: true }),
        Animated.timing(coverAnim.scale, { toValue: 1, duration: 280, easing: Easing.inOut(Easing.cubic), useNativeDriver: true }),
      ]).start()
    })
  }, [])

  const back = () => {
    void pop(commonState.componentIds.playDetail!)
  }
  const showSetting = () => {
    popupRef.current?.show()
  }
  const handlePlayPrev = () => {
    void playPrev()
  }
  const handlePlayNext = () => {
    void playNext()
  }
  const handleTogglePlay = () => {
    togglePlay()
  }

  // 黑胶唱片从封面右侧露出的宽度
  const peekWidth = coverSize * 0.18
  // 【v73】大播放键上限 120→140，随封面扣减法放大
  const bigPlaySize = Math.max(Math.min(coverSize * 0.5, 140), 64)
  const sideBtnSize = bigPlaySize * 0.55

  return (
    <View style={[styles.container, { gap: BODY_GAP }]} nativeID={NAV_SHEAR_NATIVE_IDS.playDetail_player}>
      {/* 【v74】封面区垂直居中：infoArea 占满剩余空间并居中 infoRow，
          封面不再贴顶，也不受固定上边距限制；底部控制区保持贴底
          【v82】删除 v76 负边距（它把封面硬拉向屏幕顶、留白全挤在封面与播放条
          之间，实车实测仍贴顶）。现在 infoArea 在[infoArea 自身顶缘 → 播放条上缘]
          区间内对称居中：顶部空隙 = 底部空隙，与状态栏高度无关 */}
      <View style={styles.infoArea}>
        <View style={styles.infoRow}>
          <TouchableOpacity style={styles.backBtn} onPress={back} activeOpacity={0.5}>
            <Icon name="chevron-left" size={18} color={theme['c-550']} />
          </TouchableOpacity>
          <View style={{ width: coverSize + peekWidth, height: coverSize, justifyContent: 'center' }}>
            <View style={{
              position: 'absolute',
              left: coverSize * 0.18,
              top: coverSize * 0.09,
              width: coverSize * 0.82,
              height: coverSize * 0.82,
              borderRadius: coverSize * 0.41,
              backgroundColor: '#26262a',
              alignItems: 'center',
              justifyContent: 'center',
            }}>
              <View style={{
                width: coverSize * 0.1,
                height: coverSize * 0.1,
                borderRadius: coverSize * 0.05,
                backgroundColor: '#4a4a52',
              }} />
            </View>
            <Animated.View ref={coverRef} style={{
              width: coverSize,
              height: coverSize,
              opacity: coverAnim.opacity,
              transform: [{ translateX: coverAnim.tx }, { translateY: coverAnim.ty }, { scale: coverAnim.scale }],
            }}>
              <Image url={musicInfo.pic} nativeID={NAV_SHEAR_NATIVE_IDS.playDetail_pic} style={{
                width: coverSize,
                height: coverSize,
                borderRadius: 6,
                elevation: coverElevation ? 4 : 0,
              }} />
            </Animated.View>
          </View>
          <View style={styles.infoText}>
            {/* 【v56】漫游入口：横屏车机播放页没渲染 Header，单独一行放在歌名上方 */}
            <View style={styles.roamRow}>
              <RoamBadge size={12} />
            </View>
            {/* 【优化】歌名过长时不再被截断成一行：允许折成两行，超出两行才省略；
                行高稍微收紧一点，两行时看起来更整齐。
                原右侧的收藏星形按钮无响应已移除，歌名可用宽度因此变宽 */}
            <Text numberOfLines={2} size={19} style={styles.songName} ellipsizeMode="tail">{musicInfo.name}</Text>
            <Text numberOfLines={1} size={13} color={theme['c-font-label']}>{musicInfo.singer}</Text>
          </View>
        </View>
      </View>

      {/* 【v73】控制区贴底：进度条+控制行+功能行包进底部容器，
          marginTop auto 推到底缘，底部留 12px；封面与控制区之间自然留白 */}
      <View style={[styles.bottomBlock, { gap: BOTTOM_GAP, paddingBottom: BOTTOM_PAD }]}>
        {/* 【v86】时间并入进度条同一行（左当前/右总长），不再单独占一行；进度条与播放键更贴近 */}
        <View style={[styles.progressRow, { gap: 6 }]}>
          <Text size={12} color={theme['c-500']} style={[styles.timeNow, { minWidth: TIME_COL_W }]}>{nowPlayTimeStr}</Text>
          <View style={styles.progressBar}>
            <CarProgress />
          </View>
          <Text size={12} color={theme['c-500']} style={[styles.timeMax, { minWidth: TIME_COL_W }]}>{maxPlayTimeStr}</Text>
        </View>

        <View style={styles.controlsRow}>
          <PlayModeBtn />
          <TouchableOpacity style={{ ...styles.cotrolBtn, width: sideBtnSize, height: sideBtnSize }} activeOpacity={0.5} onPress={handlePlayPrev}>
            <Icon name="prevMusic" color={theme['c-button-font']} rawSize={sideBtnSize * 0.7} />
          </TouchableOpacity>
          {/* 【修正】原来底色用 c-primary、图标用 c-button-font，两者其实是同一个主色，
              导致绿底绿图标看不见。改为实心主色底 + 页面背景色图标（浅色主题即白图标、
              深色主题即深色图标），保证任何主题下都能看清播放/暂停状态 */}
          <TouchableOpacity style={{ ...styles.cotrolBtn, width: bigPlaySize, height: bigPlaySize, borderRadius: bigPlaySize / 2, backgroundColor: theme['c-primary'] }} activeOpacity={0.7} onPress={handleTogglePlay}>
            <Icon name={isPlay ? 'pause' : 'play'} color={theme['c-content-background']} rawSize={bigPlaySize * 0.5} />
          </TouchableOpacity>
          <TouchableOpacity style={{ ...styles.cotrolBtn, width: sideBtnSize, height: sideBtnSize }} activeOpacity={0.5} onPress={handlePlayNext}>
            <Icon name="nextMusic" color={theme['c-button-font']} rawSize={sideBtnSize * 0.7} />
          </TouchableOpacity>
          {/* 【改造】当前播放列表：点击后在左栏显示队列，10 秒无操作自动返回；
              【v56】图标颜色改与循环按钮一致（c-550）；
              【v58】改用与循环按钮相同的 Btn 组件，尺寸/粗细一致 */}
          <Btn icon="menu" onPress={onShowPlayList} />
        </View>

        <View style={[styles.subRow, { height: SUB_ROW_H }]}>
          <TimeoutExitBtn boxSize={SUB_ROW_H} />
          <MusicAddBtn boxSize={SUB_ROW_H} />
          <CommentBtn boxSize={SUB_ROW_H} />
          <DesktopLyricBtn boxSize={SUB_ROW_H} />
          {/* 【v51】屏蔽歌手图标放到歌词按钮右边 */}
          <BlockSingerBtn size={18} />
          <Btn icon="slider" boxSize={SUB_ROW_H} onPress={showSetting} />
        </View>
      </View>
      <SettingPopup ref={popupRef} position="left" direction="horizontal" />
    </View>
  )
})

const styles = createStyle({
  container: {
    flex: 1,
    // 【v73】控制区贴底布局：不再整体垂直居中，底部容器 marginTop auto 推到底
    justifyContent: 'flex-start',
    // 【v86】10 → 8：封面区与底部的空隙也算进预算，压紧
    gap: 8,
    paddingLeft: 12,
    paddingRight: 16,
  },
  // 【v73】底部贴底区块：进度条+控制行+功能行
  bottomBlock: {
    flexGrow: 0,
    flexShrink: 0,
    marginTop: 'auto',
    // 【v86】10 → 6：进度条/播放键/功能行三块贴紧
    gap: 6,
    // 【v86】12 → 8
    paddingBottom: 8,
  },
  // 【v74】封面区容器：占满控制区以外的剩余空间，把 infoRow 垂直居中
  infoArea: {
    flexGrow: 1,
    flexShrink: 1,
    justifyContent: 'center',
  },
  infoRow: {
    flexGrow: 0,
    flexShrink: 1,
    flexDirection: 'row',
    alignItems: 'center',
  },
  backBtn: {
    justifyContent: 'center',
    alignItems: 'center',
    width: 36,
    height: 48,
    marginRight: 4,
  },
  infoText: {
    flexGrow: 1,
    flexShrink: 1,
    // 星形收藏按钮移除后，歌名右侧不再预留按钮宽度，左右内边距也收紧
    paddingLeft: 16,
    paddingRight: 2,
    gap: 4,
  },
  songName: {
    // createStyle 会对 lineHeight 做字号缩放，这里写原始值即可
    lineHeight: 25,
  },
  roamRow: {
    flexDirection: 'row',
    alignItems: 'center',
  },
  // 【v86】进度条行：时间在两端、进度条占满中间（原时间单独一行，白占 17dp）
  progressRow: {
    flexGrow: 0,
    flexShrink: 0,
    flexDirection: 'row',
    alignItems: 'center',
    paddingHorizontal: 4,
  },
  progressBar: {
    flex: 1,
  },
  // 时间列宽度由内联 TIME_COL_W 给（createStyle 会对数值再缩放，这里只留对齐）
  timeNow: {
    textAlign: 'right',
  },
  timeMax: {},
  controlsRow: {
    flexGrow: 0,
    flexShrink: 0,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    // 控制行多了一个「播放列表」按钮，间距略收，避免窄屏下挤出去
    gap: 20,
  },
  subRow: {
    flexGrow: 0,
    flexShrink: 0,
    // 行高由内联 SUB_ROW_H 给（dp 常量不能再进 createStyle，会被二次缩放）
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 14,
  },
  cotrolBtn: {
    justifyContent: 'center',
    alignItems: 'center',
    shadowOpacity: 1,
    textShadowRadius: 1,
  },
})
