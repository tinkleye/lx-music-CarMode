// import { useEffect, useState } from 'react'
import { View, Animated } from 'react-native'
import { useTheme } from '@/store/theme/hook'
import ImageBackground from '@/components/common/ImageBackground'
import { useWindowSize } from '@/utils/hooks'
import { useMemo, useLayoutEffect, useRef } from 'react'
import { scaleSizeAbsHR } from '@/utils/pixelRatio'
import { defaultHeaders } from './common/Image'
import SizeView from './SizeView'
import { useBgPic } from '@/store/common/hook'

interface Props {
  children: React.ReactNode
}

const BLUR_RADIUS = Math.max(scaleSizeAbsHR(18), 10)

// 【v71】动态背景淡入时长：封面下载完成后背景不再"突然变灰"，改为快速淡入
const BG_FADE_DURATION = 250

export default ({ children }: Props) => {
  const theme = useTheme()
  const windowSize = useWindowSize()
  const pic = useBgPic()
  // 【v71】动态背景淡入：透明度动画只作用于背景层（ImageBackground），
  // 页面内容不参与动画。
  // 策略：
  // - 页面挂载时背景图已存在（翻页/重进页面）→ 初始直接全透明度，不淡入，避免翻页白闪
  // - 页面挂载后背景图才到达（冷启动封面下载完成/切换动态背景开关）→ 从 0 淡入
  // - 播放中切歌（背景已有图，只是换了一张）→ 保持全透明度直接切换，不做淡入（避免闪白）
  const mountedWithPicRef = useRef(!!pic)
  const bgOpacity = useRef(new Animated.Value(mountedWithPicRef.current ? 1 : 0)).current
  const bgReadyRef = useRef(mountedWithPicRef.current)
  useLayoutEffect(() => {
    if (!pic) {
      bgReadyRef.current = false
      return
    }
    if (!bgReadyRef.current) {
      // 本实例第一次拿到背景图：挂载时就有的已直接显示；挂载后才到达的做淡入
      bgReadyRef.current = true
      if (!mountedWithPicRef.current) {
        Animated.timing(bgOpacity, { toValue: 1, duration: BG_FADE_DURATION, useNativeDriver: true }).start()
      }
    }
  }, [pic])
  // const [wh, setWH] = useState<{ width: number | string, height: number | string }>({ width: '100%', height: Dimensions.get('screen').height })

  // 固定宽高度 防止弹窗键盘时大小改变导致背景被缩放
  // useEffect(() => {
  //   const onChange = () => {
  //     setWH({ width: '100%', height: '100%' })
  //   }

  //   const changeEvent = Dimensions.addEventListener('change', onChange)
  //   return () => {
  //     changeEvent.remove()
  //   }
  // }, [])
  // const handleLayout = (e: LayoutChangeEvent) => {
  //   // console.log('handleLayout', e.nativeEvent)
  //   // console.log(Dimensions.get('screen'))
  //   setWH({ width: e.nativeEvent.layout.width, height: Dimensions.get('screen').height })
  // }
  // console.log('render page content')

  const themeComponent = useMemo(() => (
    <View style={{ flex: 1, overflow: 'hidden' }}>
      <ImageBackground
        style={{ position: 'absolute', left: 0, top: 0, height: windowSize.height, width: windowSize.width, backgroundColor: theme['c-content-background'] }}
        source={theme['bg-image']}
        resizeMode="cover"
      >
      </ImageBackground>
      <View style={{ flex: 1, flexDirection: 'column', backgroundColor: theme['c-main-background'] }}>
        {children}
      </View>
    </View>
  ), [children, theme, windowSize.height, windowSize.width])
  const picComponent = useMemo(() => {
    return (
      <View style={{ flex: 1, overflow: 'hidden' }}>
        <Animated.View style={{ position: 'absolute', left: 0, top: 0, height: windowSize.height, width: windowSize.width, opacity: bgOpacity }}>
          <ImageBackground
            style={{ height: '100%', width: '100%', backgroundColor: theme['c-content-background'] }}
            source={{ uri: pic!, headers: defaultHeaders }}
            resizeMode="cover"
            blurRadius={BLUR_RADIUS}
          >
            <View style={{ flex: 1, flexDirection: 'column', backgroundColor: theme['c-content-background'], opacity: 0.76 }}></View>
          </ImageBackground>
        </Animated.View>
        <View style={{ flex: 1, flexDirection: 'column' }}>
          {children}
        </View>
      </View>
    )
  }, [children, pic, theme, windowSize.height, windowSize.width, bgOpacity])

  return (
    <>
      <SizeView />
      {pic ? picComponent : themeComponent}
    </>
  )
}
