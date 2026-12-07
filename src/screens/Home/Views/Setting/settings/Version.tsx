import { memo, useState, useEffect, useRef } from 'react'
import { StyleSheet, View } from 'react-native'

import Section from '../components/Section'
import SubTitle from '../components/SubTitle'
import Button from '../components/Button'
import { sizeFormate } from '@/utils'

import { useI18n } from '@/lang'
import { useVersionDownloadProgressUpdated, useVersionInfo } from '@/store/version/hook'
import Text from '@/components/common/Text'
import { checkUpdate, showModal } from '@/core/version'
import { appVersionFull } from '@/config/appVersion'
import { updateSetting } from '@/core/common'
import settingState from '@/store/setting/state'
import { toast } from '@/utils/tools'

// 【v93】统一显示四段（1.9.4.102），与系统「应用信息」里的 versionName 一致
const currentVer = appVersionFull
export default memo(() => {
  const t = useI18n()
  const versionInfo = useVersionInfo()
  // const versionStatus = useVrsionUpdateStatus()
  const [title, setTitle] = useState('')
  const [tip, setTip] = useState('')
  const progress = useVersionDownloadProgressUpdated()
  const handleOpenVersionModal = () => {
    // setVersionInfo({ showModal: true })
    showModal()
  }

  // 【v113】连点当前版本号 5 次（2 秒内）切换更新通道：正式版 / 测试版。
  // 隐藏入口，普通用户不会碰到；测试者切到测试版即可收到每个 car-beta-v 测试包。
  const tapRef = useRef({ count: 0, lastAt: 0 })
  const handleVersionTap = () => {
    const now = Date.now()
    const tap = tapRef.current
    if (now - tap.lastAt > 2000) tap.count = 0
    tap.lastAt = now
    tap.count++
    if (tap.count < 5) return
    tap.count = 0
    const nextBeta = !settingState.setting['common.betaChannel']
    updateSetting({ 'common.betaChannel': nextBeta })
    toast(nextBeta ? '已切换到测试版更新通道' : '已切换到正式版更新通道', 'short')
    void checkUpdate()
  }

  useEffect(() => {
    if (versionInfo.isLatest) {
      setTitle(t('version_tip_latest'))
      setTip('')
    } else if (versionInfo.isUnknown) {
      setTitle(t('version_title_unknown'))
      setTip(t('version_tip_unknown'))
    } else {
      switch (versionInfo.status) {
        case 'downloading':
          setTitle(t('version_title_new'))
          setTip(t('version_btn_downloading', {
            total: sizeFormate(progress.total),
            current: sizeFormate(progress.current),
            progress: progress.total ? (progress.current / progress.total * 100).toFixed(2) : '0',
          }))
          break
        case 'checking':
          setTitle(t('version_title_checking'))
          setTip('')
          break
        case 'error':
          setTitle(t('version_title_failed'))
          setTip(t('version_tip_failed'))
          break
        // case 'idle':
        //   break
        default:
          setTitle(t('version_title_new'))
          setTip('')
          break
      }
    }
  }, [t, versionInfo, progress])

  return (
    <Section title={t('setting_version')}>
      <SubTitle title={title}>
        <View style={styles.desc}>
          <Text size={14}>{t('version_label_latest_ver')}{versionInfo.newVersion?.version}</Text>
          <Text size={14} onPress={handleVersionTap}>{t('version_label_current_ver')}{currentVer}</Text>
          {
            tip ? <Text size={14}>{tip}</Text> : null
          }
        </View>
        <View style={styles.btn}>
          <Button onPress={handleOpenVersionModal}>{t('setting_version_show_ver_modal')}</Button>
        </View>
      </SubTitle>
    </Section>
  )
})

const styles = StyleSheet.create({
  desc: {
    marginBottom: 8,
  },
  btn: {
    flexDirection: 'row',
  },
})
