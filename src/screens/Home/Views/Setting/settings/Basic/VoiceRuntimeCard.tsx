import { memo, useCallback, useEffect, useRef, useState } from 'react'

import { View, ScrollView, useWindowDimensions } from 'react-native'

import SubTitle from '../../components/SubTitle'
import Button from '../../components/Button'
import Text from '@/components/common/Text'
import Dialog, { type DialogType } from '@/components/common/Dialog'
import { useI18n } from '@/lang'
import { createStyle, toast } from '@/utils/tools'
import { useTheme } from '@/store/theme/hook'
import { isCarModeEnabled } from '@/config/carMode'
import {
  getVoiceDiag,
  probeVoiceLogs,
  setVoicePipeMode,
  type VoiceRuntimeDiag,
  type VoiceLogProbe,
} from '@/utils/nativeModules/utils'
import { getVoiceReceiveStats, getChannelStats, restartVoiceService } from '@/core/voiceIntent'

// 【v97】车机横屏下行高紧张，弹窗用更高更宽的形态
const carMode = isCarModeEnabled()

/**
 * 【v95】语音诊断：解决"语音用一会儿就失效、只能靠导 logcat 猜"的问题。
 *
 * 【v97】从设置页内嵌卡片改成「一行摘要 + 弹窗」：
 * v96 又往里加了 6 行（分通道命中/队列/管道/自启/拼写），纵向把设置页撑得很长。
 * 现在设置页只留「服务 · 命中 · 接收」一行，全部细节与四个动作按钮都进弹窗看。
 *
 * 展示三类事实（都来自原生内存快照，秒级、不落盘）：
 * - 服务/读线程是否活着，重连与停滞重建次数；
 * - 读到多少日志行、命中多少指令、最近一次命中与转发距今多久；
 * - 界面实际收到多少条（与原生转发数对比即可发现"服务在发、界面收不到"）。
 *
 * 弹窗里的四个动作：
 * - 「刷新」：重读快照（打开弹窗时也每 3 秒自动刷新）；
 * - 「探测车机日志」：一次性 dump 最近的引擎日志，判断车机语音引擎到底有没有输出；
 * - 「重启语音服务」：等价于手动关开开关，用于服务半死时的即时恢复；
 * - 「切换兼容模式」：日志缓冲 main,system ↔ all。
 */
