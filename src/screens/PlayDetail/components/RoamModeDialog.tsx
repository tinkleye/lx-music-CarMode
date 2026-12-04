import { forwardRef, type MutableRefObject } from 'react'
import { TouchableOpacity, View } from 'react-native'
import Dialog, { type DialogType } from '@/components/common/Dialog'
import Text from '@/components/common/Text'
import { useTheme } from '@/store/theme/hook'
import { useSettingValue } from '@/store/setting/hook'
import { useI18n } from '@/lang'
import { createStyle, toast } from '@/utils/tools'
import { useHorizontalMode } from '@/utils/hooks'
import { isCarModeEnabled } from '@/config/carMode'
import { scaleSizeH, scaleSizeW } from '@/utils/pixelRatio'
import { startRoam, endRoam, getRoamState, nextRoamBatch } from '@/core/roam'
import { updateSetting } from '@/core/common'

/**
 * 【v80】歌曲漫游模式弹窗（共用）：DriveHome 长按卡片与播放页漫游条长按共用。
 * 六档模式上下两排、每行三个；选模式后：未漫游 → 直接开启，漫游中 → 按新模式换一批
 * （startRoam 在漫游中本身就是重建队列换一批，无需区分调用）。
 */
type RoamMode = LX.AppSetting['roam.mode']
/** 显示顺序：常听 → 保守 → 均衡 → 探索 → 激进 → 随机 */
const MODES: RoamMode[] = ['full', 'conservative', 'balanced', 'explorative', 'radical', 'none']
/** 每行按钮数（显式分行，不用 flexWrap——低密度车机屏 wrap 取整误差会换行错乱） */
const PER_ROW = 3

// 【v90】手机横屏紧凑档：短屏下原内容高超过 Dialog 的 78% 上限，底部操作行被切出屏幕。
// 这些常量是「已换算成 dp」的紧凑值，内联覆盖用；写进 createStyle 会被二次放大（坑册 02-car-ui）。
// 车机模式不启用本档，所有尺寸保持原样，优先保障车机。
const COMPACT_BOX_PAD_V = scaleSizeH(8)
const COMPACT_BOX_GAP = scaleSizeW(8)
const COMPACT_BTN_PAD_V = scaleSizeH(8)
const COMPACT_BTN_GAP = scaleSizeW(3)
const COMPACT_ACTION_PAD_V = scaleSizeH(8)

const modeTitle = (mode: RoamMode) => {
  switch (mode) {
    case 'full': return global.i18n.t('roam_mode_full_title')
    case 'conservative': return global.i18n.t('roam_mode_conservative_title')
    case 'explorative': return global.i18n.t('roam_mode_explorative_title')
    case 'radical': return global.i18n.t('roam_mode_radical_title')
    case 'none': return global.i18n.t('roam_mode_none_title')
    default: return global.i18n.t('roam_mode_balanced_title')
  }
}

const modeDesc = (mode: RoamMode) => {
  switch (mode) {
    case 'full': return global.i18n.t('roam_mode_full_desc')
    case 'conservative': return global.i18n.t('roam_mode_conservative_desc')
    case 'explorative': return global.i18n.t('roam_mode_explorative_desc')
    case 'radical': return global.i18n.t('roam_mode_radical_desc')
    case 'none': return global.i18n.t('roam_mode_none_desc')
    default: return global.i18n.t('roam_mode_balanced_desc')
  }
}

