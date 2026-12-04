import { memo, useCallback, useEffect, useRef, useState } from 'react'
import { PanResponder, View } from 'react-native'
import { useTheme } from '@/store/theme/hook'
import { useDrag } from '@/utils/hooks'
import { useProgress } from '@/store/player/hook'

// 【改造】车机模式专用进度条：
// 原来的进度条可视高度只有 3.6px、触摸区约 24px，车机上很难拖准，也看不出进度。
// 这里做成「8px 粗条 + 大圆点 + 46px 触摸区」，点按可跳转、按住可拖动。

// 【v86】触摸区 46 → 42：条 8 / 圆点 20，上下仍余 17dp；省下高度给封面
// 【v88】42 → 30：上方那 17dp 是**纯空白却计入布局**，正是「封面到顶端的距离 ≠
// 封面到进度条的距离」的大头（差额 ≈18dp 与实车截图量到的 18px 相符）。
// 收到 30 后再用负边距把布局占位压到条高 8dp，触摸热区仍有 30dp（圆点 20 + 上下各 5）。
const TOUCH_HEIGHT = 30
/** 触摸热区高度（向下兼容旧引用） */
export const CAR_PROGRESS_HEIGHT = TOUCH_HEIGHT
const BAR_HEIGHT = 8
/** 布局实际占位：预算必须用这个值，不能用触摸热区高 */
export const CAR_PROGRESS_LAYOUT_H = BAR_HEIGHT
// 上下各溢出 (30-8)/2 = 11dp，分别落进 BODY_GAP / BOTTOM_GAP 的空白里，不盖封面也不盖播放键
const TOUCH_OVERFLOW = (TOUCH_HEIGHT - BAR_HEIGHT) / 2
// 【v87】导出给 CarPlayer：进度条容器需要留出 DOT_SIZE/2 的左右内边距，
// 否则进度 0%/100% 时圆点会突出容器并压住两端时间
export const DOT_SIZE = 20

export default memo(() => {
  const theme = useTheme()
  const { progress, maxPlayTime } = useProgress()
  const [draging, setDraging] = useState(false)
  const [dragProgress, setDragProgress] = useState(0)
  const [width, setWidth] = useState(0)
  const durationRef = useRef(maxPlayTime)

  useEffect(() => {
    durationRef.current = maxPlayTime
  }, [maxPlayTime])

  const onSetProgress = useCallback((p: number) => {
    global.app_event.setProgress(p * durationRef.current)
  }, [])

  const {
    onLayout,
    onDragStart,
    onDragEnd,
    onDrag,
  } = useDrag(onSetProgress, setDraging, setDragProgress)

  const panResponder = useRef(
    PanResponder.create({
      onStartShouldSetPanResponderCapture: () => true,
      onMoveShouldSetPanResponderCapture: () => true,
      onPanResponderMove: (evt, gestureState) => {
        onDrag(gestureState.dx)
      },
      onPanResponderGrant: (evt, gestureState) => {
        onDragStart(gestureState.dx, evt.nativeEvent.locationX)
      },
      onPanResponderRelease: () => {
        onDragEnd()
      },
    }),
  ).current

  const currentProgress = draging ? dragProgress : progress
  const barWidth = Math.max(width * currentProgress, 0)

  return (
    <View
      // 【v87】圆点最左/最右时会超出本节点（落在 CarPlayer 给 progressBar 的 10dp 内边距里）：
      // 显式声明 visible，避免 Android 侧把圆点裁成半圆
      // 【v88】负边距把布局占位压到 BAR_HEIGHT：触摸热区仍 30dp，上下溢出的 11dp
      // 落进相邻间距的空白里，封面到进度条的视觉距离因此收紧
      style={{
        height: TOUCH_HEIGHT,
        marginVertical: -TOUCH_OVERFLOW,
        justifyContent: 'center',
        overflow: 'visible',
      }}
      {...panResponder.panHandlers}
      onLayout={(e) => {
        setWidth(e.nativeEvent.layout.width)
        onLayout(e)
      }}
    >
      <View style={{
        height: BAR_HEIGHT,
        borderRadius: BAR_HEIGHT / 2,
        backgroundColor: theme['c-primary-light-300-alpha-800'],
      }} />
      <View style={{
        position: 'absolute',
        left: 0,
        top: (TOUCH_HEIGHT - BAR_HEIGHT) / 2,
        height: BAR_HEIGHT,
        borderRadius: BAR_HEIGHT / 2,
        width: barWidth,
        backgroundColor: draging ? theme['c-primary-dark-100-alpha-300'] : theme['c-primary'],
      }} />
      <View style={{
        position: 'absolute',
        left: barWidth - DOT_SIZE / 2,
        top: (TOUCH_HEIGHT - DOT_SIZE) / 2,
        width: DOT_SIZE,
        height: DOT_SIZE,
        borderRadius: DOT_SIZE / 2,
        backgroundColor: theme['c-primary'],
        borderWidth: 2,
        borderColor: theme['c-content-background'],
      }} />
    </View>
  )
})
