import { memo, useEffect, useRef, useState } from 'react'
import { Animated, Easing, View, type StyleProp, type ViewStyle } from 'react-native'

import Text from '@/components/common/Text'

/**
 * 【v87】无底色、无边框的跑马灯文本（车机播放页歌手行专用）。
 *
 * 【v88】修正「写了但不滚」的根因：
 * v87 用 `flexDirection:'row'` + `flexShrink:0` 想让 Text 按内容宽渲染，但 Yoga 的
 * 测量阶段就把**父容器的可用宽度**当成 Text 的约束传下去，`numberOfLines={1}`
 * 直接在约束处截断——`onTextLayout` 量到的是「截断后的行宽」，恒等于容器宽，
 * `distance = textWidth - containerWidth` 恒 ≤ 0，于是判定「不用滚」，永远不启动。
 *
 * 现在的做法：
 * - 文字层 `position:'absolute'` 脱离 Flex 测量，并给 Text **显式固定宽**
 *   （MARQUEE_TEXT_W，不可用测量结果回填，否则死锁），Text 按内容实际宽度渲染，
 *   `onTextLayout` 才能量到完整文字宽。
 * - 另放一份透明占位文本在正常文档流里撑住行高（absolute 层不占高度）。
 * - 容器宽度仍由外部撑满（宽度 < 文字宽），distance 才会 > 0。
 */
const MARQUEE_TEXT_W = 2000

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
      {/* 占位：绝对定位的文字层不占高度，靠这一层把行高撑出来（不可见、不参与交互） */}
      <Text size={size} numberOfLines={1} style={{ opacity: 0 }}>{text}</Text>
      <Animated.View style={{
        position: 'absolute',
        left: 0,
        top: 0,
        flexDirection: 'row',
        transform: [{ translateX }],
      }}>
        <Text
          size={size}
          color={color}
          numberOfLines={1}
          style={{ width: MARQUEE_TEXT_W }}
          onTextLayout={e => { setTextWidth(e.nativeEvent.lines[0]?.width ?? 0) }}
        >{text}</Text>
      </Animated.View>
    </View>
  )
})
