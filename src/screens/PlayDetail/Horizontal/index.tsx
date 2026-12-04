import { memo, useCallback, useEffect, useRef, useState } from 'react'
import { View, Animated, AppState, Pressable, StyleSheet } from 'react-native'
import { screenkeepAwake, screenUnkeepAwake } from '@/utils/nativeModules/utils'
import StatusBar from '@/components/common/StatusBar'
import MoreBtn from './MoreBtn'

import Header from './components/Header'
import { setComponentId } from '@/core/common'
import { COMPONENT_IDS } from '@/config/constant'
import PageContent from '@/components/PageContent'
import commonState, { type InitState as CommonState } from '@/store/common/state'

import Pic from './Pic'
// import ControlBtn from './ControlBtn'
import Lyric from './Lyric'
import Player from './Player'
import CarPlayer, { SUB_ROW_H, calcBodyGap, BOTTOM_GAP, BOTTOM_PAD } from './CarPlayer'
import { CAR_PROGRESS_LAYOUT_H } from './CarProgress'
import CarPlayList from './CarPlayList'
import CarImmersiveLyric from './CarImmersiveLyric'
import Aside from '@/screens/Home/Horizontal/Aside'
import { pop } from '@/navigation'
import { createStyle } from '@/utils/tools'
import { marginLeftRaw } from './constant'
import { useStatusbarHeight } from '@/store/common/hook'
import { useWindowSize } from '@/utils/hooks'
import { isCarModeEnabled } from '@/config/carMode'
// import MoreBtn from './MoreBtn2'

// 【改造】车机模式：超宽屏（如 1920x720）下改为左右两栏布局，
// 左栏封面+信息+控制，右栏歌词，参考车机 App 常见样式。
const carMode = isCarModeEnabled()

