import { updateSetting } from '@/core/common'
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

/** READ_LOGS 授权命令（车机助手等第三方 ADB 工具执行，与「所有文件访问」授权同渠道） */
const GRANT_CMD = 'adb shell pm grant cn.toside.music.mobile android.permission.READ_LOGS'

/**
 * 【v72】星途语音搜歌：监听车机语音识别日志，说"播放xxx"直接搜歌播放。
 * 开关打开时先检测 READ_LOGS 权限（logcat 试读）：通过直接开启服务；
 * 未通过弹 ADB 命令引导，授权成功才持久化开关（未授权时开关回弹为关闭）。
 */
export default memo(() => {
  const t = useI18n()
  const theme = useTheme()
  const voiceSearchCar = useSettingValue('common.voiceSearchCar')
  const dialogRef = useRef<DialogType>(null)
  const [checking, setChecking] = useState(false)

  const grantAndStart = () => {
    updateSetting({ 'common.voiceSearchCar': true })
    setVoiceIntentService(true)
    toast(t('setting_basic_voice_search_car_granted'))
    dialogRef.current?.setVisible(false)
  }

  const handleChange = async(val: boolean) => {
    if (!val) {
      updateSetting({ 'common.voiceSearchCar': false })
      setVoiceIntentService(false)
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

  const handleCopy = () => {
    clipboardWriteText(GRANT_CMD)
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
          check={voiceSearchCar}
          label={t('setting_basic_voice_search_car')}
          helpDesc={t('setting_basic_voice_search_car_desc')}
          onChange={handleChange} />
      </View>
      <Dialog ref={dialogRef} title={t('setting_basic_voice_search_car_dialog_title')}>
        <View style={styles.dialogContent}>
          <Text style={styles.desc}>{t('setting_basic_voice_search_car_dialog_desc')}</Text>
          <View style={{ ...styles.cmdBox, backgroundColor: theme['c-primary-background'] }}>
            <Text style={styles.cmd} selectable>{GRANT_CMD}</Text>
          </View>
          <View style={styles.btns}>
            <Button style={{ ...styles.btn, backgroundColor: theme['c-button-background'] }} onPress={handleCopy}>
              <Text color={theme['c-button-font']}>{t('setting_basic_voice_search_car_copy')}</Text>
            </Button>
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
  },
  cmd: {
    fontSize: 12,
    lineHeight: 18,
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
