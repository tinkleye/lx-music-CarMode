import { TouchableOpacity } from 'react-native'
import { Icon } from '@/components/common/Icon'
import { createStyle } from '@/utils/tools'
import { useTheme } from '@/store/theme/hook'
import { scaleSizeW } from '@/utils/pixelRatio'

export const BTN_WIDTH = scaleSizeW(32)
export const BTN_ICON_SIZE = 22

export default ({ icon, color, boxSize, onPress }: {
  icon: string
  color?: string
  /** 【v86】容器方块边长：传了就覆盖默认 BTN_WIDTH，并去掉 marginBottom（行高由 subRow 统一控制） */
  boxSize?: number
  onPress: () => void
}) => {
  const theme = useTheme()
  const box = boxSize ?? BTN_WIDTH
  return (
    <TouchableOpacity
      style={{ ...styles.cotrolBtn, width: box, height: box, marginBottom: boxSize ? 0 : 5 }}
      activeOpacity={0.5}
      onPress={onPress}>
      <Icon name={icon} color={color ?? theme['c-font-label']} size={BTN_ICON_SIZE} />
    </TouchableOpacity>
  )
}

const styles = createStyle({
  cotrolBtn: {
    marginBottom: 5,
    justifyContent: 'center',
    alignItems: 'center',

    // backgroundColor: '#ccc',
    shadowOpacity: 1,
    textShadowRadius: 1,
  },
})
