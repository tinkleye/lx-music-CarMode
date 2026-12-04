import { memo, useEffect, useRef, useState } from 'react'
import { Animated, Easing, PanResponder, TouchableOpacity, View } from 'react-native'

import { Icon } from '@/components/common/Icon'
import Text from '@/components/common/Text'
import Image from '@/components/common/Image'
import CarProgress, { DOT_SIZE, CAR_PROGRESS_LAYOUT_H } from './CarProgress'
import { useProgress, usePlayerMusicInfo, useIsPlay } from '@/store/player/hook'
import { useTheme } from '@/store/theme/hook'
import { pop } from '@/navigation'
import commonState from '@/store/common/state'
import { NAV_SHEAR_NATIVE_IDS } from '@/config/constant'
import { createStyle } from '@/utils/tools'
import { scaleSizeW, scaleSizeH } from '@/utils/pixelRatio'
import { playPrev, playNext, togglePlay } from '@/core/player/player'
import { getPlayBarCoverRect } from '@/utils/coverTransition'
import { useStatusbarHeight } from '@/store/common/hook'

import Btn from './components/Btn'
import CommentBtn from './components/CommentBtn'
import DesktopLyricBtn from './components/DesktopLyricBtn'
import SettingPopup, { type SettingPopupType } from '../components/SettingPopup'
import TimeoutExitBtn from './MoreBtn/TimeoutExitBtn'
import MusicAddBtn from './MoreBtn/MusicAddBtn'
import PlayModeBtn from './MoreBtn/PlayModeBtn'
import BlockSingerBtn from '@/screens/PlayDetail/components/BlockSingerBtn'
import RoamBadge from '@/screens/PlayDetail/components/RoamBadge'
import MarqueeText from './components/MarqueeText'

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
// 【v88】不再是死值：顶部视觉留白 = 状态栏高 + L，底部 = L + BODY_GAP，
// 两者相等才能让封面「上到屏顶」和「下到进度条」的距离一致。
// 车机全屏下状态栏高约 10dp，比原来的 11.4dp 略小或相当，取 max 保证不小于原观感。
export const calcBodyGap = (statusBarHeight: number) => Math.max(statusBarHeight, scaleSizeW(8))
// 底部区块内部两处间距（原设计值 10）
// 【v88】6 → 8：进度条触摸区上下各溢出 11dp，向下那部分要落在这条间距里，不能盖住播放键
export const BOTTOM_GAP = scaleSizeW(8)
// 底部留白（原设计值 12）
export const BOTTOM_PAD = scaleSizeH(8)
// 进度条两端时间列宽（防进度变化时进度条左右跳动）
export const TIME_COL_W = scaleSizeW(28)
// 【v89】时间文字显式行高：progressRow 只有 8dp，Yoga 会把子 Text 量成 8dp，
// 12 号字（实际约 21dp 高）超出部分被 Text 自己裁掉 = 只显示上半截。
// 22dp 盒子上下各溢出约 7dp，落进 bodyGap / BOTTOM_GAP 的空白里，布局占位仍是 8dp。
// 内联使用，不要写进 createStyle（会被二次放大到 ≈29dp，破坏 v88 对称）。
export const TIME_LINE_H = scaleSizeH(22)

