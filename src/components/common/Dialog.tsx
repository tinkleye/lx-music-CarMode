import { useImperativeHandle, forwardRef, useMemo, useRef } from 'react'
import { StyleSheet, View, TouchableHighlight, TouchableWithoutFeedback } from 'react-native'

import Modal, { type ModalType } from './Modal'
import { Icon } from '@/components/common/Icon'
import { useKeyboard } from '@/utils/hooks'
import { createStyle } from '@/utils/tools'
import { useTheme } from '@/store/theme/hook'
import Text from './Text'
import { scaleSizeH } from '@/utils/pixelRatio'

const HEADER_HEIGHT = 20
const styles = createStyle({
  centeredView: {
    flex: 1,
    justifyContent: 'center',
    alignItems: 'center',
  },
  modalView: {
    maxWidth: '90%',
    minWidth: '60%',
    maxHeight: '78%',
    // backgroundColor: 'white',
    borderRadius: 4,
    // shadowColor: '#000',
    // shadowOffset: {
    //   width: 0,
    //   height: 2,
    // },
    // shadowOpacity: 0.25,
    // shadowRadius: 4,
    elevation: 3,
  },
  header: {
    flexGrow: 0,
    flexShrink: 0,
    flexDirection: 'row',
    borderTopLeftRadius: 4,
    borderTopRightRadius: 4,
    height: HEADER_HEIGHT,
  },
  title: {
    paddingLeft: 5,
    paddingRight: 25,
    lineHeight: HEADER_HEIGHT,
  },
  closeBtn: {
    position: 'absolute',
    right: 0,
    borderTopRightRadius: 4,
    flexGrow: 0,
    flexShrink: 0,
    height: HEADER_HEIGHT,
    justifyContent: 'center',
    alignItems: 'center',
  },
})

export interface DialogProps {
  onHide?: () => void
  keyHide?: boolean
  bgHide?: boolean
  closeBtn?: boolean
  title?: string
  children: React.ReactNode | React.ReactNode[]
  height?: number | `${number}%`
  /** 【改造】内容较多的弹窗（如自定义源管理）在车机横屏下可以占用更高空间 */
  fullHeight?: boolean
  /** 【改造】固定宽度：车机横屏下默认的 60%~90% 会拉得过宽，需要自己指定时用 */
  width?: number | `${number}%`
}

export interface DialogType {
  setVisible: (visible: boolean) => void
}

export default forwardRef<DialogType, DialogProps>(({
  onHide,
  keyHide = true,
  bgHide = true,
  closeBtn = true,
  title = '',
  children,
  height,
  fullHeight = false,
  width,
}: DialogProps, ref) => {
  const theme = useTheme()
  const { keyboardShown, keyboardHeight } = useKeyboard()
  const modalRef = useRef<ModalType>(null)

  useImperativeHandle(ref, () => ({
    setVisible(visible: boolean) {
      modalRef.current?.setVisible(visible)
    },
  }))

  const closeBtnComponent = useMemo(() => {
    return closeBtn
      ? <TouchableHighlight style={{ ...styles.closeBtn, width: scaleSizeH(HEADER_HEIGHT) }} underlayColor={theme['c-primary-dark-200-alpha-600']} onPress={() => modalRef.current?.setVisible(false)}>
          <Icon name="close" color={theme['c-primary-dark-500-alpha-500']} size={10} />
        </TouchableHighlight>
      : null
  }, [closeBtn, theme])

  return (
    // 【v84】Modal 的 bgHide 关掉（其 TouchableWithoutFeedback 包住全部 children，
    // 弹窗内容不抢按下后，点弹窗内的空白会冒泡到它导致误关）；
    // 点外关闭改由本组件自绘的背景层处理，弹窗主体盖在它上面天然挡住内部点击。
    <Modal onHide={onHide} keyHide={keyHide} bgHide={false} bgColor="rgba(50,50,50,.3)" ref={modalRef}>
      <View style={{ ...styles.centeredView, paddingBottom: keyboardShown ? keyboardHeight : 0 }}>
        {
          bgHide
            ? (
                <TouchableWithoutFeedback onPress={() => { modalRef.current?.setVisible(false) }}>
                  <View style={StyleSheet.absoluteFill} />
                </TouchableWithoutFeedback>
              )
            : null
        }
        {/* 【v84】删除 onStartShouldSetResponder 抢占——它会吃掉触摸按下，
            ScrollView 的拖动协商下放不到（授权弹窗"按住复制命令几个字才能滚"的根因）。
            弹窗自身参与命中测试，点它上面的区域不会落到背景层。 */}
        <View style={{ ...styles.modalView, ...(fullHeight ? { maxHeight: '90%', maxWidth: '92%' } : null), ...(width ? { width, minWidth: 0 } : null), height, backgroundColor: theme['c-content-background'] }}>
          <View style={{ ...styles.header, backgroundColor: theme['c-primary-light-100-alpha-100'] }}>
            <Text style={styles.title} size={13} color={theme['c-primary-light-1000']} numberOfLines={1}>{title}</Text>
            {closeBtnComponent}
          </View>
          {children}
        </View>
      </View>
    </Modal>
  )
})
