import { memo, useCallback, useRef, useEffect } from 'react'
import { type LayoutChangeEvent, StyleSheet, View, StatusBar, Dimensions } from 'react-native'
import commonState from '@/store/common/state'
import settingState from '@/store/setting/state'
import { setStatusbarHeight } from '@/core/common'
import { windowSizeTools, getWindowSize } from '@/utils/windowSizeTools'
import { isFullscreenEnabled } from '@/config/fullscreen'

// 【改造】沉浸式全屏 + 顶部完全贴顶。
// 官方原逻辑是根据「系统可见区域 vs 实际布局高度」动态推算状态栏高度，
// 再用它给各页面标题栏、弹窗留出顶部白边。全屏之后系统状态栏本来就不显示了，
// 留着这段逻辑在某些机型（尤其是车机/异形屏）上会算出一个多余的高度，
// 导致顶部出现一条空白、内容顶不到屏幕上沿。
// 所以这里统一按 0 处理：标题栏、弹窗、侧边栏全部紧贴屏幕最上边。
// 该行为跟随「车机模式」（全屏已并入该模式）：关掉车机模式时自动恢复官方的动态留白逻辑。
const getStatusbarHeight = (winHeight: number, layoutHeight: number) => {
  if (isFullscreenEnabled()) return 0

  const height = (!settingState.setting['common.alwaysKeepStatusbarHeight'] &&
          parseFloat(winHeight.toFixed(2)) >= parseFloat(layoutHeight.toFixed(2)))
    ? 0
    : (StatusBar.currentHeight ?? 0)

  return height
}

export default memo(() => {
  const currentHeightRef = useRef(commonState.statusbarHeight)
  const sizeRef = useRef([0, 0])
  const dimensionsChangedRef = useRef(true)
  const handleLayout = useCallback(({ nativeEvent: { layout } }: LayoutChangeEvent | { nativeEvent: { layout: { width: number, height: number } } }) => {
    // 【v71 修复】旋转屏幕后动态背景/弹窗背景只盖住半个屏幕：
    // 原逻辑用 dimensionsChangedRef 防重复，但旋转时 onLayout（布局事件）先于
    // Dimensions change 事件到达，此时开关还是"已处理"状态，这次布局被直接
    // 跳过；等 change 事件晚到、把开关重新打开时，布局早已稳定，不会再有第二
    // 次 onLayout——全局窗口尺寸快照（windowSizeTools）就永远停在旋转前的方
    // 向，动态背景层按旧尺寸渲染，出现一块只盖住部分屏幕的灰蒙板。
    // onLayout 本身只在视图尺寸真变化时才触发，这里改为直接同步更新快照。
    const currentSize = windowSizeTools.getSize()
    if (currentSize.width != layout.width || currentSize.height != layout.height) {
      windowSizeTools.setWindowSize(layout.width, layout.height)
    }

    // 状态栏高度需要原生可见区域参与计算，保留原有的异步查询 + 防重复开关
    if (!dimensionsChangedRef.current) return
    void getWindowSize().then(size => {
      dimensionsChangedRef.current = false
      // console.log(layout, size)
      sizeRef.current = [size.height, layout.height]
      const height = getStatusbarHeight(size.height, layout.height)

      if (currentHeightRef.current != height) {
        currentHeightRef.current = height
        setStatusbarHeight(height)
      }
    })
  }, [])
  useEffect(() => {
    // let timeout: NodeJS.Timeout | null = null
    const subscription = Dimensions.addEventListener('change', () => {
      dimensionsChangedRef.current = true
      // if (timeout) clearTimeout(timeout)
      // timeout = setTimeout(() => {
      //   timeout = null
      //   viewRef.current?.measureInWindow((x, y, width, height) => {
      //     handleLayout({ nativeEvent: { layout: { width, height } } })
      //   })
      // }, 100)
    })

    const handleSettingUpdate = (keys: Array<keyof LX.AppSetting>) => {
      if (!keys.includes('common.alwaysKeepStatusbarHeight')) return
      if (!sizeRef.current[1]) return
      const height = getStatusbarHeight(sizeRef.current[0], sizeRef.current[1])

      if (currentHeightRef.current != height) {
        currentHeightRef.current = height
        setStatusbarHeight(height)
      }
    }
    global.state_event.on('configUpdated', handleSettingUpdate)

    return () => {
      subscription.remove()
      global.state_event.off('configUpdated', handleSettingUpdate)
    }
  }, [])
  return (<View style={StyleSheet.absoluteFill} onLayout={handleLayout} />)
}, () => true)

