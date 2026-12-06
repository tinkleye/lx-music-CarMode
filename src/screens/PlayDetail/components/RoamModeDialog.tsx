import { forwardRef, useEffect, useRef, type MutableRefObject } from 'react'
import { TouchableOpacity, View } from 'react-native'
import Dialog, { type DialogType } from '@/components/common/Dialog'
import Text from '@/components/common/Text'
import { useTheme } from '@/store/theme/hook'
import { useSettingValue } from '@/store/setting/hook'
import { useI18n } from '@/lang'
import { createStyle, toast } from '@/utils/tools'
import { startRoam, endRoam, getRoamState, nextRoamBatch } from '@/core/roam'
import { getActiveSceneIds, getSceneNames, warmSceneCache } from '@/core/roamScene'
import { updateSetting } from '@/core/common'
import RoamSceneDialog from './RoamSceneDialog'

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
  const roamScenes = useSettingValue('roam.scenes')
  const dialogRef = ref as MutableRefObject<DialogType | null>
  const sceneDialogRef = useRef<DialogType>(null)

  // 【v110】打开漫游弹窗时顺手把场景榜拉进缓存：等用户点确定时就不用再等网络
  useEffect(() => {
    void warmSceneCache(getActiveSceneIds())
  }, [])

  // 场景细条：手动选过的显示场景名；没选就显示自动识别的结果
  // 【v112】方向和浓度一起显示（如「欧美 · 均衡」）——六档现在统一管"你自己的歌占多少"，
  // 场景模式下同样生效，用户要能一眼看出当前是按几成自己的歌在放。
  const activeSceneIds = getActiveSceneIds()
  const sceneLabel = activeSceneIds.length
    ? `${getSceneNames(activeSceneIds)} · ${modeTitle(roamMode)}`
    : t('roam_scene_auto')
  const isManualScene = Array.isArray(roamScenes) && roamScenes.length > 0

  const handleModeSelect = (mode: RoamMode) => {
    void updateSetting({ 'roam.mode': mode })
    // 【v112】不再有"场景生效时模式不参与"的互斥逻辑，选档就是改浓度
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
    <>
      <Dialog ref={ref} title={t('roam_title')} width={430}>
        <View style={styles.roamBox}>
          {/* 【v91】删掉两行说明文字（手机横屏短屏下把弹窗撑到贴底被切），横竖屏共用此组件一并生效 */}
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
          {/* 【v110】场景细条：只占一行，点开二级弹窗选场景（一级弹窗再加内容会被切底） */}
          <TouchableOpacity
            style={{
              ...styles.roamSceneRow,
              backgroundColor: theme['c-button-background'],
              borderColor: isManualScene ? theme['c-primary'] : 'transparent',
            }}
            onPress={() => { sceneDialogRef.current?.setVisible(true) }}
          >
            <Text size={13} color={theme['c-font-label']} numberOfLines={1} style={styles.roamSceneText}>
              {t('roam_scene_row', { name: sceneLabel })}
            </Text>
            <Text size={13} color={theme['c-font-label']}>›</Text>
          </TouchableOpacity>
          <View style={styles.roamActionRow}>
            <TouchableOpacity
              style={{ ...styles.roamActionBtn, backgroundColor: theme['c-button-background'] }}
              onPress={() => { void nextRoamBatch() }}
            >
              <Text style={{ ...styles.roamActionText, color: theme['c-button-font'] }}>{t('roam_next_batch')}</Text>
            </TouchableOpacity>
            {
              getRoamState().active ? (
                <TouchableOpacity
                  style={{ ...styles.roamActionBtn, backgroundColor: theme['c-button-background'] }}
                  onPress={handleEndRoam}
                >
                  <Text style={{ ...styles.roamActionText, color: theme['c-button-font'] }}>{t('roam_end')}</Text>
                </TouchableOpacity>
              ) : null
            }
          </View>
        </View>
      </Dialog>
      {/* 二级弹窗放在一级弹窗外面，避免被一级弹窗的内容区裁剪 */}
      <RoamSceneDialog ref={sceneDialogRef} />
    </>
  )
})

const styles = createStyle({
  // 【v111】v110 加场景细条后，弹窗内容高度顶到 Dialog 的 78% 上限，
  // 而 Dialog 只限高不做裁剪 → 「换一批 / 结束漫游」溢出到背景框外。
  // 这里统一收紧一档间距（合计约 30dp），把动作行拉回框内；
  // 再矮的屏幕也不至于溢出——上限之外的部分会被下面的行高压缩吃掉。
  roamBox: {
    paddingTop: 12,
    paddingBottom: 14,
    paddingHorizontal: 16,
    gap: 8,
  },
  roamModeGrid: {
    gap: 8,
  },
  roamModeRow: {
    flexDirection: 'row',
    gap: 10,
  },
  roamModeBtn: {
    flex: 1,
    borderRadius: 8,
    paddingVertical: 10,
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
  roamSceneRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    borderRadius: 8,
    borderWidth: 1,
    paddingVertical: 8,
    paddingHorizontal: 12,
    gap: 8,
  },
  roamSceneText: {
    flexShrink: 1,
  },
  roamActionBtn: {
    flex: 1,
    borderRadius: 8,
    paddingVertical: 10,
    alignItems: 'center',
    justifyContent: 'center',
  },
  roamActionText: {
    fontSize: 15,
  },
})

export default RoamModeDialog
