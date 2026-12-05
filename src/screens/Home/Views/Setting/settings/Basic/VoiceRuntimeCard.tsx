import { memo, useCallback, useEffect, useState } from 'react'

import { View } from 'react-native'

import SubTitle from '../../components/SubTitle'
import Button from '../../components/Button'
import Text from '@/components/common/Text'
import { useI18n } from '@/lang'
import { createStyle, toast } from '@/utils/tools'
import { useTheme } from '@/store/theme/hook'
import {
  getVoiceDiag,
  probeVoiceLogs,
  setVoicePipeMode,
  type VoiceRuntimeDiag,
  type VoiceLogProbe,
} from '@/utils/nativeModules/utils'
import { getVoiceReceiveStats, getChannelStats, restartVoiceService } from '@/core/voiceIntent'

/**
 * 【v95】语音诊断卡片：解决"语音用一会儿就失效、只能靠导 logcat 猜"的问题。
 *
 * 展示三类事实（都来自原生内存快照，秒级、不落盘）：
 * - 服务/读线程是否活着，重连与停滞重建次数；
 * - 读到多少日志行、命中多少指令、最近一次命中与转发距今多久；
 * - 界面实际收到多少条（与原生转发数对比即可发现"服务在发、界面收不到"）。
 *
 * 另有两个主动动作：
 * - 「探测车机日志」：一次性 dump 最近的引擎日志，判断车机语音引擎到底有没有输出；
 * - 「重启语音服务」：等价于手动关开开关，用于服务半死时的即时恢复。
 */
