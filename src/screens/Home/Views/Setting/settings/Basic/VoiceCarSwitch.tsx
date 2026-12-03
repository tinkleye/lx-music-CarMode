import { updateSetting } from '@/core/common'
import settingState from '@/store/setting/state'
import { useI18n } from '@/lang'
import { createStyle, clipboardWriteText, toast } from '@/utils/tools'
import { memo, useRef, useState } from 'react'
import { ScrollView, View } from 'react-native'
import { useSettingValue } from '@/store/setting/hook'
import { useTheme } from '@/store/theme/hook'
import { isVoiceLogReadable, setVoiceIntentService, getVoiceAuthDiag, grantReadLogsViaAdb, adbShell, type VoiceAuthDiag } from '@/utils/nativeModules/utils'

import CheckBoxItem from '../../components/CheckBoxItem'
import Dialog, { type DialogType } from '@/components/common/Dialog'
import Button from '@/components/common/Button'
import Text from '@/components/common/Text'

/**
 * 【v83】READ_LOGS 授权（生态标准，瑞虎说明书 + 车机助手官方清单双源证实
 * 仅 pm grant 一条，appops 为干扰项已删除）：
 * - 主命令 pm grant：adb 工具执行，或直接点弹窗「一键授权」由 app 内嵌 adb 客户端自动执行；
 * - 验证命令 dumpsys：可选诊断，granted=true 即授权已写入。
 */
export const GRANT_CMD_PM = 'adb shell pm grant cn.toside.music.mobile android.permission.READ_LOGS'
export const VERIFY_CMD = 'adb shell dumpsys package cn.toside.music.mobile | grep READ_LOGS'

// 【v83 UI 修复】实心主色底按钮的文字色按感知亮度取黑/白
// （坑册：c-primary 底配 c-button-font 同色系糊在一起；先例 FolderPickerModal 确认按钮）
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
  // 【v83】一键授权状态：granting=执行中；grantMsg=执行结果提示（显示在弹窗内）
  const [granting, setGranting] = useState(false)
  const [grantMsg, setGrantMsg] = useState('')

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

  /**
   * 【v83】一键授权：app 内嵌 adb 客户端连本机 adbd(127.0.0.1:5555) 自动执行
   * pm grant（瑞虎/瑶光记录仪同款做法），全程不依赖电脑与其他 app。
   * 成功 → 复检生效 → 勾选开启 → 2 秒后同通道发端到端测试指令验证监听链路。
   * 失败 → 按 stage 在弹窗内给对应引导（结果写进自检区旁的提示行，不新开弹窗）。
   */
  const handleGrantViaAdb = async() => {
    if (granting) return
    setGranting(true)
    setGrantMsg(t('voice_grant_running'))
    try {
      const r = await grantReadLogsViaAdb()
      if (!r.ok) {
        setGrantMsg(t(r.stage == 'connect'
          ? 'voice_grant_fail_conn'
          : r.stage == 'auth'
            ? 'voice_grant_fail_auth'
            : 'voice_grant_fail_perm'))
        setGranting(false)
        return
      }
      // 命令执行成功 → 复检授权是否真正生效（logd 门禁以实读为准）
      const diagNow = await getVoiceAuthDiag()
      setDiag(diagNow)
      if (diagNow.lines > 0) {
        grantAndStart()
        // 服务刚启动、reader 需 1~2s 就绪，延迟发测试指令（收到后 toast 确认）
        setTimeout(() => {
          void adbShell(`log -t LXVoiceTest 'lx-e2e-${Date.now()}'`)?.catch(() => {})
        }, 2000)
        setGrantMsg('')
      } else {
        setGrantMsg(t('voice_grant_fail_perm'))
      }
    } catch {
      setGrantMsg(t('voice_grant_fail_perm'))
    }
    setGranting(false)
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

  // 【v83】按断点给提示：perm 未授→点一键授权或执行主命令；
  // perm 已授但 lines=0→执行验证命令查 granted（appops 层生态不用管，不再作为提示重点）
  const diagHintText = !diag
    ? ''
    : diag.perm === 0
      ? t('voice_diag_hint_perm')
      : diag.lines > 0
        ? t('voice_diag_hint_recheck')
        : t('voice_diag_hint_verify')
  // 提示行颜色：授权可能未写入时用警示色
  const diagHintColor = diag && diag.perm !== 0 && diag.lines <= 0
    ? theme['c-font-label']
    : theme['c-500']

  // 【v83 UI 修复】一键授权按钮实底主色 → 文字色按亮度自适应黑/白
  const grantFont = getContrastFont(theme['c-primary'])

  return (
    <>
      <View style={styles.content}>
        <CheckBoxItem
          check={checked}
          label={t(labelKey as Parameters<typeof t>[0])}
          helpDesc={t(descKey as Parameters<typeof t>[0])}
          onChange={handleChange} />
      </View>
      {/* 【v85】对齐实车可滚的弹窗（UserApiEditModal）：bgHide={false} 去掉 v84 自绘背景层
          （三个可滚弹窗均无此层）；fullHeight 保留（先例同款） */}
      <Dialog ref={dialogRef} title={t('setting_basic_voice_search_car_dialog_title')} fullHeight bgHide={false}>
        {/* 【v83 二次修复】对齐坑册 v58 坑1 布局：说明文字固定 + ScrollView 滚动 + 按钮固定底部 */}
        <Text style={styles.desc}>{t('setting_basic_voice_search_car_dialog_desc')}</Text>
        {/* 【v85】ScrollView 对齐 UserApiEditModal List：flexGrow0+flexShrink1（无 maxHeight hack），
            内容包 onStartShouldSetResponder View（本 app 弹窗滚动既定模式，保证拖动协商可靠接管） */}
        <ScrollView style={styles.dialogScroll} contentContainerStyle={styles.dialogContent} keyboardShouldPersistTaps="handled">
          <View onStartShouldSetResponder={() => true}>
          {/* 【v83】主命令单条（appops 已删）；验证命令降为可选诊断 */}
          <View style={{ ...styles.cmdBox, backgroundColor: theme['c-primary-background'] }}>
            <View style={styles.cmdRow}>
              <Text style={styles.cmd} selectable>{GRANT_CMD_PM}</Text>
              <Button style={styles.cmdCopyBtn} onPress={() => { handleCopy(GRANT_CMD_PM) }}>
                <Text size={12} color={theme['c-button-font']}>{t('setting_basic_voice_search_car_copy')}</Text>
              </Button>
            </View>
            <Text style={styles.verifyTitle} size={12} color={theme['c-font-label']}>{t('voice_verify_title')}</Text>
            <View style={styles.cmdRow}>
              <Text style={styles.cmd} selectable>{VERIFY_CMD}</Text>
              <Button style={styles.cmdCopyBtn} onPress={() => { handleCopy(VERIFY_CMD) }}>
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
          </View>
        </ScrollView>
        {/* 【v83 二次修复】一键授权结果/失败提示固定在按钮上方（坑册 v58 坑1：不随滚动区截断） */}
        {grantMsg != '' && (
          <Text style={styles.grantHint} size={12} color={theme['c-font-label']}>{grantMsg}</Text>
        )}
        <View style={styles.btns}>
          {/* 【v83】一键授权为主按钮；手动命令路径保留兜底 */}
          <Button
            style={{ ...styles.btn, backgroundColor: theme['c-primary'] }}
            disabled={granting}
            onPress={handleGrantViaAdb}>
            <Text color={grantFont}>{granting ? t('voice_grant_running') : t('voice_grant_btn')}</Text>
          </Button>
          <Button style={{ ...styles.btn, backgroundColor: theme['c-button-background'] }} onPress={handleRecheck}>
            <Text color={theme['c-button-font']}>{t('setting_basic_voice_search_car_recheck')}</Text>
          </Button>
        </View>
      </Dialog>
    </>
  )
})

