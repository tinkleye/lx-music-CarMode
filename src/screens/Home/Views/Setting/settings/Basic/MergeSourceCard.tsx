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

  const refreshStatus = () => {
    setStatus(getMergeStatus())
  }

  const handleStart = async() => {
    setProbing(true)
    setProgressText('')
    try {
      const map = await probeMergeSource(setProgressText)
      if (map == null) return // 已取消
      await applyMergeResult(map)
      toast(t('setting_basic_merge_source_done'))
    } catch (err) {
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

  return (
    <SubTitle title={t('setting_basic_merge_source_title')}>
      <View style={styles.content}>
        <Text style={styles.desc} size={13} color={theme['c-500']}>{t('setting_basic_merge_source_desc')}</Text>
        {
          isMerged
            ? MERGE_PLATFORMS.map(source => {
                const apiId = status.map[source]
                if (!apiId) return null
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
            : <Text style={styles.platformRow} size={13}>{t('setting_basic_merge_source_off_status')}</Text>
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
  progress: {
    marginTop: 8,
    lineHeight: 20,
  },
  btns: {
    marginTop: 10,
    flexDirection: 'row',
  },
})
