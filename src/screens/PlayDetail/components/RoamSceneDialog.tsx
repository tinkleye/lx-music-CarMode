import { forwardRef, useEffect, useState, type MutableRefObject } from 'react'
import { TouchableOpacity, View } from 'react-native'
import Dialog, { type DialogType } from '@/components/common/Dialog'
import Text from '@/components/common/Text'
import { useTheme } from '@/store/theme/hook'
import { useSettingValue } from '@/store/setting/hook'
import { useI18n } from '@/lang'
import { createStyle, toast } from '@/utils/tools'
import { startRoam } from '@/core/roam'
import { updateSetting } from '@/core/common'
import { ROAM_SCENES, SCENE_MAP, SCENE_PICK_LIMIT, isSceneId, type RoamSceneId } from '@/config/roamScene'

/**
 * 【v110】漫游场景二级弹窗（从 RoamModeDialog 的细条进入）。
 *
 * 设计约束：
 * - 一级弹窗只放一条细条，场景选择全部放这里——一级弹窗已经满，再加内容会被切底（v91 教训）；
 * - 4×2 两行，与一级弹窗 3×2 的视觉语言保持一致；
 * - 多选上限 3 个：全选等于没选，会把所有池混成一锅。
 */
const PER_ROW = 4

const RoamSceneDialog = forwardRef<DialogType>((_, ref) => {
  const t = useI18n()
  const theme = useTheme()
  const savedScenes = useSettingValue('roam.scenes')
  const savedAuto = useSettingValue('roam.autoScene')
  const [selected, setSelected] = useState<string[]>(savedScenes ?? [])
  const [autoScene, setAutoScene] = useState(savedAuto !== false)
  const dialogRef = ref as MutableRefObject<DialogType | null>

  useEffect(() => {
    setSelected(savedScenes ?? [])
  }, [savedScenes])
  useEffect(() => {
    setAutoScene(savedAuto !== false)
  }, [savedAuto])

  // 注意：提示不能写在 setSelected 的 updater 里（React 可能重复执行 updater）
  const toggle = (id: RoamSceneId) => {
    if (selected.includes(id)) {
      setSelected(selected.filter(x => x != id))
      return
    }
    if (selected.length >= SCENE_PICK_LIMIT) {
      toast(t('roam_scene_max_tip'))
      return
    }
    setSelected(selected.concat(id))
  }

  // 应用场景并按新场景重开一批（漫游中就是换一批，未漫游就是开始）
  const apply = (scenes: string[], auto = autoScene) => {
    void updateSetting({ 'roam.scenes': scenes, 'roam.autoScene': auto })
    void startRoam()
    dialogRef.current?.setVisible(false)
  }

  const rows: RoamSceneId[][] = []
  for (let i = 0; i < ROAM_SCENES.length; i += PER_ROW) {
    rows.push(ROAM_SCENES.slice(i, i + PER_ROW).map(def => def.id))
  }

  return (
    <Dialog ref={ref} title={t('roam_scene_title')} width={430}>
      <View style={styles.box}>
        <Text size={10} color={theme['c-font-label']} style={styles.hint}>{t('roam_scene_hint')}</Text>
        <View style={styles.grid}>
          {
            rows.map((row, rowIndex) => (
              <View key={rowIndex} style={styles.row}>
                {
                  row.map(id => {
                    const def = SCENE_MAP[id]
                    const active = selected.includes(id)
                    return (
                      <TouchableOpacity
                        key={id}
                        style={{
                          ...styles.btn,
                          backgroundColor: active ? theme['c-primary-background-active'] : theme['c-button-background'],
                          borderColor: active ? theme['c-primary'] : 'transparent',
                        }}
                        onPress={() => { toggle(id) }}
                      >
                        <Text style={{ ...styles.title, color: active ? theme['c-primary-font'] : theme['c-button-font'] }}>
                          {t(def.titleKey)}
                        </Text>
                        <Text
                          size={10}
                          numberOfLines={2}
                          style={styles.desc}
                          color={active ? theme['c-primary-font'] : theme['c-font-label']}
                        >{t(def.descKey)}</Text>
                      </TouchableOpacity>
                    )
                  })
                }
              </View>
            ))
          }
        </View>
        {/* 自动识别开关：关掉且不选场景 = 完全按六档模式（v109 行为） */}
        <TouchableOpacity style={styles.autoRow} onPress={() => { setAutoScene(v => !v) }}>
          <View
            style={{
              ...styles.checkbox,
              backgroundColor: autoScene ? theme['c-primary'] : 'transparent',
              borderColor: autoScene ? theme['c-primary'] : theme['c-500'],
            }}
          >
            {autoScene ? <Text size={10} color={theme['c-content-background']}>✓</Text> : null}
          </View>
          <Text size={12} color={theme['c-font-label']} numberOfLines={1} style={styles.autoText}>
            {t('roam_scene_auto_toggle')}
          </Text>
        </TouchableOpacity>
        <View style={styles.actionRow}>
          <TouchableOpacity
            style={{ ...styles.actionBtn, backgroundColor: theme['c-button-background'] }}
            onPress={() => { apply([], true) }}
          >
            <Text style={{ ...styles.actionText, color: theme['c-button-font'] }}>{t('roam_scene_reset')}</Text>
          </TouchableOpacity>
          <TouchableOpacity
            style={{ ...styles.actionBtn, backgroundColor: theme['c-primary-background'] }}
            onPress={() => { apply(selected.filter(isSceneId)) }}
          >
            <Text style={{ ...styles.actionText, color: theme['c-primary-font'] }}>{t('roam_scene_confirm')}</Text>
          </TouchableOpacity>
        </View>
      </View>
    </Dialog>
  )
})

const styles = createStyle({
  box: {
    paddingTop: 12,
    paddingBottom: 16,
    paddingHorizontal: 16,
    gap: 10,
  },
  hint: {
    textAlign: 'center',
  },
  grid: {
    gap: 8,
  },
  row: {
    flexDirection: 'row',
    gap: 8,
  },
  btn: {
    flex: 1,
    borderRadius: 8,
    paddingVertical: 10,
    paddingHorizontal: 4,
    alignItems: 'center',
    // 【v111】从 center 改 flex-start：同一行里副标题行数不同（有的换行）会把格子撑高，
    // 内容居中就让单行副标题的格子把标题压低，八格看起来高高低低。改成贴上沿排版，
    // 标题一律对齐；副标题行数差留在下面，不参与对齐。
    justifyContent: 'flex-start',
    gap: 4,
    borderWidth: 2,
    minHeight: 60,
  },
  title: {
    fontSize: 15,
    fontWeight: '600',
  },
  desc: {
    textAlign: 'center',
    lineHeight: 13,
  },
  autoRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
    paddingVertical: 2,
  },
  checkbox: {
    width: 16,
    height: 16,
    borderRadius: 3,
    borderWidth: 1,
    alignItems: 'center',
    justifyContent: 'center',
  },
  autoText: {
    flexShrink: 1,
  },
  actionRow: {
    flexDirection: 'row',
    gap: 10,
    marginTop: 2,
  },
  actionBtn: {
    flex: 1,
    borderRadius: 8,
    paddingVertical: 12,
    alignItems: 'center',
    justifyContent: 'center',
  },
  actionText: {
    fontSize: 15,
  },
})

export default RoamSceneDialog
