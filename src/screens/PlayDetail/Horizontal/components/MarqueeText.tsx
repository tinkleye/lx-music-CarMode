import { memo, useEffect, useRef, useState } from 'react'
import { Animated, Easing, View, type StyleProp, type ViewStyle } from 'react-native'

import Text from '@/components/common/Text'

/**
 * 【v87】无底色、无边框的跑马灯文本（车机播放页歌手行专用）。
 *
 * 与 RoamBadge 那套的区别（重要，别照抄）：
 * - RoamBadge 的 badge 是「自适应宽」，容器宽 ≈ 文字宽，distance 恒 ≤ 0，
 *   它内部的跑马灯实际从不触发（只是超长文案兜底）。
 * - 这里容器由外部撑满可用宽度（宽度 < 文字宽），distance 才会 > 0，真正滚动。
 * - 内层用 flexDirection:'row' + Text flexShrink:0，Text 才会按内容宽渲染、
 *   onTextLayout 才能量到完整文字宽（否则会被容器压成省略号，量到的是截断宽）。
 */
export default memo(({ text, size = 13, color, style }: {
  text: string
  size?: number
  color?: string
  style?: StyleProp<ViewStyle>
}) => {
  const [textWidth, setTextWidth] = useState(0)
  const [containerWidth, setContainerWidth] = useState(0)
  const translateX = useRef(new Animated.Value(0)).current

  useEffect(() => {
    const distance = textWidth - containerWidth
    // 初始 layout 未测量完时两边都是 0，不能启动（否则 distance 为负）
    if (distance > 4 && containerWidth > 0) {
      translateX.setValue(0)
      const anim = Animated.loop(
        Animated.sequence([
          Animated.delay(1200),
          Animated.timing(translateX, {
            toValue: -distance,
            duration: Math.max(1500, distance * 40),
            easing: Easing.linear,
            useNativeDriver: true,
          }),
          Animated.delay(1200),
          Animated.timing(translateX, {
            toValue: 0,
            duration: 400,
            easing: Easing.linear,
            useNativeDriver: true,
          }),
        ]),
      )
      anim.start()
      return () => { anim.stop() }
    }
    translateX.setValue(0)
    return undefined
  }, [textWidth, containerWidth, text, translateX])

  return (
    <View
      style={[{ overflow: 'hidden' }, style]}
      onLayout={e => { setContainerWidth(e.nativeEvent.layout.width) }}
    >
      <Animated.View style={{ flexDirection: 'row', transform: [{ translateX }] }}>
        <Text
          size={size}
          color={color}
          numberOfLines={1}
          style={{ flexShrink: 0 }}
          onTextLayout={e => { setTextWidth(e.nativeEvent.lines[0]?.width ?? 0) }}
        >{text}</Text>
      </Animated.View>
    </View>
  )
})