export default memo(() => {
  const t = useI18n()
  const theme = useTheme()
  const [diag, setDiag] = useState<VoiceRuntimeDiag | null>(null)
  const [probe, setProbe] = useState<VoiceLogProbe | null>(null)
  const [probing, setProbing] = useState(false)
  const [restarting, setRestarting] = useState(false)
  const [pipeBusy, setPipeBusy] = useState(false)

  const refresh = useCallback(async() => {
    try {
      setDiag(await getVoiceDiag())
    } catch {
      setDiag(null)
    }
  }, [])

  useEffect(() => {
    void refresh()
  }, [refresh])

  const handleProbe = async() => {
    if (probing) return
    setProbing(true)
    try {
      setProbe(await probeVoiceLogs())
    } catch {
      setProbe(null)
      toast(t('voice_rt_probe_fail'))
    } finally {
      setProbing(false)
      void refresh()
    }
  }

  const handleRestart = async() => {
    if (restarting) return
    setRestarting(true)
    const ok = await restartVoiceService()
    setRestarting(false)
    toast(t(ok ? 'voice_rt_restarted' : 'voice_rt_restart_fail'))
    setTimeout(() => { void refresh() }, 800)
  }

  /** 【v96】切换 buffer：main,system（默认，噪声低）↔ all（兼容模式） */
  const handlePipe = async() => {
    if (pipeBusy || diag == null) return
    setPipeBusy(true)
    try {
      await setVoicePipeMode(diag.pipeMode !== 'all')
      setTimeout(() => { void refresh() }, 1000)
    } catch {
      // 切换失败保持原样，诊断卡下一轮刷新会显示真实 mode
    } finally {
      setPipeBusy(false)
    }
  }

  const fmtAgo = (ms: number) => {
    if (ms < 0) return t('voice_rt_never')
    const s = Math.floor(ms / 1000)
    if (s < 60) return t('voice_rt_seconds_ago', { n: String(s) })
    const m = Math.floor(s / 60)
    if (m < 60) return t('voice_rt_minutes_ago', { n: String(m) })
    return t('voice_rt_hours_ago', { n: String(Math.floor(m / 60)) })
  }

  const loading = t('voice_diag_loading')
  const serviceText = diag == null
    ? loading
    : diag.running ? t('voice_rt_running') : t('voice_rt_stopped')

  const readerParts: string[] = []
  if (diag) {
    readerParts.push(t(diag.readerAlive ? 'voice_rt_reader_ok' : 'voice_rt_reader_dead'))
    if (diag.reconnects > 0) readerParts.push(t('voice_rt_reconnect', { n: String(diag.reconnects) }))
    if (diag.stalls > 0) readerParts.push(t('voice_rt_stall', { n: String(diag.stalls) }))
    // 【v96】免唤醒行实际拼写：ROM 改成 keyword 时能一眼看出来
    if (diag.keywordSpelling) readerParts.push(`${t('voice_rt_spelling')}: ${diag.keywordSpelling}`)
  }
  const readerText = diag == null ? loading : readerParts.join(' · ')

  const countText = diag == null
    ? loading
    : t('voice_rt_lines_hits', { lines: String(diag.lines), hits: String(diag.hits) })

  const recv = getVoiceReceiveStats()
  const recvText = recv.received == 0
    ? t('voice_rt_never')
    : `${t('voice_rt_recv_val', { n: String(recv.received) })} · ${fmtAgo(recv.lastReceivedAgo)}`

  const lastHitText = diag == null
    ? loading
    : diag.lastHitAgo < 0
      ? t('voice_rt_never')
      : `[${diag.lastHitType}] ${diag.lastHitText} · ${fmtAgo(diag.lastHitAgo)}`

  // 【v96】分通道命中：判断"没有反应"到底断在哪条通道上
  const ch = getChannelStats()
  const channelsText = diag == null
    ? loading
    : t('voice_rt_channels_val', {
      a: String(diag.cSr20055),
      b: String(diag.cSr20051),
      c: String(diag.cMvw),
      d: String(diag.cGkai),
      e: String(diag.cSrtext),
    })
  const lastVoiceText = diag == null ? loading : fmtAgo(diag.lastVoiceLineAgo)
  const queueText = diag == null ? loading : t('voice_rt_queue_val', { n: String(diag.pending) })
  const pipeText = diag == null ? loading : diag.pipeMode
  const bootText = diag == null
    ? loading
    : diag.bootReceivedAgo < 0
      ? t('voice_rt_boot_none')
      : t('voice_rt_boot_ok', { ago: fmtAgo(diag.bootReceivedAgo) })

  const probeText = probe == null
    ? ''
    : probe.total === 0
      ? t('voice_rt_probe_none')
      : t('voice_rt_probe_result', {
        total: String(probe.total),
        frames: String(probe.frames),
        mvw: String(probe.mvw),
      })

  const hint = diag == null
    ? ''
    : !diag.running
      ? t('voice_rt_hint_dead')
      : !diag.receiverRegistered
        ? t('voice_rt_hint_receiver')
        : diag.hits === 0
          ? t('voice_rt_hint_silent')
          : ''

  return (
    <SubTitle title={t('setting_basic_voice_diag_title')}>
      <View style={styles.content}>
        <Text style={styles.desc} size={13} color={theme['c-500']}>{t('setting_basic_voice_diag_desc')}</Text>
        <View style={styles.row}>
          <Text style={styles.label} size={13} color={theme['c-font']}>{t('voice_rt_service')}</Text>
          <Text style={styles.val} size={13} color={theme['c-font-label']}>{serviceText}</Text>
        </View>
        <View style={styles.row}>
          <Text style={styles.label} size={13} color={theme['c-font']}>{t('voice_rt_reader')}</Text>
          <Text style={styles.val} size={13} color={theme['c-font-label']}>{readerText}</Text>
        </View>
        <View style={styles.row}>
          <Text style={styles.label} size={13} color={theme['c-font']}>{t('voice_rt_pipe')}</Text>
          <Text style={styles.val} size={13} color={theme['c-font-label']}>{pipeText}</Text>
        </View>
        <View style={styles.row}>
          <Text style={styles.label} size={13} color={theme['c-font']}>{t('voice_rt_count')}</Text>
          <Text style={styles.val} size={13} color={theme['c-font-label']}>{countText}</Text>
        </View>
        <View style={styles.row}>
          <Text style={styles.label} size={13} color={theme['c-font']}>{t('voice_rt_channels')}</Text>
          <Text style={styles.val} size={13} color={theme['c-font-label']}>{channelsText}</Text>
        </View>
        <View style={styles.row}>
          <Text style={styles.label} size={13} color={theme['c-font']}>{t('voice_rt_last_voice')}</Text>
          <Text style={styles.val} size={13} color={theme['c-font-label']}>{lastVoiceText}</Text>
        </View>
        <View style={styles.row}>
          <Text style={styles.label} size={13} color={theme['c-font']}>{t('voice_rt_received')}</Text>
          <Text style={styles.val} size={13} color={theme['c-font-label']}>{recvText}</Text>
        </View>
        <View style={styles.row}>
          <Text style={styles.label} size={13} color={theme['c-font']}>{t('voice_rt_queue')}</Text>
          <Text style={styles.val} size={13} color={theme['c-font-label']}>{queueText}</Text>
        </View>
        <View style={styles.row}>
          <Text style={styles.label} size={13} color={theme['c-font']}>{t('voice_rt_boot')}</Text>
          <Text style={styles.val} size={13} color={theme['c-font-label']}>{bootText}</Text>
        </View>
        <View style={styles.row}>
          <Text style={styles.label} size={13} color={theme['c-font']}>{t('voice_rt_last_hit')}</Text>
          <Text style={styles.val} size={13} color={theme['c-font-label']}>{lastHitText}</Text>
        </View>
        {
          // 【v96】GKAI 原文：只采集不执行，先让用户看清它输出的是整句还是逐字帧
          ch.gkaiRecent.length
            ? (
                <View style={styles.block}>
                  <Text size={12} color={theme['c-font-label']}>{t('voice_rt_gkai_recent')}</Text>
                  {ch.gkaiRecent.slice().reverse().map((entry, idx) => (
                    <Text key={idx} style={styles.recentItem} size={12} color={theme['c-500']}>{entry}</Text>
                  ))}
                </View>
              )
            : null
        }
        {
          // 【v95】最近日志原文：判断"车机有没有输出、帧格式有没有变"最直接的证据
          diag != null && diag.lastRawLine !== ''
            ? (
                <View style={styles.block}>
                  <Text size={12} color={theme['c-font-label']}>{t('voice_rt_last_raw')}</Text>
                  <Text selectable style={styles.raw} size={12} color={theme['c-500']}>{diag.lastRawLine}</Text>
                </View>
              )
            : null
        }
        {
          diag != null && diag.recent.length
            ? (
                <View style={styles.block}>
                  <Text size={12} color={theme['c-font-label']}>{t('voice_rt_recent')}</Text>
                  {diag.recent.slice(-3).reverse().map((entry, idx) => (
                    <Text key={idx} style={styles.recentItem} size={12} color={theme['c-500']}>{entry}</Text>
                  ))}
                </View>
              )
            : null
        }
        {
          probeText !== ''
            ? <Text style={styles.blockText} size={13} color={theme['c-500']}>{probeText}</Text>
            : null
        }
        {hint !== '' ? <Text style={styles.hint} size={13} color={theme['c-font-label']}>{hint}</Text> : null}
        <View style={styles.btns}>
          <Button onPress={() => { void refresh() }}>{t('voice_rt_refresh')}</Button>
          <Button onPress={handleProbe} disabled={probing}>{t(probing ? 'voice_rt_probing' : 'voice_rt_probe')}</Button>
          <Button onPress={handleRestart} disabled={restarting}>{t('voice_rt_restart')}</Button>
          <Button onPress={handlePipe} disabled={pipeBusy}>{t('voice_rt_pipe_switch')}</Button>
        </View>
      </View>
    </SubTitle>
  )
})

const styles = createStyle({
  content: {
    paddingHorizontal: 15,
    paddingBottom: 5,
  },
  desc: {
    lineHeight: 20,
    marginBottom: 4,
  },
  row: {
    flexDirection: 'row',
    marginTop: 6,
  },
  label: {
    width: 96,
  },
  val: {
    flex: 1,
    lineHeight: 19,
  },
  block: {
    marginTop: 8,
  },
  raw: {
    marginTop: 2,
    lineHeight: 17,
  },
  recentItem: {
    marginTop: 2,
    lineHeight: 17,
  },
  blockText: {
    marginTop: 8,
    lineHeight: 20,
  },
  hint: {
    marginTop: 6,
    lineHeight: 19,
  },
  btns: {
    marginTop: 10,
    flexDirection: 'row',
    flexWrap: 'wrap',
    gap: 8,
  },
})