const styles = createStyle({
  content: {
    marginTop: 5,
  },
  // 【v85】ScrollView 本体对齐 UserApiEditModal List.scrollView：flexGrow:0 + flexShrink:1
  //（实车可滚先例；v83 的 flexGrow:1+maxHeight hack 实车仍不滚，弃用）
  dialogScroll: {
    flexGrow: 0,
    flexShrink: 1,
  },
  dialogContent: {
    paddingHorizontal: 15,
    paddingBottom: 8,
  },
  desc: {
    fontSize: 13,
    lineHeight: 20,
    paddingTop: 10,
    paddingHorizontal: 15,
    paddingBottom: 4,
  },
  // 【v83 二次修复】一键授权结果提示行（固定在按钮上方，不随滚动区截断）
  grantHint: {
    paddingHorizontal: 15,
    marginTop: 4,
    lineHeight: 17,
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
  // 【v83】验证命令小标题（替代原「或」分隔）
  verifyTitle: {
    marginTop: 4,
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
  // 【v83 二次修复】按钮行固定底部（坑册 v58 坑1），padding 自带不依赖滚动区
  btns: {
    paddingHorizontal: 15,
    paddingTop: 10,
    paddingBottom: 15,
    flexDirection: 'row',
    justifyContent: 'flex-end',
    alignItems: 'center',
  },
  // 【v86】按钮回归自然宽度（去掉 flex:1，原来会拉满一行）+ 文字居中：
  // Button 是裸 Pressable，不带居中，必须显式 alignItems/justifyContent（先例 DirBrowser/FolderPickerModal）
  btn: {
    minWidth: 110,
    paddingVertical: 10,
    paddingHorizontal: 14,
    borderRadius: 4,
    marginLeft: 10,
    alignItems: 'center',
    justifyContent: 'center',
  },
})
