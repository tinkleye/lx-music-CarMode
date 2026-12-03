import { useRef, useImperativeHandle, forwardRef, useState } from 'react'
import Text from '@/components/common/Text'
import { ScrollView, View } from 'react-native'
import Input, { type InputType } from '@/components/common/Input'
import { createStyle } from '@/utils/tools'
import { useTheme } from '@/store/theme/hook'
import { useI18n } from '@/lang'
import Dialog, { type DialogType } from '@/components/common/Dialog'
import Button from '@/components/common/Button'
import { useHorizontalMode } from '@/utils/hooks'

// 【v85】实底主色按钮的文字色按感知亮度取黑/白（坑册 v47/v52：c-primary 底配
// c-button-font 同色系糊在一起；先例 FolderPickerModal/VoiceCarSwitch）
const parseRgb = (c: string): [number, number, number] | null => {
  const m = c.match(/rgba?\(([^)]+)\)/)
  if (!m) return null
  const parts = m[1].split(',').map(s => parseFloat(s.trim()))
  if (Number.isNaN(parts[0])) return null
  return [parts[0] ?? 0, parts[1] ?? 0, parts[2] ?? 0]
}
const getContrastFont = (primary: string) => {
  const rgb = parseRgb(primary)
  if (!rgb) return '#ffffff'
  const lum = 0.299 * rgb[0] + 0.587 * rgb[1] + 0.114 * rgb[2]
  return lum > 150 ? '#000000' : '#ffffff'
}

interface RuleInputType {
  setText: (text: string) => void
  getText: () => string
  focus: () => void
}
const RuleInput = forwardRef<RuleInputType, { height: number }>(({ height }, ref) => {
  const theme = useTheme()
  const t = useI18n()
  const [text, setText] = useState('')
  const inputRef = useRef<InputType>(null)

  useImperativeHandle(ref, () => ({
    getText() {
      return text.trim()
    },
    setText(text) {
      setText(text)
    },
    focus() {
      inputRef.current?.focus()
    },
  }))

  return (
    <Input
      ref={inputRef}
      value={text}
      onChangeText={setText}
      multiline
      textAlignVertical="top"
      placeholder={t('setting_dislike_list_input_tip')}
      size={13}
      style={{ ...styles.input, height, backgroundColor: theme['c-primary-input-background'] }}
    />
  )
})


export interface DislikeEditModalProps {
  onSave: (rules: string) => void
}
export interface DislikeEditModalType {
  show: (rules: string) => void
}

export default forwardRef<DislikeEditModalType, DislikeEditModalProps>(({ onSave }, ref) => {
  const dialogRef = useRef<DialogType>(null)
  const inputRef = useRef<RuleInputType>(null)
  const [visible, setVisible] = useState(false)
  const theme = useTheme()
  const t = useI18n()
  // 【v56】横屏（车机）屏高低，55% 绝对高度太小导致输入框过矮，横屏适当加高
  const isHorizontalMode = useHorizontalMode()

  const handleShow = (rules: string) => {
    dialogRef.current?.setVisible(true)
    requestAnimationFrame(() => {
      inputRef.current?.setText(rules.length ? rules + '\n' : rules)
    })
  }
  useImperativeHandle(ref, () => ({
    show(rules) {
      if (visible) handleShow(rules)
      else {
        setVisible(true)
        requestAnimationFrame(() => {
          handleShow(rules)
        })
      }
    },
  }))

  const handleCancel = () => {
    dialogRef.current?.setVisible(false)
  }
  const handleConfirm = () => {
    let rules = inputRef.current?.getText() ?? ''
    handleCancel()
    onSave(rules)
  }

  return (
    visible
      ? (
          <Dialog height={isHorizontalMode ? '72%' : '55%'} ref={dialogRef} bgHide={false}>
            {/* 【v58】整改：内容区包 ScrollView + 输入框固定高度 + 按钮固定在底部，
                彻底避免输入框与「取消/确认」按钮重叠；输入框内多行内容可滚动 */}
            <ScrollView style={styles.scrollContent} keyboardShouldPersistTaps="handled">
              <View style={styles.content}>
                <Text style={styles.inputTipText} size={13} color={theme['c-600']}>{t('setting_dislike_list_tips')}</Text>
                <RuleInput ref={inputRef} height={isHorizontalMode ? 200 : 160} />
              </View>
            </ScrollView>
            <View style={styles.btns}>
              {/* 【v86】取消按钮改描边幽灵样式：输入框与按钮原是同 token 同色，
                  只改确认按钮等于把取消留在"同色堆"里；描边拉开层次，文字用 c-font 保证透明底可读 */}
              <Button
                style={{ ...styles.btn, borderWidth: 1, borderColor: theme['c-500'], backgroundColor: 'transparent' }}
                onPress={handleCancel}>
                <Text size={14} color={theme['c-font']}>{t('cancel')}</Text>
              </Button>
              {/* 【v85】确认按钮改实底主色：输入框底色与 c-button-background 是同一 token，
                  三个元素同色不好看；实底主色拉开层次（文字色按亮度自适应黑/白） */}
              <Button style={{ ...styles.btn, backgroundColor: theme['c-primary'] }} onPress={handleConfirm}>
                <Text size={14} color={getContrastFont(theme['c-primary'])}>{t('confirm')}</Text>
              </Button>
            </View>
          </Dialog>
        ) : null
  )
})


const styles = createStyle({
  scrollContent: {
    flexGrow: 1,
    flexShrink: 1,
  },
  content: {
    paddingHorizontal: 15,
    paddingTop: 15,
    paddingBottom: 10,
    flexDirection: 'column',
  },
  input: {
    minWidth: 290,
    paddingTop: 5,
    paddingBottom: 5,
  },
  inputTipText: {
    marginBottom: 8,
  },

  btns: {
    flexDirection: 'row',
    justifyContent: 'center',
    paddingBottom: 15,
    paddingLeft: 15,
    paddingRight: 15,
    // 【v86】两个按钮原来各带 marginRight 15，右边多出 15dp 不对称；改 gap 统一间距
    gap: 12,
    flexGrow: 0,
    flexShrink: 0,
  },
  btn: {
    flex: 1,
    padding: 10,
    alignItems: 'center',
    justifyContent: 'center',
    borderRadius: 4,
  },
})