export default memo(() => {
  const t = useI18n()
  const theme = useTheme()
  const { width: winW, height: winH } = useWindowDimensions()
  const dialogRef = useRef<DialogType>(null)
  const [visible, setVisible] = useState(false)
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

  // 设置页摘要用：挂载即读一次
  useEffect(() => {
    void refresh()
  }, [refresh])

  // 【v97】弹窗打开期间每 3 秒自动刷新（"距今多久"这类字段需要走秒），关闭即停
  useEffect(() => {
    if (!visible) return
    const timer = setInterval(() => { void refresh() }, 3000)
    return () => { clearInterval(timer) }
  }, [visible, refresh])

  const handleOpen = () => {
    if (visible) {
      dialogRef.current?.setVisible(true)
      return
    }
    setVisible(true)
    void refresh()
    // Dialog 先挂载再显示：直接在首帧调 setVisible 时 ref 还没建好
    requestAnimationFrame(() => {
      dialogRef.current?.setVisible(true)
    })
  }

  const handleHide = () => {
    setVisible(false)
  }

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
      // 切换失败保持原样，下一轮刷新会显示真实 mode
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
  // 【v98】数字本身看不出含义，补一行注解解释两个"恒为 0/看着像语音"的通道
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
  const chNotes: string[] = []
  if (diag != null) {
    if (diag.cMvw > 0) chNotes.push(t('voice_rt_ch_note_mvw'))
    if (diag.cGkai === 0) chNotes.push(t('voice_rt_ch_note_gkai'))
    if (diag.cSrtext === 0) chNotes.push(t('voice_rt_ch_note_text'))
  }
  const chNote = chNotes.join('；')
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

  // 【v97】设置页只留这一行：服务状态 + 命中/接收两个最关键的数字
  const summaryText = diag == null
    ? loading
    : t('voice_rt_summary', {
      service: serviceText,
      hits: String(diag.hits),
      recv: String(recv.received),
    })

  // 行渲染用普通函数而不是内部组件：每 3 秒刷新时不会因为组件类型变化整棵子树重挂
  const renderRow = (label: string, value: string) => (
    <View style={styles.row}>
      <Text style={styles.label} size={13} color={theme['c-font']}>{label}</Text>
      <Text style={styles.val} size={13} color={theme['c-font-label']}>{value}</Text>
    </View>
  )

  // 【v97】坑册第 532 条：Android Modal 里百分比高度不可靠，
  // 弹窗必须给显式像素高度，内部 ScrollView 的 flexGrow/flexShrink 才有确定的剩余空间可分配。
  const dialogHeight = Math.round(winH * (carMode ? 0.72 : 0.66))

  // 【v98】宽度也必须显式给定。Dialog 默认只有 minWidth 60% / maxWidth 90%，
  // 宽度由内容撑——弹窗里有「最近日志原文」这种不定长文本，加上 3 秒自动刷新，
  // 每次重测都会把宽度改一次，表现为"弹窗一会宽一会窄"。
  // 车机横屏取 0.68（实测内容自适应落在 61%~65%），竖屏手机取 0.9（≈maxWidth 上限）。
  const dialogWidth = Math.round(Math.min(winW * (carMode ? 0.68 : 0.9), carMode ? 1280 : 560))

  return (
    <SubTitle title={t('setting_basic_voice_diag_title')}>
      <View style={styles.summaryRow}>
        <Text style={styles.summaryText} size={13} color={theme['c-font-label']} numberOfLines={1}>{summaryText}</Text>
        <Button onPress={handleOpen}>{t('voice_rt_open')}</Button>
      </View>
      {
        visible
          ? (
              <Dialog
                ref={dialogRef}
                bgHide={false}
                fullHeight={carMode}
                height={dialogHeight}
                width={dialogWidth}
                title={t('setting_basic_voice_diag_title')}
                onHide={handleHide}
              >
                <ScrollView style={styles.scroll} contentContainerStyle={styles.scrollContent}>
                  <Text style={styles.desc} size={13} color={theme['c-500']}>{t('setting_basic_voice_diag_desc')}</Text>
                  {renderRow(t('voice_rt_service'), serviceText)}
                  {renderRow(t('voice_rt_reader'), readerText)}
                  {renderRow(t('voice_rt_pipe'), pipeText)}
                  {renderRow(t('voice_rt_count'), countText)}
                  {renderRow(t('voice_rt_channels'), channelsText)}
                  {chNote !== '' ? <Text style={styles.note} size={12} color={theme['c-500']}>{chNote}</Text> : null}
                  {renderRow(t('voice_rt_last_voice'), lastVoiceText)}
                  {renderRow(t('voice_rt_received'), recvText)}
                  {renderRow(t('voice_rt_queue'), queueText)}
                  {renderRow(t('voice_rt_boot'), bootText)}
                  {renderRow(t('voice_rt_last_hit'), lastHitText)}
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
                </ScrollView>
                <View style={styles.btns}>
                  <Button onPress={() => { void refresh() }}>{t('voice_rt_refresh')}</Button>
                  <Button onPress={handleProbe} disabled={probing}>{t(probing ? 'voice_rt_probing' : 'voice_rt_probe')}</Button>
                  <Button onPress={handleRestart} disabled={restarting}>{t('voice_rt_restart')}</Button>
                  <Button onPress={handlePipe} disabled={pipeBusy}>{t('voice_rt_pipe_switch')}</Button>
                </View>
              </Dialog>
            )
          : null
      }
    </SubTitle>
  )
})

const styles = createStyle({
  // 【v97】设置页摘要行：一行文字 + 一个按钮
  summaryRow: {
    flexDirection: 'row',
    alignItems: 'center',
    paddingRight: 15,
    gap: 10,
  },
  summaryText: {
    flex: 1,
    lineHeight: 20,
  },
  // 弹窗内可滚区：flexGrow+flexShrink 才能在固定高度的弹窗里分配剩余空间并让内容内部滚动
  scroll: {
    flexGrow: 1,
    flexShrink: 1,
  },
  scrollContent: {
    paddingLeft: 15,
    paddingRight: 15,
    paddingBottom: 6,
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
  // 【v98】通道命中下方的注解小字：解释"免唤醒数字其实是界面遍历""GKAI 本机没有"
  note: {
    marginTop: 4,
    marginLeft: 96,
    lineHeight: 17,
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
  // 按钮行固定在弹窗底部，不参与滚动
  btns: {
    flexGrow: 0,
    flexShrink: 0,
    paddingTop: 8,
    paddingBottom: 12,
    paddingLeft: 15,
    paddingRight: 15,
    flexDirection: 'row',
    flexWrap: 'wrap',
    gap: 8,
  },
})