const RoamModeDialog = forwardRef<DialogType>((_, ref) => {
  const t = useI18n()
  const theme = useTheme()
  const roamMode = useSettingValue('roam.mode')
  const dialogRef = ref as MutableRefObject<DialogType | null>
  // 【v90】仅手机横屏收紧（车机横屏屏高够，保持原版观感）
  // hook 必须无条件调用，车机开关只参与结果判断，不能放进 && 短路里
  const isHorizontal = useHorizontalMode()
  const compact = !isCarModeEnabled() && isHorizontal

  const handleModeSelect = (mode: RoamMode) => {
    void updateSetting({ 'roam.mode': mode })
    toast(t('roam_mode_changed_tip'))
    void startRoam()
    dialogRef.current?.setVisible(false)
  }

  const handleEndRoam = () => {
    void endRoam()
    toast(t('roam_ended_tip'))
    dialogRef.current?.setVisible(false)
  }

  // 显式两行渲染，每行 PER_ROW 个
  const rows: RoamMode[][] = []
  for (let i = 0; i < MODES.length; i += PER_ROW) rows.push(MODES.slice(i, i + PER_ROW))

  return (
    <Dialog ref={ref} title={t('roam_title')} width={430} fullHeight={compact}>
      <View style={compact ? {
        ...styles.roamBox,
        paddingTop: COMPACT_BOX_PAD_V,
        paddingBottom: COMPACT_BOX_PAD_V,
        gap: COMPACT_BOX_GAP,
      } : styles.roamBox}>
        <Text style={styles.roamDesc} size={12} color={theme['c-font-label']}>{t('roam_mode_tip')}</Text>
        <View style={styles.roamModeGrid}>
          {
            rows.map((rowModes, rowIndex) => (
              <View key={rowIndex} style={styles.roamModeRow}>
                {
                  rowModes.map(mode => {
                    const active = roamMode == mode
                    return (
                      <TouchableOpacity
                        key={mode}
                        style={{
                          ...styles.roamModeBtn,
                          ...(compact ? { paddingVertical: COMPACT_BTN_PAD_V, gap: COMPACT_BTN_GAP } : null),
                          backgroundColor: active ? theme['c-primary-background-active'] : theme['c-button-background'],
                          borderColor: active ? theme['c-primary'] : 'transparent',
                        }}
                        onPress={() => { handleModeSelect(mode); }}
                      >
                        <Text style={{ ...styles.roamModeTitle, color: active ? theme['c-primary-font'] : theme['c-button-font'] }}>
                          {modeTitle(mode)}
                        </Text>
                        <Text size={12} color={active ? theme['c-primary-font'] : theme['c-font-label']}>{modeDesc(mode)}</Text>
                      </TouchableOpacity>
                    )
                  })
                }
              </View>
            ))
          }
        </View>
        <View style={styles.roamActionRow}>
          <TouchableOpacity
            style={{ ...styles.roamActionBtn, ...(compact ? { paddingVertical: COMPACT_ACTION_PAD_V } : null), backgroundColor: theme['c-button-background'] }}
            onPress={() => { void nextRoamBatch() }}
          >
            <Text style={{ ...styles.roamActionText, color: theme['c-button-font'] }}>{t('roam_next_batch')}</Text>
          </TouchableOpacity>
          {
            getRoamState().active ? (
              <TouchableOpacity
                style={{ ...styles.roamActionBtn, ...(compact ? { paddingVertical: COMPACT_ACTION_PAD_V } : null), backgroundColor: theme['c-button-background'] }}
                onPress={handleEndRoam}
              >
                <Text style={{ ...styles.roamActionText, color: theme['c-button-font'] }}>{t('roam_end')}</Text>
              </TouchableOpacity>
            ) : null
          }
        </View>
      </View>
    </Dialog>
  )
})

const styles = createStyle({
  roamBox: {
    paddingTop: 14,
    paddingBottom: 16,
    paddingHorizontal: 16,
    gap: 12,
  },
  roamDesc: {
    lineHeight: 18,
  },
  roamModeGrid: {
    gap: 10,
  },
  roamModeRow: {
    flexDirection: 'row',
    gap: 10,
  },
  roamModeBtn: {
    flex: 1,
    borderRadius: 8,
    paddingVertical: 14,
    alignItems: 'center',
    justifyContent: 'center',
    gap: 6,
    borderWidth: 2,
  },
  roamModeTitle: {
    fontSize: 14,
    fontWeight: '600',
  },
  roamActionRow: {
    flexDirection: 'row',
    gap: 10,
  },
  roamActionBtn: {
    flex: 1,
    borderRadius: 8,
    paddingVertical: 12,
    alignItems: 'center',
    justifyContent: 'center',
  },
  roamActionText: {
    fontSize: 15,
  },
})

export default RoamModeDialog
