import { updateSetting } from '@/core/common'
import settingState from '@/store/setting/state'
import { useI18n } from '@/lang'
import { createStyle, clipboardWriteText, toast } from '@/utils/tools'
import { memo, useRef, useState } from 'react'
import { View } from 'react-native'
import { useSettingValue } from '@/store/setting/hook'
import { useTheme } from '@/store/theme/hook'
import { isVoiceLogReadable, setVoiceIntentService, getVoiceAuthDiag, type VoiceAuthDiag } from '@/utils/nativeModules/utils'

import CheckBoxItem from '../../components/CheckBoxItem'
import Dialog, { type DialogType } from '@/components/common/Dialog'
import Button from '@/components/common/Button'
import Text from '@/components/common/Text'

/**
 * 【v79/v80】READ_LOGS 授权命令（adb 工具执行，弹窗内两条并列、任选其一）：
 * - pm grant：多数 ROM 可用（Tasker 等全平台验证），部分 ROM 封禁会报 SecurityException；
 * - appops set：READ_LOGS 是 appop 类权限，pm grant 被拒时用这条兜底。
 */
export const GRANT_CMD_PM = 'adb shell pm grant cn.toside.music.mobile android.permission.READ_LOGS'
export const GRANT_CMD_APPOPS = 'adb shell appops set cn.toside.music.mobile READ_LOGS allow'

/**
 * 【v73】星途语音开关（共享组件）：
 * 「星途语音搜歌」与「星途语音控制」两个开关共用同一 VoiceIntentService 与 READ_LOGS 授权。
 * 服务启动条件 = 两个开关任一开启；关闭某一开关时，另一个仍开着则服务继续运行。
 * 开关打开时先检测 READ_LOGS 权限（logcat 试读）：通过直接开启服务；
 * 未通过弹 ADB 命令引导，授权成功才持久化开关（未授权时开关回弹为关闭）。
 */
interface Props {
  settingKey: 'common.voiceSearchCar' | 'common.voiceControlCar'
  labelKey: string
  descKey: string
}

