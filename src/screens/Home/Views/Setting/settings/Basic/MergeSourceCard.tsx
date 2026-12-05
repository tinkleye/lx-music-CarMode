import { memo, useState } from 'react'

import { View } from 'react-native'

import SubTitle from '../../components/SubTitle'
import Button from '../../components/Button'
import Text from '@/components/common/Text'
import { useI18n } from '@/lang'
import { createStyle, toast } from '@/utils/tools'
import { useTheme } from '@/store/theme/hook'
import { useSettingValue } from '@/store/setting/hook'
import { state as userApiState } from '@/store/userApi'
import {
  probeMergeSource,
  applyMergeResult,
  restoreMerge,
  cancelProbeMerge,
  getMergeStatus,
  MERGE_PLATFORMS,
  platformName,
} from '@/core/music/mergeSource'

/**
 * 【v73 C4】合并优质源卡片：显示合并状态 / 开始探测（进度可取消）/ 还原。
 * 某平台源失效自动回落主源并在卡片标红提示重新合并，不弹窗打扰。
 */
export default memo(() => {
  const t = useI18n()
  const theme = useTheme()
  const mergeMode = useSettingValue('source.mergeMode')
  const [probing, setProbing] = useState(false)
  const [progressText, setProgressText] = useState('')
  const [status, setStatus] = useState(getMergeStatus())
  // 【v75】最近一次探测中无结果平台的原因（平台 → 已 i18n 的原因）
  const [probeDetail, setProbeDetail] = useState<Record<string, string>>({})
  // 【v93】探测直接抛错的原因：以前被 catch-all 吞成"合并探测失败"，
  // 用户无从判断是没音源、脚本坏了还是没歌可用
  const [probeErr, setProbeErr] = useState('')

  const refreshStatus = () => {
    setStatus(getMergeStatus())
  }

  const handleStart = async() => {
    setProbing(true)
    setProgressText('')
    setProbeErr('')
    try {
      const result = await probeMergeSource(setProgressText)
      if (result == null) return // 已取消
      await applyMergeResult(result.map)
      setProbeDetail(result.detail)
      toast(t('setting_basic_merge_source_done'))
    } catch (err) {
      // 【v93】把真实原因留在卡片里（可长按复制），toast 仍用通用文案避免一闪而过
      setProbeErr(err instanceof Error && err.message ? err.message : t('setting_basic_merge_source_probe_fail'))
      toast(t('setting_basic_merge_source_probe_fail'))
      console.log('merge probe failed:', err)
    } finally {
      setProbing(false)
      setProgressText('')
      refreshStatus()
    }
  }

  const handleCancel = () => {
    cancelProbeMerge()
    setProbing(false)
    setProgressText('')
  }

  const handleRestore = async() => {
    await restoreMerge()
    refreshStatus()
  }

  const apiLabel = (apiId: string) =>
    userApiState.list.find(api => api.id == apiId)?.name ?? apiId

  const isMerged = mergeMode == 'merged' && Object.keys(status.map).length > 0
  // 【v75】无映射的平台若带探测原因则逐条显示；既无映射也无原因时才显示"未合并"兜底文案
  const detailRows = MERGE_PLATFORMS.filter(source => !status.map[source] && probeDetail[source])

  return (
    <SubTitle title={t('setting_basic_merge_source_title')}>
      <View style={styles.content}>
        <Text style={styles.desc} size={13} color={theme['c-500']}>{t('setting_basic_merge_source_desc')}</Text>
        {
          isMerged
            ? MERGE_PLATFORMS.map(source => {
                const apiId = status.map[source]
                if (!apiId) {
                  // 【v75】探测中无结果的平台显示明确原因
                  const reason = probeDetail[source]
                  if (!reason) return null
                  return (
                    <Text key={source} style={styles.platformRow} size={13} color={theme['c-500']}>
                      {platformName(source)}：{reason}
                    </Text>
                  )
                }
                return (
                  <Text key={source} style={styles.platformRow} size={13}>
                    {platformName(source)} → {apiLabel(apiId)}
                    {
                      status.needsReprobe[source]
                        ? <Text style={styles.reprobe} size={13} color={theme['c-primary-font']}>  {t('setting_basic_merge_source_need_reprobe')}</Text>
                        : null
                    }
                  </Text>
                )
              })
            : detailRows.length
              ? detailRows.map(source => (
                  <Text key={source} style={styles.platformRow} size={13} color={theme['c-500']}>
                    {platformName(source)}：{probeDetail[source]}
                  </Text>
                ))
              : <Text style={styles.platformRow} size={13}>{t('setting_basic_merge_source_off_status')}</Text>
        }
        {
          // 【v93】探测直接失败的真实原因（无音源 / 脚本加载失败 / 无歌可探测）
          probeErr
            ? <Text selectable style={styles.errRow} size={13}>{t('setting_basic_merge_source_fail_reason')}{probeErr}</Text>
            : null
        }
        {
          probing
            ? (
                <>
                  <Text style={styles.progress} size={13} color={theme['c-500']}>{progressText || t('setting_basic_merge_source_probing')}</Text>
                  <View style={styles.btns}>
                    <Button onPress={handleCancel}>{t('setting_basic_merge_source_cancel')}</Button>
                  </View>
                </>
              )
            : (
                <View style={styles.btns}>
                  <Button onPress={handleStart}>{isMerged ? t('setting_basic_merge_source_remerge') : t('setting_basic_merge_source_start')}</Button>
                  {
                    isMerged
                      ? <Button onPress={handleRestore}>{t('setting_basic_merge_source_restore')}</Button>
                      : null
                  }
                </View>
              )
        }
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
    marginBottom: 8,
  },
  platformRow: {
    lineHeight: 22,
  },
  reprobe: {
    lineHeight: 22,
  },
  errRow: {
    marginTop: 4,
    lineHeight: 20,
  },
  progress: {
    marginTop: 8,
    lineHeight: 20,
  },
  btns: {
    marginTop: 10,
    flexDirection: 'row',
  },
})