export default memo(({ componentId }: { componentId: string }) => {
  const statusBarHeight = useStatusbarHeight()
  const { width: winWidth, height: winHeight } = useWindowSize()
  // 【改造】车机模式：左栏是否显示「当前播放列表」（默认显示播放界面）
  const [showPlayList, setShowPlayList] = useState(false)
  // 【改造】沉浸式歌词：双击右侧歌词区进入，整屏只留当前这一句
  const [immersive, setImmersive] = useState(false)
  const lastLyricTapRef = useRef(0)
  // 【v89】下拉返回只移动内容区（左栏 + 歌词），导航栏钉死不动。
  // PanResponder 只创建一次，回调用 ref 存，避免拿到初始闭包。
  const pullY = useRef(new Animated.Value(0)).current
  const winHRef = useRef(winHeight)
  winHRef.current = winHeight
  const handlePullMove = useCallback((dy: number) => {
    pullY.setValue(Math.max(0, dy))
  }, [pullY])
  const handlePullEnd = useCallback((dy: number, vy: number) => {
    if (dy > 70 || vy > 0.6) {
      Animated.timing(pullY, { toValue: winHRef.current, duration: 200, useNativeDriver: true })
        .start(() => { void pop(componentId) })
    } else {
      Animated.spring(pullY, { toValue: 0, bounciness: 0, useNativeDriver: true }).start()
    }
  }, [pullY, componentId])
  const showPlayListPanel = useCallback(() => { setShowPlayList(true) }, [])
  const closePlayListPanel = useCallback(() => { setShowPlayList(false) }, [])
  const closeImmersive = useCallback(() => { setImmersive(false) }, [])
  // 双击判定：两次抬起间隔小于 320ms 视为双击。
  // 用父容器的 onTouchEnd 而不是盖一层遮罩，这样歌词滚动、点击歌词跳转进度都还能用
  const handleLyricTouchEnd = useCallback(() => {
    if (showPlayList) return
    const now = Date.now()
    if (now - lastLyricTapRef.current < 320) {
      lastLyricTapRef.current = 0
      setImmersive(true)
      return
    }
    lastLyricTapRef.current = now
  }, [showPlayList])
  // 播放页里点击左侧导航：先退出播放页，导航栏那边再切换栏目
  const handleAsideNavigate = useCallback(() => {
    setShowPlayList(false)
    const id = commonState.componentIds.playDetail
    if (id) void pop(id)
  }, [])

  useEffect(() => {
    setComponentId(COMPONENT_IDS.playDetail, componentId)
    screenkeepAwake()
    let appstateListener = AppState.addEventListener('change', (state) => {
      switch (state) {
        case 'active':
          if (!commonState.componentIds.comment) screenkeepAwake()
          break
        case 'background':
          screenUnkeepAwake()
          break
      }
    })

    const handleComponentIdsChange = (ids: CommonState['componentIds']) => {
      if (ids.comment) screenUnkeepAwake()
      else if (AppState.currentState == 'active') screenkeepAwake()
    }

    global.state_event.on('componentIdsUpdated', handleComponentIdsChange)

    return () => {
      global.state_event.off('componentIdsUpdated', handleComponentIdsChange)
      appstateListener.remove()
      screenUnkeepAwake()
    }
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  if (carMode) {
    // 【改造】车机模式：左侧常驻导航栏 + 播放区 + 歌词
    // 左栏：默认显示封面(黑胶)/歌名/进度条/大播放按钮，点「播放列表」按钮时换成当前播放队列
    // 【v73】封面「扣减法」自适应：按车机高度精确算封面可用空间，控制区贴底。
    // 【v86】两处虚扣修正 + 底部紧凑化（详见 06-pitfalls 第四十一节）：
    // 1) 车机分支根容器只加 statusBar padding，**不渲染 Header**，原公式却减了 HEADER_HEIGHT（≈60dp）→ 白扣
    // 2) SUBROW_H 曾写 28，实际是 Btn 容器高（≈60dp）→ 预算虚报，列高溢出、封面被裁 = 贴顶真因
    // 3) 时间并入进度条同行、底部各间距压紧、功能行容器收紧到 SUB_ROW_H
    const contentH = winHeight - statusBarHeight
    // 以下尺寸全部来自 CarPlayer 导出的 dp 常量（已换算），与真实渲染严格一致：
    // infoArea ↔ bottomBlock 间距、底部区块内部两处间距、进度条行高、功能行行高、底部留白
    // 【v88】进度条行布局占位 = 可视条高 8dp：触摸热区 30dp 用负边距上下溢出，不占布局，
    // 原来按 42dp 预留，白占 34dp 且造成「封面到顶端的距离 ≠ 封面到进度条的距离」
    const PROGRESS_ROW_H = CAR_PROGRESS_LAYOUT_H
    // 【v88】infoArea ↔ bottomBlock 间距必须和 CarPlayer 用同一公式（随状态栏高度变化），
    // 否则预算与实际渲染错开，封面又会被 overflow:hidden 裁掉
    const BODY_GAP_DYN = calcBodyGap(statusBarHeight)
    // 【v85】结构性居中余量：保证 infoArea 有剩余空间可对称居中，
    // 偏差只吃余量、不吃居中。【v86】10% → 5%（余量本身也从封面预算里扣，10% 太伤封面）
    const CENTER_SLACK = contentH * 0.05
    const budget = contentH - (BODY_GAP_DYN + PROGRESS_ROW_H + BOTTOM_GAP * 2 + SUB_ROW_H + BOTTOM_PAD) - CENTER_SLACK
    // 【v89】播放键明显档：cover*0.42（在 56~120 clamp 内时，cover = budget/1.42）
    // 三处（0.42/56/120、除式、两个 clamp 分支）必须与 CarPlayer.bigPlaySize 同步，
    // 漏一处预算与渲染就错开，封面又被裁。
    let coverSize = budget / 1.42
    if (coverSize * 0.42 < 56) coverSize = budget - 56
    else if (coverSize * 0.42 > 120) coverSize = budget - 120
    // 【v86】宽度钳制 0.18/340 → 0.24/400：窄屏不会再把封面硬压小
    coverSize = Math.min(coverSize, winWidth * 0.24, 400)
    // 极矮屏兜底：不低于 min(160, 内容高*25%)，保证不溢出也不至于看不见
    coverSize = Math.max(coverSize, Math.min(160, contentH * 0.25))
    return (
      <PageContent>
        <StatusBar />
        <View style={{ flex: 1, paddingTop: statusBarHeight, flexDirection: 'row' }}>
          <Aside onBeforeNavigate={handleAsideNavigate} />
          {/* 【v89】只有内容区跟手下移，Aside 留在动画层之外保持钉死 */}
          <Animated.View style={[styles.carBody, { transform: [{ translateY: pullY }] }]}>
            <View style={styles.carLeft}>
              {
                showPlayList
                  ? <CarPlayList onClose={closePlayListPanel} />
                  : <CarPlayer coverSize={coverSize} onShowPlayList={showPlayListPanel} onPullMove={handlePullMove} onPullEnd={handlePullEnd} />
              }
            </View>
            <View style={styles.carLyric} onTouchEnd={handleLyricTouchEnd}>
              <Lyric />
              {
                // 【改造】播放列表打开时，点右侧空白区域（歌词区）即可收起面板
                showPlayList
                  ? <Pressable style={StyleSheet.absoluteFill} onPress={closePlayListPanel} />
                  : null
              }
            </View>
          </Animated.View>
          {
            // 【改造】沉浸式歌词：盖在整页最上层（连带左侧导航栏一起盖住），
            // 双击空白处返回，长按调出设置
            immersive ? <CarImmersiveLyric onClose={closeImmersive} /> : null
          }
        </View>
      </PageContent>
    )
  }

  return (
    <PageContent>
      <StatusBar />
      <View style={{ ...styles.container, paddingTop: statusBarHeight }}>
        <View style={styles.left}>
          <Header />
          <View style={styles.leftContent}>
            <MoreBtn />
            <Pic componentId={componentId} />
          </View>
          <Player />
          {/* <View style={styles.controlBtn} nativeID="pageIndicator">
            <MoreBtn />
            <ControlBtn />
          </View> */}
        </View>
        <View style={styles.right}>
          <Lyric />
        </View>
      </View>
    </PageContent>
  )
})

const styles = createStyle({
  container: {
    flex: 1,
    flexDirection: 'row',
  },
  // 【改造】车机模式左右两栏容器
  carBody: {
    flex: 1,
    flexDirection: 'row',
  },
  carLeft: {
    width: '46%',
    flexGrow: 0,
    flexShrink: 0,
    // 【v73】底部预留改由 CarPlayer 内 bottomBlock(paddingBottom 12) 负责
    // 【优化】当前播放列表左滑退出时，面板会往左滑到导航栏上方，
    // 文字叠在导航栏图标上很难看；这里裁掉超出本栏的部分
    overflow: 'hidden',
  },
  carLyric: {
    flexGrow: 1,
    flexShrink: 1,
    paddingLeft: 6,
  },
  left: {
    flex: 1,
    width: '45%',
    paddingBottom: 10,
    // backgroundColor: 'rgba(0,0,0,0.1)',
  },
  leftContent: {
    flexShrink: 1,
    flexGrow: 0,
    marginLeft: marginLeftRaw,
    // flexDirection: 'row',
    // backgroundColor: 'rgba(0,0,0,0.1)',
    // alignItems: 'center',
  },
  right: {
    width: '55%',
    flexGrow: 0,
    flexShrink: 0,
  },
  controlBtn: {
    flex: 1,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    // backgroundColor: '#eee',
  },
})