export default memo(({ settingKey, labelKey, descKey }: Props) => {
  const t = useI18n()
  const theme = useTheme()
  const checked = useSettingValue(settingKey as 'common.voiceSearchCar')
  const dialogRef = useRef<DialogType>(null)
  const [checking, setChecking] = useState(false)
  // 【v82】三层授权自检结果（弹窗内展示，定位断点替代盲试命令）
  const [diag, setDiag] = useState<VoiceAuthDiag | null>(null)

  const loadDiag = async() => {
    try {
      setDiag(await getVoiceAuthDiag())
    } catch {
      setDiag(null)
    }
  }

  const isServiceNeeded = () =>
    settingState.setting['common.voiceSearchCar'] || settingState.setting['common.voiceControlCar']

  const grantAndStart = () => {
    updateSetting({ [settingKey]: true } as any)
    // 【v79】启动失败可见化，不再静默吞掉
    setVoiceIntentService(true)?.catch(() => {
      toast(t('voice_service_start_failed'))
    })
    toast(t('setting_basic_voice_search_car_granted'))
    dialogRef.current?.setVisible(false)
  }

  const handleChange = async(val: boolean) => {
    if (!val) {
      updateSetting({ [settingKey]: false } as any)
      // 另一个开关仍开启时服务继续运行
      if (!isServiceNeeded()) setVoiceIntentService(false)?.catch(() => {})
      return
    }
    const ok = await isVoiceLogReadable()
    if (ok) {
      grantAndStart()
      return
    }
    // 未授权：弹 ADB 引导 + 三层自检展示；开关不持久化（保持关闭）
    void loadDiag()
    requestAnimationFrame(() => {
      dialogRef.current?.setVisible(true)
    })
  }

  const handleCopy = (cmd: string) => {
    clipboardWriteText(cmd)
    toast(t('copy_name_tip'))
  }

  const handleRecheck = async() => {
    if (checking) return
    setChecking(true)
    void loadDiag()
    const ok = await isVoiceLogReadable()
    setChecking(false)
    if (ok) {
      grantAndStart()
    } else {
      toast(t('setting_basic_voice_search_car_not_granted'))
    }
  }

  // 【v82】三层自检状态文案
  const diagPermText = diag
    ? t(diag.perm === 1 ? 'voice_diag_perm_ok' : 'voice_diag_perm_no')
    : t('voice_diag_loading')
  const diagAppopsText = diag ? ({
    0: t('voice_diag_appops_allow'),
    1: t('voice_diag_appops_ignore'),
    2: t('voice_diag_appops_errored'),
    3: t('voice_diag_appops_default'),
  } as Record<number, string>)[diag.appops] ?? t('voice_diag_appops_unknown') : t('voice_diag_loading')
  const diagLinesText = diag
    ? (diag.lines > 0
        ? t('voice_diag_lines_val', { n: String(diag.lines) })
        : t(diag.lines === 0 ? 'voice_diag_lines_zero' : 'voice_diag_lines_fail'))
    : t('voice_diag_loading')

  // 【v82】按断点给提示：perm 未授→先执行命令；appops 非 allow→命令写入但授权层未生效；
  // 其余（含 appops=allow 却没通过）→重新检测复验
  const diagHintText = !diag
    ? ''
    : diag.perm === 0
      ? t('voice_diag_hint_perm')
      : diag.appops === 0
        ? t('voice_diag_hint_recheck')
        : t('voice_diag_hint_appops')
  // 提示行颜色：appops 未生效用警示色，其余常规
  const diagHintColor = diag && diag.perm !== 0 && diag.appops !== 0
    ? theme['c-font-label']
    : theme['c-500']

  return (
    <>
      <View style={styles.content}>
        <CheckBoxItem
          check={checked}
          label={t(labelKey as Parameters<typeof t>[0])}
          helpDesc={t(descKey as Parameters<typeof t>[0])}
          onChange={handleChange} />
      </View>
      <Dialog ref={dialogRef} title={t('setting_basic_voice_search_car_dialog_title')}>
        <View style={styles.dialogContent}>
          <Text style={styles.desc}>{t('setting_basic_voice_search_car_dialog_desc')}</Text>
          {/* 【v80】两条命令并列（或）：pm grant 多数 ROM 可用，被拒换 appops */}
          <View style={{ ...styles.cmdBox, backgroundColor: theme['c-primary-background'] }}>
            <View style={styles.cmdRow}>
              <Text style={styles.cmd} selectable>{GRANT_CMD_PM}</Text>
              <Button style={styles.cmdCopyBtn} onPress={() => { handleCopy(GRANT_CMD_PM) }}>
                <Text size={12} color={theme['c-button-font']}>{t('setting_basic_voice_search_car_copy')}</Text>
              </Button>
            </View>
            <Text style={styles.cmdOr} size={12} color={theme['c-font-label']}>{t('setting_basic_voice_search_car_or')}</Text>
            <View style={styles.cmdRow}>
              <Text style={styles.cmd} selectable>{GRANT_CMD_APPOPS}</Text>
              <Button style={styles.cmdCopyBtn} onPress={() => { handleCopy(GRANT_CMD_APPOPS) }}>
                <Text size={12} color={theme['c-button-font']}>{t('setting_basic_voice_search_car_copy')}</Text>
              </Button>
            </View>
          </View>
          {/* 【v82】三层授权自检：app 内完成，定位断点替代盲试命令 */}
          <View style={{ ...styles.diagBox, backgroundColor: theme['c-primary-background'] }}>
            <Text size={12} color={theme['c-font-label']}>{t('voice_diag_title')}</Text>
            <View style={styles.diagRow}>
              <Text size={12} color={theme['c-font']}>{t('voice_diag_perm')}</Text>
              <Text size={12} color={theme['c-font-label']}>{diagPermText}</Text>
            </View>
            <View style={styles.diagRow}>
              <Text size={12} color={theme['c-font']}>{t('voice_diag_appops')}</Text>
              <Text size={12} color={theme['c-font-label']}>{diagAppopsText}</Text>
            </View>
            <View style={styles.diagRow}>
              <Text size={12} color={theme['c-font']}>{t('voice_diag_lines')}</Text>
              <Text size={12} color={theme['c-font-label']}>{diagLinesText}</Text>
            </View>
            {diagHintText != '' && (
              <Text style={styles.diagHint} size={12} color={diagHintColor}>{diagHintText}</Text>
            )}
          </View>
          <View style={styles.btns}>
            {/* 【v80】复制按钮已移到每条命令行内，底部仅保留重新检测 */}
            <Button style={{ ...styles.btn, backgroundColor: theme['c-button-background'] }} onPress={handleRecheck}>
              <Text color={theme['c-button-font']}>{t('setting_basic_voice_search_car_recheck')}</Text>
            </Button>
          </View>
        </View>
      </Dialog>
    </>
  )
})

const styles = createStyle({
  content: {
    marginTop: 5,
  },
  dialogContent: {
    paddingHorizontal: 15,
    paddingBottom: 15,
  },
  desc: {
    fontSize: 13,
    lineHeight: 20,
    paddingTop: 10,
  },
  cmdBox: {
    marginTop: 12,
    paddingHorizontal: 10,
    paddingVertical: 12,
    borderRadius: 4,
    gap: 8,
  },
  // 【v80】单条命令行：命令文本 + 独立复制按钮
  cmdRow: {
    flexDirection: 'row',
    alignItems: 'center',
  },
  cmd: {
    flex: 1,
    fontSize: 12,
    lineHeight: 18,
  },
  cmdCopyBtn: {
    paddingVertical: 6,
    paddingHorizontal: 10,
    borderRadius: 4,
    marginLeft: 8,
  },
  // 两条命令之间的「或」分隔
  cmdOr: {
    textAlign: 'center',
  },
  // 【v82】三层授权自检区
  diagBox: {
    marginTop: 12,
    paddingHorizontal: 10,
    paddingVertical: 12,
    borderRadius: 4,
    gap: 6,
  },
  diagRow: {
    flexDirection: 'row',
    justifyContent: 'space-between',
  },
  diagHint: {
    marginTop: 4,
    lineHeight: 17,
  },
  btns: {
    marginTop: 15,
    flexDirection: 'row',
    justifyContent: 'flex-end',
    alignItems: 'center',
  },
  btn: {
    paddingVertical: 9,
    paddingHorizontal: 14,
    borderRadius: 4,
    marginLeft: 10,
  },
})
