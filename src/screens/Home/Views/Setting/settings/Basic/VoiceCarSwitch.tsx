import { updateSetting } from '@/core/common'
import settingState from '@/store/setting/state'
import { useI18n } from '@/lang'
import { createStyle, clipboardWriteText, toast } from '@/utils/tools'
import { memo, useRef, useState } from 'react'
import { View } from 'react-native'
import { useSettingValue } from '@/store/setting/hook'
import { useTheme } from '@/store/theme/hook'
import { isVoiceLogReadable, setVoiceIntentService } from '@/utils/nativeModules/utils'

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
    // 未授权：弹 ADB 引导；开关不持久化（保持关闭）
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
    const ok = await isVoiceLogReadable()
    setChecking(false)
    if (ok) {
      grantAndStart()
    } else {
      toast(t('setting_basic_voice_search_car_not_granted'))
    }
  }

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
