import { memo, useEffect, useState } from 'react'

import Theme from '../Theme'
import Section from '../../components/Section'
import Source from './Source'
import SourceName from './SourceName'
import MergeSourceCard from './MergeSourceCard'
import Language from './Language'
import FontSize from './FontSize'
import ShareType from './ShareType'
import IsStartupAutoPlay from './IsStartupAutoPlay'
import IsStartupPushPlayDetailScreen from './IsStartupPushPlayDetailScreen'
import IsAutoHidePlayBar from './IsAutoHidePlayBar'
import IsHomePageScroll from './IsHomePageScroll'
import IsAllowProgressBarSeek from './IsAllowProgressBarSeek'
import IsUseSystemFileSelector from './IsUseSystemFileSelector'
import IsAlwaysKeepStatusbarHeight from './IsAlwaysKeepStatusbarHeight'
import IsCarMode from './IsCarMode'
import CarUIScale from './CarUIScale'
import OpenDriveHome from './OpenDriveHome'
import VoiceSearchCar from './VoiceSearchCar'
import VoiceControlCar from './VoiceControlCar'
import VoiceRuntimeCard from './VoiceRuntimeCard'
import IsShowBackBtn from './IsShowBackBtn'
import IsShowExitBtn from './IsShowExitBtn'
import DrawerLayoutPosition from './DrawerLayoutPosition'
import { useI18n } from '@/lang/i18n'
import { getCarMode, saveCarMode } from '@/utils/data'

// 【v35】车机主题已移除，恢复原版主题选择；归组仅保留「界面大小」子项。
export default memo(() => {
  const t = useI18n()
  const [carMode, setCarMode] = useState(true)

  useEffect(() => {
    void getCarMode().then(setCarMode)
  }, [])

  const handleCarModeChange = (val: boolean) => {
    setCarMode(val)
    void saveCarMode(val)
  }

  return (
    <Section title={t('setting_basic')}>
      <IsStartupAutoPlay />
      <IsStartupPushPlayDetailScreen />
      <IsShowBackBtn />
      <IsShowExitBtn />
      <IsAutoHidePlayBar />
      <IsHomePageScroll />
      <IsAllowProgressBarSeek />
      <IsUseSystemFileSelector />
      {/* 【v85】状态栏高度项是独立通用设置，移到车机模式上方，避免被误解为车机模式的子设置项 */}
      <IsAlwaysKeepStatusbarHeight />
      {/* 【改造】「启动时进入全屏」已并入「车机模式」，不再单独提供开关 */}
      <IsCarMode enabled={carMode} onChange={handleCarModeChange} />
      {carMode ? <CarUIScale /> : null}
      {carMode ? <OpenDriveHome /> : null}
      {carMode ? <VoiceSearchCar /> : null}
      {carMode ? <VoiceControlCar /> : null}
      {/* 【v95】语音诊断：服务/读流/命中/接收四层状态 + 探测车机日志 + 重启服务 */}
      {carMode ? <VoiceRuntimeCard /> : null}
      <Theme />
      <DrawerLayoutPosition />
      <Language />
      <FontSize />
      <ShareType />
      <Source />
      <SourceName />
      {/* 【v73 C4】合并优质源卡片 */}
      <MergeSourceCard />
    </Section>
  )
})