export default memo(({ coverSize, onShowPlayList, onPullMove, onPullEnd }: {
  coverSize: number,
  onShowPlayList: () => void,
  onPullMove?: (dy: number) => void,
  onPullEnd?: (dy: number, vy: number) => void,
}) => {
  const theme = useTheme()
  // 【v88】状态栏高度参与间距计算（见 calcBodyGap），保证封面上下留白对称
  const statusBarHeight = useStatusbarHeight()
  const bodyGap = calcBodyGap(statusBarHeight)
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

  const showSetting = () => {
    popupRef.current?.show()
  }

  // 【v87】左侧信息区下拉返回：替代原返回按钮（省下 40dp 给歌名/歌手）。
  // 只挂信息区、不挂整栏——CarProgress 是 onStartShouldSetPanResponderCapture 全抢，
  // 外层挂会跟进度条拖动抢手势；CarPlayList 也有自己的左滑手势，挂 carLeft 会一起接管。
  // 兜底返回：点左侧导航任意项 / 系统返回键 / 沉浸歌词双击，均不受影响。
  // 【v89】PanResponder 只 create 一次，下拉回调必须走 ref，否则闭包里永远是初次 props
  const onPullMoveRef = useRef(onPullMove)
  onPullMoveRef.current = onPullMove
  const onPullEndRef = useRef(onPullEnd)
  onPullEndRef.current = onPullEnd
  const pullBackResponder = useRef(PanResponder.create({
    onMoveShouldSetPanResponderCapture: (_, g) =>
      g.dy > 12 && g.dy > Math.abs(g.dx) * 1.6 && Math.abs(g.dx) < 60,
    onPanResponderMove: (_, g) => { onPullMoveRef.current?.(g.dy) },
    onPanResponderRelease: (_, g) => {
      if (onPullEndRef.current) {
        onPullEndRef.current(g.dy, g.vy)
      } else if (g.dy > 70 || g.vy > 0.6) {
        void pop(commonState.componentIds.playDetail!)
      }
    },
  })).current
  const handlePlayPrev = () => {
    void playPrev()
  }
  const handlePlayNext = () => {
    void playNext()
  }
  const handleTogglePlay = () => {
    togglePlay()
  }

  // 【v87】黑胶露出的留白 0.18 → 0.05：黑胶层被封面完全遮住，这里原本只是 56dp 纯空白，
  // 加上 infoText.paddingLeft 后封面到歌名足有 100dp 空隙；收窄后省下的宽度全给歌名
  const peekWidth = coverSize * 0.05
  // 【v90】播放键小一档：v89 的 0.42/56/120 → 0.38/50/108（封面预算的 /1.38 在 index.tsx 同步）
  const bigPlaySize = Math.max(Math.min(coverSize * 0.38, 108), 50)
  const sideBtnSize = bigPlaySize * 0.55

  return (
    <View style={[styles.container, { gap: bodyGap }]} nativeID={NAV_SHEAR_NATIVE_IDS.playDetail_player}>
      {/* 【v74】封面区垂直居中：infoArea 占满剩余空间并居中 infoRow，
          封面不再贴顶，也不受固定上边距限制；底部控制区保持贴底
          【v82】删除 v76 负边距（它把封面硬拉向屏幕顶、留白全挤在封面与播放条
          之间，实车实测仍贴顶）。现在 infoArea 在[infoArea 自身顶缘 → 播放条上缘]
          区间内对称居中：顶部空隙 = 底部空隙，与状态栏高度无关 */}
      <View style={styles.infoArea} {...pullBackResponder.panHandlers}>
        <View style={styles.infoRow}>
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
            {/* 【v91】歌名最多三行（原两行放不下长歌名），仅车机横屏左栏；竖屏播放页保持原版一行 */}
            <Text numberOfLines={3} size={19} style={styles.songName} ellipsizeMode="tail">{musicInfo.name}</Text>
            {/* 【v87】歌手恒定一行，超长跑马灯（无底色无边框）；容器撑满文字区剩余宽度 */}
            <MarqueeText text={musicInfo.singer} size={13} color={theme['c-font-label']} style={styles.singerRow} />
          </View>
        </View>
      </View>

      {/* 【v73】控制区贴底：进度条+控制行+功能行包进底部容器，
          marginTop auto 推到底缘，底部留 12px；封面与控制区之间自然留白 */}
      <View style={[styles.bottomBlock, { gap: BOTTOM_GAP, paddingBottom: BOTTOM_PAD }]}>
        {/* 【v86】时间并入进度条同一行（左当前/右总长），不再单独占一行；进度条与播放键更贴近 */}
        <View style={[styles.progressRow, { gap: 6, height: CAR_PROGRESS_LAYOUT_H }]}>
          <Text size={12} color={theme['c-500']} style={[styles.timeNow, { minWidth: TIME_COL_W, height: TIME_LINE_H, lineHeight: TIME_LINE_H, textAlignVertical: 'center' }]}>{nowPlayTimeStr}</Text>
          {/* 【v87】左右各留 DOT_SIZE/2 内边距：进度 0%/100% 时圆点突出进度条容器，
              原本会压住两端时间文字（gap 仅 6dp，圆点溢出 10dp）。内联写，避免 createStyle 二次缩放 */}
          <View style={[styles.progressBar, { paddingHorizontal: DOT_SIZE / 2 }]}>
            <CarProgress />
          </View>
          <Text size={12} color={theme['c-500']} style={[styles.timeMax, { minWidth: TIME_COL_W, height: TIME_LINE_H, lineHeight: TIME_LINE_H, textAlignVertical: 'center' }]}>{maxPlayTimeStr}</Text>
        </View>

        <View style={styles.controlsRow}>
          {/* 【v87】两端按钮容器收到 SUB_ROW_H（图标仍 20）：原容器沿用 Header 的
              scaleSizeW(42)≈121dp，5 按钮 + gap(createStyle 放大后≈57.6dp) 总宽超容器，
              居中失效、两端被裁，看起来贴导航栏且不对称 */}
          <PlayModeBtn boxSize={SUB_ROW_H} />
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
          <Btn icon="menu" boxSize={SUB_ROW_H} onPress={onShowPlayList} />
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
  infoText: {
    flexGrow: 1,
    flexShrink: 1,
    // 【v87】16 → 6（createStyle 会放大到 ≈46dp，原来封面到歌名足有 100dp 空隙）；
    // paddingRight 2 → 4：与 progressRow 的 paddingHorizontal:4 一致，右边界精确对齐时间列
    paddingLeft: 6,
    paddingRight: 4,
    gap: 4,
  },
  songName: {
    // createStyle 会对 lineHeight 做字号缩放，这里写原始值即可
    lineHeight: 25,
  },
  // 【v87】歌手跑马灯容器：column 布局下宽度默认 stretch 撑满文字区，
  // flexShrink 防止歌名两行时把这一行压掉
  singerRow: {
    flexShrink: 0,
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
    // 【v88】高度由内联给（= 进度条可视高 8dp），预算才对得上；
    // 时间文字比这行高，靠 visible 溢出到上下间距的空白里，不裁切
    overflow: 'visible',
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
    // 【v87】20 → 6：createStyle 会把 gap 按 scaleSizeW 放大（20 ≈ 57.6dp），
    // 5 个按钮总宽因此超出左栏，居中失效、两端被裁。收到 6（≈17dp）后组宽回到容器内
    gap: 6,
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
